// One haptic per semantic event, always paired with a visual change.
// Silent no-ops on web or when the device has haptics off.
import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

const run = (fn: () => Promise<void>) => {
  if (Platform.OS === 'web') return;
  fn().catch(() => undefined);
};

export const haptic = {
  /** A value ticked to a new option: segmented control, chip, tab strip. */
  select: () => run(() => Haptics.selectionAsync()),
  /** Something committed: watchlist toggle, trigger saved, list reordered. */
  tap: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** A destructive action fired. */
  heavy: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  success: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  warn: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
};
