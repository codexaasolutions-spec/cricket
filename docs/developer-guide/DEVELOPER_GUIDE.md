# Developer guide

## Repository
- `android-app/` — Gradle multi-project (`:app`, `:core:scoring`, `:core:sync`, `:core:rtmp`, `:core:overlay`, `:core:ai`).
- `scripts/run-core-tests.sh` — compile + run core tests without Gradle/Android SDK.
- `scripts/gen_strings.py` — single source for English and Urdu strings (`strings_part*.py`). It
  regenerates `values/strings.xml` and `values-ur/strings.xml`, fails if any `R.string.*` used in code
  is missing, and checks that format arguments match between languages. **Edit strings there, not in the XML.**

## Adding a scoring rule
1. Add the event or input field in `Model.kt` (and to `Codec` for persistence/sync).
2. Implement it in `Rules.reduce` — throw `RuleViolation` for anything illegal.
3. Add tests in `ScoringEngineTest`; the randomised invariant test will also exercise it if you add
   it to `DemoMatch.randomBall`.

## Adding a theme
Add a `Theme` in `Themes` with a new or existing `ScorebarStyle`, add the renderer branch in
`Scorebars.draw`, run `PCBS_PREVIEW_DIR=/tmp/p scripts/run-core-tests.sh overlay` and inspect the PNGs.
The test enforces that every theme stays in-frame and looks different from the others.

## Replacing the AI detector
`AiAssistant` (app) feeds `LumaFrame`s to `BoundaryDetector` (core/ai). To use a neural model
(e.g. a TFLite ball detector), implement detection producing the same `Suggestion` type, keep the
confirm/reject UI, and measure precision/recall with `Evaluation.score` on labelled clips before
enabling it by default.

## Protocol references
- RTMP: Adobe RTMP specification (handshake, chunk stream, AMF0 commands `connect`, `createStream`,
  `publish`, `@setDataFrame onMetaData`); FLV video tag (AVC) and audio tag (AAC).
- Sync: length-prefixed JSON; handshake `hello → challenge → auth → welcome`; session key
  `HMAC(secret, "session|nonceC|nonceS")`; every frame `{seq, mac=HMAC(key, seq|body), body}`.
