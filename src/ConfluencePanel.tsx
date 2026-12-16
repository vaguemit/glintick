// "Confluence" panel: five independent readings of the stock's situation (trend, news, market
// regime, breadth & sector, global backdrop), how many agree and how strongly (coherence), a cited
// summary, the score over the last 180 sessions, a simulated 30-day range, a small historical check
// and the score's 10-year track record. Built from the app's own cached data; data, not advice.
import React, { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { rangeSentence } from './confluence/montecarlo';
import type { ConfluenceBacktest, ConfluenceResult, StreamReading } from './confluence/types';
import { CitedNarrative, CoherenceLine, ResonanceLanes, ScoreHistoryChart, TimeframeStrip, TrackRecord, dirColor } from './ConfluenceParts';
import { useConfluence, useConfluenceHistory, useNarrative } from './confluenceData';
import { DataCheckLine } from './DataCheckLine';
import { haptic } from './haptics';
import { useAppStore } from './store';
import { C, Dot, Loading, Panel, Press, T, TextButton, num, s } from './ui';

const signed = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n)}`;

function agreeLine(r: ConfluenceResult) {
  const { aligned, of, direction } = r.summary;
  if (!of) return 'No stream could be read right now';
  if (direction === 'neutral' || !aligned) return 'Streams are split';
  return `${aligned} of ${of} streams lean ${direction}`;
}

function backtestSentence(bt: ConfluenceBacktest): string {
  const p = (x: number | null) => (x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(1)}%`);
  const share = (x: number | null) => (x == null ? '—' : `${x.toFixed(0)}%`);
  if (!bt.signals)
    return `Historical check (${bt.rule}): ${bt.caveat} For reference, the stock's ordinary ${bt.horizonDays}-day return averaged ${p(bt.baselineAvgPct)} and was positive ${share(bt.baselineUpPct)} of the time.`;
  return `Historical check (${bt.rule}): ${bt.signals} past signals averaged ${p(bt.avgReturnPct)} over ${bt.horizonDays} days and rose ${share(bt.upPct)} of the time, vs ${p(bt.baselineAvgPct)} and ${share(bt.baselineUpPct)} on all days. ${bt.caveat}`;
}

function StreamRow({ st }: { st: StreamReading }) {
  const [open, setOpen] = useState(false);
  const color = st.available ? dirColor(st.direction) : C.faint;
  const reading = st.available ? st.direction : 'no data';
  const headlines = st.key === 'news' && st.available ? (st.evidence ?? []) : [];
  return (
    <View style={{ paddingVertical: 8 }}>
      <View
        accessible
        accessibilityLabel={`${st.label}: ${reading}${st.available ? `, score ${signed(st.score)}` : ''}. ${st.reason}`}
        style={[s.row, { alignItems: 'flex-start', gap: 10, minHeight: 44 }]}
      >
        <View style={{ marginTop: 6 }}>
          <Dot color={color} size={9} hollow={!st.available} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={s.between}>
            <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '700' }}>{st.label}</Text>
            <Text style={[num, { color, fontSize: T.caption }]}>{st.available ? `${reading} ${signed(st.score)}` : reading}</Text>
          </View>
          <Text style={[s.dim, { lineHeight: 18, marginTop: 2 }]}>{st.reason}</Text>
        </View>
      </View>
      {headlines.length ? (
        <View style={{ marginLeft: 19 }}>
          <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
            <TextButton
              icon={open ? 'chevron-up' : 'chevron-down'}
              label={open ? 'Hide headlines' : 'Show headlines'}
              a11y={open ? 'Hide the headlines behind the news reading' : `Show ${headlines.length} headlines behind the news reading`}
              onPress={() => {
                haptic.tap();
                setOpen(!open);
              }}
            />
          </View>
          {open
            ? headlines.map((h, i) => {
                const body = (
                  <Text style={{ color: C.text, fontSize: T.caption, lineHeight: 18 }}>
                    {h.text}
                    {h.source ? <Text style={s.faint}>{`  ${h.source}`}</Text> : null}
                  </Text>
                );
                return h.link ? (
                  <Press
                    key={i}
                    accessibilityRole="link"
                    accessibilityLabel={`Open headline: ${h.text}`}
                    onPress={() => void Linking.openURL(h.link!).catch(() => undefined)}
                    style={{ minHeight: 44, justifyContent: 'center', paddingVertical: 4 }}
                  >
                    {body}
                  </Press>
                ) : (
                  <View key={i} style={{ paddingVertical: 4 }}>
                    {body}
                  </View>
                );
              })
            : null}
        </View>
      ) : null}
    </View>
  );
}

const SectionTitle = ({ children }: { children: string }) => <Text style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '700', marginBottom: 4 }}>{children}</Text>;

