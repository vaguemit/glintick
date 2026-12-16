// One line under the Confluence reading: do Yahoo's recent closes (what the app shows) agree with a
// second source? EquityPandit for NSE stocks, Investing.com for Indian indices. Needs the Glintick server.
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { SERVER_HISTORY_INDICES } from './market';
import { indexHistoryAvailable, fetchDataCheck } from './server';
import { C, Icon, T, s } from './ui';

export function DataCheckLine({ symbol, mono }: { symbol: string; mono?: boolean }) {
  const [res, setRes] = useState<{ key: string; verdict: string; sentence: string } | null>(null);
  const eligible = (/\.NS$/i.test(symbol) || (SERVER_HISTORY_INDICES as readonly string[]).includes(symbol)) && indexHistoryAvailable();
  useEffect(() => {
    if (!eligible) return;
    let live = true;
    fetchDataCheck(symbol)
      .then((r) => live && setRes({ key: symbol, verdict: r.verdict, sentence: r.sentence }))
      .catch(() => live && setRes(null));
    return () => {
      live = false;
    };
  }, [symbol, eligible]);
  if (!eligible || !res || res.key !== symbol) return null;
  const ok = res.verdict === 'match';
  return (
    <View accessible accessibilityLabel={`Price check: ${res.sentence}`} style={[s.row, { gap: 6, alignItems: 'flex-start', marginTop: 8 }]}>
      <Icon name={ok ? 'check-decagram-outline' : 'alert-outline'} size={15} color={ok ? C.up : C.amber} style={{ marginTop: 1 }} />
      <Text style={[{ color: ok ? C.dim : C.amber, fontSize: T.caption, lineHeight: 17, flex: 1 }, mono ? { fontFamily: 'JetBrainsMono_400Regular' } : null]}>
        {`Price check: ${res.sentence}`}
      </Text>
    </View>
  );
}
