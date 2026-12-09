/*
 * Optional synthetic voice that reads automatic commentary aloud using the device's own
 * text-to-speech (Web Speech API; offline-capable voices on most phones). Labelled as synthetic in
 * the UI; off by default. Port of CommentarySpeaker.kt.
 */
import type { MatchState } from '../core/scoring';
import type { AppSettings } from '../data/settings';

export class CommentarySpeaker {
  private lastSpokenCount = -1;
  constructor(private readonly settings: AppSettings) {}

  get available(): boolean { return typeof speechSynthesis !== 'undefined'; }

  onState(s: MatchState) {
    if (!this.settings.app.value.commentaryTts || !this.available) { this.lastSpokenCount = s.commentary.length; return; }
    if (this.lastSpokenCount < 0 || s.commentary.length < this.lastSpokenCount) { this.lastSpokenCount = s.commentary.length; return; }
    const fresh = s.commentary.slice(this.lastSpokenCount).filter((c) => c.kind !== 'BALL' || !c.text.includes('Single'));
    this.lastSpokenCount = s.commentary.length;
    for (const c of fresh.slice(-2)) {
      const u = new SpeechSynthesisUtterance(c.text);
      u.lang = 'en';
      speechSynthesis.speak(u);
    }
  }

  reset() { this.lastSpokenCount = -1; }
  shutdown() { if (this.available) speechSynthesis.cancel(); this.lastSpokenCount = -1; }
}
