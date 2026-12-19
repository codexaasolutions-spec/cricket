/* Port of ui/screens/HomeScreens.kt: onboarding, home, history, settings, help, licences. */
import { deleteReplays } from '../../broadcast/replayArchive';
import { useRef, useState } from 'react';
import { useI18n, useT, type StringKey } from '../../i18n';
import { Routes, useNav } from '../router';
import { useServices } from '../services';
import { useObservable, useQuery } from '../hooks';
import { ConfirmDialog, KeyValue, LogoMark, Panel, Pc, ScreenScaffold, SectionLabel, StatusDot, SwitchRow, Chip, formatDate } from '../components/common';
import type { MatchRow } from '../../data/db';
import { downloadBlob } from '../../export/exporter';
import { VERSION } from '../../version';
import { wt } from '../../i18n/web';

export function OnboardingScreen({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [page, setPage] = useState(0);
  const pages: [StringKey, StringKey][] = [['onb_title_1', 'onb_body_1'], ['onb_title_2', 'onb_body_2'], ['onb_title_3', 'onb_body_3'], ['onb_title_4', 'onb_body_4']];
  const last = pages.length - 1;
  return (
    <div className="flex min-h-full flex-col justify-center bg-ink p-7 safe-top safe-bottom">
      <div className="mx-auto w-full max-w-lg">
        <LogoMark size={96} />
        <div className="label-small mt-3 !text-signal">{t('app_name_full')}</div>
        <h1 className="num mt-6 text-[34px] leading-tight">{t(pages[page][0])}</h1>
        <p className="mt-3 text-[16px] text-muted">{t(pages[page][1])}</p>
        <div className="mt-8 flex items-center">
          {pages.map((_, i) => <span key={i} className="me-1.5 h-2 rounded" style={{ width: i === page ? 22 : 8, background: i === page ? Pc.Pitch : Pc.Line }} />)}
          <span className="flex-1" />
          {page < last && <button className="btn btn-text" onClick={onDone}>{t('skip')}</button>}
          <button className="btn" onClick={() => (page < last ? setPage(page + 1) : onDone())}>{page < last ? t('next') : t('get_started')}</button>
        </div>
      </div>
    </div>
  );
}

const isOpenStatus = (s: string) => s === 'IN_PROGRESS' || s === 'INNINGS_BREAK' || s === 'NOT_STARTED';

export function HomeScreen() {
  const t = useT();
  const nav = useNav();
  const { repo, live } = useServices();
  const lm = useObservable(live);
  const { data: matches = [] } = useQuery(() => repo.matches(), ['matches']);
  const ongoing = matches.find((m) => m.configJson != null && isOpenStatus(m.status));
  const openRow = (m: MatchRow) => nav.navigate(m.configJson == null ? `${Routes.WIZARD}?draft=${m.id}` : `${Routes.MATCH}/${m.id}`);
  return (
    <div className="min-h-full bg-ink safe-top safe-bottom">
      <div className="mx-auto max-w-5xl px-4">
        <div className="production-masthead">
          <LogoMark />
          <div className="ms-2.5 min-w-0 flex-1">
            <div className="production-brand">POCKET CRICKET</div>
            <div className="production-title">Broadcast Studio</div>
            <div className="production-deck">{t('tagline')}</div>
          </div>
          <button className="btn btn-text" onClick={() => nav.navigate(Routes.SETTINGS)}>{t('settings')}</button>
        </div>
        <div className="pb-10 pt-6">
          <div className="grid grid-cols-2 gap-3">
            <BigAction title={t('create_match')} sub={t('create_match_sub')} color={Pc.Pitch} onClick={() => nav.navigate(Routes.WIZARD)} />
            <BigAction title={t('live_broadcast')} sub={lm?.engine.config.title ?? t('live_broadcast_sub')} color={Pc.Live} onClick={() => {
              const id = lm?.matchId ?? matches.find((m) => m.configJson != null && m.status !== 'COMPLETED' && m.status !== 'ABANDONED')?.id;
              nav.navigate(id ? `${Routes.STUDIO}/${id}` : Routes.WIZARD);
            }} />
          </div>
          {ongoing && <><SectionLabel>{t('continue_match')}</SectionLabel><MatchRowView m={ongoing} onClick={() => nav.navigate(`${Routes.MATCH}/${ongoing.id}`)} /></>}
          <SectionLabel>{t('production')}</SectionLabel>
          <Grid items={[
            [t('graphics_studio'), t('graphics_studio_sub'), () => nav.navigate(Routes.GRAPHICS)],
            [t('broadcast_settings'), t('broadcast_settings_sub'), () => nav.navigate(Routes.STREAM_SETTINGS)],
            [t('scorer_phone'), t('scorer_phone_sub'), () => nav.navigate(Routes.CONTROLLER)],
            [t('ai_assistant'), t('ai_assistant_sub'), () => nav.navigate(Routes.AI)],
            [wt(t, 'action_title'), wt(t, 'action_sub'), () => nav.navigate(Routes.BOWLING)],
          ]} />
          <SectionLabel>{t('library')}</SectionLabel>
          <Grid items={[
            [t('teams'), t('teams_sub'), () => nav.navigate(Routes.TEAMS)],
            [t('players'), t('players_sub'), () => nav.navigate(Routes.PLAYERS)],
            [t('match_history'), t('match_history_sub'), () => nav.navigate(Routes.HISTORY)],
            [t('help'), t('help_sub'), () => nav.navigate(Routes.HELP)],
          ]} />
          <SectionLabel>{t('recent_matches')}</SectionLabel>
          {matches.length === 0 && <p className="py-2 text-muted">{t('no_matches_yet')}</p>}
          {matches.slice(0, 5).map((m) => <MatchRowView key={m.id} m={m} onClick={() => openRow(m)} />)}
        </div>
      </div>
    </div>
  );
}

function BigAction({ title, sub, color, onClick }: { title: string; sub: string; color: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="action-tile flex flex-col justify-between">
      <span className="block h-1 w-7 rounded-sm" style={{ background: color }} />
      <span className="block min-w-0 w-full">
        <span className="block text-[20px] font-semibold">{title}</span>
        <span className="block truncate text-[14px] text-muted">{sub}</span>
      </span>
    </button>
  );
}

function Grid({ items }: { items: [string, string, () => void][] }) {
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {items.map(([title, sub, click]) => (
        <Panel key={title} onClick={click} className="min-h-[84px]">
          <div className="font-semibold">{title}</div>
          <div className="line-clamp-2 text-[14px] text-muted">{sub}</div>
        </Panel>
      ))}
    </div>
  );
}

