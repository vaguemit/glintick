import React, { useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, Pressable, ScrollView, Animated as RNAnimated, Easing, ActivityIndicator,
  TextStyle, ViewStyle, StyleProp, PressableProps, Insets,
} from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import Svg, { Path, Defs, LinearGradient, Stop } from 'react-native-svg';
import { fmt, pct } from './api';
import { haptic } from './haptics';

// ------------------------------------------------------------------ tokens
// Terminal-inspired palette: near-black surfaces, amber function accents, green/red ticks.
// Every text colour clears 4.5:1 on every surface it sits on (faint was 2.96:1 before).
export const C = {
  bg: '#06080b',
  panel: '#0d1116',
  card: '#11161d',
  raise: '#161c24',
  line: '#1f2731',
  lineStrong: '#2b3541',
  text: '#e7ebf0',
  dim: '#8b95a1',
  faint: '#77828e',
  amber: '#ffb000',
  accent: '#ffb000',
  amberSoft: 'rgba(255,176,0,0.12)',
  onAmber: '#1a1200',
  blue: '#4da3ff',
  up: '#00c176',
  down: '#ff4d4f',
  upBg: 'rgba(0,193,118,0.14)',
  downBg: 'rgba(255,77,79,0.14)',
  /** dark ink for text on solid up/down fills (white failed contrast there) */
  onUp: '#04150d',
  onDown: '#1f0607',
};

/** Type scale: one size per role. */
export const T = { label: 11, caption: 12, body: 14, title: 16, headline: 22, display: 32 } as const;
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

/** JetBrains Mono for every number: tabular figures, slashed zero, built for data. */
export const FONT = { mono: 'JetBrainsMono_400Regular', monoMed: 'JetBrainsMono_500Medium', monoBold: 'JetBrainsMono_700Bold' } as const;
export const mono = FONT.monoMed;
export const num: TextStyle = { fontFamily: FONT.monoMed, fontVariant: ['tabular-nums'] };

export const tone = (n: number | undefined) => (n == null || !n ? C.dim : n > 0 ? C.up : C.down);

/** Heatmap colour: deeper green/red as the move grows, capped at +/-4%. */
export function heat(p: number) {
  const a = Math.min(1, Math.abs(p) / 4);
  if (Math.abs(p) < 0.05) return '#1a2028';
  return p > 0 ? `rgba(0,${120 + Math.round(73 * a)},${70 + Math.round(48 * a)},${0.35 + 0.6 * a})` : `rgba(${170 + Math.round(85 * a)},50,55,${0.35 + 0.6 * a})`;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  h1: { color: C.text, fontSize: T.headline, fontWeight: '700', letterSpacing: 0.2 },
  h2: { color: C.text, fontSize: T.title, fontWeight: '700' },
  dim: { color: C.dim, fontSize: T.caption },
  faint: { color: C.faint, fontSize: T.label },
  text: { color: C.text, fontSize: T.body },
  card: { backgroundColor: C.card, borderRadius: 10, padding: SPACE.md, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line },
  row: { flexDirection: 'row', alignItems: 'center' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  chip: { paddingHorizontal: 12, minHeight: 34, justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: C.line, backgroundColor: C.panel },
  chipOn: { backgroundColor: C.amberSoft, borderColor: C.amber },
  btn: { backgroundColor: C.amber, borderRadius: 10, minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  btnText: { color: C.onAmber, fontWeight: '800', letterSpacing: 0.3, fontSize: T.body },
  input: { backgroundColor: C.card, color: C.text, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, fontSize: 15, borderWidth: 1, borderColor: C.line },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: C.line },
});

// ------------------------------------------------------------------ icons
export type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
export const Icon = ({ name, size = 18, color = C.dim, style }: { name: IconName; size?: number; color?: string; style?: StyleProp<TextStyle> }) => (
  <MaterialCommunityIcons name={name} size={size} color={color} style={style} />
);

