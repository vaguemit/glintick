// Markets → Breadth over time: % of Nifty 50 stocks above their 50- and 200-day averages each
// session for the last year, and the advance/decline line. Loads on request (two years of daily
// closes for all 50 stocks, cached afterwards).
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import { breadthHistory, type BreadthHistory } from './breadthHistory';
import { confluenceIO } from './confluenceData';
import { haptic } from './haptics';
import { NIFTY50 } from './market';
import { C, Loading, Panel, TextButton, num, s } from './ui';

export async function loadNiftyBreadth(sessions = 250): Promise<BreadthHistory> {
  const [index, ...members] = await Promise.all([
    confluenceIO.history!('^NSEI').catch(() => []),
    ...NIFTY50.map((m) => confluenceIO.history!(m).catch(() => [])),
  ]);
  if (!index.length) throw new Error('Could not load the Nifty 50 history.');
  return breadthHistory(members, index, { sessions });
}

function Lines({ h, width }: { h: BreadthHistory; width: number }) {
  const pts = h.points;
  const H = 90;
  const x = (i: number) => (i / Math.max(1, pts.length - 1)) * width;
  const y = (v: number) => H - 2 - (v / 100) * (H - 4);
  const path = (get: (i: number) => number | null) => {
    let d = '';
    let pen = false;
    pts.forEach((_, i) => {
      const v = get(i);
      if (v == null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  const ad = pts.map((p) => p.adLine);
  const lo = Math.min(...ad);
  const hi = Math.max(...ad);
  const ay = (v: number) => 46 - 2 - ((v - lo) / (hi - lo || 1)) * 42;
  return (
    <View>
      <Svg width={width} height={H}>
        <Line x1={0} x2={width} y1={y(50)} y2={y(50)} stroke={C.faint} strokeWidth={1} strokeDasharray="2,3" />
        <Path d={path((i) => pts[i].above50)} stroke={C.amber} strokeWidth={1.5} fill="none" />
        <Path d={path((i) => pts[i].above200)} stroke={C.blue} strokeWidth={1.5} fill="none" />
      </Svg>
      <View style={[s.row, { gap: 12, marginTop: 2 }]}>
        <Text style={[num, { color: C.amber, fontSize: 11 }]}>— above 50-day</Text>
        <Text style={[num, { color: C.blue, fontSize: 11 }]}>— above 200-day</Text>
        <Text style={s.faint}>dashed = 50%</Text>
      </View>
      <Text style={[s.faint, { marginTop: 8 }]}>Advance/decline line</Text>
      <Svg width={width} height={46}>
        <Path d={ad.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${ay(v).toFixed(1)}`).join(' ')} stroke={C.text} strokeWidth={1.3} fill="none" />
      </Svg>
      <View style={s.between}>
        <Text style={[num, s.faint]}>{pts[0]?.date}</Text>
        <Text style={[num, s.faint]}>{pts[pts.length - 1]?.date}</Text>
      </View>
    </View>
  );
}

export function BreadthHistoryPanel({ width }: { width: number }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; h?: BreadthHistory; error?: string }>({ status: 'idle' });
  const load = () => {
    haptic.tap();
    setState({ status: 'loading' });
    loadNiftyBreadth()
      .then((h) => setState({ status: 'done', h }))
      .catch((e: unknown) => setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }));
  };
  return (
    <Panel title="Breadth over time" right={<Text style={s.faint}>1 year</Text>}>
      {state.status === 'done' && state.h?.points.length ? (
        <View accessible accessibilityLabel={`Breadth over the last year. ${state.h.sentence}`}>
          <Lines h={state.h} width={width} />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 6 }]}>{state.h.sentence}</Text>
        </View>
      ) : state.status === 'loading' ? (
        <Loading label="Reading 50 stocks' history…" />
      ) : (
        <View>
          <Text style={[s.dim, { lineHeight: 18 }]}>
            How many Nifty 50 stocks sit above their 50- and 200-day averages each day, and the running count of rising minus falling stocks.
          </Text>
          {state.error ? <Text style={{ color: C.down, marginTop: 4 }}>{state.error}</Text> : null}
          <View style={{ alignSelf: 'flex-start', marginLeft: -10 }}>
            <TextButton icon="chart-line" label={state.error ? 'Try again' : 'Show breadth history'} onPress={load} />
          </View>
        </View>
      )}
    </Panel>
  );
}
