# Maestro Custom Songs

A beatmap editor, mod manager and reference runtime for custom songs in Maestro. Specification: [SPEC.md](SPEC.md).

![Correcting a phrase: a click on a gesture in the preview selects it on the timeline, it is moved, and the phrase plays in a loop](docs/media/editor.gif)

| Game preview | Mod Manager | Light theme |
|---|---|---|
| ![Game preview](docs/media/game-preview.gif) | ![Mod Manager](docs/media/mod-manager.png) | ![Editor in the Pastel theme](docs/media/editor-light-theme.png) |

**How a custom song is made** (5 minutes, from the music file to the game):

[![Video: making Cornfield Chase in the editor, from importing the music to the finished map](https://i.ytimg.com/vi/D1XNE5KHP8k/maxresdefault.jpg)](https://www.youtube.com/watch?v=D1XNE5KHP8k)

**A custom song in the game** (recorded in a headset, 2026-12-23):

[![Video: Soviet Connection, a custom song played in Maestro with orchestra and choir](https://i.ytimg.com/vi/VBl7PBF7yIk/maxresdefault.jpg)](https://www.youtube.com/watch?v=VBl7PBF7yIk)

The songs themselves are not included in this project. Choosing the performers, such as the choir in the video, needs version 0.4.0 or newer.

Download the Windows installer from [Releases](https://github.com/MarcelBaka/maestro-custom-songs/releases/latest).

## Game integration status

The Maestro build we examined (Steam app 2701700, build **27226664**) runs on **Unreal Engine 4.27** (PCVR). Details are in [docs/unreal-probe-report.md](docs/unreal-probe-report.md) and [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

- **Done, partly verified in VR (2026-12-20):** the app builds a `MaestroCustomSongs_P.pak` from the installed songs (our own UE 4.27 assets: SoundWave, SoundCue, ScoreAsset, MaestroMapAsset, TrackAsset, a cover and an overlay of the `DA_Tracks` catalog). It validates the pak offline and installs it to the game's `Content/Paks/~mods`, with backups, recovery and a lock while the game is running. The original game files are never modified.
- **Headset test, 2026-12-20:** the game mounts the pak, lists "Custom Song Test" next to the original songs, plays it at every step from the menu to the applause and back, and the gestures come on time and in order (criteria 1–5 and 7–11 PASS). That pak was silent (criterion 6 FAIL). **Recorded headset run, 2026-12-21:** with the cause fixed our own audio plays, in sync for the whole song. **Headset run, 2026-12-22** (the user's report, no recording): circles (cues) and long lines beside the notes register. **Headset runs, 2026-12-23:** the orchestra with the choir (recorded) and the small choir (the user's report) appear on the stage. Not checked in a headset yet: the rollback (criterion 12). So the integration stays experimental (`IN_GAME_PARTIAL`, not `IN_GAME_VERIFIED`). Results: [docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md#results).
- Lane mapping: lane 0=Down, 1=Left, 2=Right, 3=Up (token values read from the game). Hold notes are not supported because the game has no hold gesture; the build reports them instead of dropping them.
- **Unity is a test environment** for the runtime, not part of the game. The C# `NullGameAdapter` is unchanged.
- The `song.json`, `*.beatmap.json` and `index.json` formats and `.mcsproj` projects are unchanged.

Progress and test results: [RAPORT.md](RAPORT.md). Problems: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Learning from the game's own charts

With the game detected, **Maestro songs…** in the editor opens any of the game's songs (all difficulties, sides, holds and music) as a study copy, to see how the original charts use both-hands notes, low gestures, diagonals and holds. Study copies cannot be exported or shared. Note types in the game: [docs/GAME_NOTE_TYPES.md](docs/GAME_NOTE_TYPES.md).

## Maestro (VR) quick start

1. **Mod Manager:** install songs (from the index or a ZIP). ffmpeg must be on PATH.
2. **Performers:** in the editor's Game preview, or per song on the **Maestro (VR)** tab, pick who plays: the orchestra, a choir, a soloist, a jazz band or your own mix (orchestra, orchestra and choir, and the small choir were seen in a headset, the other choices not yet).
3. **Maestro (VR):** **Detect Game** → **Rebuild Custom Songs** → **Install to Maestro** (with the game closed) → **Launch Maestro**.
4. To roll back: **Remove Custom Songs Mod**. For problems: **Repair Installation**, **View Logs**, **Collect Diagnostics**.

## Manager rules

- It changes only songs it installed itself (a valid `.install.json` that matches `song.json` and the folder name). Manually added songs show as "Added manually" and cannot be overwritten, updated or removed from the app (`E_INSTALL_CONFLICT`).
- Updating to a release without audio carries over the existing file if its SHA-256 matches. Otherwise it asks for "Choose Audio for Update" and leaves the installed version alone.
- A song shared without its music takes your own file of it (**Add Audio**): the mapper's exact file at once, another file when its length is within 2 s, the map ends inside it and you confirm. Such a song shows "ready · your audio", can be changed with **Change Audio**, and keeps your file when an update goes with the same recording.
- Writes to `CustomSongs/` happen under a shared lock (`CustomSongs/.lock`); refreshing the list only reads.

| Folder | Contents |
|---|---|
| `schemas/` | 3 JSON schemas (song, beatmap, index), the source of truth |
| `fixtures/contracts/` | shared validation cases for TS and C# (`cases.json`) |
| `fixtures/audio/` | synthetic OGG/MP3/WAV samples (`npm run fixtures:audio`, needs ffmpeg) |
| `src/core/` | validator, ZIP (safe paths), export, transactional mod manager |
| `src/main`, `src/preload`, `src/renderer` | Electron app (editor and manager) |
| `unity-plugin/package/` | the `Maestro.CustomSongs` C# library as a Unity package (no dependencies) |
| `unity-plugin/dotnet/` | .NET project for that library and xUnit tests |
| `unity-plugin/unity/` | Unity project, the test environment: reference scene and PlayMode tests |
| `unity-plugin/docs/game-builds.md` | game build analysis (Stage 5) |
| `unreal-adapter/` | Unreal adapter: UE 4.27 PAK and package reader/writer, beatmap and audio conversion, asset generator, validator, game installer, Steam detection |
| `docs/` | M-UE plan, probe report, VR test guide, compatibility, troubleshooting |

## Running

Requires Node.js 22.12 or newer (`engines` in package.json). Electron downloads its runtime on first use (`npm start`, `npm run smoke`, `npm run package`), not during `npm install`.

```powershell
npm install
npm start                 # Electron app
npm run typecheck
npm test                  # vitest: contracts, ZIP, export, manager, editing
npm run test:dotnet       # xUnit: C# validator, library, DSP scheduler, integration
npm run smoke             # Electron: OGG/MP3/WAV decoding and playback, waveform, metronome, undo
npm run pipeline          # export → install from a local index → dotnet → Unity PlayMode
npm run unreal:probe -- "D:\Steam\steamapps\common\Maestro"            # game build analysis (read-only)
npm run unreal:test-song                                                 # synthetic song mcs_test_001
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip   # PAK to out/unreal-build
```

### Installer and updates (Windows)

```powershell
npm run dist:win
```

Builds `release\installer\Maestro-Custom-Songs-Setup-<version>.exe` (electron-builder, NSIS, per-user install, Start menu and desktop shortcuts, the app icon from `build/icon.svg` — re-render it with `npm run icon`). The installed app checks the project's GitHub releases a few seconds after it starts and shows the result in the top bar; it downloads and installs a new version only after you click **Download update** and **Restart and install**. Publishing a version: bump `version` in `package.json`, run `npm run dist:win`, and attach the installer, its `.blockmap` and `latest.yml` to a GitHub release tagged `v<version>`. Update checks only work while the releases are publicly readable; settings and data stay in `%APPDATA%\maestro-custom-songs` across updates. The installer is not code-signed, so Windows SmartScreen asks once before running it.

### Portable folder (Windows)

```powershell
npm run package
```

This builds a standalone app in `release\Maestro Custom Songs\` (on a fresh clone it first fetches the Electron runtime with Electron's own installer); start it with `Maestro Custom Songs.exe` (Node and npm are not needed to run it). The folder can be copied anywhere as a whole. It is assembled from the Electron runtime already in `node_modules` (Electron's manual distribution layout), so packaging downloads nothing; the exe keeps Electron's default icon. Settings, receipts and backups stay in `%APPDATA%\maestro-custom-songs`, the same as with `npm start`. ffmpeg on PATH is still required for building paks.

Adapter tests on real game assets: set `MAESTRO_INSTALL_DIR` before `npm test`. Without it those tests are skipped, which is how CI runs.

CI (GitHub Actions, `.github/workflows/ci.yml`) runs typecheck, tests, the desktop build, `npm run package` and the Electron smoke test (screenshots are uploaded when it fails), plus the C# core tests on Windows.

`npm run pipeline -- --skip-unity` skips Unity. The Unity editor is looked up in `C:\Program Files\Unity\Hub\Editor\<version from ProjectVersion.txt>` or in `UNITY_EXE`. The pipeline copies the Unity project to `%TEMP%\mcs-unity` because deep paths exceed MAX_PATH.

Test against a real game install: set `MAESTRO_INSTALL_DIR` and run `npm run test:dotnet`.

## GitHub index

The manager reads `index.json` (schema `schemas/index.schema.json`) from the address set on the "Mod Manager" tab or in `MCS_INDEX_URL`. Packages are release assets (`<id>-<version>.zip` and `-noaudio.zip`) with their SHA-256 and size in the index. To share your own songs, export them as ZIPs, upload them to one place (for example the assets of a GitHub release) and use **Share your songs** on the Mod Manager tab: it validates the ZIPs and writes an `index.json` with their URLs, SHA-256 and sizes, which you publish next to them. Uploading itself is not part of the app.

## License

[MIT](LICENSE). Maestro and its songs, charts, music and other assets belong to their makers. They are not part of this project and are not covered by this license: the app reads them only from your own installed game and never packages or shares them.