export function statusLabel(t: ReturnType<typeof useT>, status: string): string {
  const k: Record<string, StringKey> = { DRAFT: 'status_draft', NOT_STARTED: 'status_not_started', IN_PROGRESS: 'status_in_progress', INNINGS_BREAK: 'status_innings_break', COMPLETED: 'status_completed', ABANDONED: 'status_abandoned' };
  return k[status] ? t(k[status]) : status;
}

export function MatchRowView({ m, onClick }: { m: MatchRow; onClick: () => void }) {
  const { t, lang } = useI18n();
  const color = m.status === 'IN_PROGRESS' ? Pc.Live : m.status === 'COMPLETED' ? Pc.Pitch : m.status === 'DRAFT' ? Pc.Signal : Pc.Muted;
  return (
    <button type="button" onClick={onClick} className="mb-2 flex w-full items-center rounded-md bg-surface p-3.5 text-start transition hover:bg-surface-high">
      <StatusDot color={color} />
      <span className="ms-3 min-w-0 flex-1">
        <span className="block truncate font-semibold">{m.title}</span>
        <span className="block truncate text-[14px] text-muted">{m.resultText ?? statusLabel(t, m.status)}</span>
      </span>
      <span className="ms-2 text-[14px] text-muted">{formatDate(m.updatedAt, lang)}</span>
    </button>
  );
}

