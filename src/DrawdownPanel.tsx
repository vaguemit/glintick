// Technicals → Drawdowns: an underwater chart (how far below its running peak the price has been),
// the deepest falls with their recovery times, and one plain sentence. Uses five years of daily closes.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg';
import { fetchCandlesCached } from './cache';
import { drawdowns, type Drawdowns } from './drawdown';
import { C, FONT, Loading, Panel, num, s } from './ui';

export function UnderwaterChart({ data, width, height = 90 }: { data: Drawdowns; width: number; height?: number }) {
  const pts = data.underwater;
  if (pts.length < 2) return null;
  const lo = Math.min(-1, ...pts.map((p) => p.pct));
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * width;
  const y = (v: number) => 2 + (v / lo) * (height - 14);
  // Thin to about one point per pixel so long histories stay light.
  const step = Math.max(1, Math.floor(pts.length / width));
  const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  const d = `M0,${y(0)} ${thin.map((p) => `L${x(p.t).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' ')} L${width},${y(0)} Z`;
  return (
    <Svg width={width} height={height} accessibilityLabel={`Underwater chart: deepest ${lo.toFixed(1)}%, now ${data.current.pct.toFixed(1)}%`}>
      <Path d={d} fill={C.down} opacity={0.35} stroke={C.down} strokeWidth={1} />
      <Line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke={C.lineStrong} strokeWidth={1} />
      <SvgText x={2} y={height - 2} fontSize={9} fill={C.faint} fontFamily={FONT.mono}>{`${lo.toFixed(0)}%`}</SvgText>
    </Svg>
  );
}

export function DrawdownPanel({ symbol, width }: { symbol: string; width: number }) {
  const [state, setState] = useState<{ key: string; value: Drawdowns | null } | null>(null);
  useEffect(() => {
    let live = true;
    // 5y Yahoo bars are weekly; the 2y daily series gives day counts that mean trading days.
    fetchCandlesCached(symbol, '2y')
      .then((r) => live && setState({ key: symbol, value: drawdowns(r.candles) ?? null }))
      .catch(() => live && setState({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const v = state && state.key === symbol ? state.value : undefined;
  return (
    <Panel title="Drawdowns" right={<Text style={s.faint}>2 years</Text>}>
      {v === undefined ? (
        <Loading label="Finding the falls…" />
      ) : !v ? (
        <Text style={s.dim}>Not enough history.</Text>
      ) : (
        <>
          <UnderwaterChart data={v} width={width} />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{v.sentence}</Text>
          {v.worst.length ? (
            <View style={{ marginTop: 8 }}>
              <View style={[s.between, { paddingVertical: 2 }]}>
                <Text style={[s.faint, { flex: 1 }]}>From peak</Text>
                <Text style={[s.faint, { width: 56, textAlign: 'right' }]}>Fall</Text>
                <Text style={[s.faint, { width: 70, textAlign: 'right' }]}>Days down</Text>
                <Text style={[s.faint, { width: 70, textAlign: 'right' }]}>Days back</Text>
              </View>
              {v.worst.map((e) => (
                <View key={e.peakDate} style={[s.between, { paddingVertical: 2 }]}>
                  <Text style={[num, { flex: 1, color: C.dim, fontSize: 11 }]}>{e.peakDate}</Text>
                  <Text style={[num, { width: 56, textAlign: 'right', color: C.down, fontSize: 11 }]}>{`${e.depthPct.toFixed(1)}%`}</Text>
                  <Text style={[num, { width: 70, textAlign: 'right', color: C.dim, fontSize: 11 }]}>{e.fallDays}</Text>
                  <Text style={[num, { width: 70, textAlign: 'right', color: e.recoverDays == null ? C.amber : C.dim, fontSize: 11 }]}>{e.recoverDays ?? 'not yet'}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      )}
    </Panel>
  );
}
