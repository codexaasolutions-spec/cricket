/* Port of MatchHubScreen.kt: score / scorecard (+exports) / commentary / ball editor / audit. */
import { useEffect, useMemo, useState } from 'react';
import { useI18n, useT, type StringKey } from '../../i18n';
import { Routes, useNav } from '../router';
import { useServices } from '../services';
import { useObservable, useWakeLock } from '../hooks';
import { BallChip, Dialog, Pc, ScoreHeader, ScreenScaffold, SectionLabel, useToast } from '../components/common';
import { ScorePad, describeForUndo } from '../components/ScorePad';
import { EditMatchDialog } from '../components/EditMatchDialog';
import { wt } from '../../i18n/web';
import type { LiveMatch } from '../../app/live';
import { Ball, Ev, Scorecard, ballInput, type BallInput, type BallRecord, type MatchState } from '../../core/scoring';
import { formatFixed } from '../../core/util';
import { EXPORT_KINDS, exportMatch, shareOrDownload, type ExportKind } from '../../export/exporter';

export function useLiveMatch(matchId: string): { lm: LiveMatch | null; failed: boolean } {
  const s = useServices();
  const [lm, setLm] = useState<LiveMatch | null>(() => (s.live.value?.matchId === matchId ? s.live.value : null));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    s.openMatch(matchId).then((x) => { if (alive) { setLm(x); setFailed(x == null); } }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [matchId, s]);
  return { lm, failed };
}

export function MatchHubScreen({ matchId }: { matchId: string }) {
  const t = useT();
  const nav = useNav();
  const s = useServices();
  const { lm, failed } = useLiveMatch(matchId);
  const prefs = useObservable(s.settings.app);
  useWakeLock(prefs.keepScreenOn);
  if (!lm) return <ScreenScaffold title={t('loading')}>{failed ? <p className="pt-6 text-wicket">{t('match_not_found')}</p> : <p className="pt-6 text-muted">…</p>}</ScreenScaffold>;
  return <MatchHub lm={lm} onGoLive={() => nav.navigate(`${Routes.STUDIO}/${matchId}`)} haptics={prefs.haptics} />;
}

function MatchHub({ lm, onGoLive, haptics }: { lm: LiveMatch; onGoLive: () => void; haptics: boolean }) {
  const t = useT();
  const state = useObservable(lm.state);
  const saveError = useObservable(lm.saveError);
  const [tab, setTab] = useState(0);
  const [toast, showToast] = useToast();
  const [editing, setEditing] = useState(false);
  useEffect(() => lm.onMessage(showToast), [lm, showToast]);
  const tabs: StringKey[] = ['tab_score', 'tab_scorecard', 'tab_commentary', 'tab_balls', 'tab_audit'];
  return (
    <ScreenScaffold title={state.config.title} actions={<>
      <button className="btn btn-text" onClick={() => setEditing(true)} aria-label={wt(t, 'edit_match')} title={wt(t, 'edit_match')}>✎ {wt(t, 'edit')}</button>
      <button className="btn btn-text !font-bold !text-live" onClick={onGoLive}>{t('go_live')}</button>
    </>}>
      <div className="match-tabs scroll-x sticky z-20 -mx-4 flex border-b border-line bg-ink px-2" role="tablist">
        {tabs.map((k, i) => <button key={k} role="tab" aria-selected={tab === i} className="tab" onClick={() => setTab(i)}>{t(k)}</button>)}
      </div>
      {saveError && <p className="mt-2 rounded bg-wicket/15 p-2 text-wicket" role="alert">{saveError}</p>}
      <div className="pt-2">
        {tab === 0 && <>
          <ScoreHeader state={state} />
          <div className="h-2" />
          <ScorePad state={state} haptics={haptics}
            submit={(e) => { const r = lm.submit(e); return r.kind === 'Rejected' ? r.reason : null; }}
            validate={(e) => lm.engine.wouldAccept(e)}
            undo={() => lm.undo()}
            lastEventLabel={describeForUndo(state, lm.engine.lastUserEvent())}
            onEditBalls={() => setTab(3)} />
          <p className="pt-3 text-center text-[12px] text-muted max-md:hidden">0–6 · W · D (wide) · N (no-ball) · B · L · U (undo)</p>
        </>}
        {tab === 1 && <ScorecardView state={state} lm={lm} onMessage={showToast} />}
        {tab === 2 && <CommentaryView state={state} />}
        {tab === 3 && <BallEditor state={state} lm={lm} />}
        {tab === 4 && <AuditView lm={lm} state={state} />}
      </div>
      {toast}
      {editing && <EditMatchDialog lm={lm} onDismiss={() => setEditing(false)} onSaved={showToast} />}
    </ScreenScaffold>
  );
}

