// Technicals → Volatility cone: today's realised volatility per window, drawn against the range that
// window has covered over the last two years (min–max line, 25–75% box, median tick, today's dot).
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, Line, Rect } from 'react-native-svg';
import { fetchCandlesCached } from './cache';
import { volCone, type VolCone } from './volCone';
import { C, Loading, Panel, num, s } from './ui';

export function VolConeChart({ cone, width }: { cone: VolCone; width: number }) {
  const labelW = 44;
  const valW = 52;
  const w = Math.max(80, width - labelW - valW);
  const hi = Math.max(...cone.rows.map((r) => r.max)) * 1.05;
  const x = (v: number) => (v / hi) * w;
  return (
    <View>
      {cone.rows.map((r) => (
        <View key={r.window} style={[s.row, { height: 24 }]} accessible accessibilityLabel={`${r.window}-day volatility ${r.now}%, ${r.percentile}th percentile; range ${r.min} to ${r.max}%, middle half ${r.p25} to ${r.p75}%.`}>
          <Text style={[num, { color: C.dim, fontSize: 11, width: labelW }]}>{`${r.window}d`}</Text>
          <Svg width={w} height={24}>
            <Line x1={x(r.min)} x2={x(r.max)} y1={12} y2={12} stroke={C.lineStrong} strokeWidth={1} />
            <Rect x={x(r.p25)} y={7} width={Math.max(1, x(r.p75) - x(r.p25))} height={10} fill={C.lineStrong} opacity={0.7} />
            <Line x1={x(r.median)} x2={x(r.median)} y1={5} y2={19} stroke={C.text} strokeWidth={1} />
            <Circle cx={x(r.now)} cy={12} r={4} fill={r.percentile > 80 ? C.down : r.percentile < 20 ? C.blue : C.amber} />
          </Svg>
          <Text style={[num, { color: C.text, fontSize: 11, width: valW, textAlign: 'right' }]}>{`${r.now}%`}</Text>
        </View>
      ))}
      <Text style={[s.faint, { marginTop: 4, lineHeight: 16 }]}>Line: lowest to highest over the period · box: middle half · tick: median · dot: today. Annualised.</Text>
    </View>
  );
}

export function VolConePanel({ symbol, width }: { symbol: string; width: number }) {
  const [cone, setCone] = useState<{ key: string; value: VolCone | null } | null>(null);
  useEffect(() => {
    let live = true;
    fetchCandlesCached(symbol, '2y')
      .then((r) => live && setCone({ key: symbol, value: volCone(r.candles) }))
      .catch(() => live && setCone({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const v = cone && cone.key === symbol ? cone.value : undefined;
  return (
    <Panel title="Volatility cone" right={<Text style={s.faint}>2 years</Text>}>
      {v === undefined ? (
        <Loading label="Measuring volatility…" />
      ) : !v || !v.rows.length ? (
        <Text style={s.dim}>Not enough history to build a volatility cone.</Text>
      ) : (
        <>
          <VolConeChart cone={v} width={width} />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{v.sentence}</Text>
        </>
      )}
    </Panel>
  );
}
