// Technicals → Price behaviour: opening gaps, up/down streaks and day-of-week averages from two years
// of daily bars. Each part is one plain sentence with its numbers; none of it is a forecast.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { fetchCandlesCached } from './cache';
import { gapStats, type GapStats } from './gaps';
import { streaks, type StreakStats } from './streaks';
import { weekdayReturns, type WeekdayStat } from './weekday';
import { C, Loading, Panel, num, s } from './ui';

type Behaviour = { gaps?: GapStats; streaks?: StreakStats; weekdays?: { rows: WeekdayStat[]; sentence: string } };

export function WeekdayBars({ rows }: { rows: WeekdayStat[] }) {
  const amp = Math.max(0.05, ...rows.map((r) => Math.abs(r.avgPct || 0)));
  return (
    <View style={[s.row, { gap: 6, marginTop: 6 }]}>
      {rows.map((r) => {
        const h = Math.max(2, (Math.abs(r.avgPct || 0) / amp) * 28);
        const up = (r.avgPct || 0) >= 0;
        return (
          <View key={r.day} style={{ flex: 1, alignItems: 'center' }} accessible accessibilityLabel={`${r.day}: average ${r.avgPct.toFixed(2)}%, up ${Math.round(r.upShare * 100)}% of ${r.sessions} sessions`}>
            <View style={{ height: 30, justifyContent: 'flex-end' }}>{up ? <View style={{ width: 14, height: h, backgroundColor: C.up, opacity: 0.7 }} /> : null}</View>
            <View style={{ height: 1, alignSelf: 'stretch', backgroundColor: C.lineStrong }} />
            <View style={{ height: 30 }}>{!up ? <View style={{ width: 14, height: h, backgroundColor: C.down, opacity: 0.7 }} /> : null}</View>
            <Text style={[num, { fontSize: 10, color: C.dim }]}>{r.day}</Text>
            <Text style={[num, { fontSize: 10, color: up ? C.up : C.down }]}>{`${up ? '+' : ''}${r.avgPct.toFixed(2)}`}</Text>
          </View>
        );
      })}
    </View>
  );
}

export function BehaviourPanel({ symbol }: { symbol: string }) {
  const [state, setState] = useState<{ key: string; value: Behaviour | null } | null>(null);
  useEffect(() => {
    let live = true;
    fetchCandlesCached(symbol, '2y')
      .then((r) => live && setState({ key: symbol, value: { gaps: gapStats(r.candles), streaks: streaks(r.candles), weekdays: weekdayReturns(r.candles) } }))
      .catch(() => live && setState({ key: symbol, value: null }));
    return () => {
      live = false;
    };
  }, [symbol]);
  const v = state && state.key === symbol ? state.value : undefined;
  return (
    <Panel title="Price behaviour" right={<Text style={s.faint}>2 years</Text>}>
      {v === undefined ? (
        <Loading label="Reading the sessions…" />
      ) : !v || (!v.gaps && !v.streaks && !v.weekdays) ? (
        <Text style={s.dim}>Not enough daily history.</Text>
      ) : (
        <View style={{ gap: 10 }}>
          {v.streaks ? (
            <View>
              <Text style={[s.faint, { marginBottom: 2 }]}>STREAKS</Text>
              <Text style={[s.dim, { lineHeight: 18 }]}>{v.streaks.sentence}</Text>
            </View>
          ) : null}
          {v.gaps ? (
            <View>
              <Text style={[s.faint, { marginBottom: 2 }]}>OPENING GAPS</Text>
              <Text style={[s.dim, { lineHeight: 18 }]}>{v.gaps.sentence}</Text>
            </View>
          ) : null}
          {v.weekdays ? (
            <View>
              <Text style={[s.faint, { marginBottom: 2 }]}>DAY OF THE WEEK</Text>
              <WeekdayBars rows={v.weekdays.rows} />
              <Text style={[s.dim, { lineHeight: 18, marginTop: 4 }]}>{v.weekdays.sentence}</Text>
            </View>
          ) : null}
        </View>
      )}
    </Panel>
  );
}
