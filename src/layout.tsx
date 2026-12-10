// Adaptive layout: phones push a stock screen; tablets (>= 768dp) keep the list on the left and
// show the selected stock on the right. Components size themselves from the pane they sit in,
// not the whole window, via useContentWidth().
import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';

export const WIDE_BREAKPOINT = 768;
export const LIST_PANE_WIDTH = 400;

export const useIsWide = () => useWindowDimensions().width >= WIDE_BREAKPOINT;

const PaneWidthCtx = createContext<number | null>(null);

/** Width available to the current pane (falls back to the window width on phones). */
export function useContentWidth() {
  const win = useWindowDimensions().width;
  return useContext(PaneWidthCtx) ?? win;
}

export const PaneWidth = ({ width, children }: { width: number | null; children: React.ReactNode }) => (
  <PaneWidthCtx.Provider value={width}>{children}</PaneWidthCtx.Provider>
);

type Split = { selected: string | null; select: (sym: string | null) => void };
const SplitCtx = createContext<Split>({ selected: null, select: () => undefined });

export function SplitProvider({ children }: { children: React.ReactNode }) {
  const [selected, setSelected] = useState<string | null>(null);
  const value = useMemo(() => ({ selected, select: setSelected }), [selected]);
  return <SplitCtx.Provider value={value}>{children}</SplitCtx.Provider>;
}

export const useSplit = () => useContext(SplitCtx);

/** Open a stock: right pane on tablets, a pushed screen on phones. */
export function useOpenStock() {
  const router = useRouter();
  const wide = useIsWide();
  const { select } = useSplit();
  return useCallback(
    (symbol: string) => {
      if (wide) select(symbol);
      else router.push({ pathname: '/stock/[symbol]', params: { symbol } });
    },
    [wide, select, router],
  );
}
