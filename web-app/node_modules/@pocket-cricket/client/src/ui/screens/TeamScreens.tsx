/* Port of ui/screens/TeamScreens.kt: team list, team editor with squad, player dialog, player statistics. */
import { useEffect, useMemo, useState } from 'react';
import { useT, type StringKey } from '../../i18n';
import { Routes, useNav } from '../router';
import { useServices } from '../services';
import { useImageUrl, useQuery } from '../hooks';
import { Chip, ConfirmDialog, Dialog, KeyValue, ScreenScaffold, SectionLabel, TextField } from '../components/common';
import type { PlayerRow, TeamRow } from '../../data/db';
import { CareerStats, PLAYER_ROLES } from '../../core/scoring';
import { Colors } from '../../core/overlay';
import { formatFixed, uuid } from '../../core/util';
import { pickFile, scaleImage } from '../images';
import { wt } from '../../i18n/web';

export const TEAM_PALETTE = [0xff0e7c3a, 0xff1565c0, 0xffc62828, 0xff6a1b9a, 0xffef6c00, 0xff00838f, 0xff283593, 0xfff9a825, 0xff37474f, 0xffad1457, 0xff2e7d32, 0xff111111];

export function TeamsScreen() {
  const t = useT();
  const nav = useNav();
  const { repo } = useServices();
  const { data: teams } = useQuery(() => repo.teams(), ['teams', 'media']);
  return (
    <ScreenScaffold title={t('teams')} actions={<button className="btn btn-text" onClick={() => nav.navigate(`${Routes.TEAM}/new`)}>{t('new_team')}</button>}>
      {teams && teams.length === 0 && (
        <div className="panel mt-4">
          <div className="font-semibold">{t('no_teams_title')}</div>
          <p className="text-muted">{t('no_teams_body')}</p>
          <button className="btn mt-2.5" onClick={() => nav.navigate(`${Routes.TEAM}/new`)}>{t('new_team')}</button>
        </div>
      )}
      <div className="pt-3">
        {teams?.map((tm) => (
          <button key={tm.id} type="button" onClick={() => nav.navigate(`${Routes.TEAM}/${tm.id}`)} className="mb-2 flex w-full items-center rounded-md bg-surface p-3 text-start hover:bg-surface-high">
            <TeamBadge team={tm} size={40} />
            <span className="ms-3"><span className="block font-semibold">{tm.name}</span><span className="block text-muted">{tm.shortName}</span></span>
          </button>
        ))}
      </div>
    </ScreenScaffold>
  );
}

export function TeamBadge({ team, size, overrideUrl }: { team: Pick<TeamRow, 'name' | 'shortName' | 'primaryColor' | 'logoPath'>; size: number; overrideUrl?: string | null }) {
  const stored = useImageUrl(overrideUrl === undefined ? team.logoPath : null);
  const url = overrideUrl === undefined ? stored : overrideUrl;
  return (
    <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold text-white" style={{ width: size, height: size, background: Colors.css(team.primaryColor), fontSize: size * 0.32 }}>
      {url ? <img src={url} alt={team.name} className="h-full w-full object-cover" /> : team.shortName.slice(0, 3)}
    </span>
  );
}

export function roleLabel(t: ReturnType<typeof useT>, role: string): string {
  const m: Record<string, StringKey> = { BATTER: 'role_batter', BOWLER: 'role_bowler', ALL_ROUNDER: 'role_all_rounder', WICKET_KEEPER: 'role_keeper' };
  return m[role] ? t(m[role]) : role;
}

/** Images chosen in the editor are written only when the team is saved. null = remove. */
type PendingImages = Map<string, Blob | null>;

