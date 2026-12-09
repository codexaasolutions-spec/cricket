/*
 * The scorer's keypad (port of ScorePad.kt), shared by the scoring screen, the single-phone studio
 * (compact) and the second-phone controller. Every action becomes a MatchEvent validated by the
 * rules engine; nothing is ever scored without an explicit tap (or key press).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { ChoiceList, ConfirmDialog, Dialog, Panel, Pc, Chip, TextField } from './common';
import {
  DISMISSALS, DISMISSAL_KINDS, Ev, LEAVE_KINDS, LEAVE_KIND_LIST, MatchEngine, autoStartChoices, ballInput,
  type BallInput, type DismissalKind, type Extra, type LeaveKind, type MatchEvent, type MatchState, type NoBallRunsKind, type PlayerRef,
} from '../../core/scoring';
import { capitalize, idiv } from '../../core/util';
import { vibrate } from '../hooks';

type PadDialog = 'WICKET' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE' | 'UNDO' | 'BOWLER' | 'MORE';
const id = () => MatchEngine.newId();
const now = () => Date.now();

export interface ScorePadProps {
  state: MatchState;
  /** null when accepted, otherwise the reason it was refused. */
  submit: (e: MatchEvent) => string | null;
  /** Dry-run check used to disable impossible choices (e.g. an ineligible bowler). */
  validate: (e: MatchEvent) => string | null;
  undo: () => void;
  lastEventLabel: string | null;
  onEditBalls: () => void;
  compact?: boolean;
  haptics?: boolean;
  /** Enable desktop keyboard shortcuts (0-6, W, D, N, B, L, U). */
  keyboard?: boolean;
}

