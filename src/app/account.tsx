// Account: sign in with an emailed 6-digit code (no password), see sync status, sign out, delete account.
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCloud, type CloudStatus } from '../cloud/CloudProvider';
import { DATA_CREDITS } from '../credits';
import { haptic } from '../haptics';
import { useAppStore } from '../store';
import { C, Dot, Icon, IconButton, Panel, Press, T, TextButton, num, s } from '../ui';

const STATUS: Record<CloudStatus, { color: string; label: string }> = {
  off: { color: C.faint, label: 'Not set up' },
  'signed-out': { color: C.faint, label: 'Signed out' },
  syncing: { color: C.amber, label: 'Syncing…' },
  synced: { color: C.up, label: 'Synced' },
  offline: { color: C.amber, label: 'Offline, will retry' },
  error: { color: C.down, label: 'Sync problem' },
};

const ago = (t: number | null) => {
  if (!t) return '';
  const s_ = Math.round((Date.now() - t) / 1000);
  return s_ < 10 ? 'just now' : s_ < 60 ? `${s_}s ago` : `${Math.round(s_ / 60)} min ago`;
};

export default function Account() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const cloud = useCloud();
  const { watchlists, lots, alerts } = useAppStore();
  const fromSetup = from === 'onboarding';

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  // Signing in during first-run setup: once the first sync has run, either the account had data
  // (restored, go straight in) or it was new (back to setup to pick markets).
  useEffect(() => {
    if (!fromSetup || !cloud.user || !cloud.lastSyncedAt) return;
    if (cloud.lastPlan === 'download') router.replace('/');
    else close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromSetup, cloud.user, cloud.lastSyncedAt, cloud.lastPlan]);

  return (
    <KeyboardAvoidingView style={[s.screen, { paddingTop: insets.top }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.row, { paddingHorizontal: 6, paddingVertical: 4 }]}>
        <IconButton name="arrow-left" label="Back" onPress={close} />
        <Text accessibilityRole="header" style={[s.h2, { marginLeft: 4 }]}>Account &amp; sync</Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {!cloud.configured ? (
          <NotSetUp />
        ) : cloud.user ? (
          <SignedIn counts={{ lists: watchlists.length, lots: lots.length, alerts: alerts.length }} />
        ) : (
          <SignIn fromSetup={fromSetup} />
        )}
        <DataSources />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Hero({ icon, title, body }: { icon: React.ComponentProps<typeof Icon>['name']; title: string; body: string }) {
  return (
    <View style={{ marginBottom: 18 }}>
      <View style={{ width: 52, height: 52, borderRadius: 14, backgroundColor: C.amberSoft, borderWidth: 1, borderColor: C.amber, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
        <Icon name={icon} size={28} color={C.amber} />
      </View>
      <Text style={[s.h1, { fontSize: 24 }]}>{title}</Text>
      <Text style={[s.dim, { fontSize: T.body, marginTop: 6, lineHeight: 20 }]}>{body}</Text>
    </View>
  );
}

/** Credits for the data Glintick shows and researches with. */
function DataSources() {
  return (
    <Panel title="Data sources">
      {DATA_CREDITS.map((d) => (
        <Press
          key={d.name}
          accessibilityRole="link"
          accessibilityLabel={`${d.name}: ${d.what}. Opens ${d.url}`}
          onPress={() => void Linking.openURL(d.url).catch(() => undefined)}
          style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 6 }}
        >
          <Text style={[s.text, { fontWeight: '700' }]}>{d.name}</Text>
          <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>{d.what}</Text>
        </Press>
      ))}
      <Text style={[s.faint, { marginTop: 6, lineHeight: 16 }]}>Everything Glintick shows is data and rule-based calculation, not investment advice.</Text>
    </Panel>
  );
}

function NotSetUp() {
  return (
    <>
      <Hero icon="cloud-off-outline" title="Cloud sync isn’t set up" body="This build has no sync server, so everything stays on this phone. Your lists, portfolio and triggers work normally." />
      <Panel title="For the developer">
        <Text style={[s.dim, { lineHeight: 19 }]}>
          Create a free Supabase project, run supabase/schema.sql in its SQL editor, then put EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local and restart. Steps are in the README.
        </Text>
      </Panel>
    </>
  );
}

function SignIn({ fromSetup }: { fromSetup: boolean }) {
  const cloud = useCloud();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const send = async () => {
    if (!validEmail || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await cloud.sendCode(email);
      setSentTo(email.trim());
      setCode('');
      setWait(60);
      haptic.success();
    } catch (e) {
      setErr((e as Error).message);
      haptic.warn();
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!sentTo || code.trim().length < 6 || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await cloud.verifyCode(sentTo, code);
      haptic.success();
    } catch (e) {
      setErr((e as Error).message);
      haptic.warn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Hero
        icon="cloud-sync-outline"
        title={fromSetup ? 'Restore your Glintick' : 'Sync across your devices'}
        body={
          fromSetup
            ? 'Sign in and your watchlists, portfolio and triggers come back on this phone.'
            : 'Sign in to back up your watchlists, portfolio and triggers, and keep every phone and tablet in step. Optional: the app works fully without it.'
        }
      />

      {!sentTo ? (
        <>
          <Text style={[s.faint, { marginBottom: 6 }]}>EMAIL</Text>
          <TextInput
            style={s.input}
            value={email}
            onChangeText={setEmail}
            onSubmitEditing={send}
            placeholder="you@example.com"
            placeholderTextColor={C.faint}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            returnKeyType="send"
            accessibilityLabel="Email address"
          />
          <Press onPress={send} disabled={!validEmail || busy} style={[s.btn, { marginTop: 14, opacity: validEmail ? 1 : 0.5 }]} accessibilityLabel="Email me a sign-in code">
            {busy ? <ActivityIndicator color={C.onAmber} /> : <Text style={s.btnText}>EMAIL ME A CODE</Text>}
          </Press>
          <Text style={[s.faint, { marginTop: 10, lineHeight: 16 }]}>No password. We email you a 6-digit code; new emails get an account automatically.</Text>
        </>
      ) : (
        <>
          <Text style={[s.dim, { marginBottom: 10, lineHeight: 18 }]}>
            We sent a 6-digit code to <Text style={{ color: C.text, fontWeight: '700' }}>{sentTo}</Text>. It can take a minute; check spam too.
          </Text>
          <TextInput
            style={[s.input, num, { fontSize: 24, letterSpacing: 8, textAlign: 'center' }]}
            value={code}
            onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 8))}
            onSubmitEditing={verify}
            placeholder="000000"
            placeholderTextColor={C.faint}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={8}
            autoFocus
            accessibilityLabel="Six-digit code"
          />
          <Press onPress={verify} disabled={code.length < 6 || busy} style={[s.btn, { marginTop: 14, opacity: code.length >= 6 ? 1 : 0.5 }]} accessibilityLabel="Verify code and sign in">
            {busy ? <ActivityIndicator color={C.onAmber} /> : <Text style={s.btnText}>SIGN IN</Text>}
          </Press>
          <View style={[s.between, { marginTop: 6 }]}>
            <TextButton label="Use another email" color={C.dim} onPress={() => { setSentTo(null); setErr(null); }} />
            <TextButton label={wait > 0 ? `Resend in ${wait}s` : 'Resend code'} disabled={wait > 0 || busy} color={wait > 0 ? C.faint : C.amber} onPress={send} />
          </View>
        </>
      )}

      {err ? (
        <View accessibilityLiveRegion="polite" style={[s.row, { gap: 8, marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: C.card, borderWidth: 1, borderColor: C.down }]}>
          <Icon name="alert-circle-outline" size={18} color={C.down} />
          <Text style={[s.dim, { flex: 1, color: C.text, lineHeight: 18 }]}>{err}</Text>
        </View>
      ) : null}
    </>
  );
}

