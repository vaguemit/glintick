// Markets → Off their highs: every Nifty 50 stock's distance below its 1-year high as a bar, furthest
// first. Loads on request (50 price histories, cached afterwards).
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { fetchCandlesCached } from './cache';
import { NIFTY50, ticker } from './market';
import { offHighs, type OffHighs } from './offHighs';
import { C, Loading, Panel, Press, TextButton, num, s } from './ui';

export function OffHighsPanel({ onOpen }: { onOpen: (s: string) => void }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; value?: OffHighs }>({ status: 'idle' });
  const [all, setAll] = useState(false);
  const load = () => {
    setState({ status: 'loading' });
    Promise.all(NIFTY50.map((sym) => fetchCandlesCached(sym, '1y').then((r) => [sym, r.candles] as const).catch(() => [sym, []] as const)))
      .then((pairs) => {
        const value = offHighs(Object.fromEntries(pairs), ticker);
        setState(value ? { status: 'done', value } : { status: 'error' });
      })
      .catch(() => setState({ status: 'error' }));
  };
  const v = state.value;
  const rows = v ? (all ? v.rows : v.rows.slice(0, 10)) : [];
  const deepest = v ? Math.max(1, ...v.rows.map((r) => -r.fromHighPct)) : 1;
  return (
    <Panel title="Off their highs" right={<Text style={s.faint}>Nifty 50 · 1 year</Text>}>
      {state.status === 'idle' || state.status === 'error' ? (
        <View>
          <Text style={[s.dim, { lineHeight: 18 }]}>{state.status === 'error' ? 'Could not load the Nifty 50 histories.' : 'How far each Nifty 50 stock sits below its highest close of the past year.'}</Text>
          <TextButton label={state.status === 'error' ? 'Try again' : 'Measure all 50'} icon="chart-bar" onPress={load} />
        </View>
      ) : state.status === 'loading' || !v ? (
        <Loading label="Reading 50 histories…" />
      ) : (
        <>
          <Text style={[s.dim, { lineHeight: 18, marginBottom: 8 }]}>{v.sentence}</Text>
          {rows.map((r) => (
            <Press key={r.symbol} onPress={() => onOpen(r.symbol)} accessibilityLabel={`${ticker(r.symbol)}: ${Math.abs(r.fromHighPct).toFixed(1)}% below its ${r.highDate} high`} style={[s.row, { gap: 8, paddingVertical: 3 }]}>
              <Text style={[num, { width: 84, fontSize: 11, color: C.text }]} numberOfLines={1}>{ticker(r.symbol)}</Text>
              <View style={{ flex: 1, height: 8, backgroundColor: C.line }}>
                <View style={{ width: `${(Math.abs(r.fromHighPct) / deepest) * 100}%`, height: 8, backgroundColor: r.fromHighPct <= -20 ? C.down : r.fromHighPct > -2 ? C.up : C.amber, opacity: 0.8 }} />
              </View>
              <Text style={[num, { width: 52, fontSize: 11, color: C.dim, textAlign: 'right' }]}>{`${r.fromHighPct.toFixed(1)}%`}</Text>
            </Press>
          ))}
          {v.rows.length > 10 ? <TextButton label={all ? 'Show the furthest 10' : `Show all ${v.rows.length}`} onPress={() => setAll(!all)} /> : null}
        </>
      )}
    </Panel>
  );
}
