// Port of overlay/OverlayComposer.kt — owns everything drawn over the camera.
import type { HighlightType, MatchState } from '../scoring/state';
import type { OverlayCanvas } from './canvas';
import { BroadcastData } from './data';
import { animationOf, graphicsSettings, themeOf, type GraphicsSettings } from './settings';
import { Animations, EventAnimation } from './animations';
import { CARD_TYPES, Cards, type CardType } from './cards';
import { Ctx, Scorebars } from './scorebars';
import { historySummary } from './history';
import type { CardCue } from './scorecards';

interface ActiveCard { type: CardType; arg: string | null; shownAt: number; hideAt: number | null; hidingFrom: number | null }
const MAX_CUES = 4;
const MAX_CUE_AGE_MS = 8000;
/** One timing for every card so entrances/exits feel consistent. */
export const CARD_IN_MS = 450;
export const CARD_OUT_MS = 350;
/** A manual cue repeated inside this window of the same cue starting is a double-tap, not a new event. */
const DUPLICATE_CUE_MS = 600;
const REPLAY_TAG_MS = 300;

export class OverlayComposer {
  private _settings: GraphicsSettings;
  private data: BroadcastData | null = null;
  private queue: EventAnimation[] = [];
  private current: EventAnimation | null = null;
  private card: ActiveCard | null = null;
  /** Next card waiting for the visible one to finish leaving (scenes change in sequence, never pop). */
  private pendingCard: { type: CardType; arg: string | null; autoHideMs: number | null } | null = null;
  /** Cards played one after another (full scorecard); stops when scoring resumes or another card is chosen. */
  private playlist: { cues: CardCue[]; next: number; loop: boolean } | null = null;
  private replay: { on: boolean; at: number; slow: boolean } | null = null;
  private lastEventCount = -1;
  private lastState: MatchState | null = null;
  private lastEventId: string | null = null;
  private renderedCardPhase = '';
  private seed = 1;
  private history: MatchState[] = [];
  setHistory(states: MatchState[]) {
    this.history = states;
    if (this.lastState && this.data) {
      const history = historySummary(this.lastState.config, [...states.filter((s) => s.config.id !== this.lastState!.config.id), this.lastState]);
      this.data.standings = history.standings; this.data.headToHead = history.headToHead;
    }
    this.version++;
  }
  /** Bumped whenever something visible changes. */
  version = 0;

  constructor(settings: GraphicsSettings = graphicsSettings()) { this._settings = settings; }

  get settings(): GraphicsSettings { return this._settings; }
  set settings(v: GraphicsSettings) { this._settings = v; this.version++; }
  get currentCard(): CardType | null { return this.pendingCard?.type ?? this.card?.type ?? null; }
  get broadcastData(): BroadcastData | null { return this.data; }

  /** Feed every new match snapshot. Animations play only for newly added events, never on undo/replay. */
  update(state: MatchState, _now: number = performance.now()) {
    if (state === this.lastState) return;
    const previous = this.data;
    this.data = BroadcastData.from(state);
    const historical = historySummary(state.config, [...this.history.filter((s) => s.config.id !== state.config.id), state]);
    this.data.standings = historical.standings;
    this.data.headToHead = historical.headToHead;
    this.version++;
    const count = state.eventCount;
    if (this.lastEventCount >= 0 && (count < this.lastEventCount || (count === this.lastEventCount && state !== this.lastState))) {
      this.queue = []; this.current = null; this.card = null; this.pendingCard = null; this.playlist = null;
    } else if (this.lastEventCount >= 0 && count > this.lastEventCount) {
      // Never cover live play: the next ball or innings takes a running scorecard off air.
      if (this.playlist && state.status === 'IN_PROGRESS') this.hideCard(_now);
      // A stale selection snapshot must not replay the previous delivery's highlight.
      if (state.lastEventId !== this.lastEventId) this.enqueueHighlights(state, _now);
      // Selection events introduce actual new players; strike swaps must never cue a new batter.
      const next = this.data;
      const oldPlayers = new Set([previous?.striker?.playerId, previous?.nonStriker?.playerId]);
      if (state.lastHighlights.length === 0 && this.card == null) {
        if (previous?.inningsLabel !== next.inningsLabel && next.started) this.showCard('INNINGS_START', _now, 8000);
        else if (next.striker && !oldPlayers.has(next.striker.playerId)) this.showCard('BATTER_CARD', _now, 6000);
        else if (next.nonStriker && !oldPlayers.has(next.nonStriker.playerId)) this.showCard('PLAYER_STATS', _now, 6000, next.nonStriker.playerId);
        else if (next.bowler && previous?.bowler?.playerId !== next.bowler.playerId) this.showCard('BOWLER_CARD', _now, 6000);
      }
    }
    this.lastEventCount = count;
    this.lastEventId = state.lastEventId;
    this.lastState = state;
  }