function SignedIn({ counts }: { counts: { lists: number; lots: number; alerts: number } }) {
  const cloud = useCloud();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const st = STATUS[cloud.status];

  const del = async () => {
    setBusy(true);
    setErr(null);
    try {
      await cloud.deleteAccount();
      haptic.success();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Hero icon="account-circle-outline" title={cloud.user?.email ?? 'Signed in'} body="Your watchlists, portfolio, triggers and currency setting are backed up and kept in step on every device you sign in on." />

      <Panel title="Sync" right={<TextButton label="Sync now" icon="sync" onPress={() => cloud.syncNow()} disabled={cloud.status === 'syncing'} />}>
        <View style={[s.row, { gap: 10 }]} accessibilityLiveRegion="polite">
          <Dot color={st.color} size={9} />
          <Text style={[s.text, { fontWeight: '700' }]}>{st.label}</Text>
          {cloud.status === 'synced' && cloud.lastSyncedAt ? <Text style={s.dim}>{ago(cloud.lastSyncedAt)}</Text> : null}
        </View>
        {cloud.error ? <Text style={[s.dim, { marginTop: 8, lineHeight: 18 }]}>{cloud.error}</Text> : null}
        <Text style={[s.faint, { marginTop: 10, lineHeight: 16 }]}>
          {counts.lists} watchlists · {counts.lots} holdings · {counts.alerts} triggers. Changes sync a couple of seconds after you make them; if two devices edit at once, both edits are kept where possible.
        </Text>
      </Panel>

      <Panel title="Signed in">
        <TextButton label="Sign out" icon="logout" color={C.text} onPress={() => cloud.signOut()} />
        <Text style={[s.faint, { lineHeight: 16, marginBottom: 6 }]}>Signing out keeps this phone’s copy. Sign in again any time to resume syncing.</Text>
        {!confirmDelete ? (
          <TextButton label="Delete account" icon="delete-outline" color={C.down} onPress={() => setConfirmDelete(true)} />
        ) : (
          <View style={[s.card, { borderColor: C.down, marginTop: 6 }]}>
            <Text style={[s.text, { fontWeight: '700' }]}>Delete your account and cloud copy?</Text>
            <Text style={[s.dim, { marginTop: 4, lineHeight: 18 }]}>This permanently removes your account and everything stored in the cloud. It can’t be undone. This phone keeps its own copy.</Text>
            <View style={[s.row, { gap: 10, marginTop: 12 }]}>
              <Press onPress={() => setConfirmDelete(false)} containerStyle={{ flex: 1 }} style={[s.card, { minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={[s.dim, { fontWeight: '700' }]}>Keep account</Text>
              </Press>
              <Press onPress={del} disabled={busy} containerStyle={{ flex: 1 }} style={[s.btn, { backgroundColor: C.down }]} accessibilityLabel="Permanently delete account">
                {busy ? <ActivityIndicator color={C.onDown} /> : <Text style={[s.btnText, { color: C.onDown }]}>DELETE</Text>}
              </Press>
            </View>
          </View>
        )}
        {err ? <Text style={[s.dim, { color: C.down, marginTop: 8 }]}>{err}</Text> : null}
      </Panel>
    </>
  );
}
