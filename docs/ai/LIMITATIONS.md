# AI boundary assistant — capabilities and limitations

## What it is
A classical, on-device computer-vision pipeline (no neural network, no cloud):
1. CameraX delivers low-resolution frames; the app keeps a 192x108 greyscale copy.
2. Frame differencing finds small changed regions (ball-sized blobs); large changes (camera shake,
   exposure jumps) reset tracking.
3. Blobs are linked into tracks with a constant-velocity prediction.
4. When a fast, straight, consistent track that started *outside* a user-marked boundary zone
   enters it, a suggestion is raised with a confidence from track length, speed, straightness and
   step consistency. A cooldown prevents repeats.
5. The scorer must choose FOUR, SIX or Not a boundary. A 3-second greyscale clip can be reviewed.

## What it does not do
- It never adds runs by itself and never decides extras, batter runs or dismissals.
- It cannot reliably distinguish a four from a six from one fixed camera; the "aerial" hint only
  says the object rose steeply in the image.
- No wicket detection is offered: one side-on phone cannot see stumps, edges or catches reliably,
  and a false "wicket" would be worse than none.

## Measured performance
- Synthetic test set (generated grass texture, sensor noise, 2x2 "ball", walking "fielder"):
  precision 0.97, recall 1.00 on 60 clips.
- **Real cricket footage: not measured.** Expect misses (small/blurred ball, ball behind fielders,
  low light) and false alarms (birds, flags, fielders diving, cars behind the rope).

## How to evaluate on your ground
Record a practice session, note the time of every real boundary, export the suggestion history, and
compute precision/recall (`core/ai` `Evaluation.score` does this with a time tolerance). Adjust the
zones and confidence threshold, and only then rely on it during live matches.

## Replacing the model
See `docs/developer-guide/DEVELOPER_GUIDE.md` → "Replacing the AI detector".
