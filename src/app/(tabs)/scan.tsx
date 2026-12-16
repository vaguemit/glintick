import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, ScrollView, Text, TextInput, View } from 'react-native';
import { useOpenStock } from '../../layout';
import {
  SearchHit,
  Snapshot,
  Summary,
  currencySymbol,
  fetchTrending,
  fmt,
  ratioPct,
  searchSymbols,
} from '../../api';
import {
  fetchCandlesCached,
  fetchSnapshotsCached,
  fetchSummaryCached,
} from '../../cache';
import { last, pulseScore, relVolume, rsi, trendCross } from '../../indicators';
import { NIFTY50, label, ticker } from '../../market';
import { useAppStore } from '../../store';
import { ConfluenceScanView } from '../../ConfluenceScan';
import { ModelScanView } from '../../ModelScan';
import { haptic } from '../../haptics';
import { Badge, C, Chip, Empty, EmptyState, Icon, Loading, Panel, Press, Seg, TextButton, num, s, tone } from '../../ui';

type Mode = 'search' | 'screener' | 'confluence' | 'model' | 'calendar';
type Preset = 'all' | 'bull' | 'oversold' | 'vol' | 'high52' | 'golden' | 'value';

type ScannedRow = {
  symbol: string;
  snap: Snapshot;
  rsi14?: number;
  pulse?: number;
  relVol?: number;
  cross?: 'golden' | 'death' | 'none';
  roe?: number;
};

type CalendarEvent = {
  id: string;
  symbol: string;
  name: string;
  kind: 'EARNINGS' | 'EX-DIV';
  dateMs: number;
  daysAway: number;
  price?: number;
  changePct?: number;
};

const PRESETS: readonly (readonly [Preset, string])[] = [
  ['all', 'All'],
  ['bull', 'Pulse ≥ 65'],
  ['oversold', 'RSI ≤ 35'],
  ['vol', 'Vol ≥ 1.5x'],
  ['high52', 'Near 52W Hi'],
  ['golden', '50 > 200 SMA'],
  ['value', 'PE ≤ 25 & ROE ≥ 15%'],
];

export default function ScanRoute() {
  const { activeSymbols, allWatchedSymbols, portfolio, toggleInWatchlist } = useAppStore();
  const [mode, setMode] = useState<Mode>('search');
  const openStock = useOpenStock();

  return (
    <View style={s.screen}>
      <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4 }}>
        <Seg
          options={[['search', 'Search'], ['screener', 'Screener'], ['confluence', 'Agree'], ['model', 'Model'], ['calendar', 'Dates']] as const}
          value={mode}
          onChange={setMode}
        />
      </View>
      {mode === 'search' && (
        <SearchView
          list={activeSymbols}
          onAdd={(sym) => toggleInWatchlist(sym)}
          onOpen={openStock}
        />
      )}
      {mode === 'screener' && (
        <ScreenerView
          watched={[...new Set([...allWatchedSymbols, ...portfolio.positions.map((p) => p.symbol)])]}
          onOpen={openStock}
        />
      )}
      {mode === 'confluence' && <ConfluenceScanView onOpen={openStock} />}
      {mode === 'model' && <ModelScanView onOpen={openStock} />}
      {mode === 'calendar' && (
        <CalendarView
          symbols={[...new Set([...portfolio.positions.map((p) => p.symbol), ...allWatchedSymbols, ...NIFTY50.slice(0, 15)])]}
          onOpen={openStock}
        />
      )}
    </View>
  );
}