export function TeamEditScreen({ teamId }: { teamId: string }) {
  const t = useT();
  const nav = useNav();
  const { repo } = useServices();
  const isNew = teamId === 'new';
  const [id] = useState(() => (isNew ? uuid() : teamId));
  const [name, setName] = useState('');
  const [short, setShort] = useState('');
  const [color, setColor] = useState(TEAM_PALETTE[1]);
  const [logoPath, setLogoPath] = useState<string | null>(null);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [editing, setEditing] = useState<PlayerRow | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [createdAt, setCreatedAt] = useState(Date.now());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingImages>(new Map());
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(isNew);

  useEffect(() => {
    if (isNew) return;
    (async () => {
      const tm = await repo.team(teamId);
      if (tm) { setName(tm.name); setShort(tm.shortName); setColor(tm.primaryColor); setLogoPath(tm.logoPath); setCreatedAt(tm.createdAt); }
      setPlayers(await repo.players(teamId));
      setLoaded(true);
    })();
  }, [isNew, teamId, repo]);

  const logoKey = `logo:${id}`;
  const pendingLogo = pending.get(logoKey);
  const pendingLogoUrl = useMemo(() => (pendingLogo ? URL.createObjectURL(pendingLogo) : null), [pendingLogo]);
  useEffect(() => () => { if (pendingLogoUrl) URL.revokeObjectURL(pendingLogoUrl); }, [pendingLogoUrl]);

  const save = async () => {
    if (!name.trim()) { setError(t('team_name_required')); return; }
    const sh = short || name.replace(/[^\p{L}]/gu, '').slice(0, 3).toUpperCase();
    setSaving(true);
    try {
      for (const [k, blob] of pending) { if (blob) await repo.putImage(k, blob); else await repo.deleteImage(k); }
      await repo.saveTeam({ id, name: name.trim(), shortName: sh, primaryColor: color, secondaryColor: 0xffffffff, logoPath, createdAt }, players);
      nav.back();
    } catch (e) { setError((e as Error).message); setSaving(false); }
  };

  return (
    <ScreenScaffold title={isNew ? t('new_team') : name || t('teams')} actions={!isNew && <button className="btn btn-text !text-wicket" onClick={() => setConfirmDelete(true)}>{t('delete')}</button>}>
      {!loaded ? <p className="pt-6 text-muted">…</p> : <>
        <div className="flex items-center pt-3">
          <TeamBadge team={{ name, shortName: short || '?', primaryColor: color, logoPath }} size={64} overrideUrl={pendingLogo !== undefined ? pendingLogoUrl : undefined} />
          <div className="ms-3 flex flex-wrap gap-2">
            <button className="btn btn-outline" onClick={async () => {
              const f = await pickFile('image/*'); if (!f) return;
              try { const b = await scaleImage(f, 256, 'image/png'); setPending(new Map(pending).set(logoKey, b)); setLogoPath(logoKey); } catch (e) { setError((e as Error).message); }
            }}>{t('upload_logo')}</button>
            {logoPath && <button className="btn btn-text" onClick={() => { setPending(new Map(pending).set(logoKey, null)); setLogoPath(null); }}>{t('remove_logo')}</button>}
          </div>
        </div>
        <TextField className="pt-3" label={t('team_name')} value={name} onChange={(v) => setName(v.slice(0, 40))} />
        <TextField className="pt-2" label={t('team_short')} value={short} onChange={(v) => setShort(v.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 4))} />
        <p className="pt-1 text-[12px] text-muted">{t('team_short_hint')}</p>
        <SectionLabel>{t('team_colour')}</SectionLabel>
        <div className="flex flex-wrap gap-1.5">
          {TEAM_PALETTE.map((c) => (
            <button key={c} type="button" aria-label={Colors.hex(c)} aria-pressed={c === color} onClick={() => setColor(c)} className="h-10 w-10 rounded-full"
              style={{ background: Colors.css(c), boxShadow: c === color ? '0 0 0 3px #fff inset' : undefined }} />
          ))}
          <label className="flex h-10 items-center gap-2 rounded-full border border-line px-3 text-[13px] text-muted">
            <input type="color" value={Colors.hex(color).toLowerCase()} onChange={(e) => setColor(Colors.fromHex(e.target.value))} className="h-6 w-6 cursor-pointer border-0 bg-transparent p-0" />
            {Colors.hex(color)}
          </label>
        </div>
        <SectionLabel>{t('players_count', players.length)}</SectionLabel>
        {players.map((p, i) => (
          <button key={p.id} type="button" onClick={() => setEditing(p)} className="mb-1.5 flex w-full items-center rounded-md bg-surface p-3 text-start hover:bg-surface-high">
            <span className="num w-8 text-muted">{p.jersey ?? i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block">{p.name}{p.isCaptain ? ' (c)' : ''}{p.isWicketKeeper ? ' (wk)' : ''}</span>
              <span className="block text-[14px] text-muted">{[roleLabel(t, p.role), p.battingStyle, p.bowlingStyle].filter(Boolean).join(' • ')}</span>
            </span>
            <span className="flex flex-col">
              <span role="button" tabIndex={0} aria-label="↑" className="px-2 text-muted hover:text-text" onClick={(e) => { e.stopPropagation(); if (i > 0) { const l = [...players]; [l[i - 1], l[i]] = [l[i], l[i - 1]]; setPlayers(l); } }}>▲</span>
              <span role="button" tabIndex={0} aria-label="↓" className="px-2 text-muted hover:text-text" onClick={(e) => { e.stopPropagation(); if (i < players.length - 1) { const l = [...players]; [l[i + 1], l[i]] = [l[i], l[i + 1]]; setPlayers(l); } }}>▼</span>
            </span>
          </button>
        ))}
        <button className="btn btn-outline w-full" onClick={() => setEditing({ id: uuid(), teamId: id, name: '', jersey: players.length + 1, role: 'BATTER', battingStyle: 'Right-hand bat', bowlingStyle: '', photoPath: null, isCaptain: false, isWicketKeeper: false, orderIndex: players.length })}>
          {t('add_player')}
        </button>
        {error && <p className="pt-2 text-wicket" role="alert">{error}</p>}
        <button className="btn my-4 w-full" disabled={saving} onClick={save}>{t('save_team')}</button>
      </>}
      {editing && (
        <PlayerDialog p={editing} pending={pending} onDismiss={() => setEditing(null)}
          onDelete={() => { setPlayers(players.filter((x) => x.id !== editing.id)); if (editing.photoPath) setPending(new Map(pending).set(editing.photoPath, null)); setEditing(null); }}
          onSave={(updated, photo) => {
            let list = players.some((x) => x.id === updated.id) ? players.map((x) => (x.id === updated.id ? updated : x)) : [...players, updated];
            if (updated.isCaptain) list = list.map((x) => (x.id !== updated.id ? { ...x, isCaptain: false } : x));
            setPlayers(list);
            if (photo !== undefined) setPending(new Map(pending).set(`photo:${updated.id}`, photo));
            setEditing(null);
          }} />
      )}
      {confirmDelete && <ConfirmDialog title={t('delete_team')} text={t('delete_team_text')} confirm={t('delete')} destructive
        onConfirm={async () => { await repo.deleteTeam(id); nav.back(); }} onDismiss={() => setConfirmDelete(false)} />}
    </ScreenScaffold>
  );
}

