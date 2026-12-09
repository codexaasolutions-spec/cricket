/* Port of MatchWizardScreen.kt: 6 steps, saved as a draft so an unfinished setup is never lost (also across refreshes). */
import { useEffect, useRef, useState } from 'react';
import { useI18n, type StringKey } from '../../i18n';
import { wt } from '../../i18n/web';
import { Routes, useNav } from '../router';
import { useServices } from '../services';
import { useQuery } from '../hooks';
import { Chip, NumberStepper, ScreenScaffold, SectionLabel, SwitchRow, TextField, Pc } from '../components/common';
import { TeamBadge } from './TeamScreens';
import { newDraft, type MatchDraft } from '../../data/draft';
import type { PlayerRow } from '../../data/db';

export function MatchWizardScreen({ draftId }: { draftId: string | null }) {
  const { t, lang } = useI18n();
  const nav = useNav();
  const s = useServices();
  const { repo } = s;
  const { data: teams = [] } = useQuery(() => repo.teams(), ['teams', 'media']);
  const [d, setD] = useState<MatchDraft>(() => { const o = s.settings.app.value.defaultOvers; return newDraft({ overs: o, maxOversPerBowler: Math.trunc((o + 4) / 5) }); });
  const [loaded, setLoaded] = useState(draftId == null);
  const [step, setStep] = useState(() => Math.max(0, Math.min(5, Number(nav.loc.query.get('step')) || 0)));
  const [error, setError] = useState<string | null>(null);
  const [playersA, setPlayersA] = useState<PlayerRow[]>([]);
  const [playersB, setPlayersB] = useState<PlayerRow[]>([]);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);

  useEffect(() => {
    if (!draftId) return;
    repo.draft(draftId).then((x) => { if (x) setD(x); setLoaded(true); }, () => setLoaded(true));
  }, [draftId, repo]);
  useEffect(() => { if (d.teamAId) repo.players(d.teamAId).then(setPlayersA); else setPlayersA([]); }, [d.teamAId, repo]);
  useEffect(() => { if (d.teamBId) repo.players(d.teamBId).then(setPlayersB); else setPlayersB([]); }, [d.teamBId, repo]);

  const update = (f: (x: MatchDraft) => MatchDraft) => { dirty.current = true; setD(f); };
  const saveDraft = async () => {
    await repo.saveDraft(d);
    if (!draftId) nav.navigate(`${Routes.WIZARD}?draft=${d.id}`, { replace: true });
  };
  /** Opens the team editor; Back returns to this same step of the wizard. */
  const editTeam = async (teamId: string) => {
    await repo.saveDraft(d);
    nav.navigate(`${Routes.WIZARD}?draft=${d.id}&step=${step}`, { replace: true });
    nav.navigate(`${Routes.TEAM}/${teamId}`);
  };
  // Autosave shortly after each change so a refresh or closed tab never loses the setup.
  useEffect(() => {
    if (!loaded || !dirty.current) return;
    const tm = setTimeout(() => { void saveDraft(); }, 800);
    return () => clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, loaded]);

  const steps: StringKey[] = ['wiz_details', 'wiz_teams', 'wiz_format', 'wiz_xi', 'wiz_toss', 'wiz_officials'];
  const setOvers = (o: number) => update((x) => ({ ...x, overs: o, maxOversPerBowler: Math.trunc((o + 4) / 5) }));

  return (
    <ScreenScaffold title={t('create_match')}>
      <div className="flex gap-1 py-2">{steps.map((_, i) => <span key={i} className="h-1 flex-1 rounded-sm" style={{ background: i <= step ? Pc.Pitch : Pc.Line }} />)}</div>
      <h2 className="pb-2 text-[20px] font-semibold"><span className="num">{step + 1}/{steps.length}</span>  {t(steps[step])}</h2>
      {!loaded ? <p className="text-muted">…</p> : <>
        {step === 0 && (
          <div className="flex flex-col gap-2">
            <TextField label={t('match_title')} value={d.title} onChange={(v) => update((x) => ({ ...x, title: v.slice(0, 60) }))} />
            <p className="text-[12px] text-muted">{t('match_title_hint')}</p>
            <TextField label={t('tournament')} value={d.tournament} onChange={(v) => update((x) => ({ ...x, tournament: v.slice(0, 60) }))} />
            <TextField label={t('venue')} value={d.venue} onChange={(v) => update((x) => ({ ...x, venue: v.slice(0, 60) }))} />
            <p className="pt-2 text-muted">{new Date(d.dateMillis).toLocaleDateString(lang === 'ur' ? 'ur-PK' : undefined, { dateStyle: 'medium' })}</p>
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-outline" onClick={() => update((x) => ({ ...x, dateMillis: x.dateMillis - 86_400_000 }))}>−1 {t('day')}</button>
              <button className="btn btn-outline" onClick={() => update((x) => ({ ...x, dateMillis: Date.now() }))}>{t('today')}</button>
              <button className="btn btn-outline" onClick={() => update((x) => ({ ...x, dateMillis: x.dateMillis + 86_400_000 }))}>+1 {t('day')}</button>
              <input type="date" className="input !w-auto" value={new Date(d.dateMillis - new Date(d.dateMillis).getTimezoneOffset() * 60000).toISOString().slice(0, 10)}
                onChange={(e) => { const v = e.target.valueAsDate; if (v) update((x) => ({ ...x, dateMillis: v.getTime() + new Date().getTimezoneOffset() * 60000 + 12 * 3600_000 })); }} />
            </div>
          </div>
        )}
        {step === 1 && <>
          {teams.length < 2 && <div className="pb-2"><p className="text-signal">{t('need_two_teams')}</p><button className="btn mt-2" onClick={() => nav.navigate(`${Routes.TEAM}/new`)}>{t('new_team')}</button></div>}
          {[true, false].map((isA) => (
            <div key={String(isA)}>
              <SectionLabel>{isA ? t('team_a') : t('team_b')}</SectionLabel>
              {teams.map((tm) => {
                const selected = (isA ? d.teamAId : d.teamBId) === tm.id;
                const taken = (isA ? d.teamBId : d.teamAId) === tm.id;
                return (
                  <div key={tm.id} className="mb-1 flex items-stretch gap-1">
                    <button type="button" disabled={taken} aria-pressed={selected}
                      onClick={() => update((x) => (isA ? { ...x, teamAId: tm.id, xiA: [], tossWinnerId: null } : { ...x, teamBId: tm.id, xiB: [], tossWinnerId: null }))}
                      className="flex min-w-0 flex-1 items-center rounded-md p-2.5 text-start" style={{ background: selected ? 'rgb(25 195 125 / .15)' : Pc.Surface }}>
                      <TeamBadge team={tm} size={32} />
                      <span className={`ms-2.5 flex-1 truncate ${taken ? 'text-muted' : ''}`}>{tm.name}</span>
                      {selected && <span className="text-pitch">✓</span>}
                    </button>
                    {selected && <button type="button" className="btn btn-outline !rounded-md" onClick={() => void editTeam(tm.id)}>{wt(t, 'edit')}</button>}
                  </div>
                );
              })}
            </div>
          ))}
          <button className="btn btn-text mt-1" onClick={() => nav.navigate(`${Routes.TEAM}/new`)}>+ {t('new_team')}</button>
        </>}
        {step === 2 && <>
          <p className="text-muted">{t('overs_format')}</p>
          <div className="flex flex-wrap gap-1.5 py-1.5">{[10, 20, 25, 30, 40, 50].map((o) => <Chip key={o} selected={d.overs === o} onClick={() => setOvers(o)}>T{o}</Chip>)}</div>
          <NumberStepper label={t('custom_overs')} value={d.overs} min={1} max={200} onChange={(v) => update((x) => ({ ...x, overs: v }))} />
          <NumberStepper label={t('balls_per_over')} value={d.ballsPerOver} min={4} max={10} onChange={(v) => update((x) => ({ ...x, ballsPerOver: v }))} />
          <NumberStepper label={t('max_overs_per_bowler')} value={d.maxOversPerBowler ?? 0} min={0} max={200} onChange={(v) => update((x) => ({ ...x, maxOversPerBowler: v > 0 ? v : null }))} />
          <p className="text-[14px] text-muted">{t('zero_no_limit')}</p>
          <div className="flex gap-1.5 py-1.5">
            <Chip selected={d.inningsPerSide === 1} onClick={() => update((x) => ({ ...x, inningsPerSide: 1 }))}>{t('one_innings')}</Chip>
            <Chip selected={d.inningsPerSide === 2} onClick={() => update((x) => ({ ...x, inningsPerSide: 2 }))}>{t('two_innings')}</Chip>
          </div>
          <SwitchRow label={t('free_hit_rule')} value={d.freeHit} onChange={(v) => update((x) => ({ ...x, freeHit: v }))} />
          <SwitchRow label={t('last_man_stands')} value={d.lastManStands} onChange={(v) => update((x) => ({ ...x, lastManStands: v }))} />
          <NumberStepper label={t('wide_runs')} value={d.wideRuns} min={0} max={5} onChange={(v) => update((x) => ({ ...x, wideRuns: v }))} />
          <NumberStepper label={t('no_ball_runs')} value={d.noBallRuns} min={0} max={5} onChange={(v) => update((x) => ({ ...x, noBallRuns: v }))} />
        </>}
        {step === 3 && <>
          {([[true, playersA, d.xiA], [false, playersB, d.xiB]] as const).map(([isA, list, xi]) => {
            const teamId = isA ? d.teamAId : d.teamBId;
            const teamName = teams.find((x) => x.id === teamId)?.name ?? '—';
            const chosen = xi.length === 0 ? list.map((p) => p.id) : xi;
            const scoreOnly = list.length === 0 || (isA ? d.scoreOnlyA : d.scoreOnlyB);
            const count = isA ? d.scoreOnlyCountA : d.scoreOnlyCountB;
            return (
              <div key={String(isA)}>
                <SectionLabel>{teamName} — {scoreOnly ? count : chosen.length}</SectionLabel>
                {list.length === 0
                  ? <p className="text-signal">{wt(t, 'score_only_forced')}</p>
                  : <SwitchRow label={wt(t, 'score_only')} value={scoreOnly} onChange={(v) => update((x) => (isA ? { ...x, scoreOnlyA: v } : { ...x, scoreOnlyB: v }))} />}
                {scoreOnly && <>
                  <NumberStepper label={wt(t, 'players_in_team')} value={count} min={2} max={15} onChange={(v) => update((x) => (isA ? { ...x, scoreOnlyCountA: v } : { ...x, scoreOnlyCountB: v }))} />
                  <p className="text-[13px] text-muted">{wt(t, 'score_only_hint')}</p>
                </>}
                {teamId && <button className="btn btn-text !px-0" onClick={() => void editTeam(teamId)}>{wt(t, 'edit_team')}</button>}
                {!scoreOnly && list.map((p) => (
                  <label key={p.id} className="flex items-center gap-3 py-1.5">
                    <input type="checkbox" className="h-5 w-5 accent-[var(--color-pitch)]" checked={chosen.includes(p.id)} onChange={(e) => {
                      const next = e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id);
                      update((x) => (isA ? { ...x, xiA: next } : { ...x, xiB: next }));
                    }} />
                    {p.name}{p.isCaptain ? ' (c)' : ''}{p.isWicketKeeper ? ' (wk)' : ''}
                  </label>
                ))}
              </div>
            );
          })}
          <p className="pt-2 text-[14px] text-muted">{t('xi_hint')}</p>
        </>}
        {step === 4 && (() => {
          const a = teams.find((x) => x.id === d.teamAId), b = teams.find((x) => x.id === d.teamBId);
          return <>
            <p className="text-muted">{t('toss_won_by')}</p>
            <div className="flex flex-wrap gap-1.5 py-1.5">{[a, b].filter((x) => !!x).map((tm) => <Chip key={tm!.id} selected={d.tossWinnerId === tm!.id} onClick={() => update((x) => ({ ...x, tossWinnerId: tm!.id }))}>{tm!.name}</Chip>)}</div>
            <p className="text-muted">{t('elected_to')}</p>
            <div className="flex gap-1.5 py-1.5">
              <Chip selected={d.tossDecision === 'BAT'} onClick={() => update((x) => ({ ...x, tossDecision: 'BAT' }))}>{t('bat')}</Chip>
              <Chip selected={d.tossDecision === 'BOWL'} onClick={() => update((x) => ({ ...x, tossDecision: 'BOWL' }))}>{t('bowl')}</Chip>
            </div>
            <p className="text-[14px] text-muted">{t('toss_optional_hint')}</p>
          </>;
        })()}
        {step === 5 && (
          <div className="flex flex-col gap-2">
            <TextField label={t('umpires')} value={d.umpires} onChange={(v) => update((x) => ({ ...x, umpires: v.slice(0, 120) }))} />
            <p className="text-[12px] text-muted">{t('comma_separated')}</p>
            <TextField label={t('commentators')} value={d.commentators} onChange={(v) => update((x) => ({ ...x, commentators: v.slice(0, 120) }))} />
            <p className="text-[12px] text-muted">{t('comma_separated')}</p>
          </div>
        )}
        {error && <p className="pt-2 text-wicket" role="alert">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 py-4">
          {step > 0 && <button className="btn btn-outline" onClick={() => { setStep(step - 1); void saveDraft(); }}>{t('back')}</button>}
          <button className="btn btn-text" onClick={async () => { await repo.saveDraft(d); nav.back(); }}>{t('save_draft')}</button>
          <span className="flex-1" />
          {step < steps.length - 1 ? (
            <button className="btn" onClick={() => {
              const err = step === 1 && (!d.teamAId || !d.teamBId) ? t('choose_both_teams') : null;
              setError(err);
              if (!err) { setStep(step + 1); void saveDraft(); }
            }}>{t('next')}</button>
          ) : (
            <button className="btn" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                const cfg = await repo.buildConfig(d);
                await repo.createMatch(cfg);
                nav.navigate(`${Routes.MATCH}/${cfg.id}`, { replace: true });
              } catch (e) { setError((e as Error).message); setBusy(false); }
            }}>{t('create_match')}</button>
          )}
        </div>
      </>}
    </ScreenScaffold>
  );
}
