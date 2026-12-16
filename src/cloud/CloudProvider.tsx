// Sign-in (email one-time code) and cloud sync of watchlists, portfolio, triggers and settings.
// Runs inside AppProvider. Syncs when you sign in, a few seconds after any change, when the app
// returns to the foreground, and right away when another phone writes (Supabase Realtime).
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { useAppStore } from '../store';
import { detachPushToken, setAuthTokenProvider } from '../server';
import { cloudConfigured, supabase } from './supabase';
import { fingerprint, mergeData, planSync, sanitize, type Plan, type SyncData, type SyncMeta } from './merge';
import { KEYS } from '../storageKeys';

const META_KEY = KEYS.cloudMeta;
const ONBOARDED_KEY = KEYS.onboarded;
const PUSH_DELAY_MS = 2000;

export type CloudStatus = 'off' | 'signed-out' | 'syncing' | 'synced' | 'offline' | 'error';

type Cloud = {
  configured: boolean;
  user: { id: string; email?: string } | null;
  status: CloudStatus;
  error: string | null;
  lastSyncedAt: number | null;
  /** What the most recent sync did; 'download' on a new phone means data was restored. */
  lastPlan: Plan['kind'] | null;
  sendCode: (email: string) => Promise<void>;
  verifyCode: (email: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  syncNow: () => Promise<void>;
};

const CloudCtx = createContext<Cloud | null>(null);

const loadMeta = async (): Promise<SyncMeta | null> => {
  try {
    const raw = await AsyncStorage.getItem(META_KEY);
    return raw ? (JSON.parse(raw) as SyncMeta) : null;
  } catch {
    return null;
  }
};
const saveMeta = (m: SyncMeta | null) => (m ? AsyncStorage.setItem(META_KEY, JSON.stringify(m)) : AsyncStorage.removeItem(META_KEY));

const COLS = 'watchlists,lots,alerts,settings,version';
const asRow = (d: SyncData) => ({ watchlists: d.watchlists, lots: d.lots, alerts: d.alerts, settings: d.settings });

function friendly(e: unknown): { status: CloudStatus; message: string } {
  const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e);
  if (/network|fetch|timed? ?out|offline/i.test(msg)) return { status: 'offline', message: 'No connection. Your changes are saved on this phone and will sync later.' };
  if (/relation .*user_data|does not exist|schema cache/i.test(msg)) return { status: 'error', message: 'The cloud database isn’t set up yet: run supabase/schema.sql in your Supabase project.' };
  return { status: 'error', message: msg };
}

const authMessage = (m: string) =>
  /fetch|network|timed? ?out/i.test(m) ? 'Can’t reach the sign-in server. Check your connection and try again.' : m;

