// Every key Glintick stores on the device, in one place. They keep their original "sp." prefix
// (from the app's old name, StockPulse) on purpose: renaming them would strand the data already
// saved on installed phones, the widget and synced accounts. Add new keys here, never inline.
export const KEYS = {
  /** Version 1 single watchlist (read once to migrate into watchlists.v2). */
  watchlistLegacy: 'sp.watchlist',
  watchlists: 'sp.watchlists.v2',
  alerts: 'sp.alerts',
  portfolio: 'sp.portfolio.v1',
  onboarded: 'sp.onboarded',
  displayCurrency: 'sp.displayCurrency',
  server: 'sp.server',
  deviceId: 'sp.deviceId',
  cloudMeta: 'sp.cloud.meta',
  widget: 'sp.widget',
  /** Prefix for the persisted response cache. */
  cachePrefix: 'sp.cache.',
} as const;