export function ConfluencePanel({ symbol }: { symbol: string }) {
  const { server } = useAppStore();
  const state = useConfluence(symbol);
  const [wantHistory, setWantHistory] = useState(false);
  const hist = useConfluenceHistory(symbol, wantHistory && state.status === 'done');
  const [chartW, setChartW] = useState(0);
  const aiAvailable = Boolean(server.cfg && server.health?.ok && server.health.ai);
  const r = state.value;
  const story = useNarrative(r, hist.value, aiAvailable);

  let range = '';
  if (r?.range) {
    try {
      range = rangeSentence(r.range, r.currency);
    } catch {
      range = '';
    }
  }
  const scoreColor = r ? dirColor(r.summary.direction) : C.text;

  return (
    <Panel title="Confluence" right={<Text style={s.faint}>{r ? `${r.summary.of} of ${r.streams.length} readable` : 'five readings'}</Text>}>
      {state.status === 'loading' || state.status === 'idle' ? (
        <Loading label="Reading five streams…" />
      ) : state.status === 'error' || !r ? (
        <View style={{ paddingVertical: 6 }}>
          <Text style={{ color: C.down, fontSize: T.caption, lineHeight: 18 }}>{state.error ?? 'Could not read Confluence right now.'}</Text>
          <View style={{ alignSelf: 'flex-start', marginLeft: -10, marginTop: 2 }}>
            <TextButton
              icon="refresh"
              label="Try again"
              a11y="Try reading Confluence again"
              onPress={() => {
                haptic.tap();
                state.reload();
              }}
            />
          </View>
        </View>
      ) : (
        <View onLayout={(e) => setChartW(Math.round(e.nativeEvent.layout.width))}>
          <View
            accessible
            accessibilityLabel={`Confluence score ${r.summary.score} out of 100. ${agreeLine(r)}. ${r.summary.headline}`}
            style={[s.row, { gap: 14, paddingVertical: 4 }]}
          >
            <Text style={[num, { color: scoreColor, fontSize: T.display, lineHeight: 38 }]}>{r.summary.score}</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontSize: T.body, fontWeight: '700' }}>{agreeLine(r)}</Text>
              <Text style={[s.faint, { marginTop: 2 }]}>Score out of 100 · 50 means no edge</Text>
            </View>
          </View>

          <View style={{ marginTop: 8 }}>
            <CoherenceLine c={r.summary.coherence} />
          </View>
          {r.timeframes?.readings.length ? (
            <View style={{ marginTop: 10 }}>
              <TimeframeStrip tf={r.timeframes} />
            </View>
          ) : null}

          <View style={[s.row, { gap: 4, marginTop: 10, marginBottom: 6 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {r.streams.map((st) => (
              <View
                key={st.key}
                style={{
                  flex: 1,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: st.available ? dirColor(st.direction) : 'transparent',
                  borderWidth: st.available ? 0 : 1,
                  borderColor: C.lineStrong,
                }}
              />
            ))}
          </View>

          {r.streams.map((st, i) => (
            <View key={st.key}>
              {i ? <View style={s.sep} /> : null}
              <StreamRow st={st} />
            </View>
          ))}

          {story.narrative ? (
            <View style={{ marginTop: 10 }}>
              <SectionTitle>Summary</SectionTitle>
              <CitedNarrative narrative={story.narrative} />
              {story.aiError ? <Text style={{ color: C.down, fontSize: T.caption, marginTop: 2 }}>{story.aiError}</Text> : null}
              {aiAvailable ? (
                <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
                  {story.narrative.method === 'llm' ? (
                    <TextButton icon="format-list-bulleted" label="Rules summary" a11y="Show the rules-based summary" onPress={story.showRules} />
                  ) : (
                    <TextButton
                      icon="creation"
                      label={story.aiStatus === 'loading' ? 'Writing cited summary…' : 'AI cited summary'}
                      disabled={story.aiStatus === 'loading'}
                      a11y="Write an AI summary that cites every fact it uses"
                      onPress={() => {
                        haptic.tap();
                        void story.writeAi();
                      }}
                    />
                  )}
                </View>
              ) : null}
            </View>
          ) : null}

          <View style={{ marginTop: 10 }}>
            <SectionTitle>Score history</SectionTitle>
            {!wantHistory ? (
              <>
                <Text style={[s.dim, { lineHeight: 18 }]}>The price-based score for each of the last 180 sessions, next to the price.</Text>
                <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
                  <TextButton
                    icon="chart-timeline-variant"
                    label="Show 180 sessions"
                    a11y="Load the Confluence score for the last 180 sessions"
                    onPress={() => {
                      haptic.tap();
                      setWantHistory(true);
                    }}
                  />
                </View>
              </>
            ) : hist.status === 'done' && hist.value ? (
              <>
                {chartW ? <ScoreHistoryChart history={hist.value} width={chartW} currency={r.currency} /> : null}
                {chartW ? (
                  <View style={{ marginTop: 10 }}>
                    <ResonanceLanes history={hist.value} width={chartW} />
                  </View>
                ) : null}
                {hist.value.stabilitySentence ? <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{hist.value.stabilitySentence}</Text> : null}
                <Text style={[s.faint, { lineHeight: 16, marginTop: 4 }]}>{hist.value.note}</Text>
              </>
            ) : hist.status === 'error' ? (
              <Text style={{ color: C.down, fontSize: T.caption }}>{hist.error}</Text>
            ) : (
              <Loading label="Replaying 180 sessions…" />
            )}
          </View>

          {range ? (
            <View style={{ marginTop: 10 }}>
              <SectionTitle>Simulated 30-day range</SectionTitle>
              <Text style={[s.dim, { lineHeight: 18 }]}>{range}</Text>
              {r.calibration ? <Text style={[s.faint, { lineHeight: 16, marginTop: 4 }]}>{r.calibration.sentence}</Text> : null}
            </View>
          ) : null}
          {r.backtest ? <Text style={[s.dim, { lineHeight: 18, marginTop: 8 }]}>{backtestSentence(r.backtest)}</Text> : null}

          <View style={{ marginTop: 10 }}>
            <SectionTitle>Track record</SectionTitle>
            <TrackRecord />
          </View>
          <DataCheckLine symbol={r.symbol} />
          <Text style={[s.faint, { marginTop: 10, lineHeight: 16 }]}>{r.disclaimer}</Text>
        </View>
      )}
    </Panel>
  );
}
