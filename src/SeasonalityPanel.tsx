// Seasonality: each calendar month's average return as a bar, the current month highlighted, with the
// sentence that says whether the pattern is beyond chance. Indices use Investing.com's ten years
// through the Glintick server; stocks (or no server) use Yahoo's monthly history.
import React, { useEffect, useState } from 'react';
import { Text } from 'react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { fetchCandlesCached } from './cache';
import type { Candle } from './api';
import { SERVER_HISTORY_INDICES } from './market';
import { seasonality, type Seasonality } from './seasonality';
import { fetchIndexHistory, indexHistoryAvailable } from './server';
import { MonthGrid } from './MonthGrid';
import { C, FONT, Loading, Panel, Seg, s } from './ui';

export async function loadSeasonalityCandles(symbol: string): Promise<{ candles: Candle[]; source: string }> {
  if ((SERVER_HISTORY_INDICES as readonly string[]).includes(symbol) && indexHistoryAvailable()) {
    const c = await fetchIndexHistory(symbol, 10).catch(() => [] as Candle[]);
    if (c.length > 500) return { candles: c, source: 'Investing.com' };
  }
  const r = await fetchCandlesCached(symbol, 'max');
  return { candles: r.candles, source: 'Yahoo' };
}

export function SeasonalityChart({ data, width, month }: { data: Seasonality; width: number; month: number }) {
  const h = 120;
  const top = 14, bottom = 16;
  const vals = data.months.map((m) => (Number.isFinite(m.mean) ? m.mean : 0));
  const amp = Math.max(0.5, ...vals.map(Math.abs));
  const mid = top + (h - top - bottom) / 2;
  const y = (v: number) => mid - (v / amp) * ((h - top - bottom) / 2);
  const bw = width / 12;
  return (
    <Svg width={width} height={h} accessibilityLabel={`Average return by month: ${data.months.map((m) => `${m.label} ${Number.isFinite(m.mean) ? m.mean.toFixed(1) : 'n/a'}%`).join(', ')}`}>
      <Line x1={0} x2={width} y1={mid} y2={mid} stroke={C.lineStrong} strokeWidth={1} />
      {data.months.map((m, i) => {
        const v = vals[i];
        const color = v >= 0 ? C.up : C.down;
        return (
          <React.Fragment key={m.label}>
            <Rect x={i * bw + 3} y={Math.min(y(v), mid)} width={bw - 6} height={Math.max(1, Math.abs(y(v) - mid))} fill={color} opacity={i === month ? 1 : 0.45} />
            <SvgText x={i * bw + bw / 2} y={h - 3} fontSize={9} fill={i === month ? C.text : C.faint} textAnchor="middle" fontFamily={FONT.mono}>
              {m.label[0]}
            </SvgText>
          </React.Fragment>
        );
      })}
      <SvgText x={2} y={10} fontSize={9} fill={C.faint} fontFamily={FONT.mono}>{`±${amp.toFixed(1)}%`}</SvgText>
    </Svg>
  );
}

export function SeasonalityPanel({ symbol, width, title = 'Seasonality' }: { symbol: string; width: number; title?: string }) {
  const [state, setState] = useState<{ key: string; value: Seasonality | null; source?: string } | null>(null);
  const [view, setView] = useState<'avg' | 'grid'>('avg');
  // The current month in Indian time, fixed when the panel opens.
  const [month] = useState(() => new Date(Date.now() + 5.5 * 3600_000).getUTCMonth());
  useEffect(() => {
    let live = true;
    loadSeasonalityCandles(symbol)
      .then(({ candles, source }) => live && setState({ key: symbol, value: seasonality(candles), source }))
      .catch(() => live && setState({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const v = state && state.key === symbol ? state.value : undefined;
  return (
    <Panel title={title} right={v?.from ? <Text style={s.faint}>{`${v.from.slice(-4)}–${v.to?.slice(-4)}`}</Text> : undefined}>
      {v === undefined ? (
        <Loading label="Measuring each month…" />
      ) : !v || v.history.length < 24 ? (
        <Text style={s.dim}>Not enough monthly history for seasonality.</Text>
      ) : (
        <>
          <Seg options={[['avg', 'By month'], ['grid', 'Every month']] as const} value={view} onChange={setView} style={{ marginBottom: 8 }} />
          {view === 'avg' ? <SeasonalityChart data={v} width={width} month={month} /> : <MonthGrid history={v.history} width={width} />}
          <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{v.sentence}</Text>
          <Text style={[s.faint, { marginTop: 4 }]}>{`Average return per calendar month · source: ${state?.source}`}</Text>
        </>
      )}
    </Panel>
  );
}
