/* Minimal client-side router (History API). Routes mirror the Android navigation graph. */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export const Routes = {
  ONBOARDING: '/onboarding', HOME: '/', TEAMS: '/teams', TEAM: '/team', PLAYERS: '/players', WIZARD: '/wizard', MATCH: '/match', STUDIO: '/studio',
  STREAM_SETTINGS: '/stream-settings', GRAPHICS: '/graphics', CONTROLLER: '/controller', HISTORY: '/history', SETTINGS: '/settings', HELP: '/help',
  LICENSES: '/licenses', AI: '/ai', BOWLING: '/bowling-action',
} as const;

export interface Location { path: string; query: URLSearchParams; hash: string }
interface Nav {
  loc: Location;
  navigate(to: string, opts?: { replace?: boolean }): void;
  back(): void;
  canGoBack: boolean;
}

const read = (): Location => ({ path: location.pathname.replace(/\/+$/, '') || '/', query: new URLSearchParams(location.search), hash: location.hash });
const Ctx = createContext<Nav>(null as unknown as Nav);

export function RouterProvider({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState(read);
  const [depth, setDepth] = useState<number>(() => (history.state?.depth as number) ?? 0);
  useEffect(() => {
    if (history.state?.depth == null) history.replaceState({ depth: 0 }, '');
    const onPop = () => { setLoc(read()); setDepth((history.state?.depth as number) ?? 0); };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const nav: Nav = {
    loc,
    canGoBack: depth > 0,
    navigate(to, opts) {
      if (opts?.replace) history.replaceState({ depth }, '', to);
      else { history.pushState({ depth: depth + 1 }, '', to); setDepth(depth + 1); }
      setLoc(read());
      window.scrollTo(0, 0);
    },
    back() { if (depth > 0) history.back(); else nav.navigate(Routes.HOME, { replace: true }); },
  };
  return <Ctx.Provider value={nav}>{children}</Ctx.Provider>;
}

export const useNav = () => useContext(Ctx);

/** Matches "/match/:id" style patterns. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean), b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) out[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return out;
}
