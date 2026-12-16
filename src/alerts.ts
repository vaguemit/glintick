import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import {
  AndroidImportance,
  getPermissionsAsync,
  requestPermissionsAsync,
  scheduleNotificationAsync,
  setNotificationChannelAsync,
  setNotificationHandler,
} from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { Candle, Quote, Snapshot, fetchCandles, fetchSnapshots, fmt } from './api';
import {
  Alert,
  EvalContext,
  WatchlistGroup,
  alertNeedsCandles,
  describe,
  evaluateAlert,
} from './alertsEngine';
import type { HoldingLot } from './portfolio';
import { KEYS } from './storageKeys';

export * from './alertsEngine';

// ---- Storage -------------------------------------------------------------
const WL_LEGACY = KEYS.watchlistLegacy;
const WLS = KEYS.watchlists;
const AL = KEYS.alerts;
const PF = KEYS.portfolio;

export const DEFAULT_WATCHLIST = ['^NSEI', '^BSESN', 'RELIANCE.NS', 'TCS.NS', 'HDFCBANK.NS', 'AAPL', 'MSFT', '^IXIC'];
export const DEFAULT_WATCHLISTS: WatchlistGroup[] = [
  { id: 'core', name: 'Core', symbols: DEFAULT_WATCHLIST },
  { id: 'india', name: 'India Tech & Banks', symbols: ['INFY.NS', 'TCS.NS', 'HCLTECH.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'SBIN.NS'] },
  { id: 'global', name: 'Global & Macro', symbols: ['AAPL', 'NVDA', 'MSFT', '^GSPC', 'USDINR=X', 'GC=F', 'BTC-USD'] },
];

export async function loadWatchlists(): Promise<WatchlistGroup[]> {
  const raw = await AsyncStorage.getItem(WLS);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as WatchlistGroup[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {}
  }
  const legacyRaw = await AsyncStorage.getItem(WL_LEGACY);
  if (legacyRaw) {
    try {
      const legacy = JSON.parse(legacyRaw) as string[];
      if (Array.isArray(legacy) && legacy.length > 0) {
        const migrated: WatchlistGroup[] = [
          { id: 'core', name: 'Core', symbols: legacy },
          ...DEFAULT_WATCHLISTS.slice(1),
        ];
        await AsyncStorage.setItem(WLS, JSON.stringify(migrated));
        return migrated;
      }
    } catch {}
  }
  return DEFAULT_WATCHLISTS;
}

export const saveWatchlists = (groups: WatchlistGroup[]) => AsyncStorage.setItem(WLS, JSON.stringify(groups));

export async function loadWatchlist(): Promise<string[]> {
  const groups = await loadWatchlists();
  return groups[0]?.symbols ?? DEFAULT_WATCHLIST;
}

export async function saveWatchlist(l: string[]) {
  const groups = await loadWatchlists();
  const next = groups.map((g, i) => (i === 0 ? { ...g, symbols: l } : g));
  await saveWatchlists(next);
}

export async function loadAlerts(): Promise<Alert[]> {
  const raw = await AsyncStorage.getItem(AL);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as Alert[];
  } catch {
    return [];
  }
}
export const saveAlerts = (a: Alert[]) => AsyncStorage.setItem(AL, JSON.stringify(a));

export async function loadPortfolioLots(): Promise<HoldingLot[]> {
  const raw = await AsyncStorage.getItem(PF);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as HoldingLot[];
  } catch {
    return [];
  }
}
export const savePortfolioLots = (lots: HoldingLot[]) => AsyncStorage.setItem(PF, JSON.stringify(lots));

// ---- Evaluation + notification -------------------------------------------
if (Platform.OS !== 'web') {
  setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export async function ensureNotificationPermission() {
  if (Platform.OS === 'web') return false;
  try {
    await setNotificationChannelAsync('alerts', {
      name: 'Price alerts',
      importance: AndroidImportance.HIGH,
    });
    const cur = await getPermissionsAsync();
    if (cur.granted) return true;
    return (await requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/** Fetches snapshots (and candles only for technical triggers) and fires matching alerts. */
export async function checkAlerts(known?: {
  quotes?: Record<string, Quote>;
  snapshots?: Record<string, Snapshot>;
  candles?: Record<string, Candle[]>;
}): Promise<Alert[]> {
  const alerts = await loadAlerts();
  const active = alerts.filter((a) => a.active);
  if (!active.length) return [];

  const symbols = [...new Set(active.map((a) => a.symbol))];
  const snapshots: Record<string, Snapshot> = { ...(known?.snapshots ?? {}) };
  const missingSnaps = symbols.filter((s) => !snapshots[s] && !known?.quotes?.[s]);
  if (missingSnaps.length) {
    try {
      Object.assign(snapshots, await fetchSnapshots(missingSnaps));
    } catch {}
  }

  const techSymbols = [...new Set(active.filter(alertNeedsCandles).map((a) => a.symbol))];
  const candlesBySymbol: Record<string, Candle[]> = { ...(known?.candles ?? {}) };
  await Promise.all(
    techSymbols
      .filter((s) => !candlesBySymbol[s])
      .map(async (s) => {
        try {
          const res = await fetchCandles(s, '1y');
          candlesBySymbol[s] = res.candles;
        } catch {}
      }),
  );

  const fired: Alert[] = [];
  const next = alerts.map((a) => {
    const ctx: EvalContext = {
      snapshot: snapshots[a.symbol],
      quote: known?.quotes?.[a.symbol],
      candles: candlesBySymbol[a.symbol],
    };
    const res = evaluateAlert(a, ctx);
    if (res.fired) fired.push(res.nextAlert);
    return res.nextAlert;
  });

  if (fired.length) {
    await saveAlerts(next);
    if (Platform.OS !== 'web') {
      for (const a of fired) {
        const price = snapshots[a.symbol]?.price ?? known?.quotes?.[a.symbol]?.last;
        const chg = snapshots[a.symbol]?.changePct ?? known?.quotes?.[a.symbol]?.changePct;
        try {
          await scheduleNotificationAsync({
            content: {
              title: `${a.symbol} trigger hit`,
              body:
                price != null
                  ? `${describe(a)} — now ${fmt(price)} (${(chg ?? 0) >= 0 ? '+' : ''}${fmt(chg)}%)`
                  : describe(a),
              data: { symbol: a.symbol, url: `/stock/${encodeURIComponent(a.symbol)}` },
            },
            trigger: null,
          });
        } catch {}
      }
    }
  }
  return fired;
}

// ---- Background polling (Android: ~every 15 min minimum, OS-controlled) ---
const TASK = 'glintick-alert-check';
TaskManager.defineTask(TASK, async () => {
  try {
    await checkAlerts();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundChecks() {
  if (Platform.OS === 'web') return;
  try {
    await BackgroundTask.registerTaskAsync(TASK, { minimumInterval: 15 });
  } catch {
    // Not available in Expo Go / web; foreground polling still works.
  }
}
