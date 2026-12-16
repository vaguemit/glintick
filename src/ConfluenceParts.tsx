// Pieces shared by the Confluence panel (stock page) and the terminal: the cited narrative with its
// numbered sources, the 180-session score history chart, the coherence line and the track record.
import React, { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import type { ConfluenceHistory } from './confluence/history';
import { RESEARCH_CREDIT } from './credits';
import type { Narrative } from './confluence/narrative';
import { SCORECARD, extrasScorecardSentence, rangeScorecardSentence, scorecardSentence } from './confluence/scorecard';
import type { TimeframeAlignment } from './confluence/timeframes';
import type { Coherence, Direction } from './confluence/types';
import { haptic } from './haptics';
import { C, Press, T, TextButton, num, s } from './ui';

export const dirColor = (d: Direction) => (d === 'bullish' ? C.up : d === 'bearish' ? C.down : C.faint);

// ------------------------------------------------------------------ coherence
export function CoherenceLine({ c, compact }: { c: Coherence; compact?: boolean }) {
  const color = c.grade === 'A' ? C.text : c.grade === 'B' ? C.text : C.dim;
  return (
    <View accessible accessibilityLabel={`Coherence grade ${c.grade}, ${c.value} out of 100. ${c.sentence}`} style={[s.row, { alignItems: 'flex-start', gap: 10 }]}>
      <View style={{ minWidth: 34, paddingVertical: 2, paddingHorizontal: 6, borderRadius: 4, borderWidth: 1, borderColor: C.lineStrong, alignItems: 'center' }}>
        <Text style={[num, { color: C.amber, fontSize: T.caption + 1, fontWeight: '700' }]}>{c.grade}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ color, fontSize: T.caption + 1, fontWeight: '700' }}>
          Coherence <Text style={[num, { color: C.dim, fontWeight: '400' }]}>{c.value}/100</Text>
        </Text>
        {compact ? null : <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>{c.sentence}</Text>}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ cited narrative
/** Sentences with [n] marks, then the numbered sources (headlines link out). */
export function CitedNarrative({ narrative, sourcesOpen, mono }: { narrative: Narrative; sourcesOpen?: boolean; mono?: boolean }) {
  const [open, setOpen] = useState(Boolean(sourcesOpen));
  const used = new Set(narrative.sentences.flatMap((x) => x.cites));
  const facts = narrative.facts.filter((f) => used.has(f.id));
  const bodyFont = mono ? { fontFamily: num.fontFamily } : null;
  return (
    <View>
      {narrative.sentences.map((x, i) => (
        <Text key={i} style={[{ color: C.text, fontSize: mono ? T.caption + 1 : T.body, lineHeight: mono ? 19 : 21, marginBottom: 4 }, bodyFont]}>
          {x.text}
          <Text style={[num, { color: C.amber, fontSize: T.label }]} accessibilityLabel={`sources ${x.cites.join(', ')}`}>
            {` [${x.cites.join('][')}]`}
          </Text>
        </Text>
      ))}
      <Text style={[s.faint, { marginTop: 2, lineHeight: 16 }]}>
        {narrative.method === 'llm'
          ? `Written by ${narrative.model ?? 'AI'} from the numbered facts; every sentence was checked against the facts it cites.`
          : 'Written by rules from the numbered facts.'}
      </Text>
      <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
        <TextButton
          icon={open ? 'chevron-up' : 'chevron-down'}
          label={open ? 'Hide sources' : `Sources (${facts.length})`}
          a11y={open ? 'Hide the sources' : `Show the ${facts.length} sources behind this summary`}
          onPress={() => {
            haptic.tap();
            setOpen(!open);
          }}
        />
      </View>
      {open
        ? facts.map((f) => {
            const body = (
              <Text style={{ color: C.dim, fontSize: T.caption, lineHeight: 18 }}>
                <Text style={[num, { color: C.amber }]}>{`[${f.id}] `}</Text>
                {f.text}
              </Text>
            );
            return f.link ? (
              <Press
                key={f.id}
                accessibilityRole="link"
                accessibilityLabel={`Source ${f.id}, opens the article: ${f.text}`}
                onPress={() => void Linking.openURL(f.link!).catch(() => undefined)}
                style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 4 }}
              >
                {body}
              </Press>
            ) : (
              <View key={f.id} style={{ paddingVertical: 4 }}>
                {body}
              </View>
            );
          })
        : null}
    </View>
  );
}

// ------------------------------------------------------------------ history chart
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC' });

