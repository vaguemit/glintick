import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, GestureResponderEvent } from 'react-native';
import Svg, { Path, Rect, Line, Defs, LinearGradient, Stop, Text as SvgText } from 'react-native-svg';
import { Candle, Snapshot, compact, fmt, pct } from './api';
import { Series, bollinger, ema, macd, rsi, sma } from './indicators';
import { C, heat, num, s } from './ui';
import { haptic } from './haptics';
import { label as displayLabel, ticker } from './market';

export type Overlays = { sma20: boolean; sma50: boolean; sma200: boolean; ema20?: boolean; bb: boolean; volume: boolean };
export type TargetLine = { price: number; label: string; op: 'above' | 'below' };
export type CompareInput = { symbol: string; candles: Candle[]; color?: string };

const path = (vals: Series, x: (i: number) => number, y: (v: number) => number) => {
  let d = '';
  let pen = false;
  vals.forEach((v, i) => {
    if (v == null) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    pen = true;
  });
  return d;
};

const timeLabel = (t: number, intraday: boolean) => {
  const d = new Date(t * 1000);
  return intraday
    ? d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
};

/** Align a comparison candle series to primary timestamps via two-pointer lookup. */
function alignPercentSeries(primary: Candle[], compare: Candle[]): Series {
  if (!primary.length || !compare.length) return [];
  const base = compare[0].c;
  if (!(base > 0)) return primary.map(() => null);
  let j = 0;
  return primary.map((c) => {
    while (j + 1 < compare.length && compare[j + 1].t <= c.t) j++;
    return ((compare[j].c - base) / base) * 100;
  });
}