  private enqueueHighlights(state: MatchState, now: number) {
    const types = new Set(state.lastHighlights.map((h) => h.type));
    for (const h of state.lastHighlights) {
      if (h.type === 'FREE_HIT' && types.has('NO_BALL')) continue;
      // Personal milestones make no sense for placeholder players of a score-only team.
      if ((h.type === 'FIFTY' || h.type === 'HUNDRED' || h.type === 'HAT_TRICK' || h.type === 'FIVE_WICKETS') && h.playerId != null && state.config.teamOfPlayer(h.playerId)?.scoreOnly === true) continue;
      const a = animationOf(this._settings, h.type);
      if (!a.enabled) continue;
      const detail = detailFor(state, h.type, h.playerId, h.text, types);
      const anim = new EventAnimation(h.type, Animations.headline(h.type), detail, a, this.seed++);
      anim.queuedAt = now;
      if (this.queue.length >= MAX_CUES) this.queue.shift();
      this.queue.push(anim);
    }
  }

  /** Plays an animation on demand (Graphics Studio preview or a manual button). */
  trigger(type: HighlightType, detail = '', _now: number = performance.now()) {
    const a = { ...animationOf(this._settings, type), enabled: true };
    const same = (e: EventAnimation) => e.type === type && e.detail === detail;
    if (this.queue.some(same)) return;
    if (this.current && same(this.current) && _now - this.current.startedAt < DUPLICATE_CUE_MS) return;
    const event = new EventAnimation(type, Animations.headline(type), detail, a, this.seed++);
    event.queuedAt = _now;
    if (this.queue.length >= MAX_CUES) this.queue.shift();
    this.queue.push(event);
    this.version++;
  }

  get isPlayingCards(): boolean { return this.playlist != null; }

  /** Plays cards in order, e.g. the whole scorecard; with loop it repeats until hidden. */
  playCards(cues: CardCue[], now: number, loop = false) {
    if (!cues.length) return;
    this.showCard(cues[0].type, now, cues[0].ms, cues[0].arg);
    this.playlist = { cues, next: 1, loop };
  }

  private nextCue(): CardCue | null {
    const p = this.playlist;
    if (!p) return null;
    if (p.next >= p.cues.length) {
      if (!p.loop) { this.playlist = null; return null; }
      p.next = 0;
    }
    return p.cues[p.next++];
  }

  showCard(type: CardType, now: number, autoHideMs: number | null = null, arg: string | null = null) {
    this.playlist = null;
    const c = this.card;
    if (c && c.type === type && c.arg === arg && c.hidingFrom == null) {
      c.hideAt = autoHideMs != null ? now + autoHideMs : null;
      this.pendingCard = null;
      this.version++; return;
    }
    if (c) {
      // Let the visible card leave first; the newest request wins if several arrive meanwhile.
      if (c.hidingFrom == null) c.hidingFrom = now;
      this.pendingCard = { type, arg, autoHideMs };
      this.version++; return;
    }
    this.card = { type, arg, shownAt: now, hideAt: autoHideMs != null ? now + autoHideMs : null, hidingFrom: null };
    this.version++;
  }

  hideCard(now: number) {
    this.playlist = null;
    this.pendingCard = null;
    if (this.card && this.card.hidingFrom == null) this.card.hidingFrom = now;
    this.version++;
  }

