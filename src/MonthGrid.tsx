// A year-by-month grid of monthly returns (the calendar view of seasonality): one row per year, one
// cell per month, green up and red down, shaded by size. Newest year on top.
import React from 'react';
import { Text, View } from 'react-native';
import { MONTHS } from './seasonality';
import { C, num, s } from './ui';

export function monthCellColor(pct: number, amp: number): { bg: string; opacity: number } {
  const k = Math.min(1, Math.abs(pct) / Math.max(0.1, amp));
  return { bg: pct >= 0 ? C.up : C.down, opacity: 0.15 + 0.75 * k };
}

export function MonthGrid({ history, width, maxYears = 10 }: { history: { year: number; month: number; pct: number }[]; width: number; maxYears?: number }) {
  const years = [...new Set(history.map((h) => h.year))].sort((a, b) => b - a).slice(0, maxYears);
  if (!years.length) return null;
  const by = new Map(history.map((h) => [`${h.year}-${h.month}`, h.pct]));
  const amp = Math.max(...history.filter((h) => years.includes(h.year)).map((h) => Math.abs(h.pct)), 1) * 0.6;
  const labelW = 34;
  const cell = Math.min(26, Math.max(14, Math.floor((width - labelW) / 12) - 2));
  return (
    <View accessibilityLabel={`Monthly returns, ${years[years.length - 1]} to ${years[0]}`}>
      <View style={[s.row, { marginLeft: labelW }]}>
        {MONTHS.map((m) => (
          <Text key={m} style={[num, { width: cell + 2, fontSize: 9, color: C.faint, textAlign: 'center' }]}>{m[0]}</Text>
        ))}
      </View>
      {years.map((y) => (
        <View key={y} style={[s.row, { marginTop: 2 }]}>
          <Text style={[num, { width: labelW, fontSize: 10, color: C.dim }]}>{y}</Text>
          {MONTHS.map((m, i) => {
            const v = by.get(`${y}-${i}`);
            if (v == null) return <View key={m} style={{ width: cell, height: cell * 0.8, marginRight: 2 }} />;
            const { bg, opacity } = monthCellColor(v, amp);
            return (
              <View key={m} accessible accessibilityLabel={`${m} ${y}: ${v.toFixed(1)}%`} style={{ width: cell, height: cell * 0.8, marginRight: 2, backgroundColor: bg, opacity }} />
            );
          })}
        </View>
      ))}
    </View>
  );
}