/** Main price chart. Drag a finger across it to read any point. Supports % comparison & alert target lines. */
export function PriceChart({
  candles, width, height, mode, overlays, base, intraday, history, targets, compare,
}: {
  candles: Candle[]; width: number; height: number; mode: 'line' | 'candle'; overlays: Overlays; base?: number; intraday: boolean;
  /** extra earlier candles so long moving averages have warm-up data */
  history?: Candle[];
  targets?: TargetLine[];
  compare?: CompareInput | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const isCompare = Boolean(compare && compare.candles.length >= 2);
  const volH = overlays.volume && !isCompare ? Math.round(height * 0.18) : 0;
  const axisW = 54;
  const plotW = width - axisW;
  const priceH = height - volH - 18;

  const calc = useMemo(() => {
    if (isCompare) {
      const baseP = candles[0]?.c || 1;
      const mainPct = candles.map((c) => ((c.c - baseP) / baseP) * 100);
      const cmpPct = compare ? alignPercentSeries(candles, compare.candles) : [];
      return { s20: null, s50: null, s200: null, e20: null, bb: null, mainPct, cmpPct };
    }
    const all = [...(history ?? []), ...candles];
    const off = all.length - candles.length;
    const closes = all.map((c) => c.c);
    const cut = (sr: Series) => sr.slice(off);
    return {
      s20: overlays.sma20 ? cut(sma(closes, 20)) : null,
      s50: overlays.sma50 ? cut(sma(closes, 50)) : null,
      s200: overlays.sma200 ? cut(sma(closes, 200)) : null,
      e20: overlays.ema20 ? cut(ema(closes, 20)) : null,
      bb: overlays.bb ? (() => { const b = bollinger(closes); return { u: cut(b.upper), l: cut(b.lower), m: cut(b.mid) }; })() : null,
      mainPct: null,
      cmpPct: null,
    };
  }, [candles, history, overlays, isCompare, compare]);

  if (candles.length < 2) return <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}><Text style={s.dim}>No chart data</Text></View>;

  const vals: number[] = [];
  if (isCompare && calc.mainPct && calc.cmpPct) {
    vals.push(0);
    calc.mainPct.forEach((v) => vals.push(v));
    calc.cmpPct.forEach((v) => v != null && vals.push(v));
  } else {
    candles.forEach((c) => vals.push(mode === 'candle' ? c.h : c.c, mode === 'candle' ? c.l : c.c));
    [calc.s20, calc.s50, calc.s200, calc.e20, calc.bb?.u, calc.bb?.l].forEach((sr) => sr?.forEach((v) => v != null && vals.push(v)));
    if (base != null) vals.push(base);
    targets?.forEach((t) => vals.push(t.price));
  }

  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const pad = (max - min) * 0.06 || 1;
  const lo = min - pad;
  const hi = max + pad;
  const n = candles.length;
  const step = plotW / n;
  const x = (i: number) => i * step + step / 2;
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (priceH - 8);
  const first = candles[0].c;
  const lastC = candles[n - 1].c;
  const ref = base ?? first;
  const color = lastC >= ref ? C.up : C.down;
  const maxV = Math.max(...candles.map((c) => c.v)) || 1;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + (hi - lo) * (1 - f));
  const onTouch = (e: GestureResponderEvent) => {
    const i = Math.floor(e.nativeEvent.locationX / step);
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover != null ? candles[hover] : null;
  const linePath = isCompare && calc.mainPct
    ? calc.mainPct.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
    : candles.map((c, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(c.c).toFixed(1)}`).join(' ');

  const hoverMainVal = hover != null && isCompare && calc.mainPct ? calc.mainPct[hover] : h?.c;
  const hoverCmpVal = hover != null && isCompare && calc.cmpPct ? calc.cmpPct[hover] : null;

  return (
    <View>
      <View style={[s.between, { height: 20, marginBottom: 2 }]}>
        {h ? (
          isCompare ? (
            <Text style={[num, { fontSize: 11, color: C.dim }]} numberOfLines={1}>
              <Text style={{ color: C.amber }}>{timeLabel(h.t, intraday)}  </Text>
              <Text style={{ color }}>{pct(hoverMainVal ?? undefined)}</Text>
              {compare ? <Text style={{ color: compare.color ?? C.blue }}>  vs {displayLabel(compare.symbol)} {pct(hoverCmpVal ?? undefined)}</Text> : null}
            </Text>
          ) : (
            <Text style={[num, { fontSize: 11, color: C.dim }]} numberOfLines={1}>
              <Text style={{ color: C.amber }}>{timeLabel(h.t, intraday)}  </Text>
              O {fmt(h.o)} H {fmt(h.h)} L {fmt(h.l)} <Text style={{ color: C.text }}>C {fmt(h.c)}</Text>  V {compact(h.v)}
            </Text>
          )
        ) : (
          <Text style={[s.faint]} numberOfLines={1}>
            {isCompare && compare ? `Comparing % move vs ${displayLabel(compare.symbol)} — drag to inspect` : 'Touch and drag the chart to inspect'}
          </Text>
        )}
      </View>
      <View
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          haptic.tap();
          onTouch(e);
        }}
        onResponderMove={onTouch}
        onResponderRelease={() => setHover(null)}
        onResponderTerminate={() => setHover(null)}
        accessible
        accessibilityLabel={`Price chart, ${candles.length} points, from ${fmt(candles[0].c)} to ${fmt(candles[n - 1].c)}, ${lastC >= ref ? 'up' : 'down'} ${fmt(Math.abs(((lastC - ref) / ref) * 100))} percent`}
      >
        <Svg width={width} height={height - 18}>
          <Defs>
            <LinearGradient id="pc" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={color} stopOpacity="0.25" />
              <Stop offset="1" stopColor={color} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          {ticks.map((t, i) => (
            <React.Fragment key={i}>
              <Line x1={0} x2={plotW} y1={y(t)} y2={y(t)} stroke={C.line} strokeWidth={0.6} />
              <SvgText x={width - 2} y={y(t) + 3} fontSize={9} fill={C.faint} textAnchor="end" fontFamily="monospace">
                {isCompare ? `${t >= 0 ? '+' : ''}${t.toFixed(1)}%` : fmt(t)}
              </SvgText>
            </React.Fragment>
          ))}
          {isCompare ? (
            <Line x1={0} x2={plotW} y1={y(0)} y2={y(0)} stroke={C.dim} strokeWidth={0.8} strokeDasharray="3,4" />
          ) : (
            base != null && <Line x1={0} x2={plotW} y1={y(base)} y2={y(base)} stroke={C.dim} strokeWidth={0.8} strokeDasharray="3,4" />
          )}

          {!isCompare && targets?.map((t, idx) => {
            const ty = y(t.price);
            const col = t.op === 'above' ? C.up : C.amber;
            return (
              <React.Fragment key={`tg${idx}`}>
                <Line x1={0} x2={plotW} y1={ty} y2={ty} stroke={col} strokeWidth={1} strokeDasharray="4,3" opacity={0.85} />
                <Rect x={plotW + 2} y={ty - 7} width={axisW - 3} height={14} rx={3} fill="rgba(22,28,36,0.95)" stroke={col} strokeWidth={0.8} />
                <SvgText x={width - 4} y={ty + 3} fontSize={8.5} fill={col} textAnchor="end" fontFamily="monospace">{fmt(t.price)}</SvgText>
              </React.Fragment>
            );
          })}

          {!isCompare && calc.bb && (
            <>
              <Path d={`${path(calc.bb.u, x, y)}`} stroke="#7e57c2" strokeWidth={1} fill="none" opacity={0.8} />
              <Path d={`${path(calc.bb.l, x, y)}`} stroke="#7e57c2" strokeWidth={1} fill="none" opacity={0.8} />
              <Path d={`${path(calc.bb.m, x, y)}`} stroke="#7e57c2" strokeWidth={0.8} strokeDasharray="2,3" fill="none" opacity={0.6} />
            </>
          )}
          {isCompare || mode === 'line' ? (
            <>
              {!isCompare && <Path d={`${linePath} L${x(n - 1)},${priceH} L${x(0)},${priceH} Z`} fill="url(#pc)" />}
              <Path d={linePath} stroke={color} strokeWidth={1.8} fill="none" />
              {isCompare && calc.cmpPct && (
                <Path d={path(calc.cmpPct, x, y)} stroke={compare?.color ?? C.blue} strokeWidth={1.6} fill="none" />
              )}
            </>
          ) : (
            candles.map((c, i) => {
              const up = c.c >= c.o;
              const col = up ? C.up : C.down;
              const bw = Math.max(1, step * 0.65);
              const top = y(Math.max(c.o, c.c));
              const bh = Math.max(1, Math.abs(y(c.o) - y(c.c)));
              return (
                <React.Fragment key={i}>
                  <Line x1={x(i)} x2={x(i)} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={1} />
                  <Rect x={x(i) - bw / 2} y={top} width={bw} height={bh} fill={col} opacity={up ? 0.9 : 1} />
                </React.Fragment>
              );
            })
          )}
          {calc.s20 && <Path d={path(calc.s20, x, y)} stroke={C.blue} strokeWidth={1.2} fill="none" />}
          {calc.e20 && <Path d={path(calc.e20, x, y)} stroke="#26c6da" strokeWidth={1.2} strokeDasharray="3,2" fill="none" />}
          {calc.s50 && <Path d={path(calc.s50, x, y)} stroke={C.amber} strokeWidth={1.2} fill="none" />}
          {calc.s200 && <Path d={path(calc.s200, x, y)} stroke="#e91e63" strokeWidth={1.2} fill="none" />}
          {!isCompare && overlays.volume &&
            candles.map((c, i) => (
              <Rect key={`v${i}`} x={x(i) - Math.max(0.5, step * 0.35)} width={Math.max(1, step * 0.7)} y={priceH + volH - (c.v / maxV) * volH} height={(c.v / maxV) * volH} fill={c.c >= c.o ? C.up : C.down} opacity={0.35} />
            ))}
          {h && hover != null && hoverMainVal != null && (
            <>
              <Line x1={x(hover)} x2={x(hover)} y1={0} y2={priceH + volH} stroke={C.amber} strokeWidth={0.8} strokeDasharray="3,3" />
              <Line x1={0} x2={plotW} y1={y(hoverMainVal)} y2={y(hoverMainVal)} stroke={C.amber} strokeWidth={0.6} strokeDasharray="3,3" />
              <Rect x={plotW + 1} y={y(hoverMainVal) - 8} width={axisW - 2} height={16} rx={3} fill={C.amber} />
              <SvgText x={width - 3} y={y(hoverMainVal) + 3} fontSize={9.5} fill="#1a1200" fontWeight="bold" textAnchor="end" fontFamily="monospace">
                {isCompare ? `${hoverMainVal >= 0 ? '+' : ''}${hoverMainVal.toFixed(1)}%` : fmt(hoverMainVal)}
              </SvgText>
            </>
          )}
        </Svg>
      </View>
    </View>
  );
}

/** RSI or MACD sub-pane. */
export function IndicatorPane({ closes, kind, width, height = 90 }: { closes: number[]; kind: 'rsi' | 'macd'; width: number; height?: number }) {
  const data = useMemo(() => (kind === 'rsi' ? { r: rsi(closes) } : { m: macd(closes) }), [closes, kind]);
  const n = closes.length;
  if (n < 30) return null;
  const x = (i: number) => (i / (n - 1)) * (width - 54);
  if (data.r) {
    const y = (v: number) => 4 + (1 - v / 100) * (height - 8);
    const lastV = data.r[n - 1];
    return (
      <View>
        <Text style={[s.faint, { marginBottom: 2 }]}>RSI 14 · <Text style={[num, { color: lastV != null && lastV > 70 ? C.down : lastV != null && lastV < 30 ? C.up : C.text }]}>{fmt(lastV ?? undefined, 1)}</Text></Text>
        <Svg width={width} height={height}>
          <Rect x={0} y={y(70)} width={width - 54} height={y(30) - y(70)} fill="rgba(77,163,255,0.07)" />
          {[30, 50, 70].map((l) => (
            <React.Fragment key={l}>
              <Line x1={0} x2={width - 54} y1={y(l)} y2={y(l)} stroke={C.line} strokeDasharray={l === 50 ? '2,3' : undefined} />
              <SvgText x={width - 2} y={y(l) + 3} fontSize={9} fill={C.faint} textAnchor="end" fontFamily="monospace">{l}</SvgText>
            </React.Fragment>
          ))}
          <Path d={path(data.r, x, y)} stroke={C.blue} strokeWidth={1.3} fill="none" />
        </Svg>
      </View>
    );
  }
  const m = data.m!;
  const vals = [...m.line, ...m.signal, ...m.hist].filter((v): v is number => v != null);
  const lim = Math.max(...vals.map(Math.abs)) || 1;
  const y = (v: number) => height / 2 - (v / lim) * (height / 2 - 4);
  const bw = Math.max(1, (width - 54) / n - 0.5);
  return (
    <View>
      <Text style={[s.faint, { marginBottom: 2 }]}>
        MACD 12,26,9 · <Text style={[num, { color: C.blue }]}>{fmt(m.line[n - 1] ?? undefined)}</Text> / <Text style={[num, { color: C.amber }]}>{fmt(m.signal[n - 1] ?? undefined)}</Text>
      </Text>
      <Svg width={width} height={height}>
        <Line x1={0} x2={width - 54} y1={height / 2} y2={height / 2} stroke={C.line} />
        {m.hist.map((v, i) => (v == null ? null : <Rect key={i} x={x(i) - bw / 2} width={bw} y={Math.min(y(v), height / 2)} height={Math.abs(y(v) - height / 2)} fill={v >= 0 ? C.up : C.down} opacity={0.5} />))}
        <Path d={path(m.line, x, y)} stroke={C.blue} strokeWidth={1.2} fill="none" />
        <Path d={path(m.signal, x, y)} stroke={C.amber} strokeWidth={1.2} fill="none" />
      </Svg>
    </View>
  );
}

/** Grouped vertical bars, e.g. revenue vs net income per year. */
export function Bars({ groups, series, width, height = 150, currency }: { groups: string[]; series: { name: string; color: string; values: (number | undefined)[] }[]; width: number; height?: number; currency?: string }) {
  const all = series.flatMap((x) => x.values).filter((v): v is number => v != null);
  if (!all.length) return null;
  const max = Math.max(...all, 0);
  const min = Math.min(...all, 0);
  const span = max - min || 1;
  const gw = width / groups.length;
  const bw = Math.min(26, (gw * 0.7) / series.length);
  const top = 14;
  const plotH = height - top - 18;
  const y = (v: number) => top + ((max - v) / span) * plotH;
  return (
    <View>
      <View style={[s.row, { gap: 14, marginBottom: 6 }]}>
        {series.map((x) => (
          <View key={x.name} style={s.row}>
            <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: x.color, marginRight: 5 }} />
            <Text style={s.dim}>{x.name}</Text>
          </View>
        ))}
      </View>
      <Svg width={width} height={height}>
        <Line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke={C.line} />
        {groups.map((g, gi) => {
          const x0 = gi * gw + (gw - bw * series.length) / 2;
          return (
            <React.Fragment key={g}>
              {series.map((sr, si) => {
                const v = sr.values[gi];
                if (v == null) return null;
                return (
                  <React.Fragment key={sr.name}>
                    <Rect x={x0 + si * bw} y={Math.min(y(v), y(0))} width={bw - 2} height={Math.max(1, Math.abs(y(v) - y(0)))} rx={2} fill={sr.color} />
                    {si === 0 && <SvgText x={x0 + (bw * series.length) / 2} y={Math.min(y(v), y(0)) - 3} fontSize={8.5} fill={C.dim} textAnchor="middle" fontFamily="monospace">{compact(v, currency).replace(/^[^\d-]+/, '')}</SvgText>}
                  </React.Fragment>
                );
              })}
              <SvgText x={gi * gw + gw / 2} y={height - 4} fontSize={10} fill={C.dim} textAnchor="middle">{g}</SvgText>
            </React.Fragment>
          );
        })}
      </Svg>
    </View>
  );
}

export type HeatTile = {
  symbol: string;
  weight: number;
  changePct: number;
  subtitle?: string;
};

/** Weighted tile map (market cap or portfolio allocation), coloured by move %. */
export function WeightedHeatmap({ items, width, onPress }: { items: HeatTile[]; width: number; onPress: (sym: string) => void }) {
  const sorted = [...items].sort((a, b) => b.weight - a.weight);
  const gap = 3;
  const tier = (i: number) => (i < 4 ? 3 : i < 16 ? 4 : 5);
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -gap / 2 }}>
      {sorted.map((q, i) => {
        const per = sorted.length <= 3 ? sorted.length : tier(i);
        const w = (width + gap) / per - gap;
        const h = per <= 3 ? 64 : per === 4 ? 52 : 44;
        return (
          <Pressable key={q.symbol} onPress={() => onPress(q.symbol)} style={{ width: w, height: h, margin: gap / 2, borderRadius: 5, backgroundColor: heat(q.changePct), padding: 5, justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontWeight: '800', fontSize: per <= 3 ? 12 : per === 4 ? 10 : 9, letterSpacing: per === 5 ? -0.3 : 0 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{ticker(q.symbol)}</Text>
            <Text style={[num, { color: 'rgba(255,255,255,0.9)', fontSize: per <= 3 ? 12 : 10 }]}>
              {q.changePct >= 0 ? '+' : ''}{q.changePct.toFixed(2)}%
            </Text>
            {q.subtitle ? (
              <Text style={[num, { color: 'rgba(255,255,255,0.72)', fontSize: 9 }]} numberOfLines={1}>{q.subtitle}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Market-cap weighted tile map (tile width tier by market cap), coloured by day move. */
export function Heatmap({ snaps, width, onPress }: { snaps: Snapshot[]; width: number; onPress: (sym: string) => void }) {
  const items: HeatTile[] = snaps.map((s) => ({
    symbol: s.symbol,
    weight: s.marketCap ?? 0,
    changePct: s.changePct,
  }));
  return <WeightedHeatmap items={items} width={width} onPress={onPress} />;
}

/** Advance / decline bar. */
export function Breadth({ up, down, flat }: { up: number; down: number; flat: number }) {
  const total = up + down + flat || 1;
  return (
    <View>
      <View style={{ flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: C.line }}>
        <View style={{ flex: up / total, backgroundColor: C.up }} />
        <View style={{ flex: flat / total, backgroundColor: C.faint }} />
        <View style={{ flex: down / total, backgroundColor: C.down }} />
      </View>
      <View style={[s.between, { marginTop: 6 }]}>
        <Text style={[num, { color: C.up, fontSize: 12 }]}>▲ {up} advancing</Text>
        {flat ? <Text style={[num, s.dim]}>{flat} flat</Text> : null}
        <Text style={[num, { color: C.down, fontSize: 12 }]}>{down} declining ▼</Text>
      </View>
    </View>
  );
}

/** Semicircle-free score gauge: a 0-100 bar with zones. */
export function ScoreBar({ score }: { score: number }) {
  const col = score >= 65 ? C.up : score <= 35 ? C.down : C.amber;
  return (
    <View>
      <View style={s.between}>
        <Text style={[num, { color: col, fontSize: 34, fontWeight: '800' }]}>{score}</Text>
        <Text style={{ color: col, fontWeight: '800', fontSize: 15 }}>{score >= 65 ? 'BULLISH' : score <= 35 ? 'BEARISH' : 'NEUTRAL'}</Text>
      </View>
      <View style={{ flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 4 }}>
        <View style={{ flex: 35, backgroundColor: 'rgba(255,77,79,0.45)' }} />
        <View style={{ flex: 30, backgroundColor: 'rgba(255,176,0,0.45)' }} />
        <View style={{ flex: 35, backgroundColor: 'rgba(0,193,118,0.45)' }} />
      </View>
      <View style={{ position: 'absolute', left: `${score}%`, bottom: -3, marginLeft: -2, width: 4, height: 12, backgroundColor: '#fff', borderRadius: 2 }} />
    </View>
  );
}
