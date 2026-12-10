// Ensure background task definition runs at top-level before Expo Router mounts.
import './src/alerts';
import 'expo-router/entry';

// Android home-screen widget task handler (no-op in Expo Go / web).
import { registerWidget } from './src/widget';
registerWidget();
