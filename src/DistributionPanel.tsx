// Technicals → Daily moves: a histogram of two years of daily returns with the bell curve it would
// follow if moves were "normal", so the fat tails are visible, plus one sentence with the numbers.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { fetchCandlesCached } from './cache';
import { returnDistribution, type ReturnDistribution } from './distribution';
import { C, FONT, Loading, Panel, StatGrid, s } from './ui';

export function Histogram({ d, width, height = 110 }: { d: ReturnDistribution; width: number; height?: number }) {
  const max = Math.max(...d.bins.map((b) => Math.max(b.count, b.normal)), 1);
  const bw = width / d.bins.length;
  const y = (v: number) => height - 14 - (v / max) * (height - 20);
  const curve = d.bins.map((b, i) => `${(i * bw + bw / 2).toFixed(1)},${y(b.normal).toFixed(1)}`).join(' ');
  return (
    <Svg width={width} height={height} accessibilityLabel={`Histogram of ${d.days} daily moves against a bell curve`}>
      {d.bins.map((b, i) => (
        <Rect key={i} x={i * bw + 1} y={y(b.count)} width={Math.max(1, bw - 2)} height={Math.max(0, height - 14 - y(b.count))} fill={b.to <= 0 ? C.down : b.from >= 0 ? C.up : C.dim} opacity={0.6} />
      ))}
      <Polyline points={curve} fill="none" stroke={C.amber} strokeWidth={1.5} />
      <SvgText x={2} y={height - 2} fontSize={9} fill={C.faint} fontFamily={FONT.mono}>{`≤${d.bins[0].to.toFixed(1)}%`}</SvgText>
      <SvgText x={width - 2} y={height - 2} fontSize={9} fill={C.faint} fontFamily={FONT.mono} textAnchor="end">{`≥${d.bins[d.bins.length - 1].from.toFixed(1)}%`}</SvgText>
    </Svg>
  );
}

export function DistributionPanel({ symbol, width }: { symbol: string; width: number }) {
  const [state, setState] = useState<{ key: string; value: ReturnDistribution | null } | null>(null);
  useEffect(() => {
    let live = true;
    fetchCandlesCached(symbol, '2y')
      .then((r) => live && setState({ key: symbol, value: returnDistribution(r.candles) ?? null }))
      .catch(() => live && setState({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const v = state && state.key === symbol ? state.value : undefined;
  return (
    <Panel title="Daily moves" right={<Text style={s.faint}>2 years</Text>}>
      {v === undefined ? (
        <Loading label="Counting the days…" />
      ) : !v ? (
        <Text style={s.dim}>Not enough daily history.</Text>
      ) : (
        <>
          <Histogram d={v} width={width} />
          <Text style={[s.faint, { marginTop: 2 }]}>Bars: real days · line: a bell curve with the same spread</Text>
          <StatGrid
            cols={3}
            items={[
              ['Typical move', `±${v.sdPct.toFixed(2)}%`],
              ['Beyond 3σ', `${(v.beyond3sd.share * 100).toFixed(1)}%`, v.beyond3sd.share > v.beyond3sd.normal * 1.5 ? C.amber : undefined],
              ['Bell curve', `${(v.beyond3sd.normal * 100).toFixed(2)}%`],
              ['Skew', v.skew.toFixed(2)],
              ['Fat tails', v.kurtosis.toFixed(1)],
              ['Days', String(v.days)],
            ]}
          />
          <View style={{ marginTop: 6 }}>
            <Text style={[s.dim, { lineHeight: 18 }]}>{v.sentence}</Text>
          </View>
        </>
      )}
    </Panel>
  );
}
