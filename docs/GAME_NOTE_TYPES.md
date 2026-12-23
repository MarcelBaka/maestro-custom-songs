# Note types in Maestro's own songs (build 27226664)

Read-only analysis of the installed game, 2026-12-20: all 364 `ScoreAsset` packages in the game's paks were opened with our own reader (`unreal-adapter`), nothing was changed or copied. Counts below are for the **184 VR scores**; the 178 `Flat` (flat-screen) scores were left out. Only aggregate numbers are recorded here, no song's chart.

What a player does in a song is stored in four lists of the `ScoreAsset`; our generator so far fills only the first one.

## 1. `ScoreBeats` — gestures on a beat

Each entry: a beat index, 1–3 direction tokens (`EScoreToken`: Up, Down, Left, Right, DownLeft, DownRight) and a type (`EScoreTokenType`: Normal, Low, Accent).

| Type | Tokens on the beat | Count | Likely meaning in game |
|---|---|---|---|
| Normal | always exactly 1 | 28 961 | an ordinary gesture |
| Accent | always 2 or 3 (2: 11 386, 3: 10 571) | 21 957 | **the yellow notes made with both hands** (user's description); never a single token |
| Low | always exactly 1 | 2 369 | a gesture with the hand held **low** (soft) |

Directions per type: Normal is mostly Up and Down, then Right and Left; Accent is mostly Down+Down (6 826) and Down+Down+Down (4 685), Up+Up(+Up), and the paired diagonals DownLeft+DownRight (1 886) / DownRight+DownLeft (537); Low uses only Up, Down, Left, Right. DownLeft/DownRight never appear in a Normal or Low beat.

The type-to-token-count rule holds without a single exception in 184 scores, so it is the rule the editor should enforce.

## 2. `ScoreDynamics` — what an orchestra section should do over a span of beats

Each entry: `DynamicsType`, the section (`Instrument`, e.g. `Score_400_65`), `BeatIndexBegin`/`End`, and the musicians involved.

| Type | Count | Length in beats (median / 90% / max) | Likely meaning |
|---|---|---|---|
| Crescendo | 2 305 | 3 / 6 / 21 | raise the section (louder) |
| Sustain | 2 267 | 3 / 7 / 25 | **hold** the section (keep the hand up), often followed by Cut |
| Contain | 915 | 4 / 11 / 45 | **hold the hand low** (keep the section quiet); the longest holds |
| Decrescendo | 440 | 3 / 6 / 15 | lower the section (quieter) |
| Cut | 266 | 1 / 1 / 2 | **release** — cut the section off |

`Fermata` exists in the enum but is not used by any VR score. Sequences: Sustain → Cut 226 times, Sustain → Sustain 341, Sustain → Crescendo 242. Gestures keep coming during dynamics (gestures on 46–69 % of their beats), so dynamics are an extra layer on top of the gestures, not instead of them.

## 3. `ScoreInstruments` — which side of the orchestra plays

From a beat on, the active section is a position named by an angle: `Score_400_40`, `_65`, `_90`, `_115`, `_140`, `_165` (VR). 90 is used most (1 449 switches) and is the centre.

**Small angles are on the conductor's left, large ones on the right.** Evidence from the game's own cues (the section active when a cue fires, all VR scores):

| Cue | Sections it comes with | Average angle |
|---|---|---|
| Choir_Left | 65 (48), 90 (89), 115 (9) | low |
| Choir_Right | 140 (131), 165 (34), 115 (22) | high |
| Violin1 (left in a standard orchestra) | 40 (77), 65 (123), 90 (231) | 77 |
| Cello, CelloSolo, DoubleBass (right) | mostly 115–165 | 117–136 |

So 40 = far left, 65 = left, 90 = centre, 115 = centre-right, 140 = right, 165 = far right. Not yet seen in a headset.

## 4. `ScoreCues` — point at an instrument

A beat and an instrument name: Trumpet (1 644), FrenchHorn, Tutti, Violin2, Brass, Choir_Tutti, Woodwinds, Violins, Violin1, Flute, Cymbals, Trombone, Timpani, Viola, Strings, Oboe, Choir_Center/Left/Right, Bassoon, Clarinette, Saxophone, Percussions, Drum, Piano, DoubleBass, Picolo, Xylophone, ViolinSolo, CelloSolo and others — 22 704 cues in total.

In the game this is the **circle**: a large ring closes on a small one over the musicians in about a second, and the player points at them when the rings meet. Confirmed on 2026-12-21 by comparing a public gameplay video of "O Fortuna" (Hard) with that chart: rings closed at the cue times.

## 5. How the lists fit together (178 distinct VR scores, 2026-12-21)

- A long line runs beside the gestures: its section is 50 (4 117) or 25 (1 437) to the left of the active one, on the same section only 439 times of 6 168; then there are gestures on only 3 % of its beats (elsewhere 62 %).
- Long lines never overlap, and none of 11 468 cues comes during one.
- Never two cues at once, and no cue before the first gesture.
- On Easy and Medium no cue shares its beat with a gesture (0 of 4 575; the 45 songs of build 27226664, checked 2026-12-23); on Hard 1 803 of 3 369 do and on Expert 3 146 of 3 670, accents included. Our auto-map puts circles on bar starts, so on Easy they mostly do share the beat; they were still hit in the headset.
- Cues per minute, median: 12 (Easy), 14, 19, 22 (Expert). Lines per minute rise from about 2 (Easy, mostly crescendo) to about 17 (Expert).
- Colours: Sustain yellow, Contain blue; Low gestures are small blue notes.

## What our format and generator cover (since 2026-12-20, approved by the user)

| Game element | Beatmap (optional fields, SPEC §2.1) | Generator |
|---|---|---|
| Normal gesture, Up/Down/Left/Right | lanes 0–3 | yes |
| DownLeft / DownRight | lanes 4–5 | yes |
| Accent (2–3 tokens, both hands) | `accent: 2/3`, or several notes at once | yes, `TokenType` Accent |
| Low | `low: true` | yes, `TokenType` Low |
| Dynamics (hold, release, hold low, louder, quieter) | `dynamics[]` | yes, `ScoreDynamics` |
| Section / side | `sides[]` | yes, `ScoreInstruments` (VR and flat screen) |
| Cues | `cues[]` (since 2026-12-21) | yes, `ScoreCues`, 19 instruments of the template's orchestra |

Built and validated offline against the installed game. Seen in a headset: ordinary and Low gestures, accents and long lines (2026-12-21, recorded), circles and long lines beside the notes (2026-12-22, the player's report). The meaning of each side angle (§3) is not confirmed there.

Hand: the game does not care which hand makes a gesture (user, 2026-12-20), so the format needs no hand field; "both hands" is the Accent type.

## Opening the game's songs in the editor

**Maestro songs…** in the editor reads a song straight from the installed game (`unreal-adapter/src/game-chart-reader.ts`) and turns its four charts back into beatmaps: tokens → lanes (a repeated direction → `accent`, a Low beat → `low`), `ScoreInstruments` → `sides`, `ScoreDynamics` → `dynamics`, and the song's own Ogg audio for listening. All 45 songs of build 27226664 read, validate and convert back without an error (56 566 notes; cues for musicians outside our list are counted, not shown; small blue Low notes are left out by the editor). The result is a study copy that cannot be exported (`maestro-original` tag), so nothing of the game is ever packaged or shared.