function PlayerDialog({ p, pending, onDismiss, onDelete, onSave }: { p: PlayerRow; pending: PendingImages; onDismiss: () => void; onDelete: () => void; onSave: (p: PlayerRow, photo: Blob | null | undefined) => void }) {
  const t = useT();
  const [name, setName] = useState(p.name);
  const [jersey, setJersey] = useState(p.jersey?.toString() ?? '');
  const [role, setRole] = useState(p.role);
  const [bat, setBat] = useState(p.battingStyle);
  const [bowl, setBowl] = useState(p.bowlingStyle);
  const [captain, setCaptain] = useState(p.isCaptain);
  const [keeper, setKeeper] = useState(p.isWicketKeeper);
  const [photo, setPhoto] = useState<Blob | null | undefined>(undefined);
  const [photoPath, setPhotoPath] = useState(p.photoPath);
  const [err, setErr] = useState<string | null>(null);
  const storedUrl = useImageUrl(photo === undefined && !pending.has(p.photoPath ?? '') ? p.photoPath : null);
  const pendingBlob = photo ?? (p.photoPath ? pending.get(p.photoPath) : undefined) ?? null;
  const previewUrl = useMemo(() => (pendingBlob ? URL.createObjectURL(pendingBlob) : null), [pendingBlob]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const shown = photoPath ? previewUrl ?? storedUrl : null;
  return (
    <Dialog title={p.name.trim() ? p.name : t('add_player')} onDismiss={onDismiss} actions={<>
      <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>
      <button className="btn btn-text" disabled={!name.trim()} onClick={() => onSave({ ...p, name: name.trim(), jersey: jersey ? Number(jersey) : null, role, battingStyle: bat, bowlingStyle: bowl.trim(), isCaptain: captain, isWicketKeeper: keeper, photoPath }, photo)}>{t('save')}</button>
    </>}>
      <div className="flex flex-col gap-2">
        <TextField label={t('full_name')} value={name} onChange={(v) => setName(v.slice(0, 40))} autoFocus />
        <TextField label={t('jersey')} value={jersey} onChange={(v) => setJersey(v.replace(/\D/g, '').slice(0, 3))} inputMode="numeric" />
        <div className="pt-1 text-muted">{t('role')}</div>
        <div className="flex flex-wrap gap-1">{PLAYER_ROLES.map((r) => <Chip key={r} selected={role === r} onClick={() => setRole(r)}>{roleLabel(t, r)}</Chip>)}</div>
        <div className="pt-1 text-muted">{t('batting_style')}</div>
        <div className="flex flex-wrap gap-1">{['Right-hand bat', 'Left-hand bat'].map((v) => <Chip key={v} selected={bat === v} onClick={() => setBat(v)}>{v}</Chip>)}</div>
        <TextField label={t('bowling_style')} value={bowl} onChange={(v) => setBowl(v.slice(0, 40))} />
        <p className="text-[12px] text-muted">{t('bowling_style_hint')}</p>
        <label className="flex items-center gap-2 py-1"><input type="checkbox" className="h-5 w-5 accent-[var(--color-pitch)]" checked={captain} onChange={(e) => setCaptain(e.target.checked)} />{t('captain')}</label>
        <label className="flex items-center gap-2 py-1"><input type="checkbox" className="h-5 w-5 accent-[var(--color-pitch)]" checked={keeper} onChange={(e) => setKeeper(e.target.checked)} />{t('wicket_keeper')}</label>
        <div className="flex items-center gap-3">
          {shown && <img src={shown} alt="" className="h-14 w-14 rounded-full object-cover" />}
          <button className="btn btn-outline" onClick={async () => {
            const f = await pickFile('image/*'); if (!f) return;
            try { setPhoto(await scaleImage(f, 320, 'image/jpeg')); setPhotoPath(`photo:${p.id}`); } catch (e) { setErr((e as Error).message); }
          }}>{photoPath ? t('change_photo') : t('add_photo')}</button>
          {photoPath && <button className="btn btn-text" onClick={() => { setPhoto(null); setPhotoPath(null); }}>{wt(t, 'remove')}</button>}
        </div>
        {err && <p className="text-wicket">{err}</p>}
        {p.name.trim() && <button className="btn btn-text self-start !px-0 !text-wicket" onClick={onDelete}>{t('remove_player')}</button>}
      </div>
    </Dialog>
  );
}

export function PlayersScreen() {
  const t = useT();
  const { repo } = useServices();
  const { data: players = [] } = useQuery(() => repo.allPlayers(), ['players']);
  const { data: teams = [] } = useQuery(() => repo.teams(), ['teams']);
  const { data: stats } = useQuery(async () => CareerStats.compute(await repo.allMatchStates()), ['matches', 'events']);
  const [selected, setSelected] = useState<PlayerRow | null>(null);
  const [editing, setEditing] = useState<PlayerRow | null>(null);
  const [query, setQuery] = useState('');
  const f = (d: number | null | undefined) => (d == null ? '—' : formatFixed(d, 2));
  const q = query.trim().toLowerCase();
  return (
    <ScreenScaffold title={t('players')}>
      <TextField className="pt-3" label={t('search')} value={query} onChange={setQuery} />
      <p className="py-2 text-[14px] text-muted">{t('stats_note')}</p>
      {players.filter((p) => !q || p.name.toLowerCase().includes(q)).map((p) => {
        const c = stats?.get(p.id);
        return (
          <button key={p.id} type="button" onClick={() => setSelected(p)} className="mb-1.5 flex w-full rounded-md bg-surface p-3 text-start hover:bg-surface-high">
            <span className="min-w-0 flex-1"><span className="block font-semibold">{p.name}</span><span className="block text-[14px] text-muted">{teams.find((x) => x.id === p.teamId)?.name ?? ''}</span></span>
            <span className="num text-muted">{c ? `${c.runs} r • ${c.wickets} w` : '—'}</span>
            <span role="button" tabIndex={0} aria-label={wt(t, 'edit')} className="ps-3 text-muted hover:text-text"
              onClick={(e) => { e.stopPropagation(); setEditing(p); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); setEditing(p); } }}>✎</span>
          </button>
        );
      })}
      {selected && (() => {
        const c = stats?.get(selected.id);
        return (
          <Dialog title={selected.name} onDismiss={() => setSelected(null)} actions={<>
            <button className="btn btn-text" onClick={() => { setEditing(selected); setSelected(null); }}>{wt(t, 'edit')}</button>
            <button className="btn btn-text" onClick={() => setSelected(null)}>{t('close')}</button>
          </>}>
            <p className="text-muted">{roleLabel(t, selected.role)} • {selected.battingStyle}{selected.bowlingStyle ? ` • ${selected.bowlingStyle}` : ''}</p>
            <SectionLabel>{t('batting')}</SectionLabel>
            <KeyValue label={t('matches')} value={c?.matches ?? 0} />
            <KeyValue label={t('runs')} value={c?.runs ?? 0} />
            <KeyValue label={t('average')} value={f(c?.battingAverage)} />
            <KeyValue label={t('strike_rate')} value={f(c?.strikeRate)} />
            <KeyValue label={t('highest')} value={c?.highestText ?? '—'} />
            <KeyValue label="50s / 100s" value={`${c?.fifties ?? 0} / ${c?.hundreds ?? 0}`} />
            <SectionLabel>{t('bowling')}</SectionLabel>
            <KeyValue label={t('wickets')} value={c?.wickets ?? 0} />
            <KeyValue label={t('bowling_average')} value={f(c?.bowlingAverage)} />
            <KeyValue label={t('economy')} value={f(c?.economy)} />
            <KeyValue label={t('best_bowling')} value={c?.bestBowlingText ?? '—'} />
          </Dialog>
        );
      })()}
      {editing && (
        <PlayerDialog p={editing} pending={new Map()} onDismiss={() => setEditing(null)}
          onDelete={async () => { await repo.deletePlayer(editing.id); setEditing(null); }}
          onSave={async (updated, photo) => {
            let next = updated;
            if (photo === null) { await repo.deleteImage(`photo:${updated.id}`); next = { ...next, photoPath: null }; }
            else if (photo) next = { ...next, photoPath: await repo.putImage(`photo:${updated.id}`, photo) };
            if (next.isCaptain) {
              for (const o of await repo.players(next.teamId)) if (o.id !== next.id && o.isCaptain) await repo.upsertPlayer({ ...o, isCaptain: false });
            }
            await repo.upsertPlayer(next);
            setEditing(null);
          }} />
      )}
    </ScreenScaffold>
  );
}
