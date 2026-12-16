import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View, Text, RefreshControl } from 'react-native';
import { Quote, Snapshot, compact, fmt } from './api';
import { fetchQuoteCached, fetchScreenerCached, fetchSnapshotsCached } from './cache';
import { GLOBAL_INDICES, INDIA_INDICES, INDIA_SECTORS, MACRO, NIFTY50, YAHOO_QUOTE_LABEL, indiaSession, label, ticker } from './market';
import { Breadth, Heatmap } from './charts';
import { NewsList } from './News';
import { SectorRotationPanel } from './SectorRotation';
import { MarketBriefPanel } from './MarketBriefPanel';
import { BreadthHistoryPanel } from './BreadthPanel';
import { SeasonalityPanel } from './SeasonalityPanel';
import { VixRegimePanel } from './VixRegimePanel';
import { OffHighsPanel } from './OffHighsPanel';
import { Badge, C, Chart, Loading, Panel, Press, Seg, Status, num, s, tone } from './ui';
import { useContentWidth } from './layout';

type MoverKind = 'gainers' | 'losers' | 'active';

export default function Markets({ onOpen }: { onOpen: (sym: string) => void }) {
  const width = useContentWidth();
  const [cards, setCards] = useState<Record<string, Quote>>({});
  const [snaps, setSnaps] = useState<Record<string, Snapshot>>({});
  const [us, setUs] = useState<Record<MoverKind, Snapshot[]>>({ gainers: [], losers: [], active: [] });
  const [region, setRegion] = useState<'IN' | 'US'>('IN');
  const [mover, setMover] = useState<MoverKind>('gainers');
  const [newsRegion, setNewsRegion] = useState<'IN' | 'US'>('IN');
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (force = false) => {
    const macro = MACRO.flatMap((g) => g.items.map((i) => i.symbol));
    const cardSyms = [...INDIA_INDICES, ...GLOBAL_INDICES.slice(0, 3)].map((x) => x.symbol);
    const snapSyms = [
      ...NIFTY50,
      ...INDIA_SECTORS.map((x) => x.symbol),
      ...GLOBAL_INDICES.map((g) => g.symbol),
      ...macro,
    ];

    const [cardRes, sn] = await Promise.all([
      Promise.allSettled(cardSyms.map((sym) => fetchQuoteCached(sym, '1d', force ? 0 : 30_000))),
      fetchSnapshotsCached(snapSyms, { ttlMs: 20_000, force }).catch(() => ({} as Record<string, Snapshot>)),
    ]);

    const nextCards: Record<string, Quote> = {};
    cardRes.forEach((r, idx) => {
      if (r.status === 'fulfilled') nextCards[cardSyms[idx]] = r.value;
    });
    setCards(nextCards);
    setSnaps(sn);
    setLoaded(true);

    Promise.all([
      fetchScreenerCached('day_gainers', 10),
      fetchScreenerCached('day_losers', 10),
      fetchScreenerCached('most_actives', 10),
    ])
      .then(([gainers, losers, active]) => setUs({ gainers, losers, active }))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      if (active) await load(false);
    })();
    const t = setInterval(() => {
      load(false);
    }, 30_000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [load]);

  const nifty = useMemo(() => NIFTY50.map((x) => snaps[x]).filter(Boolean), [snaps]);
  const sectors = useMemo(
    () =>
      INDIA_SECTORS.map((sec) => ({ ...sec, label: YAHOO_QUOTE_LABEL[sec.symbol] ?? sec.label, snap: snaps[sec.symbol] }))
        .filter((sec) => Boolean(sec.snap))
        .sort((a, b) => (b.snap?.changePct ?? 0) - (a.snap?.changePct ?? 0)),
    [snaps],
  );
  const breadth = useMemo(() => {
    let up = 0;
    let down = 0;
    let flat = 0;
    nifty.forEach((q) => (q.changePct > 0.02 ? up++ : q.changePct < -0.02 ? down++ : flat++));
    return { up, down, flat };
  }, [nifty]);

  const inMovers: Record<MoverKind, Snapshot[]> = useMemo(
    () => ({
      gainers: [...nifty].sort((a, b) => b.changePct - a.changePct).slice(0, 8),
      losers: [...nifty].sort((a, b) => a.changePct - b.changePct).slice(0, 8),
      active: [...nifty].sort((a, b) => (b.volume ?? 0) * b.price - (a.volume ?? 0) * a.price).slice(0, 8),
    }),
    [nifty],
  );
  const movers = (region === 'IN' ? inMovers : us)[mover];
  const session = indiaSession();

  if (!loaded) return <Loading label="Loading markets…" />;

  const cardW = Math.min(170, width * 0.42);

  return (
    <ScrollView
      contentContainerStyle={{ paddingBottom: 100 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={C.amber}
          onRefresh={async () => {
            setRefreshing(true);
            await load(true);
            setRefreshing(false);
          }}
        />
      }
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 12, gap: 8 }}>
        {[...INDIA_INDICES, ...GLOBAL_INDICES.slice(0, 3)].map(({ symbol }) => {
          const q = cards[symbol];
          if (!q) return null;
          const col = symbol === '^INDIAVIX' ? C.amber : tone(q.change);
          return (
            <Press key={symbol} onPress={() => onOpen(symbol)} style={[s.card, { width: cardW, padding: 10 }]}>
              <Text style={{ color: C.dim, fontSize: 11, fontWeight: '700', letterSpacing: 0.6 }}>{label(symbol)}</Text>
              <Text style={[num, { color: C.text, fontSize: 17, fontWeight: '700', marginTop: 3 }]}>{fmt(q.last)}</Text>
              <Text style={[num, { color: tone(q.change), fontSize: 12 }]}>
                {q.change >= 0 ? '+' : ''}{fmt(q.change)} ({q.changePct >= 0 ? '+' : ''}{q.changePct.toFixed(2)}%)
              </Text>
              <View style={{ marginTop: 6 }}>
                <Chart data={q.series} color={col} width={cardW - 22} height={34} base={q.prevClose} />
              </View>
            </Press>
          );
        })}
      </ScrollView>

      <View style={{ paddingHorizontal: 12 }}>
        <MarketBriefPanel />

        <Panel
          title="Market breadth · Nifty 50"
          right={<Status live={session === 'Open'} label={session === 'Open' ? 'LIVE' : session.toUpperCase()} />}
        >
          {nifty.length === 0 ? (
            <Text style={s.dim}>Waiting for Nifty 50 quotes…</Text>
          ) : (
            <>
          <Breadth {...breadth} />
          <Text style={[s.faint, { marginTop: 8 }]}>
            Avg move{' '}
            <Text style={[num, { color: tone(avg(nifty.map((q) => q.changePct))) }]}>{fmt(avg(nifty.map((q) => q.changePct)))}%</Text>
            {'  ·  '}Value traded{' '}
            <Text style={[num, { color: C.text }]}>{compact(nifty.reduce((a, q) => a + (q.volume ?? 0) * q.price, 0), 'INR')}</Text>
          </Text>
            </>
          )}
        </Panel>

        {sectors.length > 0 && (
          <Panel title="NSE Sectors" right={<Text style={s.faint}>sorted by day move</Text>}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {sectors.map((sec) => {
                const p = sec.snap!.changePct;
                return (
                  <Press
                    key={sec.symbol}
                    onPress={() => onOpen(sec.symbol)}
                    style={[
                      s.card,
                      {
                        paddingVertical: 7,
                        paddingHorizontal: 10,
                        minWidth: (width - 66) / 3,
                        borderColor: p >= 0 ? 'rgba(0,193,118,0.28)' : 'rgba(255,77,79,0.28)',
                      },
                    ]}
                  >
                    <Text style={{ color: C.dim, fontSize: 11, fontWeight: '700' }} numberOfLines={1}>{sec.label}</Text>
                    <Text style={[num, { color: tone(p), fontSize: 13, fontWeight: '800', marginTop: 2 }]}>
                      {p >= 0 ? '+' : ''}{p.toFixed(2)}%
                    </Text>
                  </Press>
                );
              })}
            </View>
          </Panel>
        )}

        <SectorRotationPanel width={width - 48} />

        <BreadthHistoryPanel width={width - 48} />

        <SeasonalityPanel symbol="^NSEI" width={width - 48} title="Nifty by month" />

        <VixRegimePanel />

        <OffHighsPanel onOpen={onOpen} />

        <Panel title="Heatmap · Nifty 50" right={<Text style={s.faint}>size = market cap</Text>}>
          {nifty.length ? <Heatmap snaps={nifty} width={width - 48} onPress={onOpen} /> : <Text style={s.dim}>Heatmap needs the batch quote feed, which didn&apos;t respond.</Text>}
        </Panel>

        <Panel title="Movers" right={<Seg options={[['IN', 'India'], ['US', 'US']] as const} value={region} onChange={setRegion} style={{ width: 120 }} />}>
          <Seg options={[['gainers', 'Gainers'], ['losers', 'Losers'], ['active', 'Most active']] as const} value={mover} onChange={setMover} style={{ marginBottom: 8 }} />
          {movers.length ? movers.map((q, i) => <MoverRow key={q.symbol} q={q} i={i} onOpen={onOpen} showValue={mover === 'active'} />) : <Text style={s.dim}>Loading…</Text>}
        </Panel>

        <Panel title="World indices">
          {GLOBAL_INDICES.map((g) => <QuoteLine key={g.symbol} sym={g.symbol} q={snaps[g.symbol]} onOpen={onOpen} />)}
        </Panel>

        {MACRO.map((g) => (
          <Panel key={g.group} title={g.group}>
            {g.items.map((it) => <QuoteLine key={it.symbol} sym={it.symbol} q={snaps[it.symbol]} onOpen={onOpen} digits={it.symbol.includes('=X') ? 4 : 2} />)}
          </Panel>
        ))}

        <Panel title="Headlines" right={<Seg options={[['IN', 'India'], ['US', 'Wall St']] as const} value={newsRegion} onChange={setNewsRegion} style={{ width: 140 }} />}>
          <NewsList query={newsRegion === 'IN' ? 'Sensex Nifty stock market' : 'stock market Wall Street'} region={newsRegion} limit={10} />
        </Panel>
        <Text style={[s.faint, { textAlign: 'center' }]}>Quotes may be delayed up to 15 min · refreshed every 30s</Text>
      </View>
    </ScrollView>
  );
}

