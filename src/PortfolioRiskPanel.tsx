// Portfolio → Risk: today's holdings replayed over the past year (one currency at a time): annual
// swing, beta to the benchmark, worst day, deepest drawdown and which holding drives the swings.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { Candle } from './api';
import { fetchCandlesCached } from './cache';
import { ticker } from './market';
import { portfolioRisk, type Holding, type PortfolioRisk } from './portfolioRisk';
import { C, Loading, Panel, StatGrid, num, s } from './ui';

export function PortfolioRiskPanel({ holdings, currency }: { holdings: Holding[]; currency: 'INR' | 'USD' }) {
  const list = holdings.filter((h) => h.qty > 0).slice(0, 25);
  const key = `${currency}:${list.map((h) => `${h.symbol}x${h.qty}`).join(',')}`;
  const bench = currency === 'INR' ? '^NSEI' : '^GSPC';
  const [state, setState] = useState<{ key: string; value: PortfolioRisk | null } | null>(null);
  useEffect(() => {
    if (!list.length) return;
    let live = true;
    const empty: Candle[] = [];
    Promise.all([
      fetchCandlesCached(bench, '1y').then((r) => r.candles).catch(() => empty),
      Promise.all(list.map((h) => fetchCandlesCached(h.symbol, '1y').then((r) => [h.symbol, r.candles] as const).catch(() => [h.symbol, empty] as const))),
    ])
      .then(([b, pairs]) => live && setState({ key, value: portfolioRisk(list, Object.fromEntries(pairs), b) ?? null }))
      .catch(() => live && setState({ key, value: null }));
    return () => {
      live = false;
    };
    // `list` and `bench` are derived from `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!list.length) return null;
  const v = state && state.key === key ? state.value : undefined;
  return (
    <Panel title={`Risk · ${currency} holdings`} right={<Text style={s.faint}>1 year</Text>}>
      {v === undefined ? (
        <Loading label="Replaying your holdings…" />
      ) : !v ? (
        <Text style={s.dim}>Not enough shared history across these holdings.</Text>
      ) : (
        <>
          <StatGrid
            cols={3}
            items={[
              ['Swing / yr', `${v.volPct.toFixed(0)}%`],
              [`Beta (${currency === 'INR' ? 'Nifty' : 'S&P'})`, v.beta != null ? v.beta.toFixed(2) : '—'],
              ['Worst day', `${v.worstDay.pct.toFixed(1)}%`, C.down],
              ['Best day', `+${v.bestDay.pct.toFixed(1)}%`, C.up],
              ['Deepest fall', `${v.maxDrawdownPct.toFixed(1)}%`, C.down],
              ['Below peak', `${v.currentDrawdownPct.toFixed(1)}%`, v.currentDrawdownPct < -5 ? C.amber : undefined],
            ]}
          />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 8 }]}>{v.sentence}</Text>
          {v.riskShare.length > 1 ? (
            <View style={{ marginTop: 8 }}>
              <Text style={[s.faint, { marginBottom: 4 }]}>SHARE OF THE SWINGS</Text>
              {v.riskShare.slice(0, 6).map((r) => (
                <View key={r.symbol} style={[s.row, { gap: 8, paddingVertical: 2 }]}>
                  <Text style={[num, { width: 84, fontSize: 11, color: C.dim }]} numberOfLines={1}>{ticker(r.symbol)}</Text>
                  <View style={{ flex: 1, height: 6, backgroundColor: C.line }}>
                    <View style={{ width: `${Math.max(0, Math.min(100, r.pct))}%`, height: 6, backgroundColor: C.amber }} />
                  </View>
                  <Text style={[num, { width: 40, fontSize: 11, color: C.dim, textAlign: 'right' }]}>{`${Math.round(r.pct)}%`}</Text>
                </View>
              ))}
            </View>
          ) : null}
          <Text style={[s.faint, { marginTop: 6, lineHeight: 16 }]}>Today&apos;s quantities as if held all year; past swings, not a forecast.</Text>
        </>
      )}
    </Panel>
  );
}
