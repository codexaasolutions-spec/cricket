/* Navigation graph (port of MainActivity.kt NavHost) + PWA shell (update / install prompts). */
import { useEffect, useState } from 'react';
import { useT } from './i18n';
import { wt } from './i18n/web';
import { Routes, match, useNav } from './ui/router';
import { useServices } from './ui/services';
import { useObservable } from './ui/hooks';
import { OnboardingScreen, HomeScreen, HistoryScreen, SettingsScreen, HelpScreen, LicensesScreen } from './ui/screens/HomeScreens';
import { TeamsScreen, TeamEditScreen, PlayersScreen } from './ui/screens/TeamScreens';
import { MatchWizardScreen } from './ui/screens/MatchWizardScreen';
import { MatchHubScreen } from './ui/screens/MatchHubScreen';
import { BroadcastStudioScreen } from './ui/screens/BroadcastStudioScreen';
import { StreamSettingsScreen } from './ui/screens/StreamSettingsScreen';
import { GraphicsStudioScreen } from './ui/screens/GraphicsStudioScreen';
import { ControllerScreen } from './ui/screens/ControllerScreen';
import { AiAssistantScreen } from './ui/screens/AiAssistantScreen';
import { BowlingActionScreen } from './ui/screens/BowlingActionScreen';
import { ScreenScaffold } from './ui/components/common';

export function App({ updateReady, onUpdate }: { updateReady: boolean; onUpdate: () => void }) {
  const nav = useNav();
  const s = useServices();
  const prefs = useObservable(s.settings.app);
  const path = nav.loc.path;

  // A pairing link opened by the phone's own camera app goes straight to the scorer screen (even before onboarding).
  const pairingLink = nav.loc.query.get('pair') === '1';
  useEffect(() => {
    if (pairingLink && path !== Routes.CONTROLLER) nav.navigate(`${Routes.CONTROLLER}${location.search}${location.hash}`, { replace: true });
  }, [pairingLink, path]); // eslint-disable-line react-hooks/exhaustive-deps

  let screen;
  if (!prefs.onboardingDone && !pairingLink && path !== Routes.CONTROLLER) {
    screen = <OnboardingScreen onDone={() => { s.settings.updateApp((a) => ({ ...a, onboardingDone: true })); nav.navigate(Routes.HOME, { replace: true }); }} />;
  } else {
    screen = route(path, nav.loc.query);
  }
  return (
    <>
      {screen}
      <ShellBanners updateReady={updateReady} onUpdate={onUpdate} />
    </>
  );
}

function route(path: string, query: URLSearchParams) {
  let p: Record<string, string> | null;
  switch (path) {
    case Routes.HOME: return <HomeScreen />;
    case Routes.ONBOARDING: return <HomeScreen />;
    case Routes.TEAMS: return <TeamsScreen />;
    case Routes.PLAYERS: return <PlayersScreen />;
    case Routes.WIZARD: return <MatchWizardScreen key={query.get('draft') ?? 'new'} draftId={query.get('draft')} />;
    case Routes.STREAM_SETTINGS: return <StreamSettingsScreen />;
    case Routes.GRAPHICS: return <GraphicsStudioScreen />;
    case Routes.CONTROLLER: return <ControllerScreen />;
    case Routes.HISTORY: return <HistoryScreen />;
    case Routes.SETTINGS: return <SettingsScreen />;
    case Routes.HELP: return <HelpScreen />;
    case Routes.LICENSES: return <LicensesScreen />;
    case Routes.BOWLING: return <BowlingActionScreen />;
    case Routes.AI: return <AiAssistantScreen />;
  }
  if ((p = match(`${Routes.TEAM}/:id`, path))) return <TeamEditScreen key={p.id} teamId={p.id} />;
  if ((p = match(`${Routes.MATCH}/:id`, path))) return <MatchHubScreen key={p.id} matchId={p.id} />;
  if ((p = match(`${Routes.STUDIO}/:id`, path))) return <BroadcastStudioScreen key={p.id} matchId={p.id} />;
  return <NotFound />;
}

function NotFound() {
  const nav = useNav();
  return (
    <ScreenScaffold title="404">
      <p className="pt-6 text-muted">Page not found.</p>
      <button className="btn mt-4" onClick={() => nav.navigate(Routes.HOME, { replace: true })}>Home</button>
    </ScreenScaffold>
  );
}

interface InstallPromptEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }

function ShellBanners({ updateReady, onUpdate }: { updateReady: boolean; onUpdate: () => void }) {
  const t = useT();
  const nav = useNav();
  const [install, setInstall] = useState<InstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const on = (e: Event) => { e.preventDefault(); setInstall(e as InstallPromptEvent); };
    addEventListener('beforeinstallprompt', on);
    const installed = () => setInstall(null);
    addEventListener('appinstalled', installed);
    return () => { removeEventListener('beforeinstallprompt', on); removeEventListener('appinstalled', installed); };
  }, []);
  // Never cover the studio or the scorer screen.
  const busy = nav.loc.path.startsWith(Routes.STUDIO) || nav.loc.path.startsWith(Routes.CONTROLLER);
  if (busy) return null;
  if (updateReady) {
    return (
      <div className="toast !bottom-4 flex items-center gap-3" role="status">
        <span>{wt(t, 'update_ready')}</span>
        <button className="btn btn-text !text-pitch" onClick={onUpdate}>{wt(t, 'reload')}</button>
      </div>
    );
  }
  if (install && !dismissed && nav.loc.path === Routes.HOME) {
    return (
      <div className="toast !bottom-4 flex items-center gap-3" role="status">
        <button className="btn btn-text !text-pitch" onClick={async () => { await install.prompt(); await install.userChoice.catch(() => null); setInstall(null); }}>{wt(t, 'install_app')}</button>
        <button className="btn btn-text" aria-label="close" onClick={() => setDismissed(true)}>✕</button>
      </div>
    );
  }
  return null;
}
