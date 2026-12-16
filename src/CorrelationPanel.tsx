// "How your holdings move together": a correlation grid of daily returns over the last 120 shared
// sessions, the average, and the most and least related pair. Up to 12 stocks.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { fetchCandlesCached } from './cache';
import { correlationMatrix, type CorrelationMatrix } from './correlation';
import { ticker } from './market';
import { C, Loading, Panel, num, s } from './ui';

const MAX = 12;

/** Cell colour: amber for moving together, blue for moving opposite, faint near zero. */
const cellColor = (r: number) => (r >= 0 ? `rgba(255,176,0,${Math.min(0.9, Math.abs(r) * 0.9).toFixed(2)})` : `rgba(77,163,255,${Math.min(0.9, Math.abs(r) * 0.9).toFixed(2)})`);

export function CorrelationGrid({ m, width }: { m: CorrelationMatrix; width: number }) {
  const labelW = 64;
  const n = m.symbols.length;
  const cell = Math.max(18, Math.min(40, Math.floor((width - labelW) / n)));
  return (
    <View accessible accessibilityLabel={m.sentence}>
      <View style={[s.row, { marginLeft: labelW }]}>
        {m.symbols.map((sym) => (
          <Text key={sym} numberOfLines={1} style={[num, { width: cell, fontSize: 8, color: C.faint, textAlign: 'center' }]}>
            {ticker(sym).slice(0, 4)}
          </Text>
        ))}
      </View>
      {m.symbols.map((row, i) => (
        <View key={row} style={s.row}>
          <Text numberOfLines={1} style={[num, { width: labelW, fontSize: 10, color: C.dim }]}>{ticker(row)}</Text>
          {m.symbols.map((col, j) => (
            <View key={col} style={{ width: cell, height: cell, padding: 1 }}>
              <View style={{ flex: 1, borderRadius: 2, backgroundColor: i === j ? C.raise : cellColor(m.matrix[i][j]), alignItems: 'center', justifyContent: 'center' }}>
                {cell >= 28 && i !== j ? <Text style={[num, { fontSize: 9, color: C.text }]}>{m.matrix[i][j].toFixed(1)}</Text> : null}
              </View>
            </View>
          ))}
        </View>
      ))}
      <Text style={[s.faint, { marginTop: 4 }]}>Amber: move together · blue: move opposite · faint: unrelated.</Text>
    </View>
  );
}

export function CorrelationPanel({ symbols, width }: { symbols: string[]; width: number }) {
  const list = [...new Set(symbols)].slice(0, MAX);
  const key = list.join(',');
  const [state, setState] = useState<{ key: string; m: CorrelationMatrix | null } | null>(null);
  useEffect(() => {
    if (list.length < 2) return;
    let live = true;
    Promise.all(list.map((sym) => fetchCandlesCached(sym, '1y').then((r) => [sym, r.candles] as const).catch(() => [sym, []] as const)))
      .then((pairs) => live && setState({ key, m: correlationMatrix(Object.fromEntries(pairs), { label: ticker }) }))
      .catch(() => live && setState({ key, m: null }));
    return () => {
      live = false;
    };
    // `list` is derived from `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (list.length < 2) return null;
  const m = state && state.key === key ? state.m : undefined;
  return (
    <Panel title="How your holdings move together" right={<Text style={s.faint}>120 sessions</Text>}>
      {m === undefined ? (
        <Loading label="Comparing daily moves…" />
      ) : !m || m.average == null ? (
        <Text style={s.dim}>Not enough shared history to compare these stocks.</Text>
      ) : (
        <>
          <CorrelationGrid m={m} width={width} />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{m.sentence}</Text>
          {symbols.length > MAX ? <Text style={[s.faint, { marginTop: 2 }]}>{`Showing the first ${MAX} of ${symbols.length}.`}</Text> : null}
        </>
      )}
    </Panel>
  );
}