export function ScorePad({ state, submit, validate, undo, lastEventLabel, onEditBalls, compact = false, haptics = true, keyboard = true }: ScorePadProps) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<PadDialog | null>(null);
  const send = (e: MatchEvent) => { vibrate(haptics, 18); setError(submit(e)); };
  const ball = (i: BallInput) => send(Ev.ball(id(), now(), i));
  const ready = state.pending === 'NONE';

  const keys = useRef({ ball, setDialog, ready, canUndo: lastEventLabel != null, dialog });
  keys.current = { ball, setDialog, ready, canUndo: lastEventLabel != null, dialog };
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (k.dialog || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.querySelector('[role="dialog"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'u' && k.canUndo) { e.preventDefault(); k.setDialog('UNDO'); return; }
      if (!k.ready) return;
      const runs: Record<string, BallInput> = { '0': ballInput(), '1': ballInput({ runs: 1 }), '2': ballInput({ runs: 2 }), '3': ballInput({ runs: 3 }), '4': ballInput({ runs: 4, boundary: true }), '5': ballInput({ runs: 5 }), '6': ballInput({ runs: 6, boundary: true }) };
      if (runs[key]) { e.preventDefault(); k.ball(runs[key]); return; }
      const dlg: Record<string, PadDialog> = { w: 'WICKET', d: 'WIDE', n: 'NO_BALL', b: 'BYE', l: 'LEG_BYE' };
      if (dlg[key]) { e.preventDefault(); k.setDialog(dlg[key]); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [keyboard]);

  const h = compact ? 46 : 62;
  return (
    <div className="w-full">
      {error && <div className="mb-1.5 rounded bg-wicket/12 p-2 text-wicket" role="alert">{error}</div>}
      {state.pending === 'START_INNINGS' && <StartInningsPanel state={state} validate={validate} onStart={send} />}
      {state.pending === 'SELECT_BATTER' && <SelectBatterPanel state={state} onPick={(pid) => send(Ev.newBatter(id(), now(), pid))} />}
      {state.pending === 'SELECT_BOWLER' && <SelectBowlerPanel state={state} validate={validate} onPick={(pid) => send(Ev.changeBowler(id(), now(), pid))} />}
      {state.pending === 'MATCH_COMPLETE' && <MatchCompletePanel state={state} onEvent={send} />}
      {ready && <>
        <PadRow h={h}>
          <PadKey label="0" onClick={() => ball(ballInput())} />
          <PadKey label="1" onClick={() => ball(ballInput({ runs: 1 }))} />
          <PadKey label="2" onClick={() => ball(ballInput({ runs: 2 }))} />
          <PadKey label="3" onClick={() => ball(ballInput({ runs: 3 }))} />
        </PadRow>
        <PadRow h={h}>
          <PadKey label="4" color={Pc.Four} onClick={() => ball(ballInput({ runs: 4, boundary: true }))} />
          <PadKey label="5" onClick={() => ball(ballInput({ runs: 5 }))} />
          <PadKey label="6" color={Pc.Six} onClick={() => ball(ballInput({ runs: 6, boundary: true }))} />
          <PadKey label={t('key_wicket')} color={Pc.Wicket} onClick={() => setDialog('WICKET')} />
        </PadRow>
        <PadRow h={h}>
          <PadKey label={t('key_wide')} color={Pc.Extra} small onClick={() => setDialog('WIDE')} />
          <PadKey label={t('key_no_ball')} color={Pc.Extra} small onClick={() => setDialog('NO_BALL')} />
          <PadKey label={t('key_bye')} small onClick={() => setDialog('BYE')} />
          <PadKey label={t('key_leg_bye')} small onClick={() => setDialog('LEG_BYE')} />
        </PadRow>
      </>}
      <PadRow h={compact ? 40 : 50}>
        <PadKey label={t('key_undo')} color={Pc.SurfaceHigh} small disabled={lastEventLabel == null} onClick={() => setDialog('UNDO')} />
        <PadKey label={t('key_edit_ball')} color={Pc.SurfaceHigh} small onClick={onEditBalls} />
        <PadKey label={t('key_over_bowler')} color={Pc.SurfaceHigh} small disabled={state.activeInnings == null || state.config.team(state.activeInnings.bowlingTeamId).scoreOnly} onClick={() => setDialog('BOWLER')} />
        <PadKey label={t('key_more')} color={Pc.SurfaceHigh} small onClick={() => setDialog('MORE')} />
      </PadRow>

      {dialog === 'WICKET' && <WicketDialog state={state} onDismiss={() => setDialog(null)} onPick={ball} />}
      {dialog === 'WIDE' && <RunsDialog title={t('key_wide')} label={t('wide_extra_runs')} options={[0, 1, 2, 3, 4]} boundaryAt={4} onDismiss={() => setDialog(null)} onPick={(r, b) => ball(ballInput({ extra: 'WIDE', runs: r, boundary: b }))} />}
      {dialog === 'NO_BALL' && <NoBallDialog onDismiss={() => setDialog(null)} onPick={ball} />}
      {dialog === 'BYE' && <RunsDialog title={t('key_bye')} label={t('runs_taken')} options={[1, 2, 3, 4]} boundaryAt={4} onDismiss={() => setDialog(null)} onPick={(r, b) => ball(ballInput({ extra: 'BYE', runs: r, boundary: b }))} />}
      {dialog === 'LEG_BYE' && <RunsDialog title={t('key_leg_bye')} label={t('runs_taken')} options={[1, 2, 3, 4]} boundaryAt={4} onDismiss={() => setDialog(null)} onPick={(r, b) => ball(ballInput({ extra: 'LEG_BYE', runs: r, boundary: b }))} />}
      {dialog === 'UNDO' && <ConfirmDialog title={t('undo_title')} text={t('undo_text', lastEventLabel ?? '')} confirm={t('key_undo')} destructive onConfirm={() => { undo(); setError(null); }} onDismiss={() => setDialog(null)} />}
      {dialog === 'BOWLER' && <BowlerChangeDialog state={state} validate={validate} onDismiss={() => setDialog(null)} onPick={(pid) => send(Ev.changeBowler(id(), now(), pid))} />}
      {dialog === 'MORE' && <MoreDialog state={state} onDismiss={() => setDialog(null)} onEvent={send} />}
    </div>
  );
}

function PadRow({ h, children }: { h: number; children: ReactNode }) {
  return <div className="grid grid-cols-4 gap-1.5 py-[3px]" style={{ height: h }}>{children}</div>;
}

function PadKey({ label, onClick, color = Pc.Surface, small = false, disabled = false }: { label: string; onClick: () => void; color?: string; small?: boolean; disabled?: boolean }) {
  const dark = color === Pc.Surface || color === Pc.SurfaceHigh;
  return (
    <button type="button" className="key !min-h-0 h-full min-w-0 overflow-hidden px-0.5 leading-tight" disabled={disabled} onClick={onClick}
      style={{ background: color, color: dark ? Pc.Text : '#000', fontSize: small ? 15 : label.length > 3 ? 'clamp(14px, 4.2vw, 22px)' : 26, borderColor: dark ? Pc.Line : 'transparent' }}>
      {label}
    </button>
  );
}

const PadPanel = ({ children }: { children: ReactNode }) => <Panel className="mb-2 w-full">{children}</Panel>;

/* ------------------------------------------------------------------ pending panels */

function StartInningsPanel({ state, validate, onStart }: { state: MatchState; validate: (e: MatchEvent) => string | null; onStart: (e: MatchEvent) => void }) {
  const t = useT();
  const cfg = state.config;
  const superOver = state.isTiedAwaitingSuperOver() || (state.current?.isSuperOver === true && state.innings.filter((i) => i.isSuperOver).length % 2 === 1);
  const [battingId, setBattingId] = useState(state.nextBattingTeamId() ?? cfg.teamA.id);
  const [striker, setStriker] = useState<string | null>(null);
  const [nonStriker, setNonStriker] = useState<string | null>(null);
  const [bowler, setBowler] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  // Reset choices when the innings changes or the batting side is switched.
  useEffect(() => { setBattingId(state.nextBattingTeamId() ?? cfg.teamA.id); }, [state.innings.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setStriker(null); setNonStriker(null); setBowler(null); }, [battingId, state.innings.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const batting = cfg.team(battingId);
  const bowling = cfg.opponentOf(battingId);
  // Score-only sides: the app picks the placeholder openers / opening bowler.
  useEffect(() => {
    const a = autoStartChoices(state, battingId, (s, n, b) => validate(Ev.startInnings('probe', 0, battingId, s, n, b, superOver)) == null);
    if (a.striker) setStriker(a.striker);
    if (a.nonStriker) setNonStriker(a.nonStriker);
    if (a.bowler) setBowler(a.bowler);
  }, [battingId, state.innings.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const ev = striker && nonStriker && bowler ? Ev.startInnings(id(), now(), battingId, striker, nonStriker, bowler, superOver) : null;
  const problem = ev ? validate(ev) : null;
  return (
    <PadPanel>
      <div className="text-[20px] font-semibold">{superOver ? t('start_super_over') : t('start_innings')}</div>
      {state.innings.length === 0 && cfg.battingFirstTeamId() == null
        ? <div className="flex flex-wrap gap-2 pt-1">{[cfg.teamA, cfg.teamB].map((tm) => <Chip key={tm.id} selected={battingId === tm.id} onClick={() => setBattingId(tm.id)}>{tm.name}</Chip>)}</div>
        : <div className="text-muted">{t('team_to_bat', batting.name)}</div>}
      <div className="h-2" />
      {([[t('striker'), striker, 1], [t('non_striker'), nonStriker, 2], [t('opening_bowler'), bowler, 3]] as const)
        .filter(([, , idx]) => (idx === 3 ? !bowling.scoreOnly : !batting.scoreOnly)).map(([label, value, idx]) => (
        <button key={idx} type="button" className="btn btn-outline my-0.5 w-full !justify-start !rounded-md" onClick={() => setPick(idx)}>
          {label}: {value ? cfg.player(value)?.name : '—'}
        </button>
      ))}
      {problem && <p className="text-wicket">{problem}</p>}
      <button className="btn mt-2 w-full" disabled={!ev || problem != null} onClick={() => ev && onStart(ev)}>{t('start')}</button>
      {pick > 0 && (
        <PlayerPickDialog title={pick === 3 ? t('opening_bowler') : t('choose_batter')} players={pick === 3 ? bowling.players : batting.players}
          disabled={new Set([pick === 1 ? nonStriker : pick === 2 ? striker : null].filter((x): x is string => !!x))}
          onDismiss={() => setPick(0)} onPick={(pid) => { if (pick === 1) setStriker(pid); else if (pick === 2) setNonStriker(pid); else setBowler(pid); setPick(0); }} />
      )}
    </PadPanel>
  );
}

function SelectBatterPanel({ state, onPick }: { state: MatchState; onPick: (id: string) => void }) {
  const t = useT();
  const inn = state.activeInnings;
  if (!inn) return null;
  const team = state.config.team(inn.battingTeamId);
  if (team.scoreOnly) return <PadPanel><div className="text-muted">{t('next_batter')} …</div></PadPanel>;
  const available = team.players.filter((p) => { const b = inn.batters.get(p.id); return (!b || b.retiredHurt) && p.id !== inn.strikerId && p.id !== inn.nonStrikerId; });
  return (
    <PadPanel>
      <div className="text-[20px] font-semibold">{t('next_batter')}</div>
      <div className="max-h-80 overflow-y-auto">
        {available.map((p) => (
          <button key={p.id} type="button" className="btn btn-outline my-0.5 w-full !justify-start !rounded-md" onClick={() => onPick(p.id)}>
            {p.name}{inn.batters.get(p.id)?.retiredHurt ? `  (${t('returning_retired_hurt')})` : ''}
          </button>
        ))}
      </div>
    </PadPanel>
  );
}

function SelectBowlerPanel({ state, validate, onPick }: { state: MatchState; validate: (e: MatchEvent) => string | null; onPick: (id: string) => void }) {
  const t = useT();
  const inn = state.activeInnings;
  if (!inn) return null;
  const scoreOnly = state.config.team(inn.bowlingTeamId).scoreOnly;
  return (
    <PadPanel>
      <div className="text-[20px] font-semibold">{t('bowler_for_over', idiv(inn.legalBalls, inn.ballsPerOver) + 1)}</div>
      {scoreOnly && <p className="text-[13px] text-muted">{wt(t, 'auto_bowler_hint')}</p>}
      <BowlerList state={state} validate={validate} onPick={onPick} />
    </PadPanel>
  );
}

function BowlerList({ state, validate, onPick }: { state: MatchState; validate: (e: MatchEvent) => string | null; onPick: (id: string) => void }) {
  const inn = state.activeInnings;
  if (!inn) return null;
  const team = state.config.team(inn.bowlingTeamId);
  return (
    <div className="max-h-[340px] overflow-y-auto">
      {team.players.map((p) => {
        const reason = validate(Ev.changeBowler('probe', 0, p.id));
        const b = inn.bowlers.get(p.id);
        return (
          <button key={p.id} type="button" title={reason ?? undefined} disabled={reason != null} onClick={() => onPick(p.id)} className="btn btn-outline my-0.5 w-full !justify-between !rounded-md">
            <span>{p.name}</span>
            <span className="num text-muted" dir="ltr">{b ? `${b.oversText(inn.ballsPerOver)}-${b.maidens}-${b.runsConceded}-${b.wickets}` : ''}</span>
          </button>
        );
      })}
    </div>
  );
}

function MatchCompletePanel({ state, onEvent }: { state: MatchState; onEvent: (e: MatchEvent) => void }) {
  const t = useT();
  const [picking, setPicking] = useState(false);
  const pom = state.playerOfMatchId ? state.config.player(state.playerOfMatchId)?.name : null;
  const named = [state.config.teamA, state.config.teamB].filter((tm) => !tm.scoreOnly).flatMap((tm) => tm.players);
  return (
    <PadPanel>
      <div className="text-[20px] font-semibold text-pitch">{state.result?.text ?? t('match_complete')}</div>
      {named.length > 0 && <div className="text-muted">{t('player_of_match_value', pom ?? '—')}</div>}
      {named.length > 0 && <button className="btn btn-outline mt-1.5" onClick={() => setPicking(true)}>{t('choose_player_of_match')}</button>}
      {picking && <PlayerPickDialog title={t('choose_player_of_match')} players={named} disabled={new Set()}
        onDismiss={() => setPicking(false)} onPick={(pid) => { onEvent(Ev.setPlayerOfMatch(id(), now(), pid)); setPicking(false); }} />}
    </PadPanel>
  );
}

/* ------------------------------------------------------------------ dialogs */

export function PlayerPickDialog({ title, players, disabled, onDismiss, onPick }: { title: string; players: PlayerRef[]; disabled: Set<string>; onDismiss: () => void; onPick: (id: string) => void }) {
  const t = useT();
  return (
    <Dialog title={title} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>}>
      <div className="max-h-[420px] overflow-y-auto">
        <ChoiceList items={players} keyOf={(p) => p.id} label={(p) => p.name} selected={null} enabled={(p) => !disabled.has(p.id)} onSelect={(p) => onPick(p.id)} />
      </div>
    </Dialog>
  );
}

function RunsDialog({ title, label, options, boundaryAt, onDismiss, onPick }: { title: string; label: string; options: number[]; boundaryAt: number | null; onDismiss: () => void; onPick: (r: number, boundary: boolean) => void }) {
  const t = useT();
  return (
    <Dialog title={title} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>}>
      <p className="text-muted">{label}</p>
      <div className="mt-2 flex gap-1.5">
        {options.map((r) => <button key={r} className="btn num flex-1 !px-0 !text-[20px]" onClick={() => { onPick(r, r === boundaryAt); onDismiss(); }}>{r === boundaryAt ? `${r}⚑` : r}</button>)}
      </div>
      {boundaryAt != null && <p className="pt-2 text-[14px] text-muted">{t('boundary_flag_hint')}</p>}
    </Dialog>
  );
}

function NoBallDialog({ onDismiss, onPick }: { onDismiss: () => void; onPick: (b: BallInput) => void }) {
  const t = useT();
  const [kind, setKind] = useState<NoBallRunsKind>('BAT');
  const opts = kind === 'BAT' ? [0, 1, 2, 3, 4, 6] : [0, 1, 2, 3, 4];
  return (
    <Dialog title={t('key_no_ball')} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>}>
      <div className="flex flex-wrap gap-1.5">
        <Chip selected={kind === 'BAT'} onClick={() => setKind('BAT')}>{t('off_bat')}</Chip>
        <Chip selected={kind === 'BYE'} onClick={() => setKind('BYE')}>{t('key_bye')}</Chip>
        <Chip selected={kind === 'LEG_BYE'} onClick={() => setKind('LEG_BYE')}>{t('key_leg_bye')}</Chip>
      </div>
      <p className="py-2 text-muted">{t('runs_besides_penalty')}</p>
      <div className="flex gap-1.5">
        {opts.map((r) => <button key={r} className="btn num flex-1 !px-0 !text-[20px]" onClick={() => {
          onPick(ballInput({ extra: 'NO_BALL', runs: r, noBallKind: kind, boundary: r === 4 || (r === 6 && kind === 'BAT') }));
          onDismiss();
        }}>{r}</button>)}
      </div>
    </Dialog>
  );
}

function WicketDialog({ state, onDismiss, onPick }: { state: MatchState; onDismiss: () => void; onPick: (b: BallInput) => void }) {
  const t = useT();
  const inn = state.activeInnings;
  const cfg = state.config;
  const [delivery, setDelivery] = useState<Extra>('NONE');
  const [kind, setKind] = useState<DismissalKind | null>(null);
  const [outId, setOutId] = useState<string | null>(inn?.strikerId ?? null);
  const [fielder, setFielder] = useState<string | null>(null);
  const [runs, setRuns] = useState(0);
  if (!inn) return null;
  const freeHit = inn.freeHitNext;
  const kinds = DISMISSAL_KINDS.filter((k) => {
    const d = DISMISSALS[k];
    if (delivery === 'WIDE') return d.allowedOnWide;
    if (delivery === 'NO_BALL') return d.allowedOnNoBallOrFreeHit;
    return freeHit ? d.allowedOnNoBallOrFreeHit : true;
  });
  const needsFielder = kind === 'CAUGHT' || kind === 'STUMPED' || kind === 'RUN_OUT';
  const runsAllowed = kind === 'RUN_OUT' || kind === 'OBSTRUCTING_FIELD';
  const fielders = cfg.team(inn.bowlingTeamId).players;
  const anonBat = cfg.team(inn.battingTeamId).scoreOnly;
  const anonField = cfg.team(inn.bowlingTeamId).scoreOnly;
  return (
    <Dialog title={t('key_wicket') + (freeHit ? ' — FREE HIT' : '')} onDismiss={onDismiss} actions={<>
      <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>
      <button className="btn btn-text !text-wicket" disabled={!kind} onClick={() => {
        if (!kind) return;
        onPick(ballInput({ extra: delivery, runs: runsAllowed ? runs : 0, wicket: { kind, playerOutId: outId, fielderId: needsFielder ? fielder : null } }));
        onDismiss();
      }}>{t('confirm_wicket')}</button>
    </>}>
      <div className="max-h-[60dvh] overflow-y-auto">
        <p className="text-muted">{t('delivery')}</p>
        <div className="flex flex-wrap gap-1.5 pt-1">
          <Chip selected={delivery === 'NONE'} onClick={() => { setDelivery('NONE'); setKind(null); }}>{t('legal')}</Chip>
          <Chip selected={delivery === 'WIDE'} onClick={() => { setDelivery('WIDE'); setKind(null); }}>{t('key_wide')}</Chip>
          <Chip selected={delivery === 'NO_BALL'} onClick={() => { setDelivery('NO_BALL'); setKind(null); }}>{t('key_no_ball')}</Chip>
        </div>
        <p className="pt-2 text-muted">{t('how_out')}</p>
        <ChoiceList items={kinds} keyOf={(k) => k} label={(k) => capitalize(DISMISSALS[k].label)} selected={kind} onSelect={(k) => { setKind(k); if (!DISMISSALS[k].nonStrikerCanBeOut) setOutId(inn.strikerId); }} />
        {kind && DISMISSALS[kind].nonStrikerCanBeOut && <>
          <p className="pt-2 text-muted">{t('who_is_out')}</p>
          <ChoiceList items={[inn.strikerId, inn.nonStrikerId].filter((x): x is string => !!x)} keyOf={(x) => x} label={(x) => (anonBat ? (x === inn.strikerId ? t('striker') : t('non_striker')) : cfg.player(x)?.name ?? x)} selected={outId} onSelect={setOutId} />
        </>}
        {needsFielder && !anonField && <>
          <p className="pt-2 text-muted">{t('fielder')}</p>
          <ChoiceList items={fielders} keyOf={(p) => p.id} label={(p) => p.name} selected={fielders.find((p) => p.id === fielder)} onSelect={(p) => setFielder(p.id)} />
        </>}
        {runsAllowed && <>
          <p className="pt-2 text-muted">{t('runs_completed')}</p>
          <div className="flex gap-1.5">{[0, 1, 2, 3].map((r) => <Chip key={r} selected={runs === r} onClick={() => setRuns(r)}>{r}</Chip>)}</div>
        </>}
      </div>
    </Dialog>
  );
}

function BowlerChangeDialog({ state, validate, onDismiss, onPick }: { state: MatchState; validate: (e: MatchEvent) => string | null; onDismiss: () => void; onPick: (id: string) => void }) {
  const t = useT();
  const inn = state.activeInnings;
  return (
    <Dialog title={t('key_over_bowler')} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('close')}</button>}>
      {inn && <>
        <p className="text-muted">{t('over_status', idiv(inn.legalBalls, inn.ballsPerOver) + 1, inn.legalBalls % inn.ballsPerOver, inn.ballsPerOver)}</p>
        <p className="py-1.5 text-[14px] text-muted">{t('over_auto_hint')}</p>
        <p className="font-semibold">{t('change_bowler_mid_over')}</p>
        <BowlerList state={state} validate={validate} onPick={(pid) => { onPick(pid); onDismiss(); }} />
      </>}
    </Dialog>
  );
}

