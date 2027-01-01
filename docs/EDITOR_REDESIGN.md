# Editor and game preview redesign (January 2027)

What changed for the person who makes a map: see a gesture in the preview, click it, correct it on the timeline and hear the phrase again in a loop, without leaving the view.

![Before and after: editor, preview, Mod Manager, Maestro (VR)](media/redesign-before-after.png)

## What was wrong in 0.4.0

Found by using the app at 1280×720 and 1920×1080 with two synthetic songs (1:34 with every kind of event; 6:00 with a long title and 4 047 notes in Expert). Rows marked * were found while reading the code and not reproduced separately.

| Where | How to see it | Effect | Change |
|---|---|---|---|
| Game preview | Press P while editing | It replaced the timeline. To correct a gesture: leave the preview (the music stops), find the note again, correct it, enter the preview again | The preview stands beside the timeline; a click on a gesture selects the note |
| Editor at 1280×720 | Open any song | The page was 1 509 px high in a 655 px window: two of six rows, the difficulty, the checks and the export were out of sight | Nothing scrolls out; the rows share the height that is there |
| Preview, "Falling notes" | Watch without touching a key | It counted misses (58 after 6 s) and showed 0 % accuracy | Conducting is a switch of its own |
| Dense places | Expert at 168 BPM | Notes and warning frames covered each other on the timeline and in the preview | Notes get narrower and smaller where there is no room |
| Gestures at the same time* | Two diagonals on one beat, stage view | Drawn on top of each other: one arrow instead of two | Every gesture of a beat has its own place |
| Long lines* | A line on the notes' own side | The beam covered the gestures | Lines always stand beside the gestures |
| No loop | Correct a hard phrase | Seek back by hand each time | A–B loop |
| Zoom | Ctrl+wheel | The time under the pointer drifted by the width of the lane names | The time under the pointer stays |
| Seek while playing* | Click the waveform | The position jumped back 50 ms; clicks from before the seek still sounded | Fixed in the audio engine |
| Play pressed twice at the start* | Two quick presses before the audio device is awake | The song could play twice at once | Fixed in the audio engine |
| Mod Manager | Compare a song with its update | Two tables, settings above the songs, no difficulties, errors gone after 8 s | One table, settings below, errors stay |
| Maestro (VR) | Any state | Eight equal buttons, some disabled without a reason | The next step on top, a reason under each button that is off |

## Three layouts

![Concepts A, B and C at 1280×720](media/redesign-concepts.png)

Measured on mock-ups with the same bars, at 1280×720 (1264×655 inside):

| | A: preview in a side panel | B: preview above the timeline | C: focus mode |
|---|---|---|---|
| Height of a lane | 59 px | 31 px | 8 px (overview only) |
| Time on screen at the same zoom | 5.1 s | 7.9 s | 7.9 s |
| Track of the coming gestures | 249 px | 95 px | 194 px |
| Steps to correct a note seen in the preview | click, correct | click, correct | click, leave focus or use the bar |
| Shortcuts | unchanged | unchanged | timeline editing off |

**Chosen: A, with C as a mode (F).** In a small window, height is what a map needs: lanes that can be hit with the mouse, and a long enough track to read coming gestures. B halves both. The time lost at the side is given back by closing the panel (P), which keeps zoom, scroll position and selection. C shows the stage large for a last look and keeps the transport, the loop and the selection.

Decisions taken on the way:

- **A click on a note still removes it**, as the guide and the earlier versions teach. New: dragging moves any note, and Ctrl+click selects one.
- **Selecting never moves the playback.** Otherwise a click in the preview would change the very picture that was clicked.
- **The loop lives in the audio node**, not in a timer, so going back to A leaves no gap.
- **The stage is a simplified drawing in the side panel**; curtain, desk and baton only appear when there is room for them.

## Test results

Windows 11, built app, isolated data. "App test" is `npm run smoke` (also in CI); "black box" is a local script with real mouse events, answered file dialogs, and results read from the screen and from saved files.

| Scenario | Result | How it was checked |
|---|---|---|
| Open an older project | PASS | Black box: a `.mcsproj` without the newer fields opens with its audio and levels; saved again it has the same notes and no new fields |
| Scroll and seek while playing | PASS | One position per frame for all views; 25 seeks in a row end 0 ms off the audio clock (app test) |
| Loop a hard phrase | PASS | Unit tests with a made-up clock, up to 1 000 passes; app test: 30 samples in a 0.4 s loop against the audio clock, none outside; an offline audio graph shows the audio node within 0.0001 ms of the editor's clock |
| Click a gesture in the preview | PASS | App test and black box (real click): the right note is selected, the playback stays |
| Move a note, undo, redo | PASS | App test and black box: preview and saved file follow every step |
| Change the difficulty | PASS | App test: timeline and preview change together |
| Switch layers | PASS | App test: the events disappear, the map stays byte for byte |
| Map with an offset that is not zero | PASS | 430 ms offset in unit tests, app test and black box |
| Long, dense map (4 047 notes, 1920×1080) | PASS | Playing: 192 frames/s with the stage preview, 95 % of frames under 11 ms, longest 15 ms; large preview 83 frames/s, longest 37 ms. Changing all 4 047 notes: 16 ms. Standing still: nothing is drawn. 0.4.0 on the same machine: 91 frames/s on the timeline |
| Sizes and themes | PASS | 1280×720 and 1920×1080; all seven themes in the app test; text, hints and states reach a contrast of 4.5:1 (unit test) |
| Scaling 125 % and 150 % | PASS | With the browser engine's scale factor; not with the Windows setting itself |
| Save and export | PASS | Packages with and without audio have the same content, file by file, as those of 0.4.0 |
| Mod Manager | PASS | Black box: empty list, install, damaged ZIP, remove |
| Maestro (VR) | PASS | Seven simulated states name the next step and why Install waits; the packaged app also read the installed game and built a pak, without installing it |
| Packaged Windows app | PASS | `npm run package`, then its own app test: 25 of 25 checks |

**Not run:** anything in the headset, the Windows scaling setting, a screen reader.

## For the headset

The preview shows the events of the map at their times. These things can only be judged in the game:

- whether the look-ahead of the game feels like the 1.6 s used here;
- whether dense places that are readable here can be conducted;
- where the circles stand for each choice of performers (seen so far: orchestra, orchestra with choir, small choir);
- how crescendo and decrescendo lines look in the game: their shape here is our own.

Nothing in this redesign changes the game file: packages and the pak generator are the same as in 0.4.0.
