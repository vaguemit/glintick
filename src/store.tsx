import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Candle, Quote, Snapshot } from './api';
import {
  Alert,
  WatchlistGroup,
  alertNeedsCandles,
  checkAlerts,
  describe,
  ensureNotificationPermission,
  loadAlerts,
  loadPortfolioLots,
  loadWatchlists,
  registerBackgroundChecks,
  saveAlerts,
  savePortfolioLots,
  saveWatchlists,
} from './alerts';
import { bindCacheStorage, fetchCandlesCached, fetchSnapshotsCached, fetchSparklinesCached } from './cache';
import { GLOBAL_INDICES, INDIA_INDICES, MACRO, isIndianListing, label as symLabel } from './market';
import { HoldingLot, PortfolioSummary, computePortfolio } from './portfolio';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  ServerConfig,
  ServerHealth,
  checkHealth,
  fetchLiveQuotes,
  fetchServerAlerts,
  getPushToken,
  loadServerConfig,
  markRearmed,
  saveServerConfig,
  syncAlerts,
} from './server';
import { updateWidget } from './widget';
import { applyLive, liveStream } from './stream';
import type { SyncData } from './cloud/merge';
import { KEYS } from './storageKeys';

const CURRENCY_KEY = KEYS.displayCurrency;

export const TAPE_SYMBOLS = [
  ...INDIA_INDICES,
  ...GLOBAL_INDICES.slice(0, 3),
  ...MACRO.flatMap((g) => g.items).filter((x) => ['USDINR=X', 'GC=F', 'CL=F', 'BTC-USD'].includes(x.symbol)),
].map((x) => x.symbol);

type AppStore = {
  ready: boolean;
  watchlists: WatchlistGroup[];
  activeWatchlistId: string;
  setActiveWatchlistId: (id: string) => void;
  activeSymbols: string[];
  allWatchedSymbols: string[];
  isWatched: (sym: string) => boolean;
  toggleInWatchlist: (sym: string, listId?: string) => Promise<void>;
  createWatchlist: (name: string) => Promise<void>;
  renameWatchlist: (id: string, name: string) => Promise<void>;
  deleteWatchlist: (id: string) => Promise<void>;
  /** First-run setup: replace every list with the user's picks. */
  replaceWatchlists: (groups: WatchlistGroup[]) => Promise<void>;
  reorderWatchlist: (symbols: string[], listId?: string) => Promise<void>;

  lots: HoldingLot[];
  addLot: (lot: Omit<HoldingLot, 'id'>) => Promise<void>;
  updateLot: (lot: HoldingLot) => Promise<void>;
  removeLot: (id: string) => Promise<void>;
  importLots: (lots: HoldingLot[], mode?: 'append' | 'replace') => Promise<void>;
  displayCurrency: 'INR' | 'USD';
  setDisplayCurrency: (c: 'INR' | 'USD') => void;
  portfolio: PortfolioSummary;

  alerts: Alert[];
  addAlert: (alert: Omit<Alert, 'id' | 'active'>) => Promise<void>;
  rearmAlert: (id: string) => Promise<void>;
  deleteAlert: (id: string) => Promise<void>;
  reloadAlerts: () => Promise<void>;

  snapshots: Record<string, Snapshot>;
  sparklines: Record<string, Quote>;
  toast: string;
  clearToast: () => void;

  /** Optional Glintick server: instant push alerts, live NSE/BSE, AI briefings. */
  server: { cfg: ServerConfig | null; health: ServerHealth | null; push: { token?: string; reason?: string } };
  connectServer: (cfg: ServerConfig | null) => Promise<void>;
  refreshAll: (force?: boolean) => Promise<void>;

  /** Everything cloud sync backs up, as one document. */
  syncData: SyncData;
  /** Replace local data with a synced copy (from the cloud or a merge). */
  applySynced: (d: SyncData) => Promise<void>;
};

