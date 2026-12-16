import React, { useEffect } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ScreenOrientation from 'expo-screen-orientation';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { DarkTheme, Stack, ThemeProvider, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { JetBrainsMono_400Regular } from '@expo-google-fonts/jetbrains-mono/400Regular';
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono/500Medium';
import { JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono/700Bold';
import * as Notifications from 'expo-notifications';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider } from '../store';
import { CloudProvider } from '../cloud/CloudProvider';
import { SplitProvider, WIDE_BREAKPOINT } from '../layout';
import { C } from '../ui';
import { KEYS } from '../storageKeys';

// Navigation chrome uses the app palette, so no light default (#f2f2f2) shows behind screens.
const NAV_THEME = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: C.bg, card: C.panel, border: C.line, text: C.text, primary: C.amber, notification: C.amber },
};

// Hold the splash until the numeral face is ready, so prices never reflow from a fallback font.
SplashScreen.preventAutoHideAsync().catch(() => undefined);

function NotificationRouter() {
  const router = useRouter();

  useEffect(() => {
    if (Platform.OS === 'web') return;

    const openFromNotification = (n: Notifications.Notification | undefined) => {
      const sym = n?.request.content.data?.symbol;
      if (typeof sym === 'string' && sym.length > 0) {
        router.push({ pathname: '/stock/[symbol]', params: { symbol: sym } });
      }
    };

    try {
      const initial = Notifications.getLastNotificationResponse();
      if (initial?.notification) {
        openFromNotification(initial.notification);
        Notifications.clearLastNotificationResponse();
      }
    } catch {
      // Ignore if notification module is unavailable in the current runtime.
    }

    const sub = Notifications.addNotificationResponseReceivedListener((res) => {
      openFromNotification(res.notification);
    });
    return () => sub.remove();
  }, [router]);

  return null;
}

/** First launch with no saved lists goes to setup; anyone who already has data skips it. */
function OnboardingGate() {
  const router = useRouter();
  useEffect(() => {
    (async () => {
      const [done, lists] = await Promise.all([AsyncStorage.getItem(KEYS.onboarded), AsyncStorage.getItem(KEYS.watchlists)]);
      if (done) return;
      if (lists) await AsyncStorage.setItem(KEYS.onboarded, '1');
      else router.replace('/onboarding');
    })().catch(() => undefined);
  }, [router]);
  return null;
}

/** Phones stay portrait (the full-screen chart unlocks landscape); tablets rotate freely. */
function OrientationPolicy() {
  const { width, height } = useWindowDimensions();
  const tablet = Math.min(width, height) >= WIDE_BREAKPOINT - 168; // >= 600dp short side
  useEffect(() => {
    if (Platform.OS === 'web') return;
    (tablet ? ScreenOrientation.unlockAsync() : ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP)).catch(() => undefined);
  }, [tablet]);
  return null;
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({ JetBrainsMono_400Regular, JetBrainsMono_500Medium, JetBrainsMono_700Bold });
  const ready = fontsLoaded || !!fontError;

  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  if (!ready) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: C.bg }}>
    <SafeAreaProvider>
      <ThemeProvider value={NAV_THEME}>
      <AppProvider>
      <CloudProvider>
      <SplitProvider>
        <StatusBar style="light" />
        <NotificationRouter />
        <OnboardingGate />
        <OrientationPolicy />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: C.bg } }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="stock/[symbol]" />
          <Stack.Screen name="chart/[symbol]" options={{ animation: 'fade', orientation: 'all' }} />
          <Stack.Screen name="onboarding" options={{ animation: 'fade', gestureEnabled: false }} />
          <Stack.Screen name="account" options={{ animation: 'slide_from_right' }} />
          <Stack.Screen name="terminal" options={{ animation: 'fade' }} />
        </Stack>
      </SplitProvider>
      </CloudProvider>
      </AppProvider>
      </ThemeProvider>
    </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
