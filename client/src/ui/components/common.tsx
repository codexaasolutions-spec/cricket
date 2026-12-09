/* Shared building blocks (port of ui/components/Common.kt + ui/Theme.kt). */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Routes, useNav } from '../router';
import { useT } from '../../i18n';
import type { MatchState } from '../../core/scoring';
import { formatFixed } from '../../core/util';

export const Pc = {
  Ink: '#080f1c', Surface: '#101d30', SurfaceHigh: '#17283f', Line: '#293b53', Text: '#eef3fa', Muted: '#a4b4c9',
  Pitch: '#d8b66d', Signal: '#e6ba65', Live: '#d94358', Four: '#63b3ed', Six: '#d8b66d', Wicket: '#e65b6e', Extra: '#e6ba65',
};

export function ScreenScaffold({ title, actions, children, wide = false, noBack = false }: { title: string; actions?: ReactNode; children: ReactNode; wide?: boolean; noBack?: boolean }) {
  const nav = useNav();
  const t = useT();
  useEffect(() => { document.title = `${title} · Pocket Cricket`; }, [title]);
  return (
    <div className="app-screen min-h-full bg-ink safe-bottom">
      <nav className="workspace-nav" aria-label="Pocket Cricket">
        <button className="workspace-wordmark" onClick={() => nav.navigate(Routes.HOME)}><LogoMark size={32} /><span>POCKET<br />CRICKET</span></button>
        {([
          [Routes.HOME, t('recent_matches')], [Routes.WIZARD, t('create_match')],
          [Routes.TEAMS, t('teams')], [Routes.PLAYERS, t('players')],
          [Routes.GRAPHICS, t('graphics_studio')], [Routes.STREAM_SETTINGS, t('broadcast_settings')],
          [Routes.CONTROLLER, t('scorer_phone')], [Routes.HISTORY, t('match_history')], [Routes.SETTINGS, t('settings')],
        ] as [string, string][]).map(([path, label], i) => <button key={path} aria-current={nav.loc.path === path ? 'page' : undefined} onClick={() => nav.navigate(path)}><span className="num workspace-index">{String(i + 1).padStart(2, '0')}</span>{label}</button>)}
      </nav>
      <header className="sticky top-0 z-30 bg-ink/95 backdrop-blur safe-top border-b border-line/60">
        <div className={`mx-auto flex h-14 items-center gap-1 px-2 ${wide ? 'max-w-7xl' : 'max-w-3xl'}`}>
          {!noBack && (
            <button className="btn btn-text h-10 w-10 !p-0 text-text" onClick={() => nav.back()} aria-label={t('back')}>
              <BackIcon />
            </button>
          )}
          <h1 className="min-w-0 flex-1 truncate px-2 text-[19px] font-semibold">{title}</h1>
          <div className="flex items-center gap-1">{actions}</div>
        </div>
      </header>
      <main className={`mx-auto px-4 pb-10 ${wide ? 'max-w-7xl' : 'max-w-3xl'}`}>{children}</main>
    </div>
  );
}

export const BackIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" className="rtl:-scale-x-100" aria-hidden><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></svg>
);

export function LogoMark({ size = 44 }: { size?: number }) {
  return <img src="/icons/icon.svg" width={size} height={size} alt="" className="shrink-0" />;
}

export function Panel({ children, onClick, className = '' }: { children: ReactNode; onClick?: () => void; className?: string }) {
  if (onClick) return <button type="button" className={`panel panel-click block w-full ${className}`} onClick={onClick}>{children}</button>;
  return <div className={`panel ${className}`}>{children}</div>;
}

export const SectionLabel = ({ children, className = '' }: { children: ReactNode; className?: string }) => <div className={`label-small pt-[18px] pb-2 ${className}`}>{children}</div>;