// ------------------------------------------------------------------ press feedback
// Feedback on press-in, commit on press-out: scale 0.97 + slight dim in 120ms ease-out,
// run by Reanimated's CSS transitions on the UI thread. Reduced motion keeps only the dim.
const SLOP: Insets = { top: 8, bottom: 8, left: 6, right: 6 };

type PressProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  /** style for the outer touch area (flex, alignSelf) */
  containerStyle?: StyleProp<ViewStyle>;
  scaleTo?: number;
  children: React.ReactNode;
};

// Keys that position the element among its siblings belong on the touch wrapper, not the scaled view.
const OUTER_KEYS = new Set(['flex', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'width', 'minWidth', 'maxWidth', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'marginHorizontal', 'marginVertical', 'position', 'top', 'left', 'right', 'bottom']);

function splitStyle(style: StyleProp<ViewStyle>) {
  const flat = (StyleSheet.flatten(style) ?? {}) as Record<string, unknown>;
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) (OUTER_KEYS.has(k) ? outer : inner)[k] = v;
  if ('flex' in outer || 'flexGrow' in outer || 'width' in outer) inner.flexGrow = 1; // inner fills the wrapper it sizes
  return { outer: outer as ViewStyle, inner: inner as ViewStyle };
}

export function Press({ style, containerStyle, scaleTo = 0.97, children, onPressIn, onPressOut, accessibilityRole = 'button', ...rest }: PressProps) {
  const [down, setDown] = useState(false);
  const reduced = useReducedMotion();
  const { outer, inner } = splitStyle(style);
  return (
    <Pressable
      {...rest}
      accessibilityRole={accessibilityRole}
      pressRetentionOffset={16}
      onPressIn={(e) => {
        setDown(true);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        setDown(false);
        onPressOut?.(e);
      }}
      style={[outer, containerStyle]}
    >
      <Animated.View
        style={[
          inner,
          {
            opacity: down ? 0.82 : rest.disabled ? 0.45 : 1,
            transform: [{ scale: down && !reduced ? scaleTo : 1 }],
            transitionProperty: ['transform', 'opacity'],
            transitionDuration: 120,
            transitionTimingFunction: 'ease-out',
          },
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}

/** Text action with a 44dp touch target (Delete, Re-arm, Edit…). */
export function TextButton({ label, onPress, color = C.amber, icon, a11y, disabled }: { label: string; onPress: () => void; color?: string; icon?: IconName; a11y?: string; disabled?: boolean }) {
  return (
    <Press onPress={onPress} disabled={disabled} hitSlop={SLOP} accessibilityLabel={a11y ?? label} style={[s.row, { minHeight: 44, paddingHorizontal: 10, gap: 5, justifyContent: 'center' }]}>
      {icon ? <Icon name={icon} size={16} color={color} /> : null}
      <Text style={{ color, fontWeight: '700', fontSize: T.caption + 1 }}>{label}</Text>
    </Press>
  );
}

/** Icon-only button, 44dp square, always labelled for TalkBack/VoiceOver. */
export function IconButton({ name, onPress, label, color = C.text, size = 22 }: { name: IconName; onPress: () => void; label: string; color?: string; size?: number }) {
  return (
    <Press onPress={onPress} hitSlop={SLOP} accessibilityLabel={label} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={size} color={color} />
    </Press>
  );
}

export function Chip({ label, on, onPress, icon, a11y }: { label: string; on?: boolean; onPress: () => void; icon?: IconName; a11y?: string }) {
  return (
    <Press
      onPress={() => {
        if (!on) haptic.select();
        onPress();
      }}
      hitSlop={SLOP}
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ selected: !!on }}
      style={[s.chip, on && s.chipOn, s.row, { gap: 5 }]}
    >
      {icon ? <Icon name={icon} size={14} color={on ? C.amber : C.dim} /> : null}
      <Text style={{ color: on ? C.amber : C.dim, fontWeight: on ? '700' : '600', fontSize: T.caption }}>{label}</Text>
    </Press>
  );
}

/** Segmented control. */
export function Seg<T extends string>({ options, value, onChange, style }: { options: readonly (readonly [T, string])[]; value: T; onChange: (v: T) => void; style?: ViewStyle }) {
  return (
    <View accessibilityRole="tablist" style={[{ flexDirection: 'row', backgroundColor: C.panel, borderRadius: 10, padding: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line }, style]}>
      {options.map(([k, l]) => {
        const on = value === k;
        return (
          <Pressable
            key={k}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={l}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => {
              if (on) return;
              haptic.select();
              onChange(k);
            }}
            style={{ flex: 1, minHeight: 34, justifyContent: 'center', borderRadius: 7, backgroundColor: on ? C.raise : 'transparent', borderWidth: on ? StyleSheet.hairlineWidth : 0, borderColor: C.lineStrong }}
          >
            <Text numberOfLines={1} style={{ textAlign: 'center', fontSize: T.caption, fontWeight: on ? '700' : '600', color: on ? C.amber : C.dim }}>{l}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Small status dot (market open/closed, trigger watching) drawn, not a glyph. */
export const Dot = ({ color, size = 7, hollow }: { color: string; size?: number; hollow?: boolean }) => (
  <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: hollow ? 'transparent' : color, borderWidth: hollow ? 1.5 : 0, borderColor: color }} />
);

/** Live / closed status label with a drawn dot. */
export const Status = ({ live, label }: { live: boolean; label: string }) => (
  <View style={[s.row, { gap: 5 }]} accessibilityLabel={label}>
    <Dot color={live ? C.up : C.dim} hollow={!live} />
    <Text style={{ color: live ? C.up : C.dim, fontSize: T.label, fontWeight: '800', letterSpacing: 0.4 }}>{label}</Text>
  </View>
);

// ------------------------------------------------------------------ containers
/** Titled section: amber tag + title + optional right slot. */
export function Panel({ title, right, children, style, pad = true }: { title?: string; right?: React.ReactNode; children: React.ReactNode; style?: ViewStyle; pad?: boolean }) {
  return (
    <View style={[{ backgroundColor: C.panel, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line, marginBottom: SPACE.md, overflow: 'hidden' }, style]}>
      {title ? (
        <View style={[s.between, { paddingHorizontal: SPACE.md, paddingTop: 14, paddingBottom: 10, minHeight: 48 }]}>
          <View style={[s.row, { flexShrink: 1 }]}>
            <View style={{ width: 6, height: 6, backgroundColor: C.amber, borderRadius: 1.5, marginRight: 8 }} />
            <Text accessibilityRole="header" numberOfLines={1} style={{ color: C.text, fontSize: T.caption + 1, fontWeight: '800', letterSpacing: 0.9 }}>{title.toUpperCase()}</Text>
          </View>
          {right}
        </View>
      ) : null}
      <View style={pad ? { paddingHorizontal: SPACE.md, paddingBottom: SPACE.md } : undefined}>{children}</View>
    </View>
  );
}

/** Label / value grid. */
export function StatGrid({ items, cols = 2 }: { items: [string, string, string?][]; cols?: number }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
      {items.map(([k, v, color]) => (
        <View key={k} accessible accessibilityLabel={`${k}: ${v}`} style={{ width: `${100 / cols}%`, paddingVertical: 8, paddingRight: 8 }}>
          <Text style={s.faint} numberOfLines={1}>{k}</Text>
          <Text style={[num, { color: color ?? C.text, fontSize: T.body, marginTop: 3 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{v}</Text>
        </View>
      ))}
    </View>
  );
}

/** Low ---- marker ---- high bar (day range, 52-week range, analyst targets). */
export function RangeBar({ low, high, value, title, marks, compactView }: { low?: number; high?: number; value?: number; title?: string; marks?: { v: number; color: string }[]; compactView?: boolean }) {
  if (low == null || high == null || value == null || !(high > low)) return null;
  const frac = Math.max(0, Math.min(1, (value - low) / (high - low)));
  const p = (v: number) => `${Math.max(0, Math.min(100, ((v - low) / (high - low)) * 100))}%` as const;
  return (
    <View style={{ marginVertical: compactView ? 2 : 6 }} accessible accessibilityLabel={`${title ?? 'Range'}: ${fmt(low)} to ${fmt(high)}, now ${fmt(value)}, ${Math.round(frac * 100)} percent of range`}>
      {title ? <Text style={[s.faint, { marginBottom: 7 }]}>{title}</Text> : null}
      <View style={{ height: compactView ? 3 : 4, backgroundColor: C.line, borderRadius: 2 }}>
        <View style={{ position: 'absolute', left: 0, width: p(value), height: '100%', backgroundColor: 'rgba(255,176,0,0.35)', borderRadius: 2 }} />
        {marks?.map((m, i) => (
          <View key={i} style={{ position: 'absolute', left: p(m.v), top: -3, width: 2, height: compactView ? 9 : 10, backgroundColor: m.color }} />
        ))}
        <View style={{ position: 'absolute', left: p(value), top: compactView ? -3 : -4, marginLeft: -5, width: 10, height: compactView ? 9 : 12, borderRadius: 3, backgroundColor: C.amber }} />
      </View>
      {!compactView && (
        <View style={[s.between, { marginTop: 7 }]}>
          <Text style={[num, s.dim]}>{fmt(low)}</Text>
          <Text style={[num, s.dim]}>{fmt(high)}</Text>
        </View>
      )}
    </View>
  );
}

/** % change pill. Solid fills use dark ink: white on green was 2.36:1. */
export const Badge = ({ value, solid }: { value?: number; solid?: boolean }) => {
  const upMove = (value ?? 0) >= 0;
  return (
    <Text
      accessibilityLabel={value == null ? 'no change data' : `${upMove ? 'up' : 'down'} ${Math.abs(value).toFixed(2)} percent`}
      style={[
        num,
        {
          fontSize: T.caption,
          fontFamily: FONT.monoBold,
          color: solid ? (upMove ? C.onUp : C.onDown) : tone(value),
          backgroundColor: solid ? (upMove ? C.up : C.down) : upMove ? C.upBg : C.downBg,
          paddingHorizontal: 7,
          paddingVertical: 3,
          borderRadius: 6,
          overflow: 'hidden',
          textAlign: 'right',
          minWidth: 72,
        },
      ]}
    >
      {pct(value)}
    </Text>
  );
};

export const Loading = ({ label }: { label?: string }) => (
  <View style={{ padding: SPACE.xl, alignItems: 'center' }} accessibilityLabel={label ?? 'Loading'}>
    <ActivityIndicator color={C.amber} />
    {label ? <Text style={[s.dim, { marginTop: 8 }]}>{label}</Text> : null}
  </View>
);

export const Empty = ({ children }: { children: React.ReactNode }) => <Text style={[s.dim, { padding: SPACE.lg, textAlign: 'center', lineHeight: 18 }]}>{children}</Text>;

/** Empty state that says what goes here and offers the way to fill it. */
export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: { label: string; onPress: () => void; icon?: IconName } }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 36, paddingHorizontal: SPACE.xl }}>
      <View style={{ width: 56, height: 56, borderRadius: 16, backgroundColor: C.card, borderWidth: StyleSheet.hairlineWidth, borderColor: C.line, alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
        <Icon name={icon} size={26} color={C.amber} />
      </View>
      <Text style={[s.h2, { textAlign: 'center' }]}>{title}</Text>
      {body ? <Text style={[s.dim, { textAlign: 'center', marginTop: 6, lineHeight: 18, maxWidth: 300 }]}>{body}</Text> : null}
      {action ? (
        <Press onPress={action.onPress} style={[s.btn, s.row, { marginTop: 18, paddingHorizontal: 20, gap: 8 }]}>
          {action.icon ? <Icon name={action.icon} size={18} color={C.onAmber} /> : null}
          <Text style={s.btnText}>{action.label}</Text>
        </Press>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------ data viz
/** Small area sparkline with optional dashed base (previous close). */
export function Chart({ data, color, width, height, base }: { data: number[]; color: string; width: number; height: number; base?: number }) {
  if (data.length < 2) return <View style={{ width, height }} />;
  const all = base != null ? [...data, base] : data;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const x = (i: number) => (i / (data.length - 1)) * width;
  const y = (v: number) => height - 2 - ((v - min) / span) * (height - 4);
  const line = data.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;
  const id = `g${color.replace(/[^a-z0-9]/gi, '')}`;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={color} stopOpacity="0.3" />
          <Stop offset="1" stopColor={color} stopOpacity="0" />
        </LinearGradient>
      </Defs>
      {base != null && <Path d={`M0,${y(base)} L${width},${y(base)}`} stroke={C.faint} strokeWidth={1} strokeDasharray="2,3" />}
      <Path d={area} fill={`url(#${id})`} />
      <Path d={line} stroke={color} strokeWidth={1.6} fill="none" />
    </Svg>
    </View>
  );
}

type TapeItem = { symbol: string; label: string; price: number; changePct: number };

/** Endless scrolling ticker tape. With Reduce Motion on it becomes a still, swipeable strip. */
export function TickerTape({ items, onPress }: { items: TapeItem[]; onPress?: (sym: string) => void }) {
  const reduced = useReducedMotion();
  const [x] = useState(() => new RNAnimated.Value(0));
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!w || reduced) return;
    x.setValue(0);
    // Constant motion: linear, native driver, no JS per frame.
    const anim = RNAnimated.loop(RNAnimated.timing(x, { toValue: -w, duration: w * 28, easing: Easing.linear, useNativeDriver: true }));
    anim.start();
    return () => anim.stop();
  }, [w, x, reduced]);
  const frame: ViewStyle = { overflow: 'hidden', backgroundColor: C.panel, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line, minHeight: 34 };
  if (!items.length) return <View style={frame} />;
  const cell = (it: TapeItem) => (
    <Pressable key={it.symbol} onPress={() => onPress?.(it.symbol)} accessibilityRole="button" accessibilityLabel={`${it.label} ${fmt(it.price)}, ${it.changePct >= 0 ? 'up' : 'down'} ${Math.abs(it.changePct).toFixed(2)} percent`} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
      <Text style={[num, { fontSize: T.caption, color: C.dim }]}>
        <Text style={{ color: C.amber, fontFamily: FONT.monoBold }}>{it.label} </Text>
        <Text style={{ color: C.text }}>{fmt(it.price)} </Text>
        <Text style={{ color: tone(it.changePct) }}>{it.changePct >= 0 ? '▲' : '▼'}{Math.abs(it.changePct).toFixed(2)}%</Text>
      </Text>
    </Pressable>
  );
  if (reduced) {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[frame, { flexGrow: 0, flexShrink: 0 }]}>
        {items.map(cell)}
      </ScrollView>
    );
  }
  return (
    <View style={frame}>
      <RNAnimated.View style={{ flexDirection: 'row', transform: [{ translateX: x }] }}>
        <View style={{ flexDirection: 'row' }} onLayout={(e) => setW(e.nativeEvent.layout.width)}>{items.map(cell)}</View>
        <View style={{ flexDirection: 'row' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{items.map(cell)}</View>
      </RNAnimated.View>
    </View>
  );
}

/** Horizontal tab strip (detail screen). Tab switches never animate; they tick a haptic. */
export function TabStrip<K extends string>({ tabs, value, onChange }: { tabs: readonly (readonly [K, string])[]; value: K; onChange: (t: K) => void }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line, flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ paddingHorizontal: 6 }}
    >
      {tabs.map(([k, l]) => {
        const on = value === k;
        return (
          <Pressable
            key={k}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => {
              if (on) return;
              haptic.select();
              onChange(k);
            }}
            style={{ paddingHorizontal: 12, minHeight: 48, justifyContent: 'center', borderBottomWidth: 2, borderColor: on ? C.amber : 'transparent' }}
          >
            <Text style={{ color: on ? C.amber : C.dim, fontWeight: on ? '800' : '600', fontSize: T.caption + 1, letterSpacing: 0.5 }}>{l}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
