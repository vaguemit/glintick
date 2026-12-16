import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Platform, ScrollView, Text, TextInput, View, Linking } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Candle,
  Insights,
  OptionChain,
  Range,
  Snapshot,
  Summary,
  compact,
  currencySymbol,
  fetchOptions,
  fmt,
  pct,
  ratioPct,
} from './api';
import {
  Alert,
  AlertCondition,
  FIELDS,
  Field,
  Op,
  alertPriceTargets,
  describe,
  describeCondition,
  fieldMeta,
} from './alerts';
import {
  fetchCandlesCached,
  fetchInsightsCached,
  fetchRelatedCached,
  fetchSnapshotsCached,
  fetchSummaryCached,
} from './cache';
import { Bars, IndicatorPane, Overlays, ScoreBar } from './charts';
import {
  atr,
  backtestPulseScore,
  bollinger,
  last,
  macd,
  perf,
  pulseScore,
  relVolume,
  rsi,
  sma,
  trendCross,
  volatility,
} from './indicators';
import { isIndia, label, ticker, isIndianListing } from './market';
import { NewsList } from './News';
import { inferCurrency } from './portfolio';
import { useAppStore } from './store';
import { haptic } from './haptics';
import { Badge, C, Chip, Empty, IconButton, Loading, Panel, Press, RangeBar, Seg, StatGrid, Status, T, TabStrip, TextButton, num, s, tone } from './ui';
import { useContentWidth } from './layout';
import { ZoomableChart } from './ZoomChart';
import { WhyMoving } from './WhyMoving';
import { ConfluencePanel } from './ConfluencePanel';
import { VolConePanel } from './VolConePanel';
import { ModelPanel } from './ModelPanel';
import { SeasonalityPanel } from './SeasonalityPanel';
import { DrawdownPanel } from './DrawdownPanel';
import { BehaviourPanel } from './BehaviourPanel';
import { DistributionPanel } from './DistributionPanel';
import { fetchLiveQuotes } from './server';
import { fromWire, liveStream } from './stream';
import { useRouter } from 'expo-router';

