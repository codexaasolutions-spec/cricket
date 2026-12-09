# Feature preservation and migration

9 December 2026. The available baseline is the existing web app; original Kotlin source is absent. Existing match data and database version remain unchanged. Existing theme IDs remain selectable; the new original Pocket Broadcast theme is the default for new settings. Existing stored preferences are respected.

| Area | Result |
|---|---|
| Scoring rules, extras, wickets, strike, overs and results | retained; regression suite passes |
| Five-wicket milestones | added on the fifth bowler-credited wicket; undo/replay regression checked |
| Teams, player editing, playing XI and toss | retained through original routes and handlers |
| Match drafts, automatic persistence and refresh recovery | retained; browser recovery verified |
| Scorecards, charts, commentary, corrections, undo, history and exports | retained |
| Broadcast camera and outgoing composition | same Canvas2D/MediaStream pipeline; new scorebar and graphic package enter that output |
| Camera controls, encoder configuration and readiness | retained |
| Live control room | shared navy/brass treatment, direct FOUR/SIX/WICKET cues, player cards, scoreboard toggle, graphics dialog, camera-source monitor and program monitor |
| Themes and Graphics Studio | nine selectable identities; original eight retained |
| Presentation package | existing match/teams/toss/XI/partnership/result/POTM cards retained; target, timeout, innings start, comparisons, local standings and head-to-head added |
| Lower thirds / sponsor information | operator-editable heading and message, cueable into outgoing canvas; no sponsor assets invented |
| Player introductions | selection-driven cues; strike rotation does not introduce a new batter; undo clears stale cues |
| Automatic event graphics | real scoring highlights; original Pocket treatment uses solid plates and stable typography |
| Local standings | completed saved matches sharing the exact tournament name; wins ranking with alphabetical ties; no assumed points/NRR calculation |
| Local head-to-head | completed saved matches between matching team IDs, across local history; not a global cricket database |
| Two-phone pairing | original QR/code/authenticated relay retained; browser remote scoring verified |
| Stream keys | encrypted store retained; excluded from backups; browser check passes |
| AI assistant | existing confirmation-based detector retained; no accuracy claims added |
| Installability, offline cache and IndexedDB | retained |
| Urdu / RTL | retained; labels added for new operator cards and controls |
| Responsive layout | shared controls and shell across major routes; desktop rail; mobile stacked controls |

Manual broadcast cues never write a scoring event. The schema is not reset or migrated destructively. Saved historical matches are read in the background for context; unavailable records do not block live scoring. The source camera monitor shares the existing stream rather than opening a second camera.

Limitations: timeout is an operator presentation cue, not automatic enforcement of tournament rules. Local records cannot establish official tournament standings or global head-to-head statistics. Long information messages are fitted to the broadcast lower third and should be kept short for phone viewers. The app remains a single-camera web production tool; multicamera switching, official sports data feeds and tracked 3D AR are outside this implementation.