const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

function MoverRow({ q, i, onOpen, showValue }: { q: Snapshot; i: number; onOpen: (s: string) => void; showValue: boolean }) {
  return (
    <Press onPress={() => onOpen(q.symbol)} style={[s.between, { paddingVertical: 8 }, i > 0 && { borderTopWidth: 0.5, borderColor: C.line }]}>
      <View style={{ flex: 1, paddingRight: 8 }}>
        <Text style={{ color: C.text, fontWeight: '700', fontSize: 13 }}>{ticker(q.symbol)}</Text>
        <Text style={s.faint} numberOfLines={1}>{showValue ? `Vol ${compact(q.volume)}` : q.name}</Text>
      </View>
      <Text style={[num, { color: C.text, fontSize: 13, marginRight: 10 }]}>{fmt(q.price)}</Text>
      <Badge value={q.changePct} />
    </Press>
  );
}

function QuoteLine({ sym, q, onOpen, digits = 2 }: { sym: string; q?: Snapshot; onOpen: (s: string) => void; digits?: number }) {
  return (
    <Press onPress={() => onOpen(sym)} style={[s.between, { paddingVertical: 8, borderTopWidth: 0.5, borderColor: C.line }]}>
      <Text style={{ color: C.text, fontSize: 13, flex: 1 }}>{label(sym)}</Text>
      <Text style={[num, { color: C.text, fontSize: 13, marginRight: 10 }]}>{q ? fmt(q.price, digits) : '—'}</Text>
      {q ? <Badge value={q.changePct} /> : <Text style={s.dim}>—</Text>}
    </Press>
  );
}
