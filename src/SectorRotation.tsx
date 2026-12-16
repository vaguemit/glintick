// Sector rotation map: each NSE sector's relative strength against the Nifty 50, as trend (x) and
// momentum (y), with a 10-week tail. Quadrants: leading, weakening, lagging, improving.
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { haptic } from './haptics';
import { QUADRANT_TEXT, rotationSentence, type Quadrant, type SectorRotation } from './rotation';
import { ROTATION_BENCH, useSectorRotation } from './rotationData';
import { C, FONT, Loading, Panel, Press, T, TextButton, num, s } from './ui';

export const QUADRANT_COLOR: Record<Quadrant, string> = { leading: C.up, weakening: C.amber, lagging: C.down, improving: C.blue };
const sgn = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}`;

export function RotationMap({ data, width, height = 240 }: { data: SectorRotation[]; width: number; height?: number }) {
  // Scale to today's dots (tails can wander far); tail points beyond the edge are pinned to it.
  const maxX = Math.max(1, ...data.map((d) => Math.abs(d.trend))) * 1.35;
  const maxY = Math.max(0.5, ...data.map((d) => Math.abs(d.momentum))) * 1.35;
  const clampTo = (v: number, m: number) => Math.max(-m, Math.min(m, v));
  const x = (v: number) => width / 2 + (clampTo(v, maxX) / maxX) * (width / 2 - 8);
  const y = (v: number) => height / 2 - (clampTo(v, maxY) / maxY) * (height / 2 - 8);
  // Nudge labels that would sit on top of each other.
  const placed: { x: number; y: number }[] = [];
  const labelY = (lx: number, ly: number) => {
    let yy = ly;
    while (placed.some((p) => Math.abs(p.x - lx) < 48 && Math.abs(p.y - yy) < 11)) yy += 11;
    placed.push({ x: lx, y: yy });
    return yy;
  };
  const corner = (q: Quadrant, cx: number, cy: number, anchor: 'start' | 'end') => (
    <SvgText x={cx} y={cy} fill={QUADRANT_COLOR[q]} fontSize={10} fontWeight="700" fontFamily={FONT.monoBold} textAnchor={anchor} opacity={0.8}>
      {q.toUpperCase()}
    </SvgText>
  );
  return (
    <View accessible accessibilityLabel={`Sector rotation map. ${data.map((d) => `${d.label} ${d.quadrant}`).join(', ')}.`}>
      <Svg width={width} height={height}>
        <Rect x={width / 2} y={0} width={width / 2} height={height / 2} fill={C.up} opacity={0.05} />
        <Rect x={0} y={height / 2} width={width / 2} height={height / 2} fill={C.down} opacity={0.05} />
        <Line x1={width / 2} x2={width / 2} y1={0} y2={height} stroke={C.lineStrong} strokeWidth={1} />
        <Line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke={C.lineStrong} strokeWidth={1} />
        {corner('improving', 6, 14, 'start')}
        {corner('leading', width - 6, 14, 'end')}
        {corner('lagging', 6, height - 6, 'start')}
        {corner('weakening', width - 6, height - 6, 'end')}
        {data.map((d) => (
          <Polyline
            key={`t${d.symbol}`}
            points={[...d.tail.map((p) => `${x(p.trend)},${y(p.momentum)}`)].join(' ')}
            fill="none"
            stroke={QUADRANT_COLOR[d.quadrant]}
            strokeOpacity={0.45}
            strokeWidth={1.2}
          />
        ))}
        {data.map((d) => (
          <React.Fragment key={d.symbol}>
            <Circle cx={x(d.trend)} cy={y(d.momentum)} r={4} fill={QUADRANT_COLOR[d.quadrant]} />
            <SvgText x={x(d.trend) + 6} y={labelY(x(d.trend) + 6, y(d.momentum) + 3)} fill={C.text} fontSize={10} fontFamily={FONT.mono}>
              {d.label}
            </SvgText>
          </React.Fragment>
        ))}
      </Svg>
      <View style={[s.between, { marginTop: 2 }]}>
        <Text style={s.faint}>← weaker than its trend · stronger →</Text>
        <Text style={s.faint}>↑ gaining</Text>
      </View>
    </View>
  );
}

export function RotationList({ data, mono }: { data: SectorRotation[]; mono?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View>
      {data.map((d) => (
        <Press
          key={d.symbol}
          onPress={() => {
            haptic.tap();
            setOpen(open === d.symbol ? null : d.symbol);
          }}
          accessibilityLabel={rotationSentence(d, ROTATION_BENCH.label)}
          style={{ paddingVertical: 6, minHeight: 44, justifyContent: 'center', borderTopWidth: 1, borderColor: C.line }}
        >
          <View style={[s.row, { gap: 8 }]}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: QUADRANT_COLOR[d.quadrant] }} />
            <Text style={[{ color: C.text, fontSize: T.caption + 1, fontWeight: '700', flex: 1 }, mono ? { fontFamily: num.fontFamily } : null]}>{d.label}</Text>
            <Text style={[num, { color: QUADRANT_COLOR[d.quadrant], fontSize: T.caption, width: 78 }]}>{d.quadrant}</Text>
            <Text style={[num, { color: C.dim, fontSize: T.caption, width: 96, textAlign: 'right' }]}>{`${sgn(d.trend)} / ${sgn(d.momentum)}`}</Text>
          </View>
          {open === d.symbol ? <Text style={[s.dim, { lineHeight: 18, marginTop: 4, marginLeft: 16 }]}>{rotationSentence(d, ROTATION_BENCH.label)}</Text> : null}
        </Press>
      ))}
    </View>
  );
}

export function SectorRotationPanel({ width }: { width: number }) {
  const rot = useSectorRotation();
  return (
    <Panel title="Sector rotation" right={<Text style={s.faint}>vs Nifty 50</Text>}>
      {rot.status === 'loading' ? (
        <Loading label="Reading sector histories…" />
      ) : rot.status === 'error' || !rot.value?.length ? (
        <View>
          <Text style={{ color: C.down, fontSize: T.caption }}>{rot.error ?? 'No sector history available right now.'}</Text>
          <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
            <TextButton icon="refresh" label="Try again" onPress={rot.reload} />
          </View>
        </View>
      ) : (
        <>
          <RotationMap data={rot.value} width={width} />
          <Text style={[s.faint, { marginTop: 6, marginBottom: 4, lineHeight: 16 }]}>
            Trend: relative strength vs its 50-day average. Momentum: its change over 10 sessions. Tails show the last 10 weeks. {Object.entries(QUADRANT_TEXT).map(([q, t]) => `${q[0].toUpperCase()}${q.slice(1)}: ${t}.`).join(' ')}
          </Text>
          <RotationList data={rot.value} />
          <Text style={[s.faint, { marginTop: 6, lineHeight: 16 }]}>A description of the past few weeks, not a forecast. Index history from Investing.com when the Glintick server is reachable.</Text>
        </>
      )}
    </Panel>
  );
}