function ScorecardView({ state, lm, onMessage }: { state: MatchState; lm: LiveMatch; onMessage: (m: string) => void }) {
  const t = useT();
  const card = useMemo(() => Scorecard.from(state), [state]);
  const [busy, setBusy] = useState<ExportKind | null>(null);
  return (
    <div>
      <div className="scroll-x flex gap-1.5 pb-1">
        {(Object.keys(EXPORT_KINDS) as ExportKind[]).map((k) => (
          <button key={k} className="btn btn-outline" disabled={busy != null} onClick={async () => {
            setBusy(k);
            try { await lm.flush(); await shareOrDownload(await exportMatch(lm.engine, k)); } catch (e) { onMessage((e as Error).message); } finally { setBusy(null); }
          }}>{k === 'MATCH_FILE' ? t('export_match_file') : EXPORT_KINDS[k].ext.toUpperCase()}</button>
        ))}
      </div>
      {card.result && <p className="pt-2 font-semibold text-pitch">{card.result}</p>}
      {card.playerOfMatch && <p className="text-muted">{t('player_of_match_value', card.playerOfMatch)}</p>}
      {card.innings.length === 0 && <p className="pt-4 text-muted">{t('no_balls_yet')}</p>}
      {card.innings.map((c, idx) => (
        <section key={idx}>
          <SectionLabel>{c.title} — {c.teamName}</SectionLabel>
          <div className="num text-[24px]" dir="ltr">{c.total}</div>
          <table className="table mt-1">
            <thead><tr><th className="w-[46%]">{t('batter')}</th><th className="r">R</th><th className="r">B</th><th className="r">4s</th><th className="r">6s</th><th className="r">SR</th></tr></thead>
            <tbody>
              {c.batting.map((b) => (
                <tr key={b.playerId}>
                  <td><div className={b.atCrease ? 'font-semibold' : ''}>{b.name}{b.atCrease ? '*' : ''}</div><div className="text-[12px] text-muted">{b.dismissal}</div></td>
                  <td className="r">{b.runs}</td><td className="r">{b.balls}</td><td className="r">{b.fours}</td><td className="r">{b.sixes}</td><td className="r">{formatFixed(b.strikeRate, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="py-1 text-muted">{t('extras')} {c.extras}</p>
          {c.didNotBat.length > 0 && <p className="text-[13px] text-muted">{t('did_not_bat')}: {c.didNotBat.join(', ')}</p>}
          <table className="table mt-2">
            <thead><tr><th className="w-[46%]">{t('bowler')}</th><th className="r">O</th><th className="r">M</th><th className="r">R</th><th className="r">W</th><th className="r">Econ</th></tr></thead>
            <tbody>{c.bowling.map((b) => <tr key={b.playerId}><td>{b.name}</td><td className="r">{b.overs}</td><td className="r">{b.maidens}</td><td className="r">{b.runs}</td><td className="r">{b.wickets}</td><td className="r">{formatFixed(b.economy, 2)}</td></tr>)}</tbody>
          </table>
          {c.fallOfWickets.length > 0 && <><SectionLabel>{t('fall_of_wickets')}</SectionLabel><p className="whitespace-pre-line text-[13px] text-muted">{c.fallOfWickets.join('\n')}</p></>}
          {c.partnerships.length > 0 && <><SectionLabel>{t('partnerships')}</SectionLabel><p className="whitespace-pre-line text-[13px] text-muted">{c.partnerships.join('\n')}</p></>}
          {c.overByOver.length > 0 && <><SectionLabel>{t('over_by_over')}</SectionLabel><Worm points={c.overByOver} /></>}
        </section>
      ))}
    </div>
  );
}

/** Simple over-by-over cumulative runs chart from real data. */
function Worm({ points }: { points: [number, number][] }) {
  const max = Math.max(1, ...points.map((p) => p[1]));
  return (
    <div className="flex h-[120px] items-end gap-1 rounded-md bg-surface p-2" dir="ltr" role="img" aria-label={points.map(([o, r]) => `${o}: ${r}`).join(', ')}>
      {points.map(([o, r]) => <div key={o} title={`Over ${o}: ${r}`} className="flex-1 rounded-t-sm" style={{ height: `${(100 * r) / max}%`, background: 'rgb(25 195 125 / .7)' }} />)}
    </div>
  );
}

function CommentaryView({ state }: { state: MatchState }) {
  const t = useT();
  const color = (k: string) => (k === 'WICKET' ? Pc.Wicket : k === 'BOUNDARY' ? Pc.Four : k === 'MILESTONE' ? Pc.Signal : k === 'OVER' || k === 'INNINGS' ? Pc.Pitch : Pc.Text);
  return (
    <div>
      <p className="pb-2 text-[14px] text-muted">{t('auto_commentary_note')}</p>
      {state.commentary.length === 0 && <p className="text-muted">{t('no_balls_yet')}</p>}
      {[...state.commentary].reverse().slice(0, 200).map((c, i) => (
        <div key={`${c.eventId}-${i}`} className="flex py-1.5">
          <span className="num w-12 shrink-0 text-muted">{c.overText}</span>
          <span style={{ color: color(c.kind) }} dir="ltr" className="flex-1 text-start">{c.text}</span>
        </div>
      ))}
    </div>
  );
}

function BallEditor({ state, lm }: { state: MatchState; lm: LiveMatch }) {
  const t = useT();
  const cfg = state.config;
  const [editing, setEditing] = useState<BallRecord | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const options: [string, BallInput][] = editing ? [
    ['0', Ball.dot()], ['1', Ball.runs(1)], ['2', Ball.runs(2)], ['3', Ball.runs(3)], ['4', Ball.runs(4)], ['6', Ball.runs(6)], ['Wd', Ball.wide()], ['Nb', Ball.noBall()],
    ['1B', Ball.bye(1)], ['1Lb', Ball.legBye(1)], ['W bowled', Ball.wicket('BOWLED')], ['W lbw', Ball.wicket('LBW')], ['W caught', Ball.wicket('CAUGHT', editing.input.wicket?.fielderId ?? null)],
  ] : [];
  return (
    <div>
      <p className="pb-2 text-[14px] text-muted">{t('edit_ball_hint')}</p>
      {message && <p className="text-signal" role="alert">{message}</p>}
      {[...state.innings].reverse().map((inn) => (
        <div key={inn.index}>
          <SectionLabel>{cfg.team(inn.battingTeamId).name}</SectionLabel>
          {[...inn.balls].reverse().map((b) => (
            <button key={b.eventId} type="button" onClick={() => setEditing(b)} className="flex w-full items-center py-2 text-start hover:bg-surface">
              <span className="num w-12 shrink-0 text-muted" dir="ltr">{b.overBallText(cfg.rules.ballsPerOver)}</span>
              <BallChip label={b.label} />
              <span className="ms-2 truncate text-muted">{cfg.player(b.bowlerId)?.name} → {cfg.player(b.strikerId)?.name}</span>
            </button>
          ))}
        </div>
      ))}
      {editing && (
        <Dialog title={t('edit_ball_title', editing.overBallText(cfg.rules.ballsPerOver), editing.label)} onDismiss={() => setEditing(null)} actions={<>
          <button className="btn btn-text" onClick={() => setEditing(null)}>{t('cancel')}</button>
          <button className="btn btn-text !text-wicket" onClick={() => { const r = lm.delete(editing.eventId); setMessage(r.kind === 'Rejected' ? r.reason : null); setEditing(null); }}>{t('delete_ball')}</button>
        </>}>
          <p className="text-muted">{t('replace_with')}</p>
          <div className="grid grid-cols-4 gap-1 pt-1">
            {options.map(([label, input]) => (
              <button key={label} className="btn btn-outline !min-h-10 !rounded-md !px-1 text-[13px]" onClick={() => {
                const r = lm.replace(editing.eventId, Ev.ball(editing.eventId, Date.now(), ballInput(input)));
                setMessage(r.kind === 'Rejected' ? r.reason : null);
                setEditing(null);
              }}>{label}</button>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}

function AuditView({ lm, state }: { lm: LiveMatch; state: MatchState }) {
  const { t, lang } = useI18n();
  const entries = useMemo(() => lm.engine.audit(), [lm, state]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <p className="pb-2 text-[14px] text-muted">{t('audit_note')}</p>
      {entries.length === 0 && <p className="text-muted">—</p>}
      {[...entries].reverse().map((a, i) => (
        <div key={i} className="flex gap-2 py-1">
          <span className="w-16 shrink-0 text-muted">{new Date(a.at).toLocaleTimeString(lang === 'ur' ? 'ur-PK' : undefined, { hour: '2-digit', minute: '2-digit' })}</span>
          <span className="num w-16 shrink-0" style={{ color: a.action === 'add' ? Pc.Pitch : Pc.Signal }}>{a.action.toUpperCase()}</span>
          <span className="line-clamp-2" dir="ltr">{a.detail}</span>
        </div>
      ))}
    </div>
  );
}
