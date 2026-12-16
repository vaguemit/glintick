// Technicals → Learned model: where Glintick's trained model ranks this stock against the Nifty 50,
// which features drove that, and the model's out-of-sample record in plain words beside it.
import React from 'react';
import { Text, View } from 'react-native';
import { modelEligible, useModelReading } from './modelData';
import { MODEL_RECORD, horizonsSentence, modelRecordSentence, tiltWords, type ModelReading } from './model/reading';
import { TRAINED } from './model/trained';
import { C, Loading, Panel, num, s } from './ui';

export function TiltBar({ tilt, width }: { tilt: number; width: number }) {
  const w = Math.max(80, width);
  const x = ((tilt + 1) / 2) * w;
  return (
    <View style={{ width: w, height: 14, justifyContent: 'center' }} accessible accessibilityLabel={`Model ranking ${Math.round(tilt * 100)} on a scale from -100 to 100`}>
      <View style={{ height: 2, backgroundColor: C.line }} />
      <View style={{ position: 'absolute', left: w / 2 - 0.5, width: 1, height: 10, top: 2, backgroundColor: C.lineStrong }} />
      <View style={{ position: 'absolute', left: Math.max(0, Math.min(w - 8, x - 4)), width: 8, height: 8, top: 3, borderRadius: 4, backgroundColor: tilt > 0.15 ? C.up : tilt < -0.15 ? C.down : C.amber }} />
    </View>
  );
}

export function ModelDrivers({ reading }: { reading: ModelReading }) {
  return (
    <View style={{ marginTop: 8 }}>
      {reading.drivers.slice(0, 4).map((d) => (
        <View key={d.feature} style={[s.between, { paddingVertical: 3 }]} accessible accessibilityLabel={`${d.label}: ${d.z.toFixed(1)} standard deviations, adds ${d.contribution.toFixed(2)}%`}>
          <Text style={[s.dim, { flex: 1, fontSize: 12 }]} numberOfLines={1}>{d.short}</Text>
          <Text style={[num, { fontSize: 11, color: C.dim, width: 64, textAlign: 'right' }]}>{`${d.z >= 0 ? '+' : ''}${d.z.toFixed(1)} sd`}</Text>
          <Text style={[num, { fontSize: 11, color: d.contribution > 0 ? C.up : d.contribution < 0 ? C.down : C.dim, width: 64, textAlign: 'right' }]}>
            {`${d.contribution >= 0 ? '+' : ''}${d.contribution.toFixed(2)}%`}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function ModelPanel({ symbol, width }: { symbol: string; width: number }) {
  const r = useModelReading(symbol);
  if (!modelEligible(symbol)) return null;
  return (
    <Panel title="Learned model" right={<Text style={s.faint}>{`${TRAINED.horizon} days`}</Text>}>
      {r === undefined ? (
        <Loading label="Scoring against the Nifty 50…" />
      ) : !r ? (
        <Text style={s.dim}>Not enough history for the model (it needs a year of daily prices).</Text>
      ) : (
        <>
          <Text style={{ color: C.text, fontSize: 14, lineHeight: 20 }}>
            {`The model ${tiltWords(r.tilt)}: ${r.excessPct >= 0 ? '+' : ''}${r.excessPct.toFixed(2)}% vs the Nifty 50 average over ${r.horizon} days, as it sees it.`}
          </Text>
          <View style={{ marginTop: 8 }}>
            <TiltBar tilt={r.tilt} width={width - 32} />
          </View>
          <ModelDrivers reading={r} />
          <Text style={[s.dim, { lineHeight: 18, marginTop: 8 }]}>{`${modelRecordSentence(MODEL_RECORD)} ${horizonsSentence()}`}</Text>
          <Text style={[s.faint, { marginTop: 6, lineHeight: 16 }]}>
            {`Trained ${TRAINED.trainedAt} on ${TRAINED.period.rows.toLocaleString('en-IN')} stock-days (${TRAINED.period.from} to ${TRAINED.period.to}): stock history from EquityPandit, Nifty 50 from Investing.com. Not investment advice.`}
          </Text>
        </>
      )}
    </Panel>
  );
}