export function HistoryScreen() {
  const t = useT();
  const nav = useNav();
  const s = useServices();
  const { data: matches = [] } = useQuery(() => s.repo.matches(), ['matches']);
  const [deleting, setDeleting] = useState<MatchRow | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <ScreenScaffold title={t('match_history')} actions={<>
      <button className="btn btn-text" onClick={() => fileRef.current?.click()}>{wt(t, 'import_match')}</button>
      <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={async (e) => {
        const f = e.target.files?.[0]; e.target.value = '';
        if (!f) return;
        try { const id = await s.repo.importMatchFile(await f.text()); nav.navigate(`${Routes.MATCH}/${id}`); } catch (err) { setMsg((err as Error).message); }
      }} />
    </>}>
      {msg && <p className="mt-3 text-signal">{msg}</p>}
      {matches.length === 0 && <p className="pt-6 text-muted">{t('no_matches_yet')}</p>}
      <div className="pt-3">
        {matches.map((m) => (
          <div key={m.id} className="flex items-center gap-1">
            <div className="min-w-0 flex-1"><MatchRowView m={m} onClick={() => nav.navigate(m.configJson == null ? `${Routes.WIZARD}?draft=${m.id}` : `${Routes.MATCH}/${m.id}`)} /></div>
            {m.configJson != null && <button className="btn btn-text mb-2" onClick={async () => {
              try { const id = await s.repo.rematch(m.id); nav.navigate(`${Routes.WIZARD}?draft=${id}&step=4`); } catch (err) { setMsg((err as Error).message); }
            }}>{wt(t, 'rematch')}</button>}
            <button className="btn btn-text mb-2 !text-wicket" onClick={() => setDeleting(m)}>{t('delete')}</button>
          </div>
        ))}
      </div>
      {deleting && <ConfirmDialog title={t('delete_match')} text={t('delete_match_text', deleting.title)} confirm={t('delete')} destructive
        onConfirm={async () => { if (s.live.value?.matchId === deleting.id) s.closeMatch(); await s.repo.deleteMatch(deleting.id); await deleteReplays(deleting.id).catch(() => undefined); }} onDismiss={() => setDeleting(null)} />}
    </ScreenScaffold>
  );
}

export function SettingsScreen() {
  const { t, lang } = useI18n();
  const nav = useNav();
  const s = useServices();
  const prefs = useObservable(s.settings.app);
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <ScreenScaffold title={t('settings')}>
      <SectionLabel>{t('language')}</SectionLabel>
      <div className="flex gap-2">
        <Chip selected={lang === 'en'} onClick={() => s.settings.updateApp((a) => ({ ...a, language: 'en' }))}>English</Chip>
        <Chip selected={lang === 'ur'} onClick={() => s.settings.updateApp((a) => ({ ...a, language: 'ur' }))}>اردو</Chip>
      </div>
      <SectionLabel>{t('scoring')}</SectionLabel>
      <SwitchRow label={t('haptics')} value={prefs.haptics} onChange={(v) => s.settings.updateApp((a) => ({ ...a, haptics: v }))} />
      <SwitchRow label={t('keep_screen_on')} value={prefs.keepScreenOn} onChange={(v) => s.settings.updateApp((a) => ({ ...a, keepScreenOn: v }))} />
      <SwitchRow label={t('tts_commentary')} value={prefs.commentaryTts} onChange={(v) => s.settings.updateApp((a) => ({ ...a, commentaryTts: v }))} hint={t('tts_commentary_hint')}
        disabled={!s.speaker.available} />
      <div className="flex items-center gap-1.5 pt-2">
        <span className="flex-1">{t('default_overs')}</span>
        {[10, 20, 50].map((o) => <Chip key={o} selected={prefs.defaultOvers === o} onClick={() => s.settings.updateApp((a) => ({ ...a, defaultOvers: o }))}>{o}</Chip>)}
      </div>
      <SectionLabel>{t('broadcast')}</SectionLabel>
      <Panel onClick={() => nav.navigate(Routes.STREAM_SETTINGS)}><div>{t('broadcast_settings')}</div><div className="text-muted">{t('broadcast_settings_sub')}</div></Panel>
      <div className="h-2" />
      <Panel onClick={() => nav.navigate(Routes.GRAPHICS)}><div>{t('graphics_studio')}</div><div className="text-muted">{t('graphics_studio_sub')}</div></Panel>
      <SectionLabel>{t('your_data')}</SectionLabel>
      <p className="text-[14px] text-muted">{t('data_ownership')}</p>
      <div className="flex flex-wrap gap-2 pt-2">
        <button className="btn" onClick={async () => {
          try { downloadBlob(new Blob([await s.repo.exportBackup()], { type: 'application/json' }), 'pocket-cricket-backup.json'); setMessage(t('backup_saved')); }
          catch (e) { setMessage((e as Error).message); }
        }}>{t('backup')}</button>
        <button className="btn btn-outline" onClick={() => fileRef.current?.click()}>{t('restore')}</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={async (e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (!f) return;
          try { setMessage(t('backup_restored', await s.repo.importBackup(await f.text()))); } catch (err) { setMessage((err as Error).message); }
        }} />
      </div>
      {message && <p className="pt-2 text-signal" role="status">{message}</p>}
      <SectionLabel>{t('privacy')}</SectionLabel>
      <p className="text-[14px] text-muted">{t('privacy_text')}</p>
      <p className="pt-2 text-[14px] text-muted">{wt(t, 'privacy_web')}</p>
      <SectionLabel>{t('about')}</SectionLabel>
      <KeyValue label={t('version')} value={VERSION} />
      <KeyValue label={t('price')} value={t('free_forever')} />
      <button className="btn btn-text !px-0" onClick={() => nav.navigate(Routes.LICENSES)}>{t('open_source_licenses')}</button>
    </ScreenScaffold>
  );
}