export const StatusDot = ({ color, pulse = false }: { color: string; pulse?: boolean }) => <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${pulse ? 'pulse' : ''}`} style={{ background: color }} />;

export function KeyValue({ label, value, valueColor }: { label: string; value: ReactNode; valueColor?: string }) {
  return (
    <div className="flex items-center py-1 text-[14px]">
      <span className="flex-1 text-muted">{label}</span>
      <span className="num text-[16px]" style={{ color: valueColor ?? Pc.Text }}>{value}</span>
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="switch disabled:opacity-40" onClick={() => onChange(!checked)} />;
}

export function SwitchRow({ label, value, onChange, hint, disabled }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string; disabled?: boolean }) {
  return (
    <div className="py-1.5">
      <div className="flex items-center gap-3">
        <span className="flex-1">{label}</span>
        <Switch checked={value} onChange={onChange} label={label} disabled={disabled} />
      </div>
      {hint && <p className="mt-0.5 text-[13px] text-muted">{hint}</p>}
    </div>
  );
}

export function Chip({ selected, onClick, children, disabled, title }: { selected?: boolean; onClick: () => void; children: ReactNode; disabled?: boolean; title?: string }) {
  return <button type="button" className="chip" aria-pressed={!!selected} onClick={onClick} disabled={disabled} title={title}>{selected ? <span aria-hidden className="text-pitch">✓</span> : null}{children}</button>;
}

export function TextField({ label, value, onChange, placeholder, type = 'text', error, autoFocus, inputMode, maxLength, className = '', onEnter, autoComplete = 'off', dir }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; error?: string | null; autoFocus?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']; maxLength?: number; className?: string; onEnter?: () => void; autoComplete?: string; dir?: 'ltr' | 'rtl' | 'auto';
}) {
  return (
    <label className={`field ${className}`}>
      <span>{label}</span>
      <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} type={type} aria-invalid={!!error} autoFocus={autoFocus}
        inputMode={inputMode} maxLength={maxLength} autoComplete={autoComplete} spellCheck={false} dir={dir}
        onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }} />
      {error && <span className="!text-wicket">{error}</span>}
    </label>
  );
}

export function NumberStepper({ label, value, onChange, min, max, step = 1 }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number }) {
  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="flex-1">{label}</span>
      <button type="button" className="btn btn-outline !h-9 !min-h-9 !w-9 !p-0" onClick={() => onChange(Math.max(min, value - step))} disabled={value <= min} aria-label={`${label} −`}>−</button>
      <span className="num w-12 text-center text-lg">{value}</span>
      <button type="button" className="btn btn-outline !h-9 !min-h-9 !w-9 !p-0" onClick={() => onChange(Math.min(max, value + step))} disabled={value >= max} aria-label={`${label} +`}>+</button>
    </div>
  );
}

export function Slider({ label, value, onChange, min, max, step, display }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; display?: string }) {
  return (
    <label className="block py-1.5">
      <div className="flex text-[14px]"><span className="flex-1">{label}</span><span className="num text-muted">{display ?? value}</span></div>
      <input type="range" className="mt-1 w-full accent-[var(--color-pitch)]" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function Dialog({ title, children, onDismiss, actions, wide = false }: { title?: ReactNode; children: ReactNode; onDismiss: () => void; actions?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDismiss(); };
    addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => { removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onDismiss]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onDismiss(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" className={`dialog outline-none ${wide ? '!max-w-3xl' : ''}`}>
        {title && <h2 className="mb-3 text-[20px] font-semibold">{title}</h2>}
        <div>{children}</div>
        {actions && <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({ title, text, confirm, onConfirm, onDismiss, destructive = false }: { title: string; text: string; confirm: string; onConfirm: () => void; onDismiss: () => void; destructive?: boolean }) {
  const t = useT();
  return (
    <Dialog title={title} onDismiss={onDismiss} actions={<>
      <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>
      <button className={`btn btn-text ${destructive ? '!text-wicket' : ''}`} onClick={() => { onConfirm(); onDismiss(); }}>{confirm}</button>
    </>}>
      <p className="text-muted">{text}</p>
    </Dialog>
  );
}

/** Simple single-choice list used in dialogs (players, dismissal types ...). */
export function ChoiceList<T>({ items, label, selected, enabled = () => true, onSelect, keyOf }: {
  items: T[]; label: (t: T) => ReactNode; selected: T | null | undefined; enabled?: (t: T) => boolean; onSelect: (t: T) => void; keyOf: (t: T) => string;
}) {
  return (
    <div role="listbox" className="flex flex-col">
      {items.map((item) => {
        const on = selected != null && keyOf(item) === keyOf(selected);
        const ok = enabled(item);
        return (
          <button key={keyOf(item)} type="button" role="option" aria-selected={on} disabled={!ok} onClick={() => onSelect(item)}
            className={`my-0.5 flex w-full items-center rounded px-2.5 py-2.5 text-start ${on ? 'bg-pitch/18' : 'hover:bg-surface-high'} ${ok ? '' : 'text-muted/50'}`}>
            <span className="flex-1">{label(item)}</span>
            {on && <span className="text-pitch">✓</span>}
          </button>
        );
      })}
    </div>
  );
}

export function ballChipColor(label: string): string {
  if (label.includes('W') && !label.includes('Wd')) return Pc.Wicket;
  if (label === '6' || label.endsWith('+6')) return Pc.Six;
  if (label === '4' || label.endsWith('+4')) return Pc.Four;
  if (label.includes('Wd') || label.startsWith('Nb')) return Pc.Extra;
  return Pc.SurfaceHigh;
}

export function BallChip({ label }: { label: string }) {
  const c = ballChipColor(label);
  return <span className="ball-chip" style={{ background: c, color: c === Pc.SurfaceHigh ? Pc.Text : '#000' }}>{label}</span>;
}

/** Compact live score line used at the top of the scoring screens. */
export function ScoreHeader({ state, className = '' }: { state: MatchState; className?: string }) {
  const t = useT();
  const inn = state.current;
  const cfg = state.config;
  if (!inn) {
    return (
      <div className={`match-score-panel bg-surface p-4 ${className}`}>
        <div className="font-semibold">{cfg.title}</div>
        {cfg.tossText() && <div className="text-[14px] text-muted">{cfg.tossText()}</div>}
      </div>
    );
  }
  const team = cfg.team(inn.battingTeamId);
  const showBatters = !team.scoreOnly;
  const showBowler = !cfg.team(inn.bowlingTeamId).scoreOnly;
  const striker = inn.strikerId ? inn.batters.get(inn.strikerId) : undefined;
  const non = inn.nonStrikerId ? inn.batters.get(inn.nonStrikerId) : undefined;
  const bowlerId = inn.bowlerId ?? inn.lastOverBowlerId;
  const bowler = bowlerId ? inn.bowlers.get(bowlerId) : undefined;
  return (
    <div className={`match-score-panel bg-surface p-4 ${className}`} aria-live="polite">
      <div className="flex items-end gap-2" dir="ltr">
        <span className="pb-1 font-semibold uppercase text-muted">{team.shortName}</span>
        <span className="num text-[34px] leading-none">{inn.runs}-{inn.wickets}</span>
        <span className="num pb-0.5 text-[20px] text-muted">{inn.oversText}/{inn.maxOvers}</span>
        <span className="flex-1" />
        <div className="num text-end text-[15px]">
          <div className="text-muted">CRR {formatFixed(inn.currentRunRate, 2)}</div>
          {inn.requiredRunRate != null && <div className="text-signal">RRR {formatFixed(inn.requiredRunRate, 2)}</div>}
        </div>
      </div>
      {inn.runsNeeded != null && !inn.completed && <div className="text-[14px] text-signal">{t('need_runs', inn.runsNeeded, inn.ballsRemaining)}</div>}
      {state.result && <div className="font-semibold text-pitch">{state.result.text}</div>}
      {showBatters && <div className="truncate text-[14px]">
        {[striker && inn.strikerId ? `${cfg.player(inn.strikerId)?.name}* ${striker.runs}(${striker.balls})` : null,
          non && inn.nonStrikerId ? `${cfg.player(inn.nonStrikerId)?.name} ${non.runs}(${non.balls})` : null].filter(Boolean).join('   ')}
      </div>}
      {!showBatters && <div className="truncate text-[14px]">{team.name}</div>}
      {showBowler && bowler && bowlerId && <div className="text-[14px] text-muted">{cfg.player(bowlerId)?.name}  {bowler.figures()} ({bowler.oversText(inn.ballsPerOver)})</div>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5" dir="ltr">
        {inn.thisOverBalls.slice(-10).map((b) => <BallChip key={b.eventId} label={b.label} />)}
        {inn.freeHitNext && !inn.completed && <span className="font-bold text-signal">FREE HIT</span>}
      </div>
    </div>
  );
}

/** Short-lived message at the bottom (Android Snackbar). */
export function useToast(): [ReactNode, (m: string) => void] {
  const [msg, setMsg] = useState<{ text: string; id: number } | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3500);
    return () => clearTimeout(t);
  }, [msg]);
  const node = msg ? <div className="toast" role="status" key={msg.id}>{msg.text}</div> : null;
  return [node, (text: string) => setMsg({ text, id: Date.now() })];
}

export function formatDate(ms: number, lang: string): string {
  try { return new Date(ms).toLocaleDateString(lang === 'ur' ? 'ur-PK' : undefined, { year: '2-digit', month: 'numeric', day: 'numeric' }); } catch { return new Date(ms).toLocaleDateString(); }
}
