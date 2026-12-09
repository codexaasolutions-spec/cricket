# User guide

## 1. Teams and players
**Home → Teams → New team.** Enter name, 2–4 letter short name (shown on the scorebar), colour and
optional logo. Add players with jersey number, role, batting/bowling style, photo, captain and
wicket-keeper. Teams are reusable; player statistics accumulate across every recorded match.

## 2. Create a match (wizard, saved as a draft at every step)
Details (title, tournament, venue, date) → Teams → Format (T10/T20/T25/T30/T40/T50 or custom overs,
balls per over, 1 or 2 innings each, bowler over limit, free hit, last man stands, wide/no-ball
runs) → Playing XI → Toss → Umpires & commentators.

## 3. Scoring
The pad: `0 1 2 3 / 4 5 6 WICKET / WIDE NO-BALL BYE LEG-BYE / UNDO EDIT-BALL OVER-BOWLER MORE`.
- **4** and **6** are boundaries. For all-run fours or overthrows use **MORE → Runs ran**.
- **WIDE**: choose extra runs (4⚑ = boundary wides). **NO BALL**: choose off the bat / byes / leg byes
  and runs; the free hit follows automatically.
- **WICKET**: delivery type (legal / wide / no-ball), how out (only legal options are shown — e.g.
  on a free hit only run out, obstruction or hit-the-ball-twice), who is out, fielder, runs completed.
- The app asks for the next batter after a wicket and the next bowler after each over, and refuses
  illegal choices (e.g. consecutive overs, bowler over quota).
- **UNDO** asks for confirmation and shows exactly what will be removed.
- **EDIT BALL** (or the *Ball by ball* tab): replace or delete any earlier ball; everything after it
  is re-checked. Every change is listed in the *Changes* tab.
- **MORE**: swap strike, retire batter (hurt / out / timed out), 5 penalty runs, rain revision of
  overs and target, commentary note, end innings, abandon.
- After the match choose the **Player of the Match**.

## 4. Broadcasting from one phone
Open the match → **GO LIVE** (opens the Broadcast Studio). The phone shows the live camera with the
graphics exactly as viewers see them, plus a compact scoring pad.
- **GO LIVE** runs the readiness check (camera, mic, internet, upload estimate, storage, battery,
  temperature, encoder support, stream destination) and lets you choose streaming and/or recording.
- Status strip: LIVE/RECONNECTING, live time, sent/target bitrate, fps, dropped frames, battery,
  temperature, internet, microphone level.
- Controls: stop (with confirmation), mute, torch, zoom, light (exposure), graphics, pair scorer phone,
  hide/show scoring, clips, settings.
- **Graphics**: show/hide cards (match title, tournament, toss, playing XI, striker, bowler,
  partnership, fall of wickets, last wicket, innings break, result, player of the match, player
  stats, officials), replay FOUR/SIX/WICKET, hide scorebar.
- The stream keeps running with the screen off (Android shows a notification).
- If the phone gets hot the app lowers frame rate/bitrate and warns you.

## 5. Two phones
Camera phone: Studio → **Pair scorer phone** (shows a QR code + manual code).
Scoring phone: Home → **Scoring controller** → **Scan QR** (or enter address, port and code; phones
found on the same Wi-Fi are listed). Use the same Wi-Fi, or connect the scoring phone to the camera
phone's hotspot. Scores, undo and graphics buttons work from the scoring phone. If the link drops,
it reconnects and nothing is applied twice; the camera phone continues streaming and can be scored
directly.

## 6. Graphics Studio
Pick one of 8 themes, toggle elements, move/scale the scorebar, opacity, safe area, text size,
per-event animation on/off, duration and entry/exit motion, team colour overrides; preview every
animation and card; save named looks; export/import JSON; reset to default. Press **Apply**.

## 7. Recording and clips
Turn on *Record on this phone* when going live (or by default in Broadcast settings). Files are
5-minute MP4 segments in the app's Movies folder. *Clips* lists fours, sixes and wickets; export a
12-second clip around any of them (from finished segments).

## 8. Scorecards, statistics and exports
*Scorecard* tab: batting, bowling, extras, fall of wickets, partnerships, over-by-over chart, result,
player of the match. Export PDF, image (PNG), CSV, JSON or the full match file. *Players* shows career
statistics computed from recorded matches. *Settings → Back up / Restore* saves everything to a file.

## 9. AI assistant (beta)
See `docs/ai/LIMITATIONS.md`. Off by default. Mark boundary zones, set the confidence, and the studio
will ask "Possible boundary — FOUR / SIX / Not a boundary" with a short review clip. It never scores on
its own.
