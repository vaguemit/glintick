// Markets → Fear and what followed: the Nifty's next 20 sessions after each fifth of India VIX
// readings (ranked against the year before), with today's fifth highlighted. Investing.com history
// through the Glintick server; Yahoo's two years otherwise.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { Candle } from './api';
import { fetchCandlesCached } from './cache';
import { fetchIndexHistory, indexHistoryAvailable } from './server';
import { vixRegime, type VixRegime } from './vixRegime';
import { C, Loading, Panel, num, s } from './ui';

async function load(sym: string): Promise<{ candles: Candle[]; source: string }> {
  if (indexHistoryAvailable()) {
    const c = await fetchIndexHistory(sym, 10).catch(() => [] as Candle[]);
    if (c.length > 500) return { candles: c, source: 'Investing.com' };
  }
  return { candles: (await fetchCandlesCached(sym, '2y')).candles, source: 'Yahoo' };
}

export function VixRegimePanel() {
  const [state, setState] = useState<{ value: VixRegime | null; source?: string } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([load('^NSEI'), load('^INDIAVIX')])
      .then(([ix, vx]) => live && setState({ value: vixRegime(ix.candles, vx.candles) ?? null, source: ix.source === vx.source ? ix.source : `${ix.source} / ${vx.source}` }))
      .catch(() => live && setState({ value: null }));
    return () => {
      live = false;
    };
  }, []);
  const v = state?.value;
  return (
    <Panel title="Fear and what followed" right={v?.from ? <Text style={s.faint}>{`${v.from.slice(0, 4)}–${v.to?.slice(0, 4)}`}</Text> : undefined}>
      {state === null ? (
        <Loading label="Ranking India VIX…" />
      ) : !v ? (
        <Text style={s.dim}>Needs more than a year of India VIX history.</Text>
      ) : (
        <>
          <View style={[s.between, { paddingVertical: 2 }]}>
            <Text style={[s.faint, { flex: 1 }]}>India VIX vs past year</Text>
            <Text style={[s.faint, { width: 58, textAlign: 'right' }]}>{`Next ${v.horizon}d`}</Text>
            <Text style={[s.faint, { width: 44, textAlign: 'right' }]}>Up</Text>
            <Text style={[s.faint, { width: 52, textAlign: 'right' }]}>Swing</Text>
          </View>
          {v.buckets.map((b, i) => {
            const now = v.current?.bucket === i;
            return (
              <View
                key={b.label}
                accessible
                accessibilityLabel={`${b.label}${now ? ', where VIX is now' : ''}: next ${v.horizon} sessions averaged ${b.avgFwdPct.toFixed(2)}%, up ${Math.round(b.upShare * 100)}%, swing ${b.fwdVolPct.toFixed(0)}% a year, ${b.days} days`}
                style={[s.between, { paddingVertical: 4, paddingHorizontal: 4, backgroundColor: now ? C.raise : undefined, borderRadius: 4 }]}
              >
                <Text style={{ flex: 1, color: now ? C.text : C.dim, fontSize: 12, fontWeight: now ? '700' : '400' }} numberOfLines={1}>{`${b.label}${now ? ' ◂ now' : ''}`}</Text>
                <Text style={[num, { width: 58, textAlign: 'right', fontSize: 11, color: b.avgFwdPct >= 0 ? C.up : C.down }]}>{`${b.avgFwdPct >= 0 ? '+' : ''}${b.avgFwdPct.toFixed(2)}%`}</Text>
                <Text style={[num, { width: 44, textAlign: 'right', fontSize: 11, color: C.dim }]}>{`${Math.round(b.upShare * 100)}%`}</Text>
                <Text style={[num, { width: 52, textAlign: 'right', fontSize: 11, color: C.dim }]}>{`${b.fwdVolPct.toFixed(0)}%`}</Text>
              </View>
            );
          })}
          <Text style={[s.dim, { lineHeight: 18, marginTop: 8 }]}>{v.sentence}</Text>
          <Text style={[s.faint, { marginTop: 4 }]}>{`Swing: annualised volatility of the next ${v.horizon} sessions · source: ${state.source}`}</Text>
        </>
      )}
    </Panel>
  );
}