/** Price (top) and the price-based Confluence score with its 50 line (bottom), plus a direction strip. */
export function ScoreHistoryChart({ history, width, currency }: { history: ConfluenceHistory; width: number; currency?: string }) {
  const pts = history.points;
  if (pts.length < 2) return <Text style={s.dim}>{history.note}</Text>;
  const priceH = 56;
  const scoreH = 70;
  const stripH = 5;
  const gap = 8;
  const w = Math.max(120, width);
  const x = (i: number) => (i / (pts.length - 1)) * w;
  const closes = pts.map((p) => p.close);
  const pMin = Math.min(...closes);
  const pMax = Math.max(...closes);
  const py = (v: number) => priceH - 2 - ((v - pMin) / (pMax - pMin || 1)) * (priceH - 4);
  const scores = pts.map((p) => p.score);
  const sMin = Math.min(30, ...scores);
  const sMax = Math.max(70, ...scores);
  const top = priceH + gap;
  const sy = (v: number) => top + scoreH - 2 - ((v - sMin) / (sMax - sMin || 1)) * (scoreH - 4);
  const path = (ys: (i: number) => number) => pts.map((_, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${ys(i).toFixed(1)}`).join(' ');
  const stripTop = top + scoreH + 4;
  const barW = w / pts.length;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const cur = currency === 'INR' ? '₹' : currency === 'USD' ? '$' : '';
  const label = `Score history over ${pts.length} sessions, ${shortDate(first.date)} to ${shortDate(last.date)}: the price-based score ranged from ${Math.min(...scores)} to ${Math.max(...scores)} and is ${last.score} on the latest session. ${history.stabilitySentence}`;
  return (
    <View accessible accessibilityLabel={label}>
      <View style={s.between}>
        <Text style={[num, s.faint]}>{`Price ${cur}${pMin.toFixed(0)}–${cur}${pMax.toFixed(0)}`}</Text>
        <Text style={[num, s.faint]}>{`Score ${Math.min(...scores)}–${Math.max(...scores)}`}</Text>
      </View>
      <Svg width={w} height={stripTop + stripH} style={{ marginTop: 4 }}>
        <Path d={path((i) => py(closes[i]))} stroke={C.blue} strokeWidth={1.4} fill="none" />
        <Line x1={0} x2={w} y1={sy(50)} y2={sy(50)} stroke={C.faint} strokeWidth={1} strokeDasharray="2,3" />
        <Path d={path((i) => sy(scores[i]))} stroke={C.amber} strokeWidth={1.6} fill="none" />
        {pts.map((p, i) => (
          <Rect key={p.date} x={i * barW} y={stripTop} width={Math.max(1, barW - 0.3)} height={stripH} fill={p.direction === 'neutral' ? C.lineStrong : dirColor(p.direction)} />
        ))}
      </Svg>
      <View style={[s.between, { marginTop: 3 }]}>
        <Text style={[num, s.faint]}>{shortDate(first.date)}</Text>
        <Text style={[num, s.faint]}>{`50 = no edge · ${shortDate(last.date)}`}</Text>
      </View>
      <View style={[s.row, { gap: 12, marginTop: 4, flexWrap: 'wrap' }]}>
        <Legend color={C.blue} label="price" />
        <Legend color={C.amber} label="score" />
        <Legend color={C.up} label="bullish" box />
        <Legend color={C.down} label="bearish" box />
      </View>
    </View>
  );
}

const Legend = ({ color, label, box }: { color: string; label: string; box?: boolean }) => (
  <View style={[s.row, { gap: 4 }]}>
    <View style={{ width: box ? 8 : 12, height: box ? 8 : 2, backgroundColor: color, borderRadius: 1 }} />
    <Text style={s.faint}>{label}</Text>
  </View>
);

// ------------------------------------------------------------------ track record
export function TrackRecord({ mono }: { mono?: boolean }) {
  return (
    <View>
      <Text style={[{ color: C.text, fontSize: T.caption + 1, lineHeight: 19 }, mono ? { fontFamily: num.fontFamily } : null]}>{scorecardSentence()}</Text>
      <Text style={[s.faint, { marginTop: 4, lineHeight: 16 }]}>
        {`Streams tested: ${SCORECARD.streamsTested}. ${SCORECARD.notTested} Known biases: ${SCORECARD.biases}`}
      </Text>
      <Text style={[{ color: C.text, fontSize: T.caption + 1, lineHeight: 19, marginTop: 6 }, mono ? { fontFamily: num.fontFamily } : null]}>{rangeScorecardSentence()}</Text>
      <Text style={[{ color: C.text, fontSize: T.caption + 1, lineHeight: 19, marginTop: 6 }, mono ? { fontFamily: num.fontFamily } : null]}>{extrasScorecardSentence()}</Text>
      <Text style={[s.faint, { marginTop: 4, lineHeight: 16 }]}>{RESEARCH_CREDIT}</Text>
    </View>
  );
}

// ------------------------------------------------------------------ resonance lanes
const LANES = [
  ['trend', 'Trend'],
  ['regime', 'Regime'],
  ['breadth', 'Breadth'],
  ['global', 'Global'],
] as const;

/** Cell colour for a stream score: green or red by direction, stronger readings more opaque; neutral grey. */
export function laneColor(score: number | null): { fill: string; opacity: number } {
  if (score == null) return { fill: 'transparent', opacity: 0 };
  if (score >= 15) return { fill: C.up, opacity: Math.min(1, 0.3 + score / 140) };
  if (score <= -15) return { fill: C.down, opacity: Math.min(1, 0.3 - score / 140) };
  return { fill: C.lineStrong, opacity: 1 };
}

/**
 * One lane per replayed stream across the history, plus an "aligned" lane: how many streams leaned
 * the session's way. Shows when the readings lined up and when they pulled apart.
 */
export function ResonanceLanes({ history, width }: { history: ConfluenceHistory; width: number }) {
  const pts = history.points;
  if (pts.length < 2) return null;
  const labelW = 58;
  const laneH = 12;
  const gap = 3;
  const w = Math.max(60, width - labelW);
  const cell = w / pts.length;
  const share = (k: (typeof LANES)[number][0], side: 1 | -1) =>
    Math.round((pts.filter((p) => p.streams[k] != null && side * p.streams[k]! >= 15).length / pts.length) * 100);
  const summary = LANES.map(([k, l]) => `${l}: bullish ${share(k, 1)}% of sessions, bearish ${share(k, -1)}%`).join('; ');
  const rows = [...LANES, ['aligned', 'Aligned'] as const];
  return (
    <View accessible accessibilityLabel={`Resonance over ${pts.length} sessions. ${summary}.`}>
      {rows.map(([k, l]) => (
        <View key={k} style={[s.row, { height: laneH, marginBottom: gap }]}>
          <Text style={[num, { color: C.dim, fontSize: 10, width: labelW }]}>{l}</Text>
          <Svg width={w} height={laneH}>
            {pts.map((p, i) => {
              if (k === 'aligned') {
                const f = p.of ? p.aligned / p.of : 0;
                const fill = p.direction === 'neutral' ? C.lineStrong : dirColor(p.direction);
                return <Rect key={i} x={i * cell} y={laneH * (1 - f)} width={Math.max(0.6, cell - 0.3)} height={laneH * f} fill={fill} opacity={0.85} />;
              }
              const c = laneColor(p.streams[k]);
              return <Rect key={i} x={i * cell} y={0} width={Math.max(0.6, cell - 0.3)} height={laneH} fill={c.fill} opacity={c.opacity} />;
            })}
          </Svg>
        </View>
      ))}
      <Text style={[s.faint, { marginTop: 2, lineHeight: 16 }]}>Green bullish, red bearish, grey neutral; stronger readings are brighter. The last row is how many streams leaned the session&apos;s way.</Text>
    </View>
  );
}

// ------------------------------------------------------------------ timeframe alignment
const TF_COLOR = { up: C.up, down: C.down, mixed: C.faint } as const;
const TF_MARK = { up: '▲', down: '▼', mixed: '◆' } as const;

/** Daily · weekly · monthly trend chips and the agreement sentence. */
export function TimeframeStrip({ tf, compact }: { tf: TimeframeAlignment; compact?: boolean }) {
  if (!tf.readings.length) return null;
  return (
    <View accessible accessibilityLabel={`Timeframes: ${tf.readings.map((r) => `${r.timeframe} ${r.direction}, ${r.detail}`).join('. ')}. ${tf.sentence}`}>
      <View style={[s.row, { gap: 6, flexWrap: 'wrap' }]}>
        {tf.readings.map((r) => (
          <View key={r.timeframe} style={[s.row, { gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: 1, borderColor: C.lineStrong }]}>
            <Text style={[num, { color: TF_COLOR[r.direction], fontSize: T.caption }]}>{TF_MARK[r.direction]}</Text>
            <Text style={[num, { color: C.text, fontSize: T.caption }]}>{r.timeframe}</Text>
          </View>
        ))}
      </View>
      <Text style={[s.dim, { lineHeight: 18, marginTop: 4 }]}>{tf.sentence}</Text>
      {compact ? null : tf.readings.map((r) => <Text key={r.timeframe} style={[s.faint, { lineHeight: 16 }]}>{`${r.timeframe[0].toUpperCase()}${r.timeframe.slice(1)}: ${r.detail}.`}</Text>)}
    </View>
  );
}