// ------------------------------------------------------------------ Search
function SearchView({ list, onAdd, onOpen }: { list: string[]; onAdd: (s: string) => void; onOpen: (s: string) => void }) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [trend, setTrend] = useState<Snapshot[]>([]);

  useEffect(() => {
    if (!text.trim()) return;
    let live = true;
    const t = setTimeout(() => {
      searchSymbols(text)
        .then((res) => live && setHits(res))
        .catch(() => live && setHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text]);

  useEffect(() => {
    let live = true;
    Promise.all([fetchTrending('IN'), fetchTrending('US')])
      .then(([a, b]) => fetchSnapshotsCached([...new Set([...a, ...b])].slice(0, 16), { ttlMs: 60_000 }))
      .then((m) => live && setTrend(Object.values(m)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const AddBtn = ({ sym }: { sym: string }) =>
    list.includes(sym) ? (
      <View style={[s.row, { gap: 4, minHeight: 44, paddingHorizontal: 10 }]} accessibilityLabel={`${ticker(sym)} is in your watchlist`}>
        <Icon name="star" size={15} color={C.amber} />
        <Text style={[s.dim, { fontWeight: '700' }]}>Added</Text>
      </View>
    ) : (
      <TextButton
        label="Watch"
        icon="star-outline"
        a11y={`Add ${ticker(sym)} to watchlist`}
        onPress={() => {
          haptic.tap();
          onAdd(sym);
        }}
      />
    );

  return (
    <View style={{ flex: 1, padding: 12 }}>
      <TextInput
        style={[s.input, { borderColor: text ? C.amber : C.line }]}
        value={text}
        onChangeText={(val) => {
          setText(val);
          if (!val.trim()) setHits([]);
        }}
        placeholder="Search stocks, indices, ETFs, FX, crypto…"
        placeholderTextColor={C.faint}
        autoCapitalize="characters"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={() => hits[0] && onOpen(hits[0].symbol)}
      />
      {text ? (
        <FlatList
          data={hits}
          keyExtractor={(h) => h.symbol}
          style={{ marginTop: 10 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 40 }}
          ListEmptyComponent={<Empty>No matches for “{text}”. Try the company name or the ticker without .NS.</Empty>}
          renderItem={({ item: h }) => (
            <View style={[s.card, s.row, { marginBottom: 6, paddingVertical: 9 }]}>
              <Press style={{ flex: 1 }} scaleTo={0.985} accessibilityLabel={`Open ${h.symbol}, ${h.name}`} onPress={() => onOpen(h.symbol)}>
                <Text style={{ color: C.text, fontWeight: '800' }}>{h.symbol}</Text>
                <Text style={s.faint} numberOfLines={1}>{h.name} · {h.exchange} · {h.type}</Text>
              </Press>
              <AddBtn sym={h.symbol} />
            </View>
          )}
        />
      ) : (
        <FlatList
          data={trend}
          keyExtractor={(q) => q.symbol}
          style={{ marginTop: 14 }}
          contentContainerStyle={{ paddingBottom: 40 }}
          ListHeaderComponent={trend.length ? <Text accessibilityRole="header" style={{ color: C.text, fontSize: 13, fontWeight: '800', letterSpacing: 0.8, marginBottom: 8 }}>TRENDING NOW</Text> : undefined}
          ListEmptyComponent={<EmptyState icon="magnify" title="Search any market" body="Type a company or ticker: Tata Motors, INFY, AAPL, Nifty Bank, gold, BTC." />}
          renderItem={({ item: q }) => (
            <View style={[s.card, s.row, { marginBottom: 6, paddingVertical: 9 }]}>
              <Press style={{ flex: 1 }} scaleTo={0.985} accessibilityLabel={`Open ${label(q.symbol)}`} onPress={() => onOpen(q.symbol)}>
                <Text style={{ color: C.text, fontWeight: '800' }}>{label(q.symbol)}</Text>
                <Text style={s.faint} numberOfLines={1}>{q.name}</Text>
              </Press>
              <Text style={[num, { color: C.text, fontSize: 13, marginRight: 8 }]}>{fmt(q.price)}</Text>
              <Badge value={q.changePct} />
              <AddBtn sym={q.symbol} />
            </View>
          )}
        />
      )}
    </View>
  );
}

// ------------------------------------------------------------------ Screener
function ScreenerView({ watched, onOpen }: { watched: string[]; onOpen: (s: string) => void }) {
  const [universe, setUniverse] = useState<'nifty' | 'mine'>('nifty');
  const [preset, setPreset] = useState<Preset>('bull');
  const [rows, setRows] = useState<ScannedRow[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [scanning, setScanning] = useState(false);

  const symbols = useMemo(() => (universe === 'nifty' ? NIFTY50 : watched), [universe, watched]);

  useEffect(() => {
    let live = true;
    const run = async () => {
      if (!symbols.length) {
        setRows([]);
        setProgress({ done: 0, total: 0 });
        return;
      }
      setScanning(true);
      setProgress({ done: 0, total: symbols.length });
      const snaps = await fetchSnapshotsCached(symbols, { ttlMs: 30_000 }).catch(() => ({} as Record<string, Snapshot>));
      if (!live) return;

      const initial: ScannedRow[] = symbols
        .map((sym) => snaps[sym])
        .filter((sn): sn is Snapshot => Boolean(sn))
        .map((snap) => ({
          symbol: snap.symbol,
          snap,
          relVol: relVolume(snap.volume, snap.avgVolume),
        }));
      setRows(initial);

      // Enrich with 1Y candles (and ROE when needed) in small batches
      const enriched = new Map<string, ScannedRow>(initial.map((r) => [r.symbol, r]));
      const list = initial.map((r) => r.symbol);
      let done = 0;

      for (let i = 0; i < list.length; i += 5) {
        if (!live) return;
        const batch = list.slice(i, i + 5);
        await Promise.all(
          batch.map(async (sym) => {
            const cur = enriched.get(sym);
            if (!cur) return;
            try {
              const [{ candles }, summary] = await Promise.all([
                fetchCandlesCached(sym, '1y'),
                preset === 'value' ? fetchSummaryCached(sym).catch(() => null) : Promise.resolve(null),
              ]);
              const closes = candles.map((c) => c.c);
              const rsi14 = closes.length > 15 ? last(rsi(closes, 14)) : undefined;
              const pulse = closes.length >= 30
                ? pulseScore({
                    price: cur.snap.price,
                    closes,
                    sma50: cur.snap.sma50,
                    sma200: cur.snap.sma200,
                    wk52High: cur.snap.wk52High,
                    wk52Low: cur.snap.wk52Low,
                  }).score
                : undefined;
              const cross = closes.length >= 200 ? trendCross(closes, 50, 200).recentCross : 'none';
              enriched.set(sym, {
                ...cur,
                rsi14,
                pulse,
                cross,
                roe: summary?.stats.roe,
              });
            } catch {}
          }),
        );
        done += batch.length;
        if (live) {
          setProgress({ done, total: list.length });
          setRows([...enriched.values()]);
        }
      }
      if (live) setScanning(false);
    };
    run();
    return () => {
      live = false;
    };
  }, [symbols, preset]);

  const filtered = useMemo(() => {
    const out = rows.filter((r) => {
      const sn = r.snap;
      switch (preset) {
        case 'all':
          return true;
        case 'bull':
          return (r.pulse ?? -1) >= 65;
        case 'oversold':
          return r.rsi14 != null && r.rsi14 <= 35;
        case 'vol':
          return (r.relVol ?? 0) >= 1.5;
        case 'high52':
          return sn.wk52High != null && sn.wk52High > 0 && sn.price >= sn.wk52High * 0.95;
        case 'golden':
          return sn.sma50 != null && sn.sma200 != null && sn.sma50 > sn.sma200;
        case 'value':
          return sn.pe != null && sn.pe > 0 && sn.pe <= 25 && r.roe != null && r.roe >= 0.15;
      }
    });
    return out.sort((a, b) => {
      if (preset === 'oversold') return (a.rsi14 ?? 999) - (b.rsi14 ?? 999);
      if (preset === 'vol') return (b.relVol ?? 0) - (a.relVol ?? 0);
      return (b.pulse ?? b.snap.changePct) - (a.pulse ?? a.snap.changePct);
    });
  }, [rows, preset]);

  return (
    <FlatList
      data={filtered}
      keyExtractor={(r) => r.symbol}
      contentContainerStyle={{ padding: 12, paddingBottom: 40 }}
      ListHeaderComponent={
        <View style={{ marginBottom: 10 }}>
          <Seg options={[['nifty', 'Nifty 50'], ['mine', 'My Watch & Portfolio']] as const} value={universe} onChange={setUniverse} style={{ marginBottom: 10 }} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 8 }}>
            {PRESETS.map(([k, l]) => <Chip key={k} label={l} on={preset === k} onPress={() => setPreset(k)} />)}
          </ScrollView>
          <Text style={s.faint}>
            {filtered.length} matches{scanning ? ` · scanning ${progress.done}/${progress.total}…` : ` · scanned ${progress.total}`}
          </Text>
        </View>
      }
      ListEmptyComponent={
        scanning ? <Loading label={`Scanning ${progress.done}/${progress.total}…`} /> : <Empty>No symbols match this filter right now.</Empty>
      }
      renderItem={({ item: r }) => (
        <Press onPress={() => onOpen(r.symbol)} style={[s.card, s.between, { marginBottom: 7 }]}>
          <View style={{ flex: 1, paddingRight: 8 }}>
            <Text style={{ color: C.text, fontWeight: '800', fontSize: 13 }}>{ticker(r.symbol)}</Text>
            <Text style={[num, s.faint]} numberOfLines={1}>
              {r.pulse != null ? `Pulse ${r.pulse}` : ''}
              {r.rsi14 != null ? ` · RSI ${r.rsi14.toFixed(0)}` : ''}
              {r.relVol != null ? ` · Vol ${r.relVol.toFixed(1)}x` : ''}
              {r.roe != null ? ` · ROE ${ratioPct(r.roe, 0)}` : r.snap.pe ? ` · PE ${r.snap.pe.toFixed(1)}` : ''}
            </Text>
          </View>
          <Text style={[num, { color: C.text, fontSize: 13, marginRight: 8 }]}>
            {currencySymbol(r.snap.currency)}{fmt(r.snap.price)}
          </Text>
          <Badge value={r.snap.changePct} />
        </Press>
      )}
    />
  );
}

// ------------------------------------------------------------------ Calendar
function CalendarView({ symbols, onOpen }: { symbols: string[]; onOpen: (s: string) => void }) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'EARNINGS' | 'EX-DIV'>('all');

  useEffect(() => {
    let live = true;
    const load = async () => {
      setLoading(true);
      const list = symbols.slice(0, 35);
      const snaps = await fetchSnapshotsCached(list, { ttlMs: 60_000 }).catch(() => ({} as Record<string, Snapshot>));
      const summaries: Record<string, Summary> = {};
      for (let i = 0; i < list.length; i += 5) {
        if (!live) return;
        const batch = list.slice(i, i + 5);
        await Promise.all(
          batch.map(async (sym) => {
            try {
              summaries[sym] = await fetchSummaryCached(sym);
            } catch {}
          }),
        );
      }
      if (!live) return;

      const refMs = Date.now();
      const now = refMs - 24 * 3600 * 1000;
      const dayMs = 24 * 3600 * 1000;
      const out: CalendarEvent[] = [];
      for (const sym of list) {
        const sm = summaries[sym];
        const sn = snaps[sym];
        if (!sm) continue;
        if (sm.nextEarnings && sm.nextEarnings * 1000 >= now) {
          const dateMs = sm.nextEarnings * 1000;
          out.push({
            id: `${sym}_earn`,
            symbol: sym,
            name: sn?.name ?? ticker(sym),
            kind: 'EARNINGS',
            dateMs,
            daysAway: Math.round((dateMs - refMs) / dayMs),
            price: sn?.price,
            changePct: sn?.changePct,
          });
        }
        if (sm.exDividend && sm.exDividend * 1000 >= now) {
          const dateMs = sm.exDividend * 1000;
          out.push({
            id: `${sym}_div`,
            symbol: sym,
            name: sn?.name ?? ticker(sym),
            kind: 'EX-DIV',
            dateMs,
            daysAway: Math.round((dateMs - refMs) / dayMs),
            price: sn?.price,
            changePct: sn?.changePct,
          });
        }
      }
      out.sort((a, b) => a.dateMs - b.dateMs);
      setEvents(out);
      setLoading(false);
    };
    load();
    return () => {
      live = false;
    };
  }, [symbols]);

  const shown = useMemo(
    () => (filter === 'all' ? events : events.filter((e) => e.kind === filter)),
    [events, filter],
  );

  if (loading && !events.length) return <Loading label="Gathering earnings & ex-dividend dates…" />;

  return (
    <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 40 }}>
      <Panel
        title="Upcoming events"
        right={<Seg options={[['all', 'All'], ['EARNINGS', 'Earnings'], ['EX-DIV', 'Ex-Div']] as const} value={filter} onChange={setFilter} style={{ width: 176 }} />}
      >
        {shown.length === 0 ? (
          <Empty>No upcoming earnings or ex-dividend dates reported for watched symbols.</Empty>
        ) : (
          shown.map((ev, i) => {
            const days = ev.daysAway;
            const when = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days}d`;
            return (
              <Press
                key={ev.id}
                onPress={() => onOpen(ev.symbol)}
                style={[s.between, { paddingVertical: 10 }, i > 0 && { borderTopWidth: 0.5, borderColor: C.line }]}
              >
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <View style={[s.row, { gap: 6 }]}>
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: '800',
                        color: ev.kind === 'EARNINGS' ? C.amber : C.blue,
                        backgroundColor: ev.kind === 'EARNINGS' ? 'rgba(255,176,0,0.14)' : 'rgba(77,163,255,0.14)',
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 4,
                      }}
                    >
                      {ev.kind}
                    </Text>
                    <Text style={{ color: C.text, fontWeight: '800', fontSize: 13 }}>{ticker(ev.symbol)}</Text>
                    <Text style={s.faint}>{when}</Text>
                  </View>
                  <Text style={s.faint} numberOfLines={1}>{ev.name}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[num, { color: C.text, fontSize: 12, fontWeight: '700' }]}>
                    {new Date(ev.dateMs).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                  </Text>
                  {ev.changePct != null && (
                    <Text style={[num, { color: tone(ev.changePct), fontSize: 11 }]}>
                      {ev.price != null ? fmt(ev.price) : ''} ({ev.changePct >= 0 ? '+' : ''}{ev.changePct.toFixed(1)}%)
                    </Text>
                  )}
                </View>
              </Press>
            );
          })
        )}
      </Panel>
    </ScrollView>
  );
}
