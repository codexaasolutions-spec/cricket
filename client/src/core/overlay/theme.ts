// Port of overlay/Theme.kt — eight original broadcast identities (exact ARGB values).

export type ScorebarStyle = 'ANGLED_BAR' | 'FLOATING_GLASS' | 'TWO_TIER' | 'CENTER_PLATE' | 'SEGMENTED_SLANT' | 'CORNER_BUG' | 'NEON_BAR' | 'TOURNAMENT_STACK';

export interface Theme {
  id: string; name: string; style: ScorebarStyle;
  panel: number; panelAlt: number; text: number; textMuted: number; accent: number; highlight: number;
  scoreBg: number; scoreText: number; four: number; six: number; wicket: number; extra: number;
  radius: number; slant: number; useTeamColors: boolean; glow: boolean;
}

const theme = (t: Omit<Theme, 'radius' | 'slant' | 'useTeamColors' | 'glow'> & Partial<Theme>): Theme =>
  ({ radius: 0, slant: 0, useTeamColors: true, glow: false, ...t });

const INTERNATIONAL_MODERN = theme({
  id: 'international_modern', name: 'International Modern', style: 'ANGLED_BAR',
  panel: 0xf2ffffff, panelAlt: 0xffeff2f7, text: 0xff0b1a33, textMuted: 0xff5b6b85,
  accent: 0xff00a3e0, highlight: 0xffffc72c, scoreBg: 0xff0b1a33, scoreText: 0xffffffff,
  four: 0xff00a3e0, six: 0xff7c3aed, wicket: 0xffe11d48, extra: 0xfff59e0b, slant: 26,
});
const PREMIUM_DARK = theme({
  id: 'premium_dark', name: 'Premium Dark', style: 'FLOATING_GLASS',
  panel: 0xe6121417, panelAlt: 0xe61c1f24, text: 0xfff5f5f4, textMuted: 0xff9ca3af,
  accent: 0xffd4af37, highlight: 0xffd4af37, scoreBg: 0xff000000, scoreText: 0xfff5f5f4,
  four: 0xffd4af37, six: 0xfff5f5f4, wicket: 0xffef4444, extra: 0xff9ca3af, radius: 18, useTeamColors: false,
});
const PROFESSIONAL_BLUE = theme({
  id: 'professional_blue', name: 'Professional Blue', style: 'TWO_TIER',
  panel: 0xf20a2a6b, panelAlt: 0xf2123d8f, text: 0xffffffff, textMuted: 0xffb8c7e8,
  accent: 0xff38bdf8, highlight: 0xffffffff, scoreBg: 0xffffffff, scoreText: 0xff0a2a6b,
  four: 0xff38bdf8, six: 0xff22c55e, wicket: 0xfff43f5e, extra: 0xfffbbf24, radius: 6,
});
const GOLD_CHAMPIONSHIP = theme({
  id: 'gold_championship', name: 'Gold Championship', style: 'CENTER_PLATE',
  panel: 0xf20d0d0d, panelAlt: 0xf21a1712, text: 0xfffff7e0, textMuted: 0xffbfa97a,
  accent: 0xffc9a227, highlight: 0xfff2d16b, scoreBg: 0xffc9a227, scoreText: 0xff120e05,
  four: 0xffc9a227, six: 0xfff2d16b, wicket: 0xffb91c1c, extra: 0xffbfa97a, slant: 18, useTeamColors: false,
});
const RED_SPORTS = theme({
  id: 'red_sports', name: 'Red Sports', style: 'SEGMENTED_SLANT',
  panel: 0xf2161616, panelAlt: 0xf2d90429, text: 0xffffffff, textMuted: 0xffd4d4d4,
  accent: 0xffd90429, highlight: 0xffffffff, scoreBg: 0xffd90429, scoreText: 0xffffffff,
  four: 0xffd90429, six: 0xffff7a00, wicket: 0xff111111, extra: 0xffff7a00, slant: 34,
});
const MINIMAL_SCOREBAR = theme({
  id: 'minimal_scorebar', name: 'Minimal Scorebar', style: 'CORNER_BUG',
  panel: 0xd9000000, panelAlt: 0xd91f1f1f, text: 0xffffffff, textMuted: 0xffa3a3a3,
  accent: 0xffffffff, highlight: 0xff4ade80, scoreBg: 0xffffffff, scoreText: 0xff000000,
  four: 0xff4ade80, six: 0xff4ade80, wicket: 0xfff87171, extra: 0xffa3a3a3, radius: 10,
});
const NIGHT_CRICKET = theme({
  id: 'night_cricket', name: 'Night Cricket', style: 'NEON_BAR',
  panel: 0xe6120a24, panelAlt: 0xe61d1140, text: 0xfff0eaff, textMuted: 0xffa99bd6,
  accent: 0xff22d3ee, highlight: 0xffff2bd6, scoreBg: 0xff22d3ee, scoreText: 0xff0b0518,
  four: 0xff22d3ee, six: 0xffff2bd6, wicket: 0xffff3b6b, extra: 0xfffde047, radius: 4, glow: true,
});
const LOCAL_TOURNAMENT = theme({
  id: 'local_tournament', name: 'Local Tournament', style: 'TOURNAMENT_STACK',
  panel: 0xf2064e3b, panelAlt: 0xf2065f46, text: 0xffffffff, textMuted: 0xffbbf7d0,
  accent: 0xfffacc15, highlight: 0xfffacc15, scoreBg: 0xfffacc15, scoreText: 0xff052e1f,
  four: 0xfffacc15, six: 0xfff97316, wicket: 0xffdc2626, extra: 0xff86efac, radius: 12,
});

const BROADCAST_NAVY = theme({
    id: 'broadcast_navy', name: 'Pocket Broadcast', style: 'TWO_TIER',
    panel: 0xff101d30, panelAlt: 0xff17283f, text: 0xffeef3fa, textMuted: 0xffa4b4c9,
    accent: 0xffd8b66d, highlight: 0xffd8b66d, scoreBg: 0xffeef3fa, scoreText: 0xff101d30,
    four: 0xff63b3ed, six: 0xffd8b66d, wicket: 0xffd94358, extra: 0xffe6ba65, radius: 3,
  });
export const Themes = {
  BROADCAST_NAVY,
  INTERNATIONAL_MODERN, PREMIUM_DARK, PROFESSIONAL_BLUE, GOLD_CHAMPIONSHIP, RED_SPORTS, MINIMAL_SCOREBAR, NIGHT_CRICKET, LOCAL_TOURNAMENT,
  ALL: [BROADCAST_NAVY, INTERNATIONAL_MODERN, PREMIUM_DARK, PROFESSIONAL_BLUE, GOLD_CHAMPIONSHIP, RED_SPORTS, MINIMAL_SCOREBAR, NIGHT_CRICKET, LOCAL_TOURNAMENT] as Theme[],
  byId(id: string | null | undefined): Theme {
    return Themes.ALL.find((t) => t.id === id) ?? Themes.BROADCAST_NAVY;
  },
};