const RANGES: readonly (readonly [Range, string])[] = [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'], ['1y', '1Y'], ['5y', '5Y'], ['max', 'MAX']];
type Tab = 'overview' | 'tech' | 'fin' | 'analysts' | 'news' | 'profile' | 'options' | 'alerts';
const TABS: readonly (readonly [Tab, string])[] = [
  ['overview', 'OVERVIEW'], ['tech', 'TECHNICALS'], ['fin', 'FINANCIALS'], ['analysts', 'ANALYSTS'],
  ['news', 'NEWS'], ['profile', 'PROFILE'], ['options', 'OPTIONS'], ['alerts', 'ALERTS'],
];

export default function Detail({
  symbol, onBack, onOpen, inList, onToggleList, onChanged, embedded = false,
}: {
  symbol: string; onBack: () => void; onOpen: (s: string) => void; inList: boolean; onToggleList: () => void; onChanged: () => void;
  /** shown in the tablet right pane: no top inset, close instead of back */
  embedded?: boolean;
}) {
  const width = useContentWidth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const W = width - 24;
  const { alerts, addAlert, rearmAlert, deleteAlert, portfolio, addLot, server } = useAppStore();
  const liveFeed = Boolean(server.cfg && server.health?.ok && server.health.live && isIndianListing(symbol));
  // The server pushes this symbol's ticks over its socket; otherwise poll it every 3 s.
  const streamed = liveFeed && Boolean(server.health?.stream);

  const [tab, setTab] = useState<Tab>('overview');
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState('');
  const [range, setRange] = useState<Range>('1d');
  const [chartState, setChartState] = useState<{ range: Range; candles: Candle[]; prevClose: number } | null>(null);
  const [daily, setDaily] = useState<Candle[]>([]);
  const [summary, setSummary] = useState<Summary | null | undefined>(undefined);
  const [insights, setInsights] = useState<Insights | null>(null);
  const [related, setRelated] = useState<string[]>([]);
  const [relSnaps, setRelSnaps] = useState<Record<string, Snapshot>>({});
  const [mode, setMode] = useState<'line' | 'candle'>('line');
  const [ov, setOv] = useState<Overlays>({ sma20: false, sma50: false, sma200: false, ema20: false, bb: false, volume: true });

  const [compareSym, setCompareSym] = useState<string | null>(null);
  const [compareState, setCompareState] = useState<{ key: string; candles: Candle[] } | null>(null);

  // Quick Add Position Modal
  const [lotModal, setLotModal] = useState(false);
  const [qtyStr, setQtyStr] = useState('');
  const [costStr, setCostStr] = useState('');

  // live quote
  useEffect(() => {
    let live = true;
    const load = () =>
      fetchSnapshotsCached([symbol], { ttlMs: 12_000 })
        .then((r) => {
          if (!live) return;
          if (r[symbol]) {
            // A polled quote can be delayed: keep a newer streamed price on top of it.
            const live = liveStream.fresh(symbol);
            setSnap(live ? { ...r[symbol], ...live } : r[symbol]);
            setErr('');
          } else setErr(`No data for ${symbol}`);
        })
        .catch((e) => live && setErr(e.message));
    load();
    const t = setInterval(load, 15_000);
    // With the server's broker feed: streamed ticks as they arrive, or a real-time quote every 3 s.
    let stopStream: (() => void) | undefined;
    if (streamed) {
      liveStream.setSymbols('detail', [symbol]);
      stopStream = liveStream.onTicks((ticks) => {
        const t = ticks[symbol];
        if (live && t?.s === 'angel') setSnap((prev) => (prev ? { ...prev, ...fromWire(t) } : prev));
      });
    }
    const tick = liveFeed && !streamed
      ? setInterval(() => {
          fetchLiveQuotes([symbol])
            .then((r) => {
              const q = r[symbol];
              if (live && q?.source === 'angel') setSnap((prev) => (prev ? { ...prev, ...q } : q));
            })
            .catch(() => undefined);
        }, 3000)
      : undefined;
    return () => {
      live = false;
      clearInterval(t);
      if (tick) clearInterval(tick);
      if (stopStream) {
        stopStream();
        liveStream.setSymbols('detail', []);
      }
    };
  }, [symbol, liveFeed, streamed]);

  // chart for selected range
  useEffect(() => {
    let live = true;
    const load = (force = false) =>
      fetchCandlesCached(symbol, range, force)
        .then((c) => live && setChartState({ range, candles: c.candles, prevClose: c.prevClose }))
        .catch(() => live && setChartState({ range, candles: [], prevClose: NaN }));
    load(false);
    const t = range === '1d' ? setInterval(() => load(true), 30_000) : undefined;
    return () => {
      live = false;
      if (t) clearInterval(t);
    };
  }, [symbol, range]);

  // comparison chart series
  useEffect(() => {
    if (!compareSym) return;
    let live = true;
    const key = `${compareSym}:${range}`;
    fetchCandlesCached(compareSym, range)
      .then((c) => live && setCompareState({ key, candles: c.candles }))
      .catch(() => live && setCompareState({ key, candles: [] }));
    return () => {
      live = false;
    };
  }, [compareSym, range]);

  // one-off: daily history, fundamentals, outlook, related
  useEffect(() => {
    let live = true;
    fetchCandlesCached(symbol, '1y').then((c) => live && setDaily(c.candles)).catch(() => undefined);
    fetchSummaryCached(symbol).then((x) => live && setSummary(x)).catch(() => live && setSummary(null));
    fetchInsightsCached(symbol).then((x) => live && setInsights(x)).catch(() => undefined);
    fetchRelatedCached(symbol).then((r) => {
      if (!live) return;
      setRelated(r);
      if (r.length) fetchSnapshotsCached(r, { ttlMs: 30_000 }).then((x) => live && setRelSnaps(x)).catch(() => undefined);
    });
    return () => {
      live = false;
    };
  }, [symbol]);

  const closes = useMemo(() => daily.map((c) => c.c), [daily]);
  const score = useMemo(() => {
    if (!snap || closes.length < 30) return null;
    return pulseScore({
      price: snap.price, closes, sma50: snap.sma50, sma200: snap.sma200,
      targetMean: summary?.targets?.mean, recMean: summary?.targets?.score, wk52High: snap.wk52High, wk52Low: snap.wk52Low,
    });
  }, [snap, closes, summary]);

  const chartTargets = useMemo(() => alertPriceTargets(alerts, symbol), [alerts, symbol]);
  const heldPosition = useMemo(() => portfolio.positions.find((p) => p.symbol === symbol), [portfolio.positions, symbol]);

  if (!snap) {
    return (
      <View style={[s.screen, { padding: 16, paddingTop: (embedded ? 0 : insets.top) + 12 }]}>
        <View style={{ marginLeft: -10 }}><IconButton name={embedded ? 'close' : 'arrow-left'} label={embedded ? 'Close' : 'Back'} onPress={onBack} /></View>
        {err ? <Text style={{ color: C.down, marginTop: 20 }}>{err}</Text> : <Loading label={`Loading ${ticker(symbol)}…`} />}
      </View>
    );
  }

  const cur = currencySymbol(snap.currency);
  const chart = chartState && chartState.range === range ? chartState : null;
  const intraday = range === '1d' || range === '5d' || range === '1mo';
  const daySeries = range === '1d';
  const history = chart && (range === '6mo' || range === '1y') && chart.candles.length ? daily.filter((c) => c.t < chart.candles[0].t) : undefined;
  const isOpen = snap.marketState === 'REGULAR';
  const st = summary?.stats ?? {};
  const isUS = !isIndia(symbol) && snap.currency === 'USD' && (snap.type === 'EQUITY' || snap.type === 'ETF' || snap.type === '');

  const cmpKey = compareSym ? `${compareSym}:${range}` : '';
  const activeCompare = compareSym && compareState?.key === cmpKey && compareState.candles.length >= 2
    ? { symbol: compareSym, candles: compareState.candles, color: C.blue }
    : null;

  const compareChoices: [string, string][] = isIndia(symbol)
    ? [['^NSEI', 'vs NIFTY 50'], ['USDINR=X', 'vs USD/INR'], ['GC=F', 'vs Gold']]
    : [['^GSPC', 'vs S&P 500'], ['^IXIC', 'vs Nasdaq'], ['BTC-USD', 'vs BTC']];

  const saveQuickLot = async () => {
    const qty = Number(qtyStr);
    const avgCost = Number(costStr || snap.price);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(avgCost) || avgCost < 0) return;
    await addLot({
      symbol,
      qty,
      avgCost,
      currency: inferCurrency(symbol, snap),
      buyDate: new Date().toISOString().slice(0, 10),
    });
    setQtyStr('');
    setCostStr('');
    setLotModal(false);
  };

  return (
    <View style={[s.screen, { paddingTop: embedded ? 0 : insets.top }]}>
      {/* header */}
      <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
        <View style={s.between}>
          <View style={{ marginLeft: -10 }}><IconButton name={embedded ? 'close' : 'arrow-left'} label={embedded ? 'Close' : 'Back'} onPress={onBack} /></View>
          <View style={[s.row, { gap: 8 }]}>
            {Platform.OS === 'web' ? (
              <Chip
                icon="console"
                label="Terminal"
                a11y="Open this stock in terminal mode"
                onPress={() => router.push({ pathname: '/terminal', params: { symbol } })}
              />
            ) : null}
            <Chip
              icon={heldPosition ? 'briefcase' : 'briefcase-plus-outline'}
              label={heldPosition ? `${heldPosition.qty} held` : 'Position'}
              a11y={heldPosition ? `${heldPosition.qty} shares held. Add another lot` : 'Add a position'}
              on={!!heldPosition}
              onPress={() => {
                setQtyStr('');
                setCostStr(snap.price.toFixed(2));
                setLotModal(true);
              }}
            />
            <Chip
              icon={inList ? 'star' : 'star-outline'}
              label={inList ? 'Watching' : 'Watch'}
              a11y={inList ? 'Remove from watchlist' : 'Add to watchlist'}
              on={inList}
              onPress={() => {
                haptic.tap();
                onToggleList();
              }}
            />
          </View>
        </View>
        <View style={[s.row, { marginTop: 4 }]}>
          <Text style={{ color: C.amber, fontWeight: '800', fontSize: 13, letterSpacing: 0.8 }}>{label(symbol)}</Text>
          <Text style={s.faint}>  {snap.exchange}{snap.type ? ` · ${snap.type}` : ''} · </Text>
          <Status live={isOpen} label={isOpen ? 'OPEN' : 'CLOSED'} />
          {snap.source === 'angel' ? <Text style={{ color: C.up, fontSize: T.label, fontWeight: '800', marginLeft: 8 }}>· REAL-TIME</Text> : null}
        </View>
        <Text style={s.h1} numberOfLines={1}>{snap.name}</Text>
        <View style={[s.row, { alignItems: 'flex-end', marginTop: 2, marginBottom: 6 }]}>
          <Text style={[num, { color: C.text, fontSize: 32, fontWeight: '700' }]}>{cur}{fmt(snap.price)}</Text>
          <Text style={[num, { color: tone(snap.change), fontSize: 14, marginLeft: 10, marginBottom: 6 }]}>
            {snap.change >= 0 ? '▲' : '▼'} {fmt(Math.abs(snap.change))} ({Math.abs(snap.changePct).toFixed(2)}%)
          </Text>
        </View>
        <Text style={[s.faint, { marginBottom: 4 }]}>As of {new Date(snap.time).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</Text>
      </View>
      <TabStrip tabs={TABS} value={tab} onChange={setTab} />

      <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        {tab === 'overview' && (
          <>
            <Panel pad>
              <View style={{ paddingTop: 12 }}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 8 }}>
                  {RANGES.map(([k, l]) => <Chip key={k} label={l} on={range === k} onPress={() => setRange(k)} />)}
                </ScrollView>
                {chart ? (
                  <ZoomableChart
                    onFullscreen={() => router.push({ pathname: '/chart/[symbol]', params: { symbol, range } })}
                    candles={chart.candles}
                    width={W - 24}
                    height={250}
                    mode={mode}
                    overlays={ov}
                    base={daySeries ? chart.prevClose : undefined}
                    intraday={intraday}
                    history={history}
                    targets={chartTargets}
                    compare={activeCompare}
                  />
                ) : (
                  <View style={{ height: 270 }}><Loading /></View>
                )}
                <View style={[s.row, { flexWrap: 'wrap', gap: 6, marginTop: 8 }]}>
                  <Chip label={mode === 'line' ? 'Line' : 'Candles'} on onPress={() => setMode(mode === 'line' ? 'candle' : 'line')} />
                  {([['sma20', 'SMA 20'], ['ema20', 'EMA 20'], ['sma50', 'SMA 50'], ['sma200', 'SMA 200'], ['bb', 'Bollinger'], ['volume', 'Volume']] as const).map(([k, l]) => (
                    <Chip key={k} label={l} on={Boolean(ov[k])} onPress={() => setOv({ ...ov, [k]: !ov[k] })} />
                  ))}
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }} contentContainerStyle={{ gap: 6 }}>
                  {compareChoices.filter(([cs]) => cs !== symbol).map(([cs, cl]) => (
                    <Chip key={cs} label={cl} on={compareSym === cs} onPress={() => setCompareSym(compareSym === cs ? null : cs)} />
                  ))}
                </ScrollView>
              </View>
            </Panel>

            <WhyMoving symbol={symbol} snap={snap} avgVolume={snap.avgVolume ?? summary?.stats.avgVolume} nextEarnings={summary?.nextEarnings} />

            <ConfluencePanel symbol={symbol} />

            <Panel title="Key statistics">
              <RangeBar title="Day range" low={snap.low} high={snap.high} value={snap.price} marks={snap.open ? [{ v: snap.open, color: C.blue }] : undefined} />
              <RangeBar title="52-week range" low={snap.wk52Low} high={snap.wk52High} value={snap.price} />
              <StatGrid
                cols={3}
                items={[
                  ['Open', fmt(snap.open)],
                  ['Prev close', fmt(snap.prevClose)],
                  ['Volume', compact(snap.volume)],
                  ['Avg vol (3M)', compact(snap.avgVolume ?? st.avgVolume)],
                  ['Rel. volume', snap.volume && snap.avgVolume ? `${(snap.volume / snap.avgVolume).toFixed(2)}x` : '—', snap.volume && snap.avgVolume && snap.volume > 1.5 * snap.avgVolume ? C.amber : undefined],
                  ['Mkt cap', compact(snap.marketCap ?? st.marketCap, snap.currency)],
                  ['P/E (TTM)', fmt(snap.pe ?? st.pe)],
                  ['Fwd P/E', fmt(snap.forwardPe ?? st.forwardPe)],
                  ['EPS (TTM)', fmt(snap.eps ?? st.eps)],
                  ['Div yield', snap.divYield != null ? `${fmt(snap.divYield)}%` : st.divYield != null ? ratioPct(st.divYield) : '—'],
                  ['Beta', fmt(st.beta)],
                  ['P/B', fmt(snap.priceToBook ?? st.priceToBook)],
                  ['Bid', fmt(snap.bid)],
                  ['Ask', fmt(snap.ask)],
                  ['52W change', st.change52w != null ? ratioPct(st.change52w) : '—', tone(st.change52w)],
                ]}
              />
            </Panel>

            <Panel title="Glintick signal" right={<Text style={s.faint}>rules-based · not advice</Text>}>
              {score ? (
                <>
                  <ScoreBar score={score.score} />
                  <View style={{ marginTop: 14 }}>
                    {score.signals.map((g) => (
                      <View key={g.name} style={[s.between, { paddingVertical: 6, borderTopWidth: 0.5, borderColor: C.line }]}>
                        <Text style={[s.dim, { flex: 1 }]}>{g.name}</Text>
                        <Text style={[num, { color: C.text, fontSize: 12, marginRight: 10 }]}>{g.value}</Text>
                        <Text style={{ width: 62, textAlign: 'right', fontSize: 11, fontWeight: '800', color: g.verdict === 'Bullish' ? C.up : g.verdict === 'Bearish' ? C.down : C.dim }}>{g.verdict.toUpperCase()}</Text>
                      </View>
                    ))}
                  </View>
                </>
              ) : (
                <Loading />
              )}
            </Panel>

            {related.length > 0 && (
              <Panel title="People also watch">
                {related.map((r) => {
                  const q = relSnaps[r];
                  return (
                    <Press key={r} onPress={() => onOpen(r)} accessibilityLabel={`Open ${ticker(r)}`} scaleTo={0.985} style={[s.between, { minHeight: 52, paddingVertical: 8, borderTopWidth: 0.5, borderColor: C.line }]}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: C.text, fontWeight: '700', fontSize: 13 }}>{ticker(r)}</Text>
                        <Text style={s.faint} numberOfLines={1}>{q?.name ?? ''}</Text>
                      </View>
                      <Text style={[num, { color: C.text, fontSize: 13, marginRight: 10 }]}>{q ? fmt(q.price) : ''}</Text>
                      {q && <Badge value={q.changePct} />}
                    </Press>
                  );
                })}
              </Panel>
            )}
          </>
        )}

        {tab === 'tech' && <Technicals daily={daily} snap={snap} insights={insights} width={W - 24} />}
        {tab === 'fin' && <Financials summary={summary} width={W - 24} />}
        {tab === 'analysts' && <Analysts summary={summary} price={snap.price} width={W - 24} />}
        {tab === 'news' && (
          <Panel title={`${ticker(symbol)} news`}>
            <NewsList query={`${snap.name.replace(/\b(Ltd|Limited|Inc|Corp|Corporation)\.?$/i, '').trim()} ${snap.type === 'INDEX' ? '' : 'stock'}`} region={isIndia(symbol) ? 'IN' : 'US'} limit={20} />
          </Panel>
        )}
        {tab === 'profile' && <Profile summary={summary} />}
        {tab === 'options' && (isUS ? <Options symbol={symbol} /> : <Panel title="Options"><Empty>Options chains are available here for US-listed stocks and ETFs. NSE F&amp;O needs a licensed feed (see README).</Empty></Panel>)}
        {tab === 'alerts' && (
          <AlertsTab
            symbol={symbol}
            last={snap.price}
            alerts={alerts.filter((a) => a.symbol === symbol)}
            onAdd={async (a) => {
              await addAlert(a);
              haptic.success();
              onChanged();
            }}
            onRearm={async (id) => {
              await rearmAlert(id);
              onChanged();
            }}
            onDelete={async (id) => {
              haptic.heavy();
              await deleteAlert(id);
              onChanged();
            }}
          />
        )}
      </ScrollView>

      <Modal visible={lotModal} transparent animationType="fade" onRequestClose={() => setLotModal(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 20 }}>
          <View style={[s.card, { padding: 16 }]}>
            <Text style={[s.h2, { marginBottom: 4 }]}>Log {ticker(symbol)} Position</Text>
            <Text style={[s.faint, { marginBottom: 12 }]}>Adds a holding lot to Portfolio ({inferCurrency(symbol, snap)}).</Text>
            <View style={[s.row, { gap: 8 }]}>
              <TextInput
                style={[s.input, num, { flex: 1 }]}
                value={qtyStr}
                onChangeText={setQtyStr}
                keyboardType="numeric"
                placeholder="Qty"
                placeholderTextColor={C.faint}
                autoFocus
              />
              <TextInput
                style={[s.input, num, { flex: 1 }]}
                value={costStr}
                onChangeText={setCostStr}
                keyboardType="numeric"
                placeholder="Buy price"
                placeholderTextColor={C.faint}
              />
            </View>
            <View style={[s.row, { gap: 10, marginTop: 14 }]}>
              <Press onPress={() => setLotModal(false)} containerStyle={{ flex: 1 }} style={[s.card, { minHeight: 48, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={[s.dim, { fontWeight: '700' }]}>Cancel</Text>
              </Press>
              <Press
                onPress={() => {
                  haptic.success();
                  saveQuickLot();
                }}
                containerStyle={{ flex: 1.4 }}
                style={s.btn}
              >
                <Text style={s.btnText}>ADD TO PORTFOLIO</Text>
              </Press>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// ------------------------------------------------------------------ technicals
function Technicals({ daily, snap, insights, width }: { daily: Candle[]; snap: Snapshot; insights: Insights | null; width: number }) {
  const price = snap.price;
  const closes = useMemo(() => daily.map((c) => c.c), [daily]);
  const bt = useMemo(() => (daily.length >= 80 ? backtestPulseScore(daily, 20) : null), [daily]);
  if (closes.length < 30) return <Loading label="Crunching a year of prices…" />;
  const s20 = last(sma(closes, 20));
  const s50 = last(sma(closes, 50));
  const s200 = last(sma(closes, 200));
  const r = last(rsi(closes));
  const m = macd(closes);
  const bb = bollinger(closes);
  const bu = last(bb.upper);
  const bl = last(bb.lower);
  const atr14 = last(atr(daily, 14));
  const rv = relVolume(snap.volume, snap.avgVolume);
  const cross = trendCross(closes, 50, 200);
  const vs = (a?: number) => (a ? ((price - a) / a) * 100 : undefined);
  const ma = (name: string, v?: number): [string, string, string?] => [name, v ? `${fmt(v)} (${pct(vs(v), 1)})` : '—', v ? tone(price - v) : undefined];

  return (
    <>
      {insights?.outlooks.length ? (
        <Panel title="Outlook" right={<Text style={s.faint}>Trading Central</Text>}>
          {insights.outlooks.map((o) => (
            <View key={o.term} style={[s.between, { paddingVertical: 7, borderTopWidth: 0.5, borderColor: C.line }]}>
              <Text style={[s.dim, { width: 80 }]}>{o.term}</Text>
              <Text style={{ flex: 1, color: C.text, fontSize: 12 }} numberOfLines={2}>{o.text}</Text>
              <Text style={{ width: 70, textAlign: 'right', fontWeight: '800', fontSize: 12, color: /bull/i.test(o.direction) ? C.up : /bear/i.test(o.direction) ? C.down : C.dim }}>{o.direction.toUpperCase()}</Text>
            </View>
          ))}
          {(insights.support || insights.resistance) && (
            <StatGrid cols={3} items={[['Support', fmt(insights.support)], ['Resistance', fmt(insights.resistance)], ['Stop', fmt(insights.stop)]]} />
          )}
        </Panel>
      ) : null}

      <Panel title="Momentum">
        <IndicatorPane closes={closes} kind="rsi" width={width} />
        <View style={{ height: 10 }} />
        <IndicatorPane closes={closes} kind="macd" width={width} />
      </Panel>

      <VolConePanel symbol={snap.symbol} width={width} />

      <ModelPanel symbol={snap.symbol} width={width} />

      <SeasonalityPanel symbol={snap.symbol} width={width} />

      <DrawdownPanel symbol={snap.symbol} width={width} />

      <BehaviourPanel symbol={snap.symbol} />

      <DistributionPanel symbol={snap.symbol} width={width} />

      <Panel title="Moving averages" right={cross.recentCross !== 'none' ? <Text style={{ color: cross.recentCross === 'golden' ? C.up : C.down, fontSize: 11, fontWeight: '800' }}>{cross.recentCross.toUpperCase()} CROSS</Text> : undefined}>
        <StatGrid cols={1} items={[ma('SMA 20', s20), ma('SMA 50', s50), ma('SMA 200', s200)]} />
        <StatGrid
          cols={2}
          items={[
            ['RSI 14', fmt(r, 1), r != null && r > 70 ? C.down : r != null && r < 30 ? C.up : undefined],
            ['MACD hist', fmt(last(m.hist)), tone(last(m.hist))],
            ['Bollinger upper', fmt(bu)],
            ['Bollinger lower', fmt(bl)],
            ['ATR (14)', atr14 != null ? `${fmt(atr14)} (${((atr14 / price) * 100).toFixed(1)}%)` : '—'],
            ['Rel. volume', rv != null ? `${rv.toFixed(2)}x` : '—', rv != null && rv >= 1.5 ? C.amber : undefined],
          ]}
        />
      </Panel>

      <Panel title="Performance & risk">
        <StatGrid
          cols={3}
          items={[
            ['1 week', pct(perf(daily, 5)), tone(perf(daily, 5))],
            ['1 month', pct(perf(daily, 21)), tone(perf(daily, 21))],
            ['3 months', pct(perf(daily, 63)), tone(perf(daily, 63))],
            ['6 months', pct(perf(daily, 126)), tone(perf(daily, 126))],
            ['1 year', pct(perf(daily, daily.length - 1)), tone(perf(daily, daily.length - 1))],
            ['Volatility (ann.)', volatility(closes) != null ? `${volatility(closes)!.toFixed(1)}%` : '—'],
          ]}
        />
      </Panel>

      {bt && (
        <Panel title={`Signal check (${bt.holdBars}d forward)`} right={<Text style={s.faint}>1Y history · not advice</Text>}>
          <StatGrid
            cols={2}
            items={[
              [
                `Bullish ≥65 (${bt.bullish.count}x)`,
                bt.bullish.count ? `${pct(bt.bullish.avgReturnPct ?? undefined, 1)} avg · ${bt.bullish.winRate?.toFixed(0)}% win` : 'No signals',
                tone(bt.bullish.avgReturnPct ?? undefined),
              ],
              [
                `Bearish ≤35 (${bt.bearish.count}x)`,
                bt.bearish.count ? `${pct(bt.bearish.avgReturnPct ?? undefined, 1)} avg · ${bt.bearish.winRate?.toFixed(0)}% drop` : 'No signals',
                bt.bearish.avgReturnPct != null ? tone(-bt.bearish.avgReturnPct) : undefined,
              ],
            ]}
          />
        </Panel>
      )}
    </>
  );
}

// ------------------------------------------------------------------ financials
function Financials({ summary, width }: { summary: Summary | null | undefined; width: number }) {
  if (summary === undefined) return <Loading />;
  if (!summary) return <Empty>Fundamentals aren&apos;t available for this symbol.</Empty>;
  const st = summary.stats;
  const cur = summary.currency;
  return (
    <>
      {summary.annual.length > 0 && (
        <Panel title="Annual results">
          <Bars
            width={width}
            currency={cur}
            groups={summary.annual.map((a) => a.year)}
            series={[
              { name: 'Revenue', color: C.blue, values: summary.annual.map((a) => a.revenue) },
              { name: 'Net income', color: C.amber, values: summary.annual.map((a) => a.netIncome) },
            ]}
          />
        </Panel>
      )}
      <Panel title="Valuation">
        <StatGrid cols={3} items={[
          ['Market cap', compact(st.marketCap, cur)], ['Enterprise value', compact(st.enterpriseValue, cur)], ['P/E', fmt(st.pe)],
          ['Forward P/E', fmt(st.forwardPe)], ['PEG', fmt(st.peg)], ['P/B', fmt(st.priceToBook)],
          ['P/S', fmt(st.priceToSales)], ['EV/Revenue', fmt(st.evToRevenue)], ['EV/EBITDA', fmt(st.evToEbitda)],
        ]} />
      </Panel>
      <Panel title="Profitability">
        <StatGrid cols={3} items={[
          ['Gross margin', ratioPct(st.grossMargin)], ['Operating margin', ratioPct(st.operatingMargin)], ['EBITDA margin', ratioPct(st.ebitdaMargin)],
          ['Net margin', ratioPct(st.profitMargin)], ['ROE', ratioPct(st.roe)], ['ROA', ratioPct(st.roa)],
          ['Revenue growth', ratioPct(st.revenueGrowth), tone(st.revenueGrowth)], ['Earnings growth', ratioPct(st.earningsGrowth), tone(st.earningsGrowth)], ['EPS (TTM)', fmt(st.eps)],
        ]} />
      </Panel>
      <Panel title="Balance sheet & cash flow">
        <StatGrid cols={3} items={[
          ['Revenue (TTM)', compact(st.revenue, cur)], ['EBITDA', compact(st.ebitda, cur)], ['Net income', compact(st.netIncome, cur)],
          ['Total cash', compact(st.cash, cur)], ['Total debt', compact(st.debt, cur)], ['Debt/Equity', fmt(st.debtToEquity)],
          ['Current ratio', fmt(st.currentRatio)], ['Free cash flow', compact(st.fcf, cur)], ['Operating CF', compact(st.ocf, cur)],
        ]} />
      </Panel>
      <Panel title="Dividends & shares">
        <StatGrid cols={3} items={[
          ['Dividend rate', fmt(st.divRate)], ['Yield', ratioPct(st.divYield)], ['Payout ratio', ratioPct(st.payout)],
          ['Shares out', compact(st.shares)], ['Float', compact(st.float)], ['Book value/sh', fmt(st.bookValue)],
          ['Ex-dividend', summary.exDividend ? new Date(summary.exDividend * 1000).toLocaleDateString('en-IN') : '—'],
          ['Next earnings', summary.nextEarnings ? new Date(summary.nextEarnings * 1000).toLocaleDateString('en-IN') : '—'],
        ]} />
      </Panel>
    </>
  );
}

// ------------------------------------------------------------------ analysts
function Analysts({ summary, price, width }: { summary: Summary | null | undefined; price: number; width: number }) {
  if (summary === undefined) return <Loading />;
  if (!summary) return <Empty>No analyst coverage data.</Empty>;
  const t = summary.targets ?? {};
  const now = summary.trend[0];
  const total = now ? now.strongBuy + now.buy + now.hold + now.sell + now.strongSell : 0;
  const upside = t.mean ? ((t.mean - price) / price) * 100 : undefined;
  const segs: [keyof NonNullable<typeof now>, string, string][] = [['strongBuy', 'Strong buy', '#00a862'], ['buy', 'Buy', '#5cd18f'], ['hold', 'Hold', '#8b95a1'], ['sell', 'Sell', '#ff8a80'], ['strongSell', 'Strong sell', '#ff4d4f']];
  return (
    <>
      <Panel title="Consensus">
        <View style={s.between}>
          <View>
            <Text style={{ color: C.text, fontSize: 22, fontWeight: '800' }}>{(t.key ?? '—').replace('_', ' ').toUpperCase()}</Text>
            <Text style={s.dim}>{t.analysts ?? 0} analysts · score {fmt(t.score)} / 5 (1 = strong buy)</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={s.faint}>Upside to mean</Text>
            <Text style={[num, { color: tone(upside), fontSize: 18, fontWeight: '800' }]}>{pct(upside, 1)}</Text>
          </View>
        </View>
        {t.low != null && t.high != null && (
          <View style={{ marginTop: 14 }}>
            <RangeBar title={`Price target range (mean ${fmt(t.mean)})`} low={Math.min(t.low, price)} high={Math.max(t.high, price)} value={price} marks={t.mean ? [{ v: t.mean, color: C.blue }] : undefined} />
          </View>
        )}
      </Panel>

      {summary.trend.length > 0 && (
        <Panel title="Rating history">
          {summary.trend.map((m) => {
            const n = m.strongBuy + m.buy + m.hold + m.sell + m.strongSell || 1;
            return (
              <View key={m.period} style={[s.row, { marginVertical: 4 }]}>
                <Text style={[s.dim, { width: 64 }]}>{m.period === '0m' ? 'This month' : `${m.period.replace('-', '').replace('m', '')}m ago`}</Text>
                <View style={{ flex: 1, flexDirection: 'row', height: 14, borderRadius: 3, overflow: 'hidden' }}>
                  {segs.map(([k, , col]) => <View key={k} style={{ flex: (m[k] as number) / n, backgroundColor: col }} />)}
                </View>
                <Text style={[num, s.dim, { width: 28, textAlign: 'right' }]}>{n}</Text>
              </View>
            );
          })}
          <View style={[s.row, { flexWrap: 'wrap', gap: 10, marginTop: 8 }]}>
            {segs.map(([k, l, col]) => (
              <View key={k} style={[s.row, { gap: 5 }]}>
                <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: col }} />
                <Text style={s.faint}>{l} <Text style={num}>{now ? (now[k] as number) : ''}</Text></Text>
              </View>
            ))}
          </View>
          {total === 0 && <Text style={s.dim}>No ratings this month.</Text>}
        </Panel>
      )}

      {summary.earnings.length > 0 && (
        <Panel title="Earnings surprises (EPS)">
          <Bars
            width={width}
            groups={summary.earnings.map((e) => e.quarter)}
            series={[
              { name: 'Estimate', color: C.faint, values: summary.earnings.map((e) => e.estimate) },
              { name: 'Actual', color: C.amber, values: summary.earnings.map((e) => e.actual) },
            ]}
          />
          {summary.earnings.map((e) => {
            const sp = e.actual != null && e.estimate ? ((e.actual - e.estimate) / Math.abs(e.estimate)) * 100 : undefined;
            return (
              <View key={e.quarter} style={[s.between, { paddingVertical: 5, borderTopWidth: 0.5, borderColor: C.line }]}>
                <Text style={s.dim}>{e.quarter}</Text>
                <Text style={[num, s.text, { fontSize: 12 }]}>{fmt(e.actual)} vs {fmt(e.estimate)}</Text>
                <Text style={[num, { color: tone(sp), fontSize: 12, fontWeight: '700', width: 70, textAlign: 'right' }]}>{sp != null ? `${sp > 0 ? 'Beat' : 'Miss'} ${Math.abs(sp).toFixed(1)}%` : '—'}</Text>
              </View>
            );
          })}
        </Panel>
      )}

      {summary.estimates.length > 0 && (
        <Panel title="Forward estimates">
          {summary.estimates.map((e) => (
            <View key={e.period} style={[s.between, { paddingVertical: 6, borderTopWidth: 0.5, borderColor: C.line }]}>
              <Text style={[s.dim, { width: 90 }]}>{({ '0q': 'This quarter', '+1q': 'Next quarter', '0y': 'This year', '+1y': 'Next year' } as Record<string, string>)[e.period] ?? e.period}</Text>
              <Text style={[num, s.text, { fontSize: 12 }]}>EPS {fmt(e.eps)}</Text>
              <Text style={[num, s.text, { fontSize: 12 }]}>Rev {compact(e.revenue, summary.currency)}</Text>
              <Text style={[num, { color: tone(e.growth), fontSize: 12, width: 64, textAlign: 'right' }]}>{ratioPct(e.growth, 1)}</Text>
            </View>
          ))}
        </Panel>
      )}
    </>
  );
}

// ------------------------------------------------------------------ profile
function Profile({ summary }: { summary: Summary | null | undefined }) {
  const [more, setMore] = useState(false);
  if (summary === undefined) return <Loading />;
  const p = summary?.profile;
  if (!p) return <Empty>No company profile for this symbol.</Empty>;
  return (
    <>
      <Panel title="About">
        <StatGrid cols={2} items={[
          ['Sector', p.sector ?? '—'], ['Industry', p.industry ?? '—'],
          ['Employees', p.employees ? p.employees.toLocaleString('en-IN') : '—'], ['HQ', [p.city, p.country].filter(Boolean).join(', ') || '—'],
        ]} />
        {p.summary ? (
          <Text onPress={() => setMore(!more)} accessibilityRole="button" accessibilityHint={more ? 'Collapse' : 'Show full description'} style={{ color: C.text, fontSize: 13, lineHeight: 20, marginTop: 8 }} numberOfLines={more ? undefined : 6}>
            {p.summary}
          </Text>
        ) : null}
        {p.website ? <View style={{ alignSelf: 'flex-start', marginLeft: -10, marginTop: 4 }}><TextButton label={p.website.replace(/^https?:\/\//, '')} icon="open-in-new" color={C.blue} a11y={`Open website ${p.website}`} onPress={() => Linking.openURL(p.website!)} /></View> : null}
      </Panel>
      {summary?.holders && (
        <Panel title="Ownership">
          <StatGrid cols={3} items={[
            ['Insiders', ratioPct(summary.holders.insiders)], ['Institutions', ratioPct(summary.holders.institutions)], ['# Institutions', summary.holders.count ? String(summary.holders.count) : '—'],
          ]} />
        </Panel>
      )}
      {p.officers.length > 0 && (
        <Panel title="Key people">
          {p.officers.map((o) => (
            <View key={o.name} style={{ paddingVertical: 7, borderTopWidth: 0.5, borderColor: C.line }}>
              <Text style={s.text}>{o.name}</Text>
              <Text style={s.faint}>{o.title}</Text>
            </View>
          ))}
        </Panel>
      )}
    </>
  );
}

// ------------------------------------------------------------------ options
function Options({ symbol }: { symbol: string }) {
  const [chain, setChain] = useState<OptionChain | null | undefined>(undefined);
  const [expiry, setExpiry] = useState<number | undefined>();
  const [side, setSide] = useState<'calls' | 'puts'>('calls');
  useEffect(() => {
    let live = true;
    fetchOptions(symbol, expiry).then((c) => live && setChain(c)).catch(() => live && setChain(null));
    return () => {
      live = false;
    };
  }, [symbol, expiry]);
  if (chain === undefined) return <Loading />;
  if (!chain) return <Empty>No options listed for this symbol.</Empty>;
  const rows = chain[side];
  const atm = rows.reduce((b, r, i) => (Math.abs(r.strike - chain.spot) < Math.abs(rows[b].strike - chain.spot) ? i : b), 0);
  const shown = rows.slice(Math.max(0, atm - 10), atm + 11);
  const cols = ['Strike', 'Last', 'Bid', 'Ask', 'IV', 'OI'];
  return (
    <Panel title="Options chain" right={<Text style={[num, s.faint]}>spot {fmt(chain.spot)}</Text>}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 8 }}>
        {chain.expiries.slice(0, 16).map((e) => (
          <Chip key={e} label={new Date(e * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} on={e === chain.expiry} onPress={() => setExpiry(e)} />
        ))}
      </ScrollView>
      <Seg options={[['calls', 'Calls'], ['puts', 'Puts']] as const} value={side} onChange={setSide} style={{ marginBottom: 8 }} />
      <View style={[s.row, { paddingVertical: 6 }]}>
        {cols.map((c) => <Text key={c} style={[s.faint, { flex: 1, textAlign: 'right' }]}>{c}</Text>)}
      </View>
      {shown.map((r) => (
        <View key={r.strike} style={[s.row, { paddingVertical: 6, borderTopWidth: 0.5, borderColor: C.line, backgroundColor: r.itm ? 'rgba(255,176,0,0.06)' : undefined }]}>
          {[fmt(r.strike), fmt(r.last), fmt(r.bid), fmt(r.ask), `${(r.iv * 100).toFixed(0)}%`, compact(r.oi)].map((v, i) => (
            <Text key={i} style={[num, { flex: 1, textAlign: 'right', fontSize: 12, color: i === 0 ? C.amber : C.text, fontWeight: i === 0 ? '700' : '400' }]}>{v}</Text>
          ))}
        </View>
      ))}
      <Text style={[s.faint, { marginTop: 8 }]}>Shaded rows are in the money. Showing 21 strikes around spot.</Text>
    </Panel>
  );
}

// ------------------------------------------------------------------ alerts
function AlertsTab({
  symbol,
  last: lastPrice,
  alerts,
  onAdd,
  onRearm,
  onDelete,
}: {
  symbol: string;
  last: number;
  alerts: Alert[];
  onAdd: (a: Omit<Alert, 'id' | 'active'>) => Promise<void>;
  onRearm: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [field, setField] = useState<Field>('last');
  const [op, setOp] = useState<Op>('above');
  const [val, setVal] = useState('');
  const [extra, setExtra] = useState<AlertCondition[]>([]);
  const [logic, setLogic] = useState<'AND' | 'OR'>('AND');
  const [repeat, setRepeat] = useState(false);

  const placeholderFor = (f: Field) => {
    if (f === 'changePct' || f === 'sma50Pct' || f === 'sma200Pct') return '2 (%)';
    if (f === 'relVolume') return '1.5 (x)';
    if (f === 'rsi14') return '30';
    if (f === 'pulseScore') return '70';
    if (f === 'volume') return '1000000';
    return fmt(lastPrice);
  };

  const addCondition = () => {
    const v = parseFloat(val);
    if (!Number.isFinite(v)) return;
    setExtra((prev) => [...prev, { field, op, value: v }]);
    setVal('');
  };

  const submit = async () => {
    const v = parseFloat(val);
    let primary: AlertCondition | null = Number.isFinite(v) ? { field, op, value: v } : null;
    let rest = [...extra];
    if (!primary && rest.length > 0) {
      primary = rest[0];
      rest = rest.slice(1);
    }
    if (!primary) return;
    await onAdd({
      symbol,
      field: primary.field,
      op: primary.op,
      value: primary.value,
      extra: rest.length ? rest : undefined,
      logic: rest.length ? logic : undefined,
      repeatMinutes: repeat ? 60 : undefined,
    });
    setVal('');
    setExtra([]);
  };

  return (
    <>
      <Panel title="New trigger">
        <Text style={s.dim}>Notify me when ({fieldMeta(field).kind === 'technical' ? 'technical indicator' : 'price / volume'})</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 8 }}>
          {FIELDS.map((f) => <Chip key={f.key} label={f.label} on={field === f.key} onPress={() => setField(f.key)} />)}
        </ScrollView>
        <View style={[s.row, { gap: 6 }]}>
          <Chip label="≥ rises to" on={op === 'above'} onPress={() => setOp('above')} />
          <Chip label="≤ falls to" on={op === 'below'} onPress={() => setOp('below')} />
          <TextInput
            style={[s.input, num, { flex: 1, paddingVertical: 8 }]}
            value={val}
            onChangeText={setVal}
            keyboardType="numeric"
            placeholder={placeholderFor(field)}
            placeholderTextColor={C.faint}
          />
        </View>

        {extra.length > 0 && (
          <View style={{ marginTop: 10, padding: 8, backgroundColor: C.card, borderRadius: 8, borderWidth: 0.5, borderColor: C.line }}>
            <View style={[s.between, { marginBottom: 4 }]}>
              <Text style={s.faint}>Staged conditions ({logic})</Text>
              <Seg options={[['AND', 'AND'], ['OR', 'OR']] as const} value={logic} onChange={setLogic} style={{ width: 96 }} />
            </View>
            {extra.map((c, idx) => (
              <View key={idx} style={[s.between, { paddingVertical: 3 }]}>
                <Text style={[num, { color: C.text, fontSize: 12 }]}>{describeCondition(c)}</Text>
                <TextButton label="Remove" color={C.down} a11y={`Remove condition ${describeCondition(c)}`} onPress={() => setExtra((p) => p.filter((_, i) => i !== idx))} />
              </View>
            ))}
          </View>
        )}

        <View style={[s.row, { gap: 8, marginTop: 10 }]}>
          <Chip icon="plus" label="Stage condition" on={false} onPress={addCondition} />
          <Chip icon="repeat" label="Repeat · 60m cooldown" on={repeat} onPress={() => setRepeat(!repeat)} />
        </View>

        <Press style={[s.btn, { marginTop: 14 }]} onPress={submit}>
          <Text style={s.btnText}>ADD TRIGGER</Text>
        </Press>
        <Text style={[s.faint, { marginTop: 8 }]}>Checked every 15s while the app is open, ~15 min in background. Active price lines appear on the Overview chart.</Text>
      </Panel>
      {alerts.map((a) => (
        <View key={a.id} style={[s.card, s.between, { marginBottom: 8 }]}>
          <View style={{ flex: 1, paddingRight: 8 }}>
            <Text style={[num, s.text, { fontSize: 13 }]}>{describe(a)}</Text>
            <Text style={{ color: a.active ? C.blue : C.amber, fontSize: T.label, marginTop: 3 }}>
              {a.active ? 'Watching' : `Triggered ${a.firedAt ? new Date(a.firedAt).toLocaleString('en-IN') : ''}`}
              {a.repeatMinutes ? ` · ${a.repeatMinutes}m cooldown` : ''}
            </Text>
          </View>
          {!a.active && <TextButton label="Re-arm" icon="restart" a11y={`Re-arm ${describe(a)}`} onPress={() => onRearm(a.id)} />}
          <TextButton label="Delete" icon="trash-can-outline" color={C.down} a11y={`Delete ${describe(a)}`} onPress={() => onDelete(a.id)} />
        </View>
      ))}
    </>
  );
}
