// Client for the optional Glintick server (server/index.ts): instant alerts with push,
// live NSE/BSE quotes and AI briefings. Everything degrades to on-device behaviour when
// no server is set or it can't be reached.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { needsWebProxy, type Candle, type Snapshot } from './api';
import type { Alert } from './alertsEngine';
import { KEYS } from './storageKeys';

const CFG_KEY = KEYS.server;
const DEVICE_KEY = KEYS.deviceId;

export type ServerConfig = { url: string; key: string };
export type ServerHealth = {
  ok: boolean;
  live: { provider: string; error: string | null } | null;
  ai: boolean;
  intervalMs: number;
  /** The server accepts Glintick sign-in, so alerts can follow the account. */
  login?: boolean;
  /** The server only serves signed-in users. */
  loginRequired?: boolean;
  /** The server serves NSE index history from Investing.com (/indices/history). */
  indexHistory?: boolean;
  /** Present when the server streams NSE/BSE prices (Angel One WebSocket). */
  stream?: { connected: boolean; tokens: number; error: string | null } | null;
  error?: string;
};
export type LiveSnap = Snapshot & { source: 'angel' | 'yahoo' };

let cfg: ServerConfig | null = null;
let deviceId: string | null = null;
const rearmed = new Set<string>();

// Set by the cloud provider: the current sign-in token, or null when signed out.
let tokenProvider: (() => Promise<string | null>) | null = null;
export const setAuthTokenProvider = (fn: (() => Promise<string | null>) | null) => {
  tokenProvider = fn;
};
const authToken = () => (tokenProvider ? tokenProvider().catch(() => null) : Promise.resolve(null));
/** The current sign-in token (or null), for the live price socket. */
export const currentAuthToken = authToken;

export async function loadServerConfig(): Promise<ServerConfig | null> {
  const raw = await AsyncStorage.getItem(CFG_KEY);
  cfg = raw ? (JSON.parse(raw) as ServerConfig) : null;
  return cfg;
}

export async function saveServerConfig(next: ServerConfig | null) {
  cfg = next && next.url.trim() ? { url: normalise(next.url), key: next.key.trim() } : null;
  if (cfg) await AsyncStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  else await AsyncStorage.removeItem(CFG_KEY);
  return cfg;
}

export const serverConfig = () => cfg;

const normalise = (url: string) => {
  let u = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u;
};

async function getDeviceId() {
  if (deviceId) return deviceId;
  deviceId = await AsyncStorage.getItem(DEVICE_KEY);
  if (!deviceId) {
    deviceId = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await AsyncStorage.setItem(DEVICE_KEY, deviceId);
  }
  return deviceId;
}

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 8000): Promise<T> {
  if (!cfg) throw new Error('No server set');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const token = path === '/health' ? null : await authToken();
  try {
    const res = await fetch(cfg.url + path, {
      ...init,
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.key ? { 'X-Glintick-Key': cfg.key } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as any)?.error ?? `Server answered ${res.status}`);
    return json as T;
  } catch (e: any) {
    throw new Error(e?.name === 'AbortError' ? 'Server did not answer in time' : e?.message ?? 'Server unreachable');
  } finally {
    clearTimeout(t);
  }
}

export async function checkHealth(): Promise<ServerHealth> {
  try {
    return await call<ServerHealth>('/health', {}, 5000);
  } catch (e) {
    return { ok: false, live: null, ai: false, intervalMs: 0, error: (e as Error).message };
  }
}

/** Expo push token for this device. Needs an installed build (not Expo Go on Android) and an EAS project id. */
export async function getPushToken(): Promise<{ token?: string; reason?: string }> {
  if (Platform.OS === 'web') return { reason: 'Push needs the phone app' };
  const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId ?? (Constants as any).easConfig?.projectId;
  if (!projectId) return { reason: 'Build the APK first (needs an Expo project id from eas init)' };
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted && !(await Notifications.requestPermissionsAsync()).granted) return { reason: 'Notifications are turned off for Glintick' };
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return { token: data };
  } catch (e) {
    return { reason: Constants.appOwnership === 'expo' ? 'Expo Go can’t receive push on Android; install the APK' : (e as Error).message };
  }
}

