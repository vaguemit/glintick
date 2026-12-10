// Client for the optional StockPulse server (server/index.ts): instant alerts with push,
// live NSE/BSE quotes and AI briefings. Everything degrades to on-device behaviour when
// no server is set or it can't be reached.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import type { Snapshot } from './api';
import type { Alert } from './alertsEngine';

const CFG_KEY = 'sp.server';
const DEVICE_KEY = 'sp.deviceId';

export type ServerConfig = { url: string; key: string };
export type ServerHealth = { ok: boolean; live: { provider: string; error: string | null } | null; ai: boolean; intervalMs: number; error?: string };
export type LiveSnap = Snapshot & { source: 'angel' | 'yahoo' };

let cfg: ServerConfig | null = null;
let deviceId: string | null = null;
const rearmed = new Set<string>();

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
  try {
    const res = await fetch(cfg.url + path, {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.key ? { 'X-StockPulse-Key': cfg.key } : {}), ...(init.headers ?? {}) },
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
    if (!perm.granted && !(await Notifications.requestPermissionsAsync()).granted) return { reason: 'Notifications are turned off for StockPulse' };
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return { token: data };
  } catch (e) {
    return { reason: Constants.appOwnership === 'expo' ? 'Expo Go can’t receive push on Android; install the APK' : (e as Error).message };
  }
}

export const markRearmed = (id: string) => rearmed.add(id);

/** Send this device's full alert list; returns the server's merged copy (with fired state). */
export async function syncAlerts(alerts: Alert[], pushToken?: string): Promise<Alert[]> {
  const id = await getDeviceId();
  const res = await call<{ alerts: Alert[] }>(`/devices/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ alerts, pushToken, rearmed: [...rearmed] }),
  });
  rearmed.clear();
  return res.alerts;
}

export async function fetchServerAlerts(): Promise<Alert[]> {
  const id = await getDeviceId();
  return (await call<{ alerts: Alert[] }>(`/devices/${id}`)).alerts;
}

export async function fetchLiveQuotes(symbols: string[]): Promise<Record<string, LiveSnap>> {
  if (!symbols.length) return {};
  return call<Record<string, LiveSnap>>(`/quotes?symbols=${symbols.map(encodeURIComponent).join(',')}`);
}

export async function fetchAiBriefing(symbol: string): Promise<{ text: string; model: string }> {
  return call<{ text: string; model: string }>('/briefing', { method: 'POST', body: JSON.stringify({ symbol }) }, 60_000);
}
