// Supabase client for sign-in and cloud sync. Optional: without the two EXPO_PUBLIC_ values below
// the app runs exactly as before, fully on-device, and the Account screen says sync isn't set up.
// Both values are public by design (Row Level Security protects the data); never put a secret key here.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

// Written out in full so Expo inlines them at build time.
const URL_ = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';

export const cloudConfigured = /^https:\/\/.+/.test(URL_) && KEY.length > 20;

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient | null {
  if (!cloudConfigured) return null;
  if (client) return client;
  client = createClient(URL_, KEY, {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  if (Platform.OS !== 'web') {
    // Refresh the session only while the app is on screen.
    AppState.addEventListener('change', (state) => {
      if (state === 'active') client?.auth.startAutoRefresh();
      else client?.auth.stopAutoRefresh();
    });
  }
  return client;
}