export function HelpScreen() {
  const t = useT();
  const steps: StringKey[] = ['help_step_1', 'help_step_2', 'help_step_3', 'help_step_4', 'help_step_5'];
  const fb: StringKey[] = ['fb_step_1', 'fb_step_2', 'fb_step_3', 'fb_step_4', 'fb_step_5', 'fb_step_6'];
  const trouble: StringKey[] = ['trouble_1', 'trouble_2', 'trouble_3', 'trouble_4', 'trouble_5'];
  return (
    <ScreenScaffold title={t('help')}>
      <SectionLabel>{t('help_quick_start')}</SectionLabel>
      {steps.map((k, i) => <div key={k} className="flex py-1.5"><span className="w-6 font-bold text-pitch">{i + 1}</span><span className="flex-1">{t(k)}</span></div>)}
      <SectionLabel>{t('help_facebook')}</SectionLabel>
      {fb.map((k, i) => <div key={k} className="flex py-1.5"><span className="w-6 font-bold text-signal">{i + 1}</span><span className="flex-1">{t(k)}</span></div>)}
      <p className="py-2 text-wicket">{t('fb_never_password')}</p>
      <a className="btn btn-outline" href="https://www.facebook.com/live/producer" target="_blank" rel="noopener noreferrer">{t('open_live_producer')}</a>
      <SectionLabel>{t('help_two_phones')}</SectionLabel>
      <p className="text-muted">{t('help_two_phones_text')}</p>
      <p className="pt-2 text-muted">{wt(t, 'help_two_phones_web')}</p>
      <SectionLabel>{wt(t, 'help_gateway')}</SectionLabel>
      <p className="text-muted">{wt(t, 'help_gateway_text')}</p>
      <SectionLabel>{t('help_troubleshooting')}</SectionLabel>
      {trouble.map((k) => <p key={k} className="py-1">• {t(k)}</p>)}
      <p className="py-1">• {wt(t, 'trouble_web_camera')}</p>
      <p className="py-1">• {wt(t, 'trouble_web_background')}</p>
    </ScreenScaffold>
  );
}

export function LicensesScreen() {
  const t = useT();
  const items: [string, string][] = [
    ['React, React DOM', 'MIT License — Meta Platforms, Inc. and affiliates'],
    ['idb (IndexedDB wrapper)', 'ISC License — Jake Archibald'],
    ['qrcode (QR code generation)', 'MIT License — Ryan Day'],
    ['jsQR (QR code scanning)', 'Apache License 2.0 — Cosmo Wolfe'],
    ['Vite, vite-plugin-pwa, Workbox', 'MIT License — Evan You & contributors; Anthony Fu & contributors; Google LLC'],
    ['MediaPipe Tasks Vision and pose model (bowling action check)', 'Apache License 2.0 — Google LLC'],
    ['Tailwind CSS', 'MIT License — Tailwind Labs, Inc.'],
    ['Gateway: ws, selfsigned', 'MIT License — Einar Otto Stangvik & contributors; José F. Romaniello'],
    ['Gateway: FFmpeg (via ffmpeg-static) with x264', 'GPL v2+ (FFmpeg built with libx264) — FFmpeg developers, VideoLAN. Runs as a separate process on the gateway; source at ffmpeg.org / videolan.org.'],
    ['Pocket Cricket core modules (scoring, sync, RTMP, graphics, AI)', 'MIT License — Pocket Cricket contributors (this project)'],
  ];
  return (
    <ScreenScaffold title={t('open_source_licenses')}>
      <p className="pt-3 pb-3 text-muted">{t('licenses_intro')}</p>
      {items.map(([name, lic]) => <div key={name} className="panel mb-2"><div className="font-semibold">{name}</div><div className="text-muted">{lic}</div></div>)}
      <p className="py-2 text-muted">{t('licenses_fonts')}</p>
    </ScreenScaffold>
  );
}
