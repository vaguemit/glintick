// Safe entry for the Android widget. The widget library looks up its native module the moment
// it is imported, which would crash Expo Go, so it is only required when that module exists.
import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';
import { type WidgetRow, saveWidgetRows } from './data';

export const widgetsAvailable =
  Platform.OS === 'android' && (TurboModuleRegistry.get('AndroidWidget') != null || NativeModules.AndroidWidget != null);

type RenderModule = typeof import('./render');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = (): RenderModule | null => (widgetsAvailable ? (require('./render') as RenderModule) : null);

export function registerWidget() {
  lib()?.register();
}

/** Mirror the latest watchlist prices onto any home-screen widget. No-op without a native build. */
export async function updateWidget(rows: WidgetRow[]) {
  const data = { rows, updatedAt: Date.now() };
  await saveWidgetRows(data).catch(() => undefined);
  await lib()?.pushToWidget(rows, data.updatedAt).catch(() => undefined);
}
