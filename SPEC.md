# Maestro Custom Songs — specification

Status: working draft 1.3 (2026-12-18). 1.0 was reconstructed from the task brief. 1.1 covers the review of commit 3e41e69
(folder ownership, updating without audio) and the finding that the examined game build runs on Unreal Engine 4.27. 1.2 refines the M-UE plan: PAK as the first-choice candidate, UE4SS optional. 1.3 describes the implemented adapter and installing into the game (§7, §7.1).
Every decision added here that is not in the brief is marked **[decision]**.

## 1. Goal

Tools for creating, distributing and playing custom songs for the game Maestro:

1. **Beatmap editor** (Electron, TypeScript): audio import, note editing, ZIP package export.
2. **Mod manager** (the same app, "Mods" tab): GitHub index, install, update, remove.
3. **Reference runtime** (C#, Unity): a **test environment**, not part of the game. It reads `CustomSongs/` and plays a map against the DSP clock, so packages can be checked independently of the game.
4. **Game integration**: a separate milestone (§7). The examined Maestro build (Steam 27226664) runs on **Unreal Engine 4.27**, so the integration needs an Unreal adapter; until then `NullGameAdapter` applies.

The contracts (§2) are engine-independent: `.mcsproj` projects and packages based on `song.json`, `*.beatmap.json` and `index.json` (`formatVersion: 1`) stay valid unchanged, including after the Unreal adapter was added. On 2026-12-20 the user approved one **backward-compatible extension** of the beatmap: optional fields for the game's own elements (§2.1); every earlier file is still valid and a beatmap that does not use them is written exactly as before **[decision, user]**.

## 2. Data contracts

Three JSON Schemas (draft 2020-12) in `schemas/`. They are the single source of truth for both implementations.

| Schema | File in the package / source | Description |
|---|---|---|
| `song.schema.json` | `song.json` at the ZIP root | song manifest |
| `beatmap.schema.json` | `<difficulty>.beatmap.json` | timing and notes for one difficulty; optional game elements (§2.1) |
| `index.schema.json` | `index.json` in the GitHub repository | catalog of downloadable songs |

Semantic rules (outside the schema), shared by TS and C#:

- `S1` notes sorted ascending by `t`, with no duplicate `(t, lane)`;
- `S2` a `hold` note has `durationMs > 0`; a `tap` note has no `durationMs`;
- `S3` `t + (durationMs ?? 0) <= audio.durationMs`; a note past the end of the song blocks export and install;
- `S4` every file named in the manifest (`difficulties[].file`) exists in the package; difficulty ids are unique;
- `S5` if the audio file is in the package, its SHA-256 equals `audio.sha256`.

### 2.1 Optional game elements (beatmap, added 2026-12-20; `cues` 2026-12-21)

What Maestro's own charts contain besides plain gestures (`docs/GAME_NOTE_TYPES.md`, read from all 184 VR scores):

| Field | Values | Meaning | In the game |
|---|---|---|---|
| `notes[].lane` 4, 5 | DownLeft, DownRight | diagonal gestures | `EScoreToken` 4, 5 |
| `notes[].accent` | 2 or 3 | both hands (the yellow notes): the direction counts 2–3 times | `TokenType` Accent, tokens repeated (Down+Down) |
| `notes[].low` | `true` | hand held low; alone on its beat | `TokenType` Low |
| `sides[]` `{t, side}` | side 40, 65, 90 (centre), 115, 140, 165 | which side of the orchestra plays from `t` | `ScoreInstruments` `Score_400_<side>` (flat screen: 75/105/135) |
| `dynamics[]` `{t, endT, kind, side?}` | sustain, cut, contain, crescendo, decrescendo | hold, release, hold low, louder, quieter, on the side playing at `t` unless `side` is given | `ScoreDynamics` |
| `cues[]` `{t, instrument}` | tutti, strings, violins, violin1, violin2, viola, cello, doubleBass, woodwinds, flute, oboe, clarinet, bassoon, brass, horn, trumpet, trombone, timpani, cymbals | the circle: a ring closes on these musicians and the player points at them at `t` | `ScoreCues` |

Rules: `accent` and `low` never on the same note; side changes strictly increasing in `t`; dynamics sorted by `t`, `endT ≥ t`; cues strictly increasing in `t` (one per time); all within the audio (codes `E_SCHEMA`, `E_NOTES_UNSORTED`, `E_HOLD_DURATION`, `E_NOTE_PAST_END`, the same as for notes). TypeScript and C# validators share the contract cases. Side 40 is the conductor's far left and 165 the far right — from the game's own data (left-choir cues come with 65/90, right-choir cues with 140/165; first violins average 77, cellos and basses 117–136); the editor names them so. Seen in recordings (2026-12-21): `sustain` is the long yellow line, `contain` the long blue one, `low` a small blue note, a cue the closing circle. The instruments are the ones the game cues in the orchestra our songs use; app versions before `cues` reject beatmaps that contain them.

Shared test data: `fixtures/contracts/cases.json` (a list of cases: file, schema, expected result, error code). The TS and C# tests walk the same list and must give identical verdicts.

Error codes: `E_SCHEMA`, `E_NOTES_UNSORTED`, `E_NOTE_DUPLICATE`, `E_HOLD_DURATION`, `E_NOTE_PAST_END`, `E_MISSING_FILE`, `E_DUPLICATE_DIFFICULTY`, `E_AUDIO_HASH`, `E_UNSAFE_PATH`.

## 3. Song package (ZIP)

- Flat structure: all files at the root, no subfolders **[decision]**.
- Contents: `song.json`, `*.beatmap.json` files, optionally an audio file (`.ogg`, `.mp3`, `.wav`), optionally a cover (`.png`, `.jpg`).
- Two export variants: `<id>-<version>.zip` (with audio) and `<id>-<version>-noaudio.zip` (without audio; the user supplies the audio locally, §5.5).
- Both must pass validation by the same code the manager runs before installing.

## 4. Editor (Stages 1–2)

- Import OGG, MP3, WAV; decoding and playback through the Web Audio API (play, pause, stop, seek).
- `.mcsproj` project (JSON): save and reopen without losing data; the audio path is relative to the project when possible.
- Canvas waveform with a beat grid, notes and a position marker.
- BPM, offset, snap (1, 2, 3, 4, 6, 8, 12, 16 divisions per beat), 4 lanes (lane 0–3) plus the two diagonals (lane 4–5, keys Z/X) **[decision]**.
- Distribution: a per-user NSIS installer with the app icon (electron-builder); the installed app checks the GitHub releases at start and on request and installs an update only when the user clicks Download and Restart; every way of running the app shares `%APPDATA%\maestro-custom-songs` **[decision]**.
- Maestro's own songs: **Maestro songs…** lists every song of the installed game (base game, DLCs, events; titles from the game's string tables) and opens one with all four difficulties, its sides and holds and its music, read-only from the paks. It is a **study copy**: the project is tagged `maestro-original`, the music stays in memory (no file, never saved), and the exporter refuses to package it, because the charts and music belong to the game's makers **[decision]**. Instrument cues are counted, not shown; the game's uneven tempo becomes the median beat (note times stay exact).
- Game elements (§2.1): select notes and press **2**/**3** (both hands, ×2/×3) or **N** (normal). The editor has no `low` notes **[decision]**: opening a file leaves them out and says how many (the file changes only on save). The **Orchestra** panel sets which side plays and adds long yellow lines (sustain, **H**), long blue lines (contain, **B**), releases, louder/quieter spans and circles (cues, **C**) at the playhead; in the timeline, drag in the Long lines row (Shift = blue) and click in the Circles row, click again to remove. Without a chosen side a line goes beside the notes, as in the game's charts (`src/core/orchestra.ts`), and the checks warn about a line that hides notes, overlapping lines and a circle during a line. Auto-map can add lines and circles by the same rules. The game preview shows lines on their own track and the closing circle; the Maestro checks count accents as 2–3 gestures, refuse a low gesture that shares its beat, and only warn about a lone diagonal or mixed directions (the game's charts never use them).
- Layout **[decision]**: the timeline fills the window, side panels (Preview, Elements, Song, Checks) stand beside it, and the page itself never scrolls (from 1280×720 up). One bar holds playback, the A–B loop and the grid. A strip over the timeline shows the whole song: density, warnings, the loop and the part on screen; dragging it scrolls the view, not the playback. Comparison of the layouts and the test results: [docs/EDITOR_REDESIGN.md](docs/EDITOR_REDESIGN.md).
- One clock: the song position comes from the audio clock only (`src/core/transport.ts`). The timeline, the strip, the preview and the scheduled clicks read the same position in each frame; grid and bar numbers start at the project's offset. The preview stops drawing while it is closed.
- One selection: notes, or one long line, circle or side change, selected on the timeline (Shift+drag, Ctrl+click), in the preview (click) or in the lists. A click in the preview scrolls the timeline to the event and leaves the playback alone; double-click, **J** or "Go to" moves the playback. The bar under the timeline shows what can be changed about the selection. Undo also brings back the selection and its difficulty. A click on a note still removes it and a click on an empty place still adds one; a drag moves any note; **,** and **.** move the selection by a grid step.
- Loop: **[** and **]** set A and B at the playhead, **L** switches the loop, **Shift+L** loops the selection with a beat around it. Markers set the wrong way round change places; a range under 0.2 s is refused. Play with the loop on starts inside the loop. Loops belong to the editor, never to the project **[decision]**.
- Game preview (**P**; **F** for a large one with the timeline as a strip): the stage from the conductor's desk, or the notes in columns. Both show beats and bar numbers, gestures with their number (both hands ×2/×3, diagonal pairs), long lines on their own track beside the gestures with a marked start and end, and closing circles; dense places are drawn smaller instead of on top of each other, and events behind the end of a playing loop are faint. Layers (long lines, circles, beats, performers) and the look-ahead (0.8–4 s) are view settings of the app. The stage view draws the performers at the seats measured from the game's stage setups (`src/core/seating.ts`; the choir's place is an estimate from a recording of the game). It is our own drawing and a simulation of the map: how the game draws, reads hands and scores is only known from the headset.
- Conducting with the keys (**K**) is a switch of the preview: only then the arrow keys are judged instead of adding notes, and only then misses are counted **[decision]**.
- Performers: the player picks who is on the stage per song, in the preview or on the Maestro (VR) tab: symphony orchestra (default), orchestra and choir, choir, small choir, Baroque strings, solo violin, solo piano, jazz band, or an own mix of strings, woodwinds, brass, percussion and three choir groups. The choice is an app setting (`ensembles` by song id), not part of a package, so no format changes **[decision]**. The game has no solo singer, so there is none to pick.
- Note editing: click adds a tap, Alt+click adds a hold one snap long, right-click deletes; undo/redo (Ctrl+Z / Ctrl+Y).
- Metronome and hitsound synthesized in Web Audio, scheduled ahead against `AudioContext.currentTime`; clicks fade in over 2 ms and pass a 400 Hz high-pass (no low thump), and a limiter keeps music plus clicks from clipping.
- Looks: a "Look" picker in the header switches between seven themes matching the Figma design sets (A Studio — default, B Concert Hall, C Daylight, D Neon Stage, E Sheet Music, F Terminal, G Pastel). A theme changes colours, fonts and corner radius of the page and the timeline/preview canvases, is remembered by the app, and never touches projects or packages **[decision]**.
- Unsaved changes: closing the window asks Save / Don't Save / Cancel; every 30 s unsaved work is copied to a recovery project in the app's data folder (never over the user's file), offered for restore after a crash or forced close, and deleted after Save, Don't Save, New or opening another project.
- Sound settings for listening in the editor: music volume, a 3-band equaliser (bass 150 Hz shelf, mid 1 kHz, treble 4 kHz shelf, ±12 dB) and click volume, remembered by the app; bass starts at −6 dB. They never change the exported audio **[decision]**.
- ZIP export with and without audio; export is blocked on any validation error (in particular `E_NOTE_PAST_END`).
- Opening song packages (ZIP or an installed `CustomSongs/<id>/`) as a new, unsaved project; invalid packages are refused **[decision]**.
- Auto-map: notes placed where new sounds start (spectral flux), snapped to the beat grid and thinned to Easy/Normal/Hard density; optional tempo and offset detection (one tempo for the whole song, 70–180 BPM, whole numbers preferred; when no tempo clearly fits best, the message says "about … BPM" and asks to check it with the metronome); one undoable edit; can fill Easy, Normal and Hard at once. A starting point for manual editing, not a finished map **[decision]**.
- Maestro checks while mapping: hold notes and more than three notes at once (which the pak build refuses) are marked on the timeline and listed under Validation; gestures less than 100 ms apart are a warning only. They do not block the ZIP export, which stays game-independent **[decision]**.
- Selection: Shift+drag box, Ctrl+A; move by dragging (snapped, refused past the song), copy/paste at the playhead, delete, mirror lanes (Up↔Down, Left↔Right, DownLeft↔DownRight) — each one undoable edit **[decision]**.
- Tap tempo (button or T): median of the tap intervals; taps while the song plays also set the grid offset **[decision]**.
- Game-style preview: gestures fall towards a hit line and the arrow keys are judged (perfect ±50 ms, good ±120 ms); an approximation for checking playability, not the real Maestro view **[decision]**.
- Cover image (PNG/JPEG) chosen in the editor, packed as `cover.png`/`cover.jpg` (`song.json` `cover`); the `.mcsproj` gains an optional `cover` field — older projects open unchanged **[decision]**.
- Drag and drop: audio, a song ZIP, a `.mcsproj` or a cover dropped on the editor opens it; a ZIP dropped on the Mods tab is installed like "Install from ZIP". The file path is resolved in the preload from the dropped `File` (Electron `webUtils`), so the renderer cannot name arbitrary files **[decision]**.

## 5. Mod manager (Stage 3)

- Index: an `index.json` URL (by default a raw file from a GitHub repository); cached in the app data folder with `ETag`, TTL 1 h; offline mode uses the cache.
- Network limits: every request gives up after 20 s without response headers or new body bytes; bodies are read as streams and cut off at the size the index declares for a package (at most 512 MB) or 8 MB for `index.json`, so a lying or endless server cannot fill the memory. The Mods tab shows download progress with a Cancel button; a cancelled install changes nothing (`E_CANCELLED`).
- The main process checks every IPC argument at run time (song ids, enums, booleans, project shape, index address); the renderer can set only the index address through settings, folders only through their pickers, and Save without a dialog writes only to a project file the user opened or chose.
- Search by title, artist, mapper and tags; case-insensitive and ignoring Polish diacritics.
- Install from the index (download → **package SHA-256 before extraction** → validation → transaction) and from a local ZIP.
- Update: semver comparison with the index and installing the newer version in a transaction.
- Adding audio: for a package without audio the user chooses a file: the exact one (its SHA-256 equals `audio.sha256`) or a different file of the same song (§5.5).
- Removing a song.
- Sharing: an `index.json` generator builds the index from exported ZIPs and the address they will be downloaded from (`https://`, or `http://` for localhost only); every ZIP is validated like an install, both variants of a song must agree on version and audio hash, only the newest version is listed, and skipped files are reported **[decision]**.
- The manager changes only folders it installed itself (§5.3); an update must never leave a song without working audio (§5.4).
- `http://` addresses are allowed only for loopback hosts (test server); otherwise only `https://`.

### 5.1 Path safety

Each ZIP entry is rejected (`E_UNSAFE_PATH`) when it: is an absolute path or contains a drive letter; contains `..`, `/` or `\` (the package is flat); contains `:` or a control character; ends with a dot or a space; has a name reserved on Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`); is a symbolic link; starts with a dot (a hidden file; dot names are reserved for the manager, e.g. `.install.json`); has a disallowed extension; or duplicates another name case-insensitively. Limits: 64 entries, 50 MB per non-audio file, 512 MB in total, compression ratio ≤ 200. The target path after `resolve` must lie inside the staging folder. The song id is checked against a pattern before being used as a folder name.

### 5.2 Transactions and recovery

Layout: `CustomSongs/<id>/`, `CustomSongs/.staging/<tx>/`, `CustomSongs/.backup/<tx>/`, `CustomSongs/.tx/<tx>.json`.

1. `prepared`: extract and validate in `.staging/<tx>`; write the `.install.json` receipt with `txId`.
2. `swapping` (journal written before any rename): `<id>` → `.backup/<tx>`, then `.staging/<tx>` → `<id>`.
3. `committed`: delete `.backup/<tx>` and the journal.

Recovery runs when the manager starts and at the start of every write operation, always under the lock from §5.3 (never while refreshing the list):
- `prepared` → delete staging and the journal;
- `swapping`, when `<id>` exists, is valid and its receipt has this `txId` → commit (delete the backup);
- `swapping` in all other cases → delete the incomplete `<id>` and restore `.backup/<tx>` → `<id>`.

The runtime skips folders whose names start with a dot.

### 5.3 Folder ownership and the lock

A `CustomSongs/<id>/` folder is **managed** by the app only when it contains a valid `.install.json` (all receipt fields), the id in the receipt, the id in `song.json` and the folder name are equal, and the receipt version equals the `song.json` version **[decision: a version changed outside the app also counts as manual tampering]**. All other folders are:

- **manual**: no `.install.json` (a song copied in by the user);
- **uncertain**: the receipt is damaged, incomplete or does not match the manifest or folder; `song.json` is not a JSON object (e.g. `null`); the folder is a link or not a folder. A damaged song never blocks loading the list.

Install from ZIP and from the index, update, adding audio and removal refuse with `E_INSTALL_CONFLICT` for a manual or uncertain folder and change no byte in it. Installing from the index also checks ownership before downloading. The UI shows such a song with the status "Added manually" and no management actions; it is not offered for update.

The ownership check, recovery, staging and commit run under **one lock** on the `CustomSongs` folder: an in-process queue plus the file `CustomSongs/.lock` (`pid`, token, time) across processes. File protocol:

- `.lock` is created atomically with its full content (written to a private temporary file, then hard-linked; `EEXIST` = taken). On file systems without hard links, exclusive file creation is used.
- A lock is stale when its process is dead or it is older than 10 min. An unreadable lock (being created or damaged) is **never** treated as abandoned based on its content, only once the file is older than 10 min.
- Every deletion of `.lock` (taking over a stale lock or releasing our own) happens under a short takeover lock `.lock.takeover`, after re-reading and comparing the token. So two processes cannot both decide the same lock is dead and delete each other's new locks. A takeover lock older than 30 s belongs to a crashed process and is removed.
- After 30 s of waiting the operation ends with `E_LOCKED`. Refreshing the list is read-only: it does not run recovery and writes nothing, so it cannot delete the staging of an install in progress.

### 5.4 Audio on install and update

When the package being installed has no audio:

1. **Fresh install** (no folder): the install goes ahead and the song has the status "Needs audio" with the action "Add Audio".
2. **Replacing a managed folder**: the current audio path is taken from the **previous** `song.json`. If that file's SHA-256 equals the new version's `audio.sha256`, the file is copied into staging under the name from the **new** manifest.
3. If the hashes differ or the file is missing, and the previous version was playable (valid and with audio), the operation ends with `E_AUDIO_REQUIRED` (details: expected SHA-256 and file name) **before** staging is created; the previous version stays unchanged. The UI shows the action "Choose Audio for Update"; the chosen file is checked before the lock by the rules of §5.5, and cancelling the dialog changes nothing.
4. If the previous version had no audio, updating to another version without audio is allowed (nothing playable is lost).

Before committing, the whole staging content is validated with rules S1–S5; if it replaces a playable song, audio is required. A swap is committed only for a complete package.

### 5.5 A different file of the same song

Maps of copyrighted songs are shared without the music, and nobody but the mapper has the exact file, so a different file of the same song may be used (approved 2027-01-02) **[decision, user]**. When the user adds audio ("Add Audio", "Change Audio" or "Choose Audio for Update"):

1. A file whose SHA-256 equals `audio.sha256` is accepted at once; `song.json` stays as shipped.
2. Any other file is decoded and accepted only when all of this holds:
   - its length differs from `audio.durationMs` by at most 2 s (otherwise `E_AUDIO_LENGTH`, with both lengths);
   - the map ends inside the file: rule S3 against the file's real length (otherwise `E_NOTE_PAST_END`);
   - the user confirms in a dialog that shows both lengths (otherwise `E_CANCELLED`). The length cannot prove that it is the same recording or that the music starts at the same moment, and the dialog says so.
3. The file is stored under the package's audio name with its own extension. The **installed** `song.json` gets its name, SHA-256 and real length (`previewStartMs` is dropped when it lies outside the file), so validation, the pak build and the runtime see an ordinary complete song. The receipt keeps the package's `audio` block as `packageAudio`. Package formats do not change.
4. "Change Audio" is offered for such a song. The new file is compared with `packageAudio`, not with the previous file; the exact file restores the shipped `song.json`.
5. Update to a package without audio: when its `audio.sha256` equals `packageAudio.sha256`, the user's file is kept without asking again, provided the new map ends inside it; otherwise `E_AUDIO_REQUIRED` (§5.4). A package with audio replaces the user's file.
6. Measuring and asking happen before the lock (§5.3). If the song changed meanwhile, the answer is dropped (`E_AUDIO_HASH`).

## 6. Unity reference runtime — test environment (Stage 4)

Unity is used to check packages and timing outside the game; it is not Maestro's target environment.

- The `Maestro.CustomSongs` library (C#, netstandard2.1, no external dependencies) is shared by the `dotnet test` tests and the Unity package.
- Scanning `CustomSongs/`: validation with the same rules as TS; invalid songs and songs without audio are reported, not loaded.
- Audio is loaded through `UnityWebRequestMultimedia.GetAudioClip` with a correctly encoded `file://` URI (spaces, Polish characters).
- Playback: `AudioSource.PlayScheduled(dspStart)`; position = `AudioSettings.dspTime - dspStart`; notes are reported by `NoteScheduler` based on that position.

## 7. Game integration (Stage 5) — a separate milestone

Analysis status (details and evidence: `unity-plugin/docs/game-builds.md`): Steam build **27226664** (app 2701700) is **Unreal Engine 4.27**, a monolithic `Maestro-Win64-Shipping.exe`, PCVR through OpenXR/OpenVR. It has no Mono/IL2CPP and no Unity loader, so Harmony has nothing to hook into.

- An `IGameAdapter` interface; the default and only active adapter is `NullGameAdapter`, which modifies nothing in the game.
- The registry of verified builds (`GameBuildRegistry`) is empty; a patch can be active only for an entry with the executable's SHA-256, the engine, a loader with its version and confirmed signatures. For Unreal, `GameAdapterFactory` always returns `NullGameAdapter`.
- **Milestone M-UE: the Unreal adapter** (open; the integration is not verified in game; stages A–C and E implemented on 2026-12-18, stage D, the VR test, pending; see RAPORT.md). Detailed instructions for Claude Code, sources, work order and acceptance criteria: [docs/UNREAL_INTEGRATION.md](docs/UNREAL_INTEGRATION.md) **[decision]**.
  1. start with a read-only analysis of the PAKs and assets of the current build; an earlier community mod reports PAKs with extra songs working, but does not confirm compatibility with 27226664. Prefer a separate local PAK adapter; consider UE4SS for diagnostics or later runtime registration;
  2. establish the game contract (how the game represents a song, a difficulty and notes, i.e. conducting gestures) and confirm the asset structure, or real hook points if needed;
  3. only then define the **mapping** of `lane`/`type`/`durationMs` from `beatmap.json` to game gestures **[decision deferred: without the game contract we do not guess]**; the mapping is an adapter layer and does not change the formats in §2;
  4. acceptance test in a Windows PCVR headset: a synthetic package installed by the manager **appears in the Maestro menu and can be started**. Only this result closes M-UE.
- **Implementation status (2026-12-18):** the `unreal-adapter/` module builds one `MaestroCustomSongs_P.pak` from the installed songs (assets under `/Game/Mods/MaestroCustomSongs/<MCS_id>/` plus an overlay of the base `DA_Tracks` that keeps all original entries), validates it offline and installs it opt-in to `Content/Paks/~mods` (§7.1). Mapping: lane 0=Down, 1=Left, 2=Right, 3=Up to `EScoreToken` (values read from the game's reflection data); `hold` unsupported and reported; a 4-beat count-in; OGG Vorbis audio at 48 kHz stereo with count-in silence. Build 27226664 has the status `COMPATIBLE_STATIC`, not `IN_GAME_VERIFIED`.
- Required for the test: the right game build, Windows PCVR (headset plus SteamVR/OpenXR) and consent to modify the local install. Do not bypass protections. Do not change the §2 formats, the original PAKs/EXE or the Unity reference runtime as part of the adapter. Static verification and PAK generation do not close M-UE.

### 7.1 Installing into the game

- Only the file `~mods/MaestroCustomSongs_P.pak` whose SHA-256 matches the receipt in the app data is written or removed. A foreign file with this name (`FOREIGN`) or one changed outside the app (`MODIFIED`) is never overwritten or removed. `pakchunk*.pak` and other mods are never changed.
- Installing is blocked when the game is running (`E_GAME_RUNNING`), the EXE build has no profile (`E_INCOMPATIBLE_BUILD`), the pak fails validation (`E_PAK_INVALID`), or another mod overrides `DA_Tracks` or uses the mod folder (`E_MOD_CONFLICT`).
- Swap: copy to `~mods/*.mcs-new` → verify SHA-256 → journal → atomic `rename`; recovery on every operation; backups of installed versions (5 by default) for restore and repair; a `SaveGames` backup before the first install.
- EXE changed by a game update: the mod has the state `INSTALLED_STALE`, installing is blocked, removing is always possible.
- The build excludes songs that are invalid, without audio, disabled or unsupported (hold, >3 notes at once) and gives the reason; the rest go into the pak. A song change marks the pak for rebuild; rebuilding can be automatic, installing never is.

## 8. Definition of Done

| # | Criterion | Stage |
|---|---|---|
| D1 | The three JSON schemas exist; the TS and C# validators give the same verdicts on `fixtures/contracts/cases.json` | 1 |
| D2 | The Electron app starts, imports OGG/MP3/WAV and plays through Web Audio | 1 |
| D3 | A saved and reopened project is identical | 2 |
| D4 | Waveform, BPM, offset, snap, note editing, undo, metronome and hitsound work | 2 |
| D5 | Export with and without audio passes validation; a note past the end blocks export | 2 |
| D6 | Search, index cache, install from the index and from ZIP, update, adding audio, removal | 3 |
| D7 | SHA-256 checked before extraction; malicious paths rejected | 3 |
| D8 | An interrupted update lets the working version be recovered | 3 |
| D9 | The runtime reads a ZIP exported by the editor and installed by the manager, including from a path with spaces and Polish characters | 4 |
| D10 | The test scene plays a map against the DSP clock | 4 |
| D11 | `game-builds.md` describes the game build; patches active only for a verified build, otherwise `NullGameAdapter` | 5 |
| D12 | `npm run typecheck`, `npm test`, `npm run build`, `dotnet test` pass locally and in CI | all |
| D13 | Manual folder or one with an uncertain receipt: every write operation returns `E_INSTALL_CONFLICT`, files unchanged; UI "Added manually" | 3 |
| D14 | Updating to a version without audio never leaves a song without playable audio (§5.4), including after cancelling or interruption | 3 |
| D15 | Ownership and commit under a shared lock; refreshing the list only reads | 3 |
| D16 | A custom song appears in the Maestro menu and can be started (Unreal adapter, PCVR test) | M-UE |
| D17 | Pak built and validated offline for build 27226664; install, update, restore, repair and removal are safe (§7.1) | M-UE |