  /** Shows or hides the REPLAY tag (the engine switches the picture itself). */
  setReplay(on: boolean, now: number, slow = false) {
    if (this.replay?.on === on) {
      // Only the wording changes (speed changed on air): no new entrance animation.
      if (this.replay.slow !== slow) { this.replay.slow = slow; this.version++; }
      return;
    }
    this.replay = { on, at: now, slow };
    this.version++;
  }

  clearAnimations() { this.queue = []; this.current = null; this.version++; }

  /** True while something moves; the renderer should then redraw every frame. */
  isAnimating(now: number): boolean {
    const c = this.card;
    const r = this.replay;
    if (r && now - r.at < REPLAY_TAG_MS) return true;
    return this.current != null || this.queue.length > 0 || this.pendingCard != null || (c != null && (
      now >= c.shownAt && now - c.shownAt < CARD_IN_MS || c.hidingFrom != null || c.hideAt != null && now >= c.hideAt));
  }
  /** Cache invalidation at scheduled entrances/exits; stable card holds need no redraw. */
  needsRender(now: number): boolean {
    return this.isAnimating(now) || this.cardPhase(now) !== this.renderedCardPhase;
  }
  private cardPhase(now: number): string {
    const c = this.card;
    if (!c) return 'none';
    if (now < c.shownAt) return 'scheduled';
    if (c.hidingFrom != null || c.hideAt != null && now >= c.hideAt) return 'exit';
    return now - c.shownAt < CARD_IN_MS ? 'enter' : 'hold';
  }

  /** Draws the overlay for an output of outW x outH pixels on a transparent canvas. */
  render(canvas: OverlayCanvas, outW: number, outH: number, now: number) {
    this.advance(now);
    this.renderedCardPhase = this.cardPhase(now);
    const d = this.data;
    if (!d) return;
    const settings = this._settings;
    const card = this.card ? { type: this.card.type, arg: this.card.arg, progress: cardProgress(this.card, now) } : null;
    const anim = this.current;
    const landscape = outW >= outH;
    const designW = landscape ? 1920 : 1080;
    const k = outW / designW;
    const designH = outH / k;
    canvas.save();
    canvas.scale(k, k);
    canvas.multiplyAlpha(settings.opacity);
    const shown = d.battersHidden || d.bowlerHidden
      ? { ...settings, showBatters: settings.showBatters && !d.battersHidden, showBowler: settings.showBowler && !d.bowlerHidden }
      : settings;
    const x = new Ctx(canvas, themeOf(settings), d, shown, designW, designH);
    const fullScreenCard = card != null && CARD_TYPES[card.type].fullScreen && card.progress > 0;
    if (!fullScreenCard) {
      x.titleBug();
      canvas.save();
      if (settings.offsetX !== 0 || settings.offsetY !== 0) canvas.translate(settings.offsetX, settings.offsetY);
      if (settings.scale !== 1) canvas.scale(settings.scale, settings.scale, designW / 2, designH);
      Scorebars.draw(x);
      canvas.restore();
    }
    this.drawReplayTag(x, canvas, now);
    if (card && card.progress > 0) Cards.draw(x, card.type, card.progress, card.arg);
    if (anim) Animations.draw(x, anim, now);
    canvas.restore();
  }

  /** Top-centre tag while a replay is on air; fades/slides in and out over REPLAY_TAG_MS, whole-pixel motion only. */
  private drawReplayTag(x: Ctx, c: OverlayCanvas, now: number) {
    const r = this.replay;
    if (!r) return;
    const k = Math.max(0, Math.min(1, (now - r.at) / REPLAY_TAG_MS));
    const shown = r.on ? 1 - (1 - k) ** 3 : 1 - k * k * k;
    if (shown <= 0.001) { if (!r.on) this.replay = null; return; }
    const label = r.slow ? 'REPLAY  ·  SLOW MOTION' : 'REPLAY';
    const size = x.ts(34);
    const width = Math.round(c.measureText(label, size, 'BLACK') + 72);
    const left = Math.round((x.w - width) / 2), top = Math.round(x.margin);
    c.save();
    c.multiplyAlpha(shown);
    c.translate(0, -Math.round((1 - shown) * 18));
    c.fillRect(left, top, left + width, top + 62, x.t.panel);
    c.fillRect(left, top, left + 8, top + 62, x.t.accent);
    x.text(label, left + width / 2 + 4, top + 43, 34, x.t.text, width - 40, 'BLACK', 'CENTER');
    c.restore();
  }

