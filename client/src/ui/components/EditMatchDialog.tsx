/* Correct a match's details after it was created: title, tournament, venue, officials, team names/colours, player names. */
import { useState } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { Dialog, SectionLabel, TextField } from './common';
import { TEAM_PALETTE } from '../screens/TeamScreens';
import { MatchConfig, type TeamSheet } from '../../core/scoring';
import type { LiveMatch } from '../../app/live';

const hex = (argb: number) => `#${((argb >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function EditMatchDialog({ lm, onDismiss, onSaved }: { lm: LiveMatch; onDismiss: () => void; onSaved: (msg: string) => void }) {
  const t = useT();
  const cfg = lm.engine.config;
  const [title, setTitle] = useState(cfg.title);
  const [tournament, setTournament] = useState(cfg.tournament);
  const [venue, setVenue] = useState(cfg.venue);
  const [umpires, setUmpires] = useState(cfg.umpires.join(', '));
  const [commentators, setCommentators] = useState(cfg.commentators.join(', '));
  const [teamA, setTeamA] = useState<TeamSheet>(cfg.teamA);
  const [teamB, setTeamB] = useState<TeamSheet>(cfg.teamB);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const clean = (tm: TeamSheet): TeamSheet => ({
      ...tm, name: tm.name.trim() || tm.name, shortName: (tm.shortName.trim() || tm.name.trim().slice(0, 3)).toUpperCase().slice(0, 5),
      players: tm.players.map((p) => ({ ...p, name: p.name.trim() || p.name, shortName: p.name.trim() || p.shortName })),
    });
    setBusy(true); setError(null);
    try {
      const next = new MatchConfig({
        id: cfg.id, title: title.trim() || cfg.title, tournament: tournament.trim(), venue: venue.trim(), dateMillis: cfg.dateMillis,
        teamA: clean(teamA), teamB: clean(teamB), rules: cfg.rules, tossWinnerId: cfg.tossWinnerId, tossDecision: cfg.tossDecision,
        umpires: list(umpires), commentators: list(commentators),
      });
      await lm.updateConfig(next);
      onSaved(wt(t, 'match_updated'));
      onDismiss();
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };

  const teamEditor = (tm: TeamSheet, set: (x: TeamSheet) => void) => (
    <div key={tm.id}>
      <SectionLabel>{tm.name || '—'}</SectionLabel>
      <div className="grid grid-cols-[1fr_110px] gap-2">
        <TextField label={wt(t, 'team_name')} value={tm.name} onChange={(v) => set({ ...tm, name: v.slice(0, 40) })} />
        <TextField label={wt(t, 'short_name')} value={tm.shortName} onChange={(v) => set({ ...tm, shortName: v.toUpperCase().slice(0, 5) })} />
      </div>
      <div className="flex flex-wrap gap-1.5 py-2">
        {TEAM_PALETTE.map((c) => (
          <button key={c} type="button" aria-label={hex(c)} aria-pressed={(tm.primaryColor >>> 0) === (c >>> 0)} onClick={() => set({ ...tm, primaryColor: c >>> 0 })}
            className={`h-8 w-8 rounded-full ${(tm.primaryColor >>> 0) === (c >>> 0) ? 'ring-2 ring-white' : ''}`} style={{ background: hex(c) }} />
        ))}
      </div>
      {!tm.scoreOnly && <>
        <p className="text-[13px] text-muted">{wt(t, 'player_names')}</p>
        {tm.players.map((p, i) => (
          <input key={p.id} className="input my-0.5" value={p.name} aria-label={`${tm.name} ${i + 1}`}
            onChange={(e) => set({ ...tm, players: tm.players.map((x) => (x.id === p.id ? { ...x, name: e.target.value.slice(0, 40) } : x)) })} />
        ))}
      </>}
    </div>
  );

  return (
    <Dialog title={wt(t, 'edit_match')} onDismiss={onDismiss} wide actions={<>
      <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>
      <button className="btn" disabled={busy} onClick={() => void save()}>{t('save')}</button>
    </>}>
      <div className="max-h-[65dvh] overflow-y-auto pe-1">
        <p className="pb-2 text-[13px] text-muted">{wt(t, 'edit_match_hint')}</p>
        <TextField label={t('match_title')} value={title} onChange={(v) => setTitle(v.slice(0, 60))} />
        <TextField label={t('tournament')} value={tournament} onChange={(v) => setTournament(v.slice(0, 60))} />
        <TextField label={t('venue')} value={venue} onChange={(v) => setVenue(v.slice(0, 60))} />
        <TextField label={t('umpires')} value={umpires} onChange={(v) => setUmpires(v.slice(0, 120))} />
        <TextField label={t('commentators')} value={commentators} onChange={(v) => setCommentators(v.slice(0, 120))} />
        {teamEditor(teamA, setTeamA)}
        {teamEditor(teamB, setTeamB)}
        {error && <p className="pt-2 text-wicket" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
