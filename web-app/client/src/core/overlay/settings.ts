// Port of overlay/GraphicsSettings.kt — every user-adjustable graphics option, JSON import/export compatible.
import { HIGHLIGHT_TYPES, type HighlightType } from '../scoring/state';
import { Themes, type Theme } from './theme';

export type Motion = 'SLIDE' | 'WIPE' | 'ZOOM' | 'FADE';
export const MOTIONS: Motion[] = ['SLIDE', 'WIPE', 'ZOOM', 'FADE'];

export interface AnimationSettings { enabled: boolean; durationMs: number; enter: Motion; exit: Motion }
export const animationSettings = (a: Partial<AnimationSettings> = {}): AnimationSettings =>
  ({ enabled: a.enabled ?? true, durationMs: a.durationMs ?? 3200, enter: a.enter ?? 'WIPE', exit: a.exit ?? 'FADE' });

export interface GraphicsSettings {
  themeId: string;
  showScorebar: boolean; showThisOver: boolean; showBatters: boolean; showBowler: boolean; showTitleBug: boolean; showEquation: boolean;
  /** Scorebar position offset in design pixels (1920x1080 space). */
  offsetX: number; offsetY: number; scale: number; opacity: number;
  /** Safe area as a fraction of each edge. */
  safeArea: number; textScale: number;
  animations: Partial<Record<HighlightType, AnimationSettings>>;
  animationScale: number;
  /** Optional overrides for team colours (ARGB), keyed by team id. */
  teamColorOverrides: Record<string, number>;
}

export function defaultAnimations(): Partial<Record<HighlightType, AnimationSettings>> {
  return {
    FIVE_WICKETS: animationSettings({ durationMs: 5000, enter: 'WIPE' }),
    FOUR: animationSettings({ durationMs: 3000, enter: 'WIPE' }),
    SIX: animationSettings({ durationMs: 3600, enter: 'ZOOM' }),
    WICKET: animationSettings({ durationMs: 3600, enter: 'SLIDE' }),
    NO_BALL: animationSettings({ durationMs: 2200, enter: 'SLIDE' }),
    WIDE: animationSettings({ durationMs: 1800, enter: 'FADE' }),
    FREE_HIT: animationSettings({ durationMs: 2500, enter: 'ZOOM' }),
    FIFTY: animationSettings({ durationMs: 4500, enter: 'WIPE' }),
    HUNDRED: animationSettings({ durationMs: 5500, enter: 'ZOOM' }),
    HAT_TRICK: animationSettings({ durationMs: 5000, enter: 'ZOOM' }),
    END_OF_OVER: animationSettings({ durationMs: 4000, enter: 'SLIDE' }),
    INNINGS_BREAK: animationSettings({ durationMs: 6000, enter: 'WIPE' }),
    MATCH_WON: animationSettings({ durationMs: 8000, enter: 'ZOOM' }),
  };
}

export function graphicsSettings(g: Partial<GraphicsSettings> = {}): GraphicsSettings {
  return {
    themeId: g.themeId ?? Themes.BROADCAST_NAVY.id,
    showScorebar: g.showScorebar ?? true, showThisOver: g.showThisOver ?? true, showBatters: g.showBatters ?? true,
    showBowler: g.showBowler ?? true, showTitleBug: g.showTitleBug ?? true, showEquation: g.showEquation ?? true,
    offsetX: g.offsetX ?? 0, offsetY: g.offsetY ?? 0, scale: g.scale ?? 1, opacity: g.opacity ?? 1,
    safeArea: g.safeArea ?? 0.035, textScale: g.textScale ?? 1,
    animations: g.animations ?? defaultAnimations(),
    animationScale: g.animationScale ?? 1,
    teamColorOverrides: g.teamColorOverrides ?? {},
  };
}

export const themeOf = (g: GraphicsSettings): Theme => Themes.byId(g.themeId);
export const animationOf = (g: GraphicsSettings, type: HighlightType): AnimationSettings => g.animations[type] ?? animationSettings({ enabled: false });

export function graphicsToJson(g: GraphicsSettings): string {
  const animations: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g.animations)) if (v) animations[k] = { enabled: v.enabled, durationMs: v.durationMs, enter: v.enter, exit: v.exit };
  const overrides: Record<string, number> = {};
  for (const [k, v] of Object.entries(g.teamColorOverrides)) overrides[k] = v >>> 0;
  return JSON.stringify({
    format: 'pocket-cricket-graphics', version: 1,
    themeId: g.themeId, showScorebar: g.showScorebar, showThisOver: g.showThisOver,
    showBatters: g.showBatters, showBowler: g.showBowler, showTitleBug: g.showTitleBug, showEquation: g.showEquation,
    offsetX: g.offsetX, offsetY: g.offsetY, scale: g.scale, opacity: g.opacity, safeArea: g.safeArea,
    textScale: g.textScale, animationScale: g.animationScale, animations, teamColorOverrides: overrides,
  });
}

/** Parses exported settings. Unknown or missing fields fall back to defaults; numbers are clamped. */
export function graphicsFromJson(text: string): GraphicsSettings {
  let o: Record<string, unknown>;
  try { o = JSON.parse(text); } catch { throw new Error('Not a Pocket Cricket graphics file'); }
  if (!o || typeof o !== 'object' || o.format !== 'pocket-cricket-graphics') throw new Error('Not a Pocket Cricket graphics file');
  const anims = defaultAnimations();
  const ao = o.animations;
  if (ao && typeof ao === 'object') {
    for (const [k, v] of Object.entries(ao as Record<string, unknown>)) {
      if (!HIGHLIGHT_TYPES.includes(k as HighlightType) || !v || typeof v !== 'object') continue;
      const a = v as Record<string, unknown>;
      const dur = typeof a.durationMs === 'number' && Number.isFinite(a.durationMs) ? Math.trunc(a.durationMs) : 3000;
      anims[k as HighlightType] = {
        enabled: typeof a.enabled === 'boolean' ? a.enabled : true,
        durationMs: Math.max(500, Math.min(15000, dur)),
        enter: MOTIONS.includes(a.enter as Motion) ? (a.enter as Motion) : 'WIPE',
        exit: MOTIONS.includes(a.exit as Motion) ? (a.exit as Motion) : 'FADE',
      };
    }
  }
  const f = (k: string, def: number, min: number, max: number) => {
    const v = o[k];
    return Math.max(min, Math.min(max, typeof v === 'number' && Number.isFinite(v) ? v : def));
  };
  const b = (k: string) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : true);
  const overrides: Record<string, number> = {};
  const oo = o.teamColorOverrides;
  if (oo && typeof oo === 'object') for (const [k, v] of Object.entries(oo as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) overrides[k] = v >>> 0;
  return {
    themeId: Themes.byId(typeof o.themeId === 'string' ? o.themeId : null).id,
    showScorebar: b('showScorebar'), showThisOver: b('showThisOver'), showBatters: b('showBatters'),
    showBowler: b('showBowler'), showTitleBug: b('showTitleBug'), showEquation: b('showEquation'),
    offsetX: f('offsetX', 0, -900, 900), offsetY: f('offsetY', 0, -900, 300),
    scale: f('scale', 1, 0.6, 1.6), opacity: f('opacity', 1, 0.3, 1),
    safeArea: f('safeArea', 0.035, 0, 0.12), textScale: f('textScale', 1, 0.8, 1.3),
    animationScale: f('animationScale', 1, 0.6, 1.4),
    animations: anims,
    teamColorOverrides: overrides,
  };
}
