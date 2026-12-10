// Pinch to zoom, two-finger pan, double-tap to reset, around the existing PriceChart.
// While fingers move, only a transform on the UI thread changes (no React render per frame);
// on release the new visible window is committed and the chart redraws once.
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import { PriceChart } from './charts';
import { haptic } from './haptics';
import { C, IconButton, s } from './ui';

type ChartProps = React.ComponentProps<typeof PriceChart>;
const MIN_VISIBLE = 12;
const AXIS_W = 54;

export function ZoomableChart({ onFullscreen, ...props }: ChartProps & { onFullscreen?: () => void }) {
  const { candles, history, width } = props;
  const n = candles.length;
  // Zoom window, remembered with the range (first candle time) and length it was set on.
  // Derived during render: a new range shows everything; live candles appended to the same
  // range keep the zoom and follow the right edge if it was showing the latest bar.
  const [zoom, setZoom] = useState<{ key: number | undefined; a: number; b: number; n: number } | null>(null);
  const startT = candles[0]?.t;
  let a = 0;
  let b = n;
  if (zoom && zoom.key === startT) {
    const follow = zoom.b >= zoom.n;
    const grow = Math.max(0, n - zoom.n);
    a = Math.min(Math.max(0, n - MIN_VISIBLE), zoom.a + (follow ? grow : 0));
    b = follow ? n : Math.min(zoom.b, n);
  }
  const setWin = (w: [number, number] | null) => setZoom(w ? { key: startT, a: w[0], b: w[1], n } : null);
  const visible = Math.max(1, b - a);
  const zoomed = a > 0 || b < n;
  const plotW = width - AXIS_W;

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const origin = useSharedValue(plotW / 2);

  const commit = (nextA: number, nextB: number) => {
    const span = Math.max(MIN_VISIBLE, Math.min(n, nextB - nextA));
    const start = Math.max(0, Math.min(n - span, Math.round(nextA)));
    setWin([start, start + span]);
  };

  const pinch = usePinchGesture({
    runOnJS: true,
    onActivate: (e) => {
      origin.set(Math.max(0, Math.min(plotW, e.focalX)));
    },
    onUpdate: (e) => {
      scale.set(Math.max(0.4, Math.min(6, e.scale)));
    },
    onDeactivate: (e) => {
      const f = Math.max(0, Math.min(1, origin.get() / plotW));
      const nextVisible = Math.round(visible / Math.max(0.2, e.scale));
      const center = a + f * visible;
      commit(center - f * nextVisible, center - f * nextVisible + nextVisible);
      scale.set(1);
      haptic.select();
    },
  });

  const pan = usePanGesture({
    runOnJS: true,
    minPointers: 2,
    onUpdate: (e) => {
      tx.set(e.translationX);
    },
    onDeactivate: (e) => {
      const shift = Math.round(-e.translationX / (plotW / visible));
      if (shift) commit(a + shift, b + shift);
      tx.set(0);
    },
  });

  const reset = useTapGesture({
    runOnJS: true,
    numberOfTaps: 2,
    onActivate: () => {
      if (!zoomed) return;
      setWin(null);
      haptic.tap();
    },
  });

  const gesture = useSimultaneousGestures(pinch, pan, reset);

  const preview = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.get() },
      { translateX: origin.get() - width / 2 },
      { scaleX: scale.get() },
      { translateX: width / 2 - origin.get() },
    ],
  }));

  const shown = zoomed ? candles.slice(a, b) : candles;
  const warmup = zoomed && a > 0 ? [...(history ?? []), ...candles.slice(0, a)] : history;

  return (
    <View>
      <View style={[s.between, { minHeight: 44, marginBottom: 2 }]}>
        <Text style={s.faint} numberOfLines={1}>
          {zoomed ? `Showing ${visible} of ${n} · double-tap to reset` : 'Pinch to zoom · two fingers to pan'}
        </Text>
        {onFullscreen ? <IconButton name="fullscreen" label="Full-screen chart" onPress={onFullscreen} color={C.dim} size={20} /> : null}
      </View>
      <GestureDetector gesture={gesture}>
        <View style={{ overflow: 'hidden' }}>
          <Animated.View style={preview}>
            <PriceChart {...props} candles={shown} history={warmup} />
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
}