export const markRearmed = (id: string) => rearmed.add(id);

/** Signed in: the account's record (shared by all your phones). Signed out: this phone's own record. */
async function alertsPath() {
  return (await authToken()) ? '/me' : `/devices/${await getDeviceId()}`;
}

/** Send the full alert list; returns the server's merged copy (with fired state). */
export async function syncAlerts(alerts: Alert[], pushToken?: string): Promise<Alert[]> {
  const res = await call<{ alerts: Alert[] }>(await alertsPath(), {
    method: 'PUT',
    // deviceId lets the server drop this phone's signed-out copy once it moves to the account.
    body: JSON.stringify({ alerts, pushToken, rearmed: [...rearmed], deviceId: await getDeviceId() }),
  });
  rearmed.clear();
  return res.alerts;
}

export async function fetchServerAlerts(): Promise<Alert[]> {
  return (await call<{ alerts: Alert[] }>(await alertsPath())).alerts;
}

/** Before signing out: stop sending the account's alerts to this phone. */
export async function detachPushToken(pushToken: string): Promise<void> {
  if (!cfg || !(await authToken())) return;
  await call('/me/push', { method: 'DELETE', body: JSON.stringify({ pushToken }) }).catch(() => undefined);
}

export async function fetchLiveQuotes(symbols: string[]): Promise<Record<string, LiveSnap>> {
  if (!symbols.length) return {};
  return call<Record<string, LiveSnap>>(`/quotes?symbols=${symbols.map(encodeURIComponent).join(',')}`);
}

export async function fetchAiBriefing(symbol: string): Promise<{ text: string; model: string }> {
  return call<{ text: string; model: string }>('/briefing', { method: 'POST', body: JSON.stringify({ symbol }) }, 60_000);
}

/** AI-written Confluence summary that cites the given facts (sentences are checked on the server). */
export async function fetchAiNarrative(
  symbol: string,
  name: string,
  facts: { id: number; kind: string; text: string }[],
): Promise<{ sentences: { text: string; cites: number[] }[]; model: string }> {
  const body = JSON.stringify({ symbol, name, facts: facts.map(({ id, kind, text }) => ({ id, kind, text })) });
  return call<{ sentences: { text: string; cites: number[] }[]; model: string }>('/narrative', { method: 'POST', body }, 60_000);
}

/** GET from the configured server, or in the browser preview from the local one that proxies prices. */
async function getFromServer<T>(path: string, timeoutMs = 30_000): Promise<T> {
  if (cfg) return call<T>(path, {}, timeoutMs);
  if (needsWebProxy) {
    const res = await fetch(`http://localhost:8787${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((json as { error?: string }).error ?? `Server answered ${res.status}`);
    return json as T;
  }
  throw new Error('No server set');
}

/** Daily history of an NSE index from the server (Investing.com, up to 10 years). */
export async function fetchIndexHistory(symbol: string, years = 2): Promise<Candle[]> {
  const r = await getFromServer<{ candles?: Candle[] }>(`/indices/history?symbol=${encodeURIComponent(symbol)}&years=${years}`);
  return Array.isArray(r.candles) ? r.candles : [];
}

/** Yahoo's recent closes checked against EquityPandit, for an NSE stock. */
export async function fetchDataCheck(symbol: string): Promise<{ verdict: 'match' | 'offset' | 'mismatch' | 'no-overlap'; sentence: string; overlap: number }> {
  return getFromServer(`/datacheck?symbol=${encodeURIComponent(symbol)}`, 45_000);
}

export const indexHistoryAvailable = () => Boolean(cfg) || needsWebProxy;
