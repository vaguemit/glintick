// Full-screen landscape chart. Unlocks rotation on entry and restores portrait on exit (phones).
import React, { useEffect, useState } from 'react';
import { Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Candle, Range, fmt } from '../../api';
import { fetchCandlesCached } from '../../cache';
import { Overlays } from '../../charts';
import { label } from '../../market';
import { useAppStore } from '../../store';
import { ZoomableChart } from '../../ZoomChart';
import { C, Chip, IconButton, Loading, num, s, tone } from '../../ui';

const RANGES: readonly (readonly [Range, string])[] = [['1d', '1D'], ['5d', '5D'], ['1mo', '1M'], ['6mo', '6M'], ['1y', '1Y'], ['5y', '5Y'], ['max', 'MAX']];

export default function FullscreenChart() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const params = useLocalSearchParams<{ symbol: string; range?: string }>();
  const symbol = decodeURIComponent(String(params.symbol ?? ''));
  const { snapshots } = useAppStore();
  const snap = snapshots[symbol];
  const [range, setRange] = useState<Range>((params.range as Range) || '6mo');
  const reqKey = `${symbol}:${range}`;
  const [loaded, setLoaded] = useState<{ key: string; candles: Candle[]; prevClose: number } | null>(null);
  const data = loaded?.key === reqKey ? loaded : null;
  const [mode, setMode] = useState<'line' | 'candle'>('candle');
  const [ov, setOv] = useState<Overlays>({ sma20: true, sma50: true, sma200: false, ema20: false, bb: false, volume: true });

  useEffect(() => {
    if (Platform.OS === 'web') return;
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => undefined);
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    let live = true;
    fetchCandlesCached(symbol, range)
      .then((r) => live && setLoaded({ key: reqKey, candles: r.candles, prevClose: r.prevClose }))
      .catch(() => live && setLoaded({ key: reqKey, candles: [], prevClose: NaN }));
    return () => {
      live = false;
    };
  }, [symbol, range, reqKey]);

  const chartW = width - insets.left - insets.right - 24;
  const chartH = Math.max(150, height - insets.top - insets.bottom - 150);

  return (
    <View style={[s.screen, { paddingTop: insets.top + 4, paddingLeft: insets.left + 12, paddingRight: insets.right + 12 }]}>
      <View style={[s.between, { gap: 8 }]}>
        <View style={[s.row, { gap: 10, flexShrink: 1 }]}>
          <IconButton name="close" label="Close full-screen chart" onPress={() => router.back()} />
          <Text style={{ color: C.amber, fontWeight: '800', letterSpacing: 0.6 }} numberOfLines={1}>{label(symbol)}</Text>
          {snap ? (
            <Text style={[num, { color: C.text }]}>
              {fmt(snap.price)} <Text style={{ color: tone(snap.changePct) }}>{snap.changePct >= 0 ? '+' : ''}{snap.changePct.toFixed(2)}%</Text>
            </Text>
          ) : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} style={{ flexGrow: 0, flexShrink: 1 }}>
          {RANGES.map(([k, l]) => <Chip key={k} label={l} on={range === k} onPress={() => setRange(k)} />)}
        </ScrollView>
      </View>
      {data ? (
        <ZoomableChart
          candles={data.candles}
          width={chartW}
          height={chartH}
          mode={mode}
          overlays={ov}
          base={range === '1d' ? data.prevClose : undefined}
          intraday={range === '1d' || range === '5d' || range === '1mo'}
        />
      ) : (
        <View style={{ height: chartH + 46, justifyContent: 'center' }}><Loading /></View>
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6 }} style={{ flexGrow: 0, flexShrink: 0 }}>
        <Chip icon={mode === 'line' ? 'chart-line' : 'chart-bar'} label={mode === 'line' ? 'Line' : 'Candles'} on onPress={() => setMode(mode === 'line' ? 'candle' : 'line')} />
        {([['sma20', 'SMA 20'], ['sma50', 'SMA 50'], ['sma200', 'SMA 200'], ['ema20', 'EMA 20'], ['bb', 'Bollinger'], ['volume', 'Volume']] as const).map(([k, l]) => (
          <Chip key={k} label={l} on={!!ov[k]} onPress={() => setOv({ ...ov, [k]: !ov[k] })} />
        ))}
      </ScrollView>
    </View>
  );
}
