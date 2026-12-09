# Pocket Cricket — broadcast redesign

## Supplied visual references — second revision

The user supplied three reference images: a 2021 innings analysis with a batting table and horizontal over bars; a 2025 compact two-team score strip; and a layered numeral-led SIX graphic. These directly guide this revision. The previous neutral score panel and plain event rectangle did not capture their visual character.

The Pocket Broadcast package now uses a 106-design-pixel landscape strip (previously 154), opposing team colours and logos, a central target/rate module, and a slim delivery/equation footer. Large event stings use an oversized numeral, original angular facets and radial blades; the camera stays visible at left. An operator-cued Innings Analysis plate combines the current innings' batting table, run bars, wicket dots, extras, overs and run rate. All data comes from the scoring snapshot and follows corrections. Score-only teams suppress player identities. Uploaded examples are visual references; official logos, player photographs and IPL artwork are not bundled.

The separate portrait scorebar is retained for readability. The new event and analysis layouts adapt to portrait output. See `league.ts` for the shared rendering package and the gallery's `card-innings_analysis` / `anim-six` previews.

## Research and reference gallery · 9 December 2026

Sources reviewed before implementation:

- [Official 2025 final sequence](https://www.iplt20.com/videos/s-the-emotions-the-fight-the-victory-the-final-over-of-the-final-that-had-it-all-4mo0o?tagNames=2025): reference index; embedded footage was not playable in the research tool. No claim of frame-by-frame inspection.
- [2025 opening-over reference](https://x.com/ragav_x/status/1903448314370244675): score, overs, two batters and bowling figures share a compact bottom information band. Search imagery can contain broadcast mistakes; never use it as a statistical source.
- [Live field plot reference](https://www.quidich.com/blog/the-next-evolution-in-ipl-quidichs-always-live-field-plot-tracker): field context and persistent information coexist without covering the pitch.
- [Innings summary reference](https://x.com/BrokenCricket/status/1910724129247920265): dense data requires aligned columns and a clear innings heading.
- [Vizrt production case study](https://www.vizrt.com/case-studies/hotstar-indian-premier-league-cricket-vizrt/): real-time graphics, analysis and lower thirds; mobile consumption influences presentation.
- [wTVision production case study](https://www.wtvision.com/wtvision-provides-graphics-ipl-extraaa-innings): operator-triggered live statistics cover pre-match, interval and post-match sequences.

These links are the reference gallery. No official graphic assets are shipped. Positions and timing below are original design decisions, not measured IPL specifications. Footage viewing and a captured reference contact sheet remain outstanding.

## Original identity and specification

Identity: midnight navy, porcelain, restrained brass, team colour as identification. Broadcast numbers use tabular condensed typography; labels use system sans-serif. No remote fonts: offline rendering remains reliable. Background #080f1c, surface #101d30, raised surface #17283f, text #eef3fa, muted #a4b4c9, action #d8b66d. Four blue, six brass, wicket crimson; labels always accompany colour.

Layout: 4/8/12/16/24/32 spacing, 44px minimum primary touch targets, 4px control corners, 3px graphic corners. Desktop production uses output at left and controls at right; mobile stacks output above controls. Safe-area margins apply to all graphics. Names fit available widths instead of overflowing. Portrait uses a dedicated stacked renderer. Score-only sides never expose placeholder player names.

## Graphic inventory and behaviour

Every row uses opaque panels over footage, text fitting, safe margins and the separate portrait layout. Data updates come from MatchState through BroadcastData. Event graphics never create scoring events. Timing: 450ms entrance, 350–380ms exit; event hold uses configured duration. Reduced motion applies to interface transitions. These timings are authored, not observed from footage.

| Category | Placement / priority | Update and motion |
|---|---|---|
| Live scoreboard | bottom safe band; score first | snapshot update; persistent |
| Main scorebar | team identity, score and overs left | values update without reflow |
| Batters | middle; striker indicator and separate figures | strike rotation / ball update |
| Bowler | right; figures alongside name | bowler selection / delivery |
| Over summary | secondary card | end-of-over event |
| Last six | secondary band; individual labelled chips | delivery update |
| Partnership | lower third; runs and balls | latest snapshot while on air |
| Rates | secondary band | CRR / RRR after delivery |
| Four | centre band; event before detail | scoring highlight; wipe |
| Six | centre band | scoring highlight; wipe |
| Wicket | centre band; dismissal detail | valid wicket; wipe |
| Player introduction | lower third | current batter/bowler snapshot |
| Playing XI | full screen, ordered rows | operator cue; slide/fade |
| Team lineup | full screen, team heading | selected XI snapshot |
| Toss | lower third | recorded toss; operator cue |
| Match opening | full screen | match title, teams, venue; cue |
| Timeout | lower third | operator cue; no scoring mutation |
| Innings break | full screen | real innings summary |
| Target/chase | secondary band / target card | innings target and equation |
| Result | full screen | real result only |
| Player of Match | full screen | recorded selection only |
| Standings | full screen; local saved tournament records | completed matches, ranked by wins; no assumed points or NRR rules |
| Match statistics | player/partnership cards | real current match values |
| Head-to-head | statistics card | completed saved matches for the same two team IDs; explicitly local |
| Transitions | graphic-local wipe / slide | bounded entrance and exit |
| Lower thirds | above persistent scorebar | operator cue, latest snapshot |
| Sponsors/info | editable information lower third | operator supplies title and message; rendered into video |
| Typography | score > names > metadata | tabular numbers, fitted names |
| Colour hierarchy | navy/porcelain; team identity | semantic event colour |
| Motion | short directional entrance, stable hold | original durations above |

## Architecture and roadmap

Retain the scoring engine, IndexedDB schema, encrypted stream keys, WebSocket pairing and gateway. Extend the existing dedicated OverlayComposer instead of introducing a competing renderer. Output remains camera → Canvas2D → captureStream → MediaRecorder → secure WebSocket → ffmpeg → RTMP(S). HTML controls do not become part of the output. Manual cues operate on the same composer as automatic highlights.

1. Research and specification (this document).
2. Shared component system and screen shell; dashboard and production layout.
3. Original broadcast theme and compact safe-area scorebar; restrained event package.
4. Add missing presentation cues that can be backed by existing match data.
5. Typecheck, scoring/relay/composition tests, production build, browser captures and output verification.
6. Package complete source; record limitations honestly.

## Component inventory and preservation checklist

Shared shell, masthead, action tiles, sections, panels, buttons, input fields, chips, scoring keys, tables, dialogs, output monitor, cue bank, stream status, scorebar, event band and presentation cards.

Preserve routes and handlers for onboarding; dashboard; wizard including XI/toss; teams; players; scoring; scorecards/statistics/results; studio and camera; graphics and theme selection; stream configuration; pairing; AI controls; history; settings/help/licences. Shared primitives migrate all these routes. No database reset or match schema change is required. Kotlin source is absent in this checkout; parity can only be assessed against the existing web implementation and its migration checklist.

## Validation boundary

Automated fixtures and synthetic camera tests are labelled as such. They do not prove real Facebook delivery, actual phone thermal stability, iOS camera support or real-footage AI precision. Final validation results and remaining work belong in REDESIGN_VALIDATION.md.