export function CloudProvider({ children }: { children: React.ReactNode }) {
  const { ready, syncData, applySynced, server, connectServer } = useAppStore();
  const serverRef = useRef(server);
  useEffect(() => {
    serverRef.current = server;
  }, [server]);
  const [user, setUser] = useState<Cloud['user']>(null);
  const [status, setStatus] = useState<CloudStatus>(cloudConfigured ? 'signed-out' : 'off');
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [lastPlan, setLastPlan] = useState<Plan['kind'] | null>(null);

  const dataRef = useRef(syncData);
  const userRef = useRef(user);
  const versionRef = useRef<number | null>(null);
  const running = useRef(false);
  const again = useRef(false);
  const rerun = useRef<() => void>(() => undefined);
  useEffect(() => {
    dataRef.current = syncData;
  }, [syncData]);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // The signed-in user at launch (undefined until known); later changes move server records.
  const lastUserId = useRef<string | null | undefined>(undefined);

  // Session: restored from storage on launch, then kept current.
  useEffect(() => {
    const sb = supabase();
    if (!sb) return;
    // The Glintick server gets the sign-in token with each call (getSession refreshes it if expired).
    setAuthTokenProvider(async () => (await sb.auth.getSession()).data.session?.access_token ?? null);
    sb.auth.getSession().then(({ data }) => {
      const u = data.session?.user;
      lastUserId.current = u?.id ?? null; // the launch state; only later changes move server records
      setUser(u ? { id: u.id, email: u.email } : null);
    });
    const { data } = sb.auth.onAuthStateChange((_event, session) => {
      // No awaits in here: supabase-js holds a lock while this runs.
      const u = session?.user;
      setUser(u ? { id: u.id, email: u.email } : null);
      if (!u) setStatus('signed-out');
    });
    return () => {
      data.subscription.unsubscribe();
      setAuthTokenProvider(null);
    };
  }, []);

  // Signing in or out moves this phone's triggers between its own server record and the account's.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (lastUserId.current === undefined || lastUserId.current === userId) return;
    lastUserId.current = userId;
    const cfg = serverRef.current.cfg;
    if (cfg) connectServer(cfg).catch(() => undefined);
  }, [userId, connectServer]);

  const runSync = useCallback(async () => {
    const sb = supabase();
    const u = userRef.current;
    if (!sb || !u || !ready) return;
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    setStatus('syncing');
    try {
      // A write only lands if the version hasn't moved; on a clash, re-read and merge (a few tries).
      for (let attempt = 0; attempt < 4; attempt++) {
        const local = dataRef.current;
        const [meta, fresh, res] = await Promise.all([
          loadMeta(),
          AsyncStorage.getItem(ONBOARDED_KEY).then((v) => !v),
          sb.from('user_data').select(COLS).eq('user_id', u.id).maybeSingle(),
        ]);
        if (res.error) throw res.error;
        const row = res.data as ({ [K in keyof SyncData]?: unknown } & { version: number }) | null;
        const remote = row ? { ...sanitize(row), version: Number(row.version) } : null;
        const plan = planSync({ meta, userId: u.id, local, remote, fresh });
        setLastPlan(plan.kind);

        if (plan.kind === 'none') {
          if (remote) versionRef.current = remote.version;
          break;
        }
        if (plan.kind === 'upload') {
          const ins = await sb.from('user_data').insert({ user_id: u.id, ...asRow(local), version: 1 });
          if (ins.error) {
            if (ins.error.code === '23505') continue; // another phone created it a moment ago
            throw ins.error;
          }
          versionRef.current = 1;
          await saveMeta({ userId: u.id, version: 1, base: local });
          break;
        }
        if (!remote) break;
        if (plan.kind === 'download') {
          const data = sanitize(remote);
          versionRef.current = remote.version;
          await saveMeta({ userId: u.id, version: remote.version, base: data });
          await applySynced(data);
          if (fresh && (data.watchlists.length || data.lots.length || data.alerts.length)) await AsyncStorage.setItem(ONBOARDED_KEY, '1');
          break;
        }
        // push or merge
        const known = meta && meta.userId === u.id ? meta.base : null;
        const next = plan.kind === 'merge' ? mergeData(known, local, sanitize(remote)) : local;
        const upd = await sb
          .from('user_data')
          .update({ ...asRow(next), version: remote.version + 1 })
          .eq('user_id', u.id)
          .eq('version', remote.version)
          .select('version');
        if (upd.error) throw upd.error;
        if (!upd.data?.length) continue; // version moved under us
        versionRef.current = remote.version + 1;
        await saveMeta({ userId: u.id, version: remote.version + 1, base: next });
        if (fingerprint(next) !== fingerprint(local)) await applySynced(next);
        break;
      }
      setError(null);
      setStatus('synced');
      setLastSyncedAt(Date.now());
    } catch (e) {
      const f = friendly(e);
      setStatus(f.status);
      setError(f.message);
    } finally {
      running.current = false;
      if (again.current) {
        again.current = false;
        setTimeout(() => rerun.current(), 300);
      }
    }
  }, [ready, applySynced]);

  useEffect(() => {
    rerun.current = runSync;
  }, [runSync]);

  // On sign-in and once local data has loaded.
  useEffect(() => {
    if (user && ready) runSync();
  }, [user, ready, runSync]);

  // A couple of seconds after any local change.
  const print = useMemo(() => fingerprint(syncData), [syncData]);
  useEffect(() => {
    if (!user || !ready) return;
    const t = setTimeout(() => runSync(), PUSH_DELAY_MS);
    return () => clearTimeout(t);
  }, [print, user, ready, runSync]);

  // Back in the foreground.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && userRef.current) runSync();
    });
    return () => sub.remove();
  }, [runSync]);

  // Another phone wrote: pull it now.
  useEffect(() => {
    const sb = supabase();
    if (!sb || !user) return;
    const ch = sb
      .channel(`user_data:${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_data', filter: `user_id=eq.${user.id}` }, (p) => {
        const v = Number((p.new as { version?: number } | null)?.version);
        if (v && v !== versionRef.current) runSync();
      })
      .subscribe();
    return () => {
      sb.removeChannel(ch);
    };
  }, [user, runSync]);

  const sendCode = useCallback(async (email: string) => {
    const sb = supabase();
    if (!sb) throw new Error('Cloud sync isn’t set up in this build.');
    const { error: e } = await sb.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
    if (e) throw new Error(/rate|seconds/i.test(e.message) ? 'Please wait a minute before asking for another code.' : authMessage(e.message));
  }, []);

  const verifyCode = useCallback(async (email: string, code: string) => {
    const sb = supabase();
    if (!sb) throw new Error('Cloud sync isn’t set up in this build.');
    const { data, error: e } = await sb.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
    if (e) throw new Error(/expired|invalid/i.test(e.message) ? 'That code is wrong or has expired. Ask for a new one.' : authMessage(e.message));
    const u = data.user;
    if (u) setUser({ id: u.id, email: u.email });
  }, []);

  const signOut = useCallback(async () => {
    const sb = supabase();
    const pushToken = serverRef.current.push.token;
    if (pushToken) await detachPushToken(pushToken);
    await sb?.auth.signOut({ scope: 'local' });
    await saveMeta(null);
    versionRef.current = null;
    setUser(null);
    setStatus('signed-out');
    setError(null);
    setLastSyncedAt(null);
  }, []);

  const deleteAccount = useCallback(async () => {
    const sb = supabase();
    if (!sb) return;
    const { error: e } = await sb.rpc('delete_my_account');
    if (e) throw new Error(friendly(e).message);
    await signOut();
  }, [signOut]);

  const value: Cloud = {
    configured: cloudConfigured,
    user,
    status: !cloudConfigured ? 'off' : user ? status : 'signed-out',
    error,
    lastSyncedAt,
    lastPlan,
    sendCode,
    verifyCode,
    signOut,
    deleteAccount,
    syncNow: runSync,
  };
  return <CloudCtx.Provider value={value}>{children}</CloudCtx.Provider>;
}

export function useCloud(): Cloud {
  const ctx = useContext(CloudCtx);
  if (!ctx) throw new Error('useCloud must be used inside CloudProvider');
  return ctx;
}