  private advance(now: number) {
    const cur = this.current;
    if (cur && cur.progress(now) >= 1) this.current = null;
    if (this.current == null && this.queue.length > 0) {
      this.queue = this.queue.filter((event) => now - event.queuedAt <= MAX_CUE_AGE_MS);
      if (!this.queue.length) { this.version++; return; }
      const next = this.queue.shift()!;
      next.startedAt = now;
      this.current = next;
      this.version++;
    }
    const c = this.card;
    if (c) {
      const hiding = c.hidingFrom ?? (c.hideAt != null && now >= c.hideAt ? c.hideAt : null);
      if (hiding != null && now - hiding >= CARD_OUT_MS) {
        this.card = null;
        const next = this.pendingCard;
        this.pendingCard = null;
        const cue = next ? null : this.nextCue();
        if (cue) this.card = { type: cue.type, arg: cue.arg, shownAt: now, hideAt: now + cue.ms, hidingFrom: null };
        if (next) this.card = { type: next.type, arg: next.arg, shownAt: now, hideAt: next.autoHideMs != null ? now + next.autoHideMs : null, hidingFrom: null };
        this.version++;
      }
    }
  }
}

function cardProgress(c: ActiveCard, now: number): number {
  const inP = Math.max(0, Math.min(1, (now - c.shownAt) / CARD_IN_MS));
  const hiding = c.hidingFrom ?? (c.hideAt != null && now >= c.hideAt ? c.hideAt : null);
  return hiding != null ? Math.max(0, Math.min(1, inP * (1 - (now - hiding) / CARD_OUT_MS))) : inP;
}

function detailFor(state: MatchState, type: HighlightType, playerId: string | null, text: string, all: Set<HighlightType>): string {
  const cfg = state.config;
  const inn = state.current;
  const anonymous = playerId != null && cfg.teamOfPlayer(playerId)?.scoreOnly === true;
  const name = playerId != null && !anonymous ? cfg.player(playerId)?.name ?? '' : '';
  if (anonymous && inn && (type === 'FOUR' || type === 'SIX' || type === 'WICKET')) {
    return `${cfg.team(inn.battingTeamId).shortName.toUpperCase()} ${inn.runs}/${inn.wickets}`;
  }
  const bat = playerId != null ? inn?.batters.get(playerId) : undefined;
  switch (type) {
    case 'FOUR': case 'SIX': case 'FIFTY': case 'HUNDRED':
      return bat ? `${name}  ${bat.runs} (${bat.balls})` : name;
    case 'WICKET':
      return bat ? `${name}  ${bat.runs} (${bat.balls})  ${bat.dismissal?.describe(cfg) ?? ''}`.trim() : name;
    case 'HAT_TRICK': case 'FIVE_WICKETS': {
      const b = playerId != null ? inn?.bowlers.get(playerId) : undefined;
      return b ? `${name}  ${b.figures()}` : name;
    }
    case 'END_OF_OVER': {
      const o = inn?.overs[inn.overs.length - 1];
      if (!inn || !o) return '';
      return `Over ${o.index + 1}: ${o.runs} run${o.runs === 1 ? '' : 's'}  •  ${cfg.team(inn.battingTeamId).shortName.toUpperCase()} ${inn.runs}/${inn.wickets}`;
    }
    case 'NO_BALL': return all.has('FREE_HIT') ? 'FREE HIT next ball' : '';
    case 'FREE_HIT': return 'Next ball';
    case 'INNINGS_BREAK': case 'MATCH_WON': return text;
    case 'WIDE': return '';
  }
}