const StoreCtx = createContext<AppStore | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [watchlists, setWatchlists] = useState<WatchlistGroup[]>([]);
  const [activeWatchlistId, setActiveWatchlistId] = useState('core');
  const [lots, setLots] = useState<HoldingLot[]>([]);
  const [displayCurrency, setDisplayCurrencyState] = useState<'INR' | 'USD'>('INR');
  const setDisplayCurrency = useCallback((c: 'INR' | 'USD') => {
    setDisplayCurrencyState(c);
    AsyncStorage.setItem(CURRENCY_KEY, c).catch(() => undefined);
  }, []);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [sparklines, setSparklines] = useState<Record<string, Quote>>({});
  const [toast, setToast] = useState('');
  const [server, setServer] = useState<AppStore['server']>({ cfg: null, health: null, push: {} });
  const serverRef = useRef(server);
  useEffect(() => {
    serverRef.current = server;
  }, [server]);

  const stateRef = useRef({ watchlists, lots, alerts, activeWatchlistId });
  useEffect(() => {
    stateRef.current = { watchlists, lots, alerts, activeWatchlistId };
  }, [watchlists, lots, alerts, activeWatchlistId]);

  const refreshMarket = useCallback(async (force = false) => {
    const { watchlists: wls, lots: pf, alerts: al, activeWatchlistId: activeId } = stateRef.current;
    const allSyms = [
      ...new Set([
        ...TAPE_SYMBOLS,
        'USDINR=X',
        ...wls.flatMap((w) => w.symbols),
        ...pf.map((l) => l.symbol),
        ...al.filter((a) => a.active).map((a) => a.symbol),
      ]),
    ];
    if (!allSyms.length) return;

    const snaps = await fetchSnapshotsCached(allSyms, { ttlMs: 12_000, force }).catch(() => ({} as Record<string, Snapshot>));
    if (Object.keys(snaps).length) {
      // Polled prices can be delayed; keep any newer streamed price on top.
      setSnapshots((prev) => liveStream.overlay({ ...prev, ...snaps }));
    }

    // Keep the home-screen widget in step with the first watchlist.
    const widgetSyms = (wls[0]?.symbols ?? []).slice(0, 6);
    const widgetRows = widgetSyms.flatMap((s) => (snaps[s] ? [{ symbol: s, label: symLabel(s), price: snaps[s].price, changePct: snaps[s].changePct }] : []));
    if (widgetRows.length) updateWidget(widgetRows).catch(() => undefined);

    const activeList = wls.find((w) => w.id === activeId) ?? wls[0];
    if (activeList?.symbols.length) {
      fetchSparklinesCached(activeList.symbols, force ? 0 : 60_000, 5)
        .then((sp) => {
          if (Object.keys(sp).length) setSparklines((prev) => ({ ...prev, ...sp }));
        })
        .catch(() => undefined);
    }

    const activeTechSymbols = [...new Set(al.filter((a) => a.active && alertNeedsCandles(a)).map((a) => a.symbol))];
    const candleMap: Record<string, Candle[]> = {};
    if (activeTechSymbols.length) {
      await Promise.all(
        activeTechSymbols.map(async (sym) => {
          try {
            const res = await fetchCandlesCached(sym, '1y');
            candleMap[sym] = res.candles;
          } catch {}
        }),
      );
    }

    const srv = serverRef.current;
    if (srv.cfg && srv.health?.ok) {
      // Live NSE/BSE prices from the server's broker feed replace delayed Yahoo prices
      // (only needed when the price socket isn't carrying them).
      if (srv.health.live && !liveStream.connected) {
        const indian = allSyms.filter(isIndianListing);
        fetchLiveQuotes(indian)
          .then((live) => {
            const fresh: Record<string, Snapshot> = {};
            for (const [k, v] of Object.entries(live)) if (v.source === 'angel') fresh[k] = v;
            if (Object.keys(fresh).length) setSnapshots((prev) => ({ ...prev, ...fresh }));
          })
          .catch(() => undefined);
      }
      // The server evaluates alerts (every few seconds, app open or closed); pick up what it fired.
      try {
        const remote = await fetchServerAlerts();
        const before = new Map(stateRef.current.alerts.map((a) => [a.id, a]));
        const newlyFired = remote.filter((r) => r.firedAt && r.firedAt !== before.get(r.id)?.firedAt);
        const merged = stateRef.current.alerts.map((a) => remote.find((r) => r.id === a.id) ?? a);
        if (newlyFired.length) {
          stateRef.current.alerts = merged;
          setAlerts(merged);
          await saveAlerts(merged);
          setToast(newlyFired.map(describe).join('\n'));
          if (!srv.push.token && Platform.OS !== 'web') {
            for (const a of newlyFired) {
              Notifications.scheduleNotificationAsync({
                content: { title: `${a.symbol} trigger hit`, body: describe(a), data: { symbol: a.symbol } },
                trigger: null,
              }).catch(() => undefined);
            }
          }
        }
        return;
      } catch {
        // Server unreachable this round: fall back to on-device checks below.
      }
    }

    const fired = await checkAlerts({ snapshots: snaps, candles: candleMap });
    if (fired.length) {
      setToast(fired.map(describe).join('\n'));
      const reloaded = await loadAlerts();
      setAlerts(reloaded);
    }
  }, []);

  const connectServer = useCallback(async (next: ServerConfig | null) => {
    const cfg = await saveServerConfig(next);
    if (!cfg) {
      setServer({ cfg: null, health: null, push: {} });
      return;
    }
    const health = await checkHealth();
    const push = health.ok ? await getPushToken() : {};
    const state = { cfg, health, push };
    serverRef.current = state;
    setServer(state);
    if (health.ok) {
      const merged = await syncAlerts(stateRef.current.alerts, push.token).catch(() => null);
      if (merged) {
        stateRef.current.alerts = merged;
        setAlerts(merged);
        await saveAlerts(merged);
      }
    }
  }, []);

  useEffect(() => {
    bindCacheStorage(AsyncStorage);
    let mounted = true;
    (async () => {
      const [wls, pf, al, cur] = await Promise.all([loadWatchlists(), loadPortfolioLots(), loadAlerts(), AsyncStorage.getItem(CURRENCY_KEY)]);
      if (!mounted) return;
      if (cur === 'INR' || cur === 'USD') setDisplayCurrencyState(cur);
      setWatchlists(wls);
      setActiveWatchlistId((cur) => (wls.some((w) => w.id === cur) ? cur : wls[0]?.id ?? 'core'));
      setLots(pf);
      setAlerts(al);
      stateRef.current = { watchlists: wls, lots: pf, alerts: al, activeWatchlistId: wls[0]?.id ?? 'core' };
      setReady(true);

      // First-run setup asks for this itself, on its last step, with context.
      if (await AsyncStorage.getItem(KEYS.onboarded)) await ensureNotificationPermission();
      registerBackgroundChecks();
      const savedServer = await loadServerConfig().catch(() => null);
      if (savedServer) await connectServer(savedServer).catch(() => undefined);
      await refreshMarket(false);
    })();

    const timer = setInterval(() => {
      refreshMarket(false);
    }, 15_000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [refreshMarket, connectServer]);

  const activeList = useMemo(
    () => watchlists.find((w) => w.id === activeWatchlistId) ?? watchlists[0],
    [watchlists, activeWatchlistId],
  );
  const activeSymbols = useMemo(() => activeList?.symbols ?? [], [activeList]);
  const allWatchedSymbols = useMemo(() => [...new Set(watchlists.flatMap((w) => w.symbols))], [watchlists]);

  const persistWatchlists = useCallback(
    async (next: WatchlistGroup[]) => {
      stateRef.current.watchlists = next;
      setWatchlists(next);
      await saveWatchlists(next);
      refreshMarket(false);
    },
    [refreshMarket],
  );

  const isWatched = useCallback(
    (sym: string) => activeSymbols.includes(sym),
    [activeSymbols],
  );

  const toggleInWatchlist = useCallback(
    async (sym: string, listId?: string) => {
      const targetId = listId ?? activeList?.id ?? watchlists[0]?.id;
      const next = watchlists.map((w) => {
        if (w.id !== targetId) return w;
        const exists = w.symbols.includes(sym);
        return { ...w, symbols: exists ? w.symbols.filter((x) => x !== sym) : [...w.symbols, sym] };
      });
      await persistWatchlists(next);
    },
    [activeList?.id, persistWatchlists, watchlists],
  );

  const createWatchlist = useCallback(
    async (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const id = `wl_${Date.now().toString(36)}`;
      const next = [...watchlists, { id, name: clean, symbols: [] }];
      setActiveWatchlistId(id);
      await persistWatchlists(next);
    },
    [persistWatchlists, watchlists],
  );

  const renameWatchlist = useCallback(
    async (id: string, name: string) => {
      const clean = name.trim();
      if (!clean) return;
      await persistWatchlists(watchlists.map((w) => (w.id === id ? { ...w, name: clean } : w)));
    },
    [persistWatchlists, watchlists],
  );

  const replaceWatchlists = useCallback(
    async (groups: WatchlistGroup[]) => {
      if (!groups.length) return;
      setActiveWatchlistId(groups[0].id);
      stateRef.current.activeWatchlistId = groups[0].id;
      await persistWatchlists(groups);
    },
    [persistWatchlists],
  );

  const deleteWatchlist = useCallback(
    async (id: string) => {
      if (watchlists.length <= 1) return;
      const next = watchlists.filter((w) => w.id !== id);
      if (activeWatchlistId === id) setActiveWatchlistId(next[0].id);
      await persistWatchlists(next);
    },
    [activeWatchlistId, persistWatchlists, watchlists],
  );

  const reorderWatchlist = useCallback(
    async (symbols: string[], listId?: string) => {
      const targetId = listId ?? activeList?.id ?? watchlists[0]?.id;
      await persistWatchlists(watchlists.map((w) => (w.id === targetId ? { ...w, symbols } : w)));
    },
    [activeList?.id, persistWatchlists, watchlists],
  );

  const persistLots = useCallback(
    async (next: HoldingLot[]) => {
      stateRef.current.lots = next;
      setLots(next);
      await savePortfolioLots(next);
      refreshMarket(false);
    },
    [refreshMarket],
  );

  const addLot = useCallback(
    async (lot: Omit<HoldingLot, 'id'>) => {
      const created: HoldingLot = { ...lot, id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` };
      await persistLots([...lots, created]);
    },
    [lots, persistLots],
  );

  const updateLot = useCallback(
    async (lot: HoldingLot) => {
      await persistLots(lots.map((l) => (l.id === lot.id ? lot : l)));
    },
    [lots, persistLots],
  );

  const removeLot = useCallback(
    async (id: string) => {
      await persistLots(lots.filter((l) => l.id !== id));
    },
    [lots, persistLots],
  );

  const importLots = useCallback(
    async (incoming: HoldingLot[], mode: 'append' | 'replace' = 'append') => {
      const next = mode === 'replace' ? incoming : [...lots, ...incoming];
      await persistLots(next);
    },
    [lots, persistLots],
  );

  const persistAlerts = useCallback(
    async (next: Alert[]) => {
      stateRef.current.alerts = next;
      setAlerts(next);
      await saveAlerts(next);
      const srv = serverRef.current;
      if (srv.cfg && srv.health?.ok) {
        syncAlerts(next, srv.push.token)
          .then(async (merged) => {
            stateRef.current.alerts = merged;
            setAlerts(merged);
            await saveAlerts(merged);
          })
          .catch(() => undefined);
      }
      refreshMarket(false);
    },
    [refreshMarket],
  );


  const addAlert = useCallback(
    async (a: Omit<Alert, 'id' | 'active'>) => {
      const created: Alert = { ...a, id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`, active: true };
      await persistAlerts([...alerts, created]);
    },
    [alerts, persistAlerts],
  );

  const rearmAlert = useCallback(
    async (id: string) => {
      markRearmed(id);
      await persistAlerts(alerts.map((a) => (a.id === id ? { ...a, active: true, firedAt: undefined } : a)));
    },
    [alerts, persistAlerts],
  );

  const deleteAlert = useCallback(
    async (id: string) => {
      await persistAlerts(alerts.filter((a) => a.id !== id));
    },
    [alerts, persistAlerts],
  );

  const reloadAlerts = useCallback(async () => {
    const next = await loadAlerts();
    stateRef.current.alerts = next;
    setAlerts(next);
  }, []);

  const applySynced = useCallback(
    async (d: SyncData) => {
      const wls = d.watchlists.length ? d.watchlists : stateRef.current.watchlists;
      stateRef.current = { ...stateRef.current, watchlists: wls, lots: d.lots };
      setWatchlists(wls);
      setLots(d.lots);
      setActiveWatchlistId((cur) => (wls.some((w) => w.id === cur) ? cur : wls[0]?.id ?? 'core'));
      if (d.settings.displayCurrency) setDisplayCurrency(d.settings.displayCurrency);
      await Promise.all([saveWatchlists(wls), savePortfolioLots(d.lots)]);
      await persistAlerts(d.alerts); // also hands triggers to the alert server when connected
    },
    [persistAlerts, setDisplayCurrency],
  );

  const syncData = useMemo<SyncData>(
    () => ({ watchlists, lots, alerts, settings: { displayCurrency } }),
    [watchlists, lots, alerts, displayCurrency],
  );

  // Live NSE/BSE prices over the server's socket, when the server streams them.
  const streaming = Boolean(server.cfg && server.health?.ok && server.health.stream);
  useEffect(() => {
    liveStream.configure(streaming && server.cfg ? { url: server.cfg.url, key: server.cfg.key } : null);
  }, [streaming, server.cfg]);
  const streamSymbols = useMemo(
    () => [...new Set([...activeSymbols, ...TAPE_SYMBOLS, ...lots.map((l) => l.symbol)])].filter(isIndianListing),
    [activeSymbols, lots],
  );
  useEffect(() => {
    liveStream.setSymbols('store', streaming ? streamSymbols : []);
  }, [streaming, streamSymbols]);
  useEffect(() => liveStream.onTicks((ticks) => setSnapshots((prev) => applyLive(prev, ticks))), []);

  const usdInrRate = snapshots['USDINR=X']?.price ?? null;
  const portfolio = useMemo(
    () => computePortfolio(lots, snapshots, usdInrRate, displayCurrency),
    [lots, snapshots, usdInrRate, displayCurrency],
  );

  const value: AppStore = {
    server,
    connectServer,
    ready,
    watchlists,
    activeWatchlistId,
    setActiveWatchlistId,
    activeSymbols,
    allWatchedSymbols,
    isWatched,
    toggleInWatchlist,
    createWatchlist,
    renameWatchlist,
    deleteWatchlist,
    replaceWatchlists,
    reorderWatchlist,
    lots,
    addLot,
    updateLot,
    removeLot,
    importLots,
    displayCurrency,
    setDisplayCurrency,
    portfolio,
    alerts,
    addAlert,
    rearmAlert,
    deleteAlert,
    reloadAlerts,
    snapshots,
    sparklines,
    toast,
    clearToast: () => setToast(''),
    refreshAll: refreshMarket,
    syncData,
    applySynced,
  };

  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useAppStore(): AppStore {
  const ctx = useContext(StoreCtx);
  if (!ctx) throw new Error('useAppStore must be used inside AppProvider');
  return ctx;
}
