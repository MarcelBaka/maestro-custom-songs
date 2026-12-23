# Compatibility — Maestro builds, formats, mods

## Game builds

| Steam build | EXE SHA-256 | Engine | Gesture profile | Status |
|---|---|---|---|---|
| 27226664 (EXE 2026-12-02) | `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | UE 4.27 (patch unknown; assets saved unversioned) | `maestro-27226664-v2` (tokens confirmed in game data) | **IN_GAME_PARTIAL** (headset tests 2026-12-20 to 2026-12-23) — the song is listed and plays with its own audio, gestures on time, circles and long lines register, orchestra with choir and small choir on the stage; rollback not checked |
| build from 2026-08-10 (described by ScarVite/Maestro-Mods) | unknown | UE 4.27.2 | — | unsupported: no local measurement |

Any other EXE → `INCOMPATIBLE_BUILD`: the app does not install and only allows removing the mod. After a game update:

1. `npm run unreal:probe -- "<game folder>" --hash-paks`;
2. compare with [unreal-probe-report.md](unreal-probe-report.md) (classes, fields, enums, SoundWave/Texture2D layout);
3. `MAESTRO_INSTALL_DIR=<game folder> npm test` (tests on real assets, including byte-for-byte writing);
4. add a profile in `unreal-adapter/src/game-detector.ts` (`KNOWN_BUILDS`); only then is installing possible.

`IN_GAME_VERIFIED` may only be set after a successful test following [VR_TEST_GUIDE.md](VR_TEST_GUIDE.md).

## Project formats (unchanged)

`song.json`, `*.beatmap.json`, `index.json` (`formatVersion: 1`) and `.mcsproj` keep version 1; since 2026-12-20 the beatmap has optional game-element fields (SPEC §2.1), and files without them are unchanged. The adapter only reads them; the same ZIP works in the editor, the manager, the Unity runtime and the Unreal adapter.

| Beatmap element | In the game | Notes |
|---|---|---|
| `timing.bpm` | `Beats` grid + count-in (`NumInitialBeatsToSkip` = 4) | one BPM per song |
| `timing.offsetMs` | shifts the grid | note times are already relative to the audio; the offset is not added a second time |
| `notes[].t` | `ScoreBeat.BeatIndex` (exact time: count-in + t/1000) | zero quantization error |
| `lane` 0/1/2/3 | `EScoreToken` Down(1)/Left(2)/Right(3)/Up(0) | confirmed in VR 2026-12-20 (gestures on time and in order) |
| `lane` 4/5 | `EScoreToken` DownLeft(4)/DownRight(5) | the game uses them only in accents |
| `type: tap`, one gesture on the beat | `TokenType` Normal(0) | |
| `accent: 2/3` | `TokenType` Accent(2), token repeated | several notes at once are also an Accent beat |
| `low: true` | `TokenType` Low(1) | alone on its beat |
| `sides[]` | `ScoreInstruments` `Score_400_<side>` / `Score_Flat_<75,105,135>` | flat-screen pairing from the game's VR/flat chart pairs |
| `dynamics[]` | `ScoreDynamics` (Sustain, Cut, Contain, Crescendo, Decrescendo), no musician list | long lines; the game puts them beside the notes |
| `cues[]` | `ScoreCues` (beat, instrument name), VR and flat screen | 19 instruments: those the game cues in the template's orchestra; confirmed in a headset on 2026-12-22 (player's report) |
| performers (app setting, not in the beatmap) | `OrchestraConfigAsset` and `OrchestraScore` of a base-game song (O Fortuna, Winter or Caravan): referenced whole, or our copy with the other seats emptied and only the picked musicians listed | the choir is shown by the groups listed in `OrchestraScore`; circles on absent musicians move to someone who is there; orchestra and choir **seen in a headset on 2026-12-23** (recorded: whole song played, choir on the stage, circles hit), the small choir the same day (player's report); the other choices only checked offline, **not yet seen in a headset** |
| `type: hold` | **not supported** | the game has no "hold" gesture; holding is section dynamics — use `dynamics` (sustain) instead |
| up to 3 gestures at once (accents count 2–3) | 1 `ScoreBeat` with 1–3 tokens | more → error |
| difficulties (`difficulties`) | `TrackAsset.Easy/Medium/Hard/Expert` | sorted by `level`; missing slots share the map of the neighbouring difficulty |
| OGG/MP3/WAV audio | SoundWave OGG 48 kHz stereo (inline) | ffmpeg conversion; ffmpeg must be on PATH |
| `cover` PNG/JPG | Texture2D BGRA 512×512 | without a cover, a generated image is used |

## Other mods

- The pak overrides one official asset: the catalog `/Game/LEVEL/Teatro/DA_Tracks` (all original entries kept, ours appended). Everything else lives under `/Game/Mods/MaestroCustomSongs/`.
- Another mod that overrides `DA_Tracks` (e.g. community paks that add songs the same way) is detected as a conflict and the install is blocked, because the engine uses only one catalog.
- Other mods' files are not read beyond their index and are never changed or removed.

## Environment

| Component | Requirement |
|---|---|
| OS | Windows 10/11 x64 (Steam, PCVR); building paks also works without a headset |
| ffmpeg | on PATH (tested with 9.1) |
| Node | 22.12+ (CI: 22; locally 26) |
| .NET | 8 SDK for the C# core tests |
| Unity | 6000.3.29f1, only as the runtime test environment |