function MoreDialog({ state, onDismiss, onEvent }: { state: MatchState; onDismiss: () => void; onEvent: (e: MatchEvent) => void }) {
  const t = useT();
  const inn = state.activeInnings;
  const cfg = state.config;
  const [sub, setSub] = useState(0);
  const [batter, setBatter] = useState<string | null>(null);
  const [leave, setLeave] = useState<LeaveKind>('RETIRED_HURT');
  const [team, setTeam] = useState(inn?.battingTeamId ?? cfg.teamA.id);
  const [overs, setOvers] = useState(String(inn?.maxOvers ?? cfg.rules.oversPerInnings));
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('Rain');
  const cancel = <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>;
  const Item = ({ label, enabled = true, action }: { label: string; enabled?: boolean; action: () => void }) =>
    <button type="button" disabled={!enabled} onClick={action} className="w-full rounded px-3 py-3 text-start text-pitch hover:bg-pitch/10 disabled:text-muted/50 disabled:hover:bg-transparent">{label}</button>;
  switch (sub) {
    case 0:
      return (
        <Dialog title={t('key_more')} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('close')}</button>}>
          <Item label={t('runs_not_boundary')} enabled={inn != null} action={() => setSub(1)} />
          <Item label={t('swap_strike')} enabled={!!inn?.strikerId && !!inn.nonStrikerId} action={() => { onEvent(Ev.swapStrike(id(), now())); onDismiss(); }} />
          <Item label={t('retire_batter')} enabled={inn != null} action={() => setSub(2)} />
          <Item label={t('penalty_runs')} enabled={state.status !== 'COMPLETED'} action={() => setSub(3)} />
          <Item label={t('revise_target')} enabled={state.status !== 'COMPLETED'} action={() => setSub(4)} />
          <Item label={t('add_commentary')} action={() => setSub(5)} />
          <Item label={t('end_innings')} enabled={inn != null} action={() => setSub(6)} />
          <Item label={t('abandon_match')} enabled={state.status !== 'COMPLETED' && state.status !== 'ABANDONED'} action={() => setSub(7)} />
        </Dialog>
      );
    case 1:
      return <RunsDialog title={t('runs_not_boundary')} label={t('runs_ran_hint')} options={[4, 5, 6, 7]} boundaryAt={null} onDismiss={onDismiss} onPick={(r) => onEvent(Ev.ball(id(), now(), ballInput({ runs: r, boundary: false })))} />;
    case 2:
      return (
        <Dialog title={t('retire_batter')} onDismiss={onDismiss} actions={<>{cancel}
          <button className="btn btn-text" disabled={!batter} onClick={() => { if (batter) { onEvent(Ev.batterLeaves(id(), now(), batter, leave)); onDismiss(); } }}>{t('confirm')}</button></>}>
          <ChoiceList items={[inn?.strikerId, inn?.nonStrikerId].filter((x): x is string => !!x)} keyOf={(x) => x} label={(x) => cfg.player(x)?.name ?? x} selected={batter} onSelect={setBatter} />
          <div className="my-2 border-t border-line" />
          <ChoiceList items={LEAVE_KIND_LIST} keyOf={(x) => x} label={(x) => capitalize(LEAVE_KINDS[x].label)} selected={leave} onSelect={setLeave} />
        </Dialog>
      );
    case 3:
      return (
        <Dialog title={t('penalty_runs')} onDismiss={onDismiss} actions={<>{cancel}<button className="btn btn-text" onClick={() => { onEvent(Ev.penalty(id(), now(), team, 5)); onDismiss(); }}>{t('award_5')}</button></>}>
          <p className="text-muted">{t('penalty_to')}</p>
          <ChoiceList items={[cfg.teamA.id, cfg.teamB.id]} keyOf={(x) => x} label={(x) => cfg.team(x).name} selected={team} onSelect={setTeam} />
        </Dialog>
      );
    case 4:
      return (
        <Dialog title={t('revise_target')} onDismiss={onDismiss} actions={<>{cancel}
          <button className="btn btn-text" disabled={!overs || !Number.isFinite(Number(overs))} onClick={() => { onEvent(Ev.reviseTarget(id(), now(), Number(overs), target ? Number(target) : null)); onDismiss(); }}>{t('confirm')}</button></>}>
          <p className="text-[14px] text-muted">{t('revise_hint')}</p>
          <div className="flex flex-col gap-2 pt-2">
            <TextField label={t('overs')} value={overs} onChange={(v) => setOvers(v.replace(/\D/g, '').slice(0, 3))} inputMode="numeric" />
            <TextField label={t('target_optional')} value={target} onChange={(v) => setTarget(v.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" />
          </div>
        </Dialog>
      );
    case 5:
      return (
        <Dialog title={t('add_commentary')} onDismiss={onDismiss} actions={<>{cancel}<button className="btn btn-text" disabled={!note.trim()} onClick={() => { onEvent(Ev.commentaryNote(id(), now(), note.trim())); onDismiss(); }}>{t('add')}</button></>}>
          <textarea className="input min-h-24" value={note} onChange={(e) => setNote(e.target.value.slice(0, 300))} rows={3} autoFocus />
        </Dialog>
      );
    case 6:
      return <ConfirmDialog title={t('end_innings')} text={t('end_innings_text')} confirm={t('end_innings')} destructive onConfirm={() => onEvent(Ev.endInnings(id(), now(), 'Declared / closed by scorer'))} onDismiss={onDismiss} />;
    default:
      return (
        <Dialog title={t('abandon_match')} onDismiss={onDismiss} actions={<>{cancel}<button className="btn btn-text !text-wicket" onClick={() => { onEvent(Ev.abandon(id(), now(), reason.trim() || 'Abandoned')); onDismiss(); }}>{t('abandon_match')}</button></>}>
          <TextField label={t('reason')} value={reason} onChange={(v) => setReason(v.slice(0, 80))} />
        </Dialog>
      );
  }
}

/** Text label for the last event, used by the undo confirmation. */
export function describeForUndo(state: MatchState, e: MatchEvent | null): string | null {
  if (!e) return null;
  const cfg = state.config;
  switch (e.type) {
    case 'Ball': {
      for (let i = state.innings.length - 1; i >= 0; i--) {
        const b = [...state.innings[i].balls].reverse().find((x) => x.eventId === e.id);
        if (b) return `${b.overBallText(cfg.rules.ballsPerOver)}  ${b.label}${cfg.teamOfPlayer(b.strikerId)?.scoreOnly ? '' : `  (${cfg.player(b.strikerId)?.name})`}`;
      }
      return MatchEngine.describe(e);
    }
    case 'NewBatter': return `New batter: ${cfg.player(e.batterId)?.name}`;
    case 'ChangeBowler': return `Bowler: ${cfg.player(e.bowlerId)?.name}`;
    case 'StartInnings': return 'Start of innings';
    default: return MatchEngine.describe(e);
  }
}
