# REPORT — custom song integration for Maestro (M-UE)

**Last updated:** 2026-12-18 · branch `feature/unreal-integration`

## Status at a glance

| Stage | Status |
|---|---|
| A — analysis of build 27226664 | ✅ static (without running the game) |
| B — beatmap and gesture adapter | ✅ |
| C — asset and PAK generator, offline validation | ✅ `mcs_test_001` pak built and validated |
| D — VR headset test | ⏳ **prepared, waiting for the session** ([docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md)) |
| E — app integration | ✅ Maestro (VR) tab, transactional installer; test pak installed into the real game on 2026-12-18 |

The integration is **not marked as working**: build 27226664 has the status `IN_GAME_PARTIAL`, not `IN_GAME_VERIFIED`. Headset test 2026-12-20 (by the user): the song appears and plays with gestures on time (criteria 1–5, 7–11 PASS), but that pak was silent (criterion 6 FAIL). Recorded headset run 2026-12-21: own audio plays in sync (criterion 6 PASS); Headset run 2026-12-22 (the user's report, no recording): circles (cues) and long lines beside the notes register. Headset runs 2026-12-23: orchestra with choir (recorded) and small choir (the user's report) on the stage. Rollback (12) not checked yet.

## Work done

1. **Game analysis (A):** PAK v11, no encryption/`.sig`/IoStore, Zlib, tagged properties. Our own reader and writer are verified byte for byte on the game's assets (ScoreAsset 364/364, MaestroMapAsset 186/186, SoundCue 51/51, SoundWave 157/157, OrchestraScoreAsset 48/48, TrackListAsset, ContentPackage, LoudnessNRT, OrchestraConfigAsset). Gesture enums read from the EXE's reflection data. The catalog chain `ContentPackage → UnlockableList → DA_Tracks → TrackAsset → MaestroMapAsset → ScoreAsset → SoundCue → SoundWave` is confirmed. AssetRegistry, OrchestraScore, textures, count-in and audio are described in [docs/unreal-probe-report.md](docs/unreal-probe-report.md), with a comparison to an older build (ScarVite/Maestro-Mods).
2. **Adapter (B):** beatmap conversion to an IR (exact beat indices, offset applied once, 4-beat count-in, ending and applause), gesture profile `maestro-27226664-v2` (lane 0=Down, 1=Left, 2=Right, 3=Up), explicit rejection of hold notes and more than 3 notes at once.
3. **Generator (C):** SoundWave (OGG 48 kHz stereo from OGG/MP3/WAV through ffmpeg), SoundCue, VR and flat ScoreAsset, MaestroMapAsset (empty leaderboard/achievement tags), TrackAsset, Texture2D cover (from the package or generated), OrchestraScoreAsset (reference/copy/idle modes), `DA_Tracks` overlay, PAK v11, and a validator for references, paths, charts, audio and textures.
4. **Installer and app (E):** Steam detection, compatibility status, install to `~mods` (only our own file, atomic, journaled, with backups, repair, restore and a save backup), detection of conflicts with other mods and of game updates, the buttons Detect Game / Install to Maestro / Rebuild Custom Songs / Launch Maestro / Repair Installation / Remove Custom Songs Mod / View Logs, enabling/disabling songs, automatic rebuild (never installs), progress, logs and a diagnostics bundle.
5. **Tests, docs, CI:** new unit, integration and regression tests (below); the docs README, SPEC, UNREAL_INTEGRATION, unreal-probe-report, VR_TEST_GUIDE, TROUBLESHOOTING, COMPATIBILITY; CI (GitHub Actions) picks up the new tests automatically (tests that need the game are skipped in CI).

## Test results (run on 2026-12-18)

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm test` (CI mode, no game) | **194 PASS**, 7 skipped (need `MAESTRO_INSTALL_DIR`), 11 files |
| `MAESTRO_INSTALL_DIR=D:\Steam\steamapps\common\Maestro npm test` | **201/201 PASS** |
| `npm run build` | OK |
| `npm run test:dotnet` | 93 PASS, 2 skipped (environment variables, unchanged) |
| `npm run smoke` (Electron, isolated data folder) | OK: editor + Maestro (VR) tab + a real pak build from the app (state "built") |
| `npm run unreal:build` (mcs_test_001) | `BUILT — NOT_TESTED_IN_GAME`, 0 validation errors |
| VR test | **NOT_RUN** |
| `npm run pipeline` (Unity PlayMode) | not rerun; the Unity runtime is unchanged |

Coverage of the new tests: Steam and build detection, beatmap conversion, gesture mapping, synchronization (time = count-in + t), OGG/MP3/WAV audio, asset and cover generation, PAK, reference validation (including a broken catalog and a file outside the mod), multiple songs, update/restore/removal, missing audio, damaged packages, id conflicts and conflicts with foreign mods, interrupted transactions (every step), repair, a game update through Steam, paths with spaces and Polish characters.

## Test pak

| | |
|---|---|
| ZIP | `out/mcs_test_001-1.0.0.zip` — SHA-256 `76e3026d618f10e504767ac8280bb7f66bf2c828425a8354ef326c5e9e3c2ea5` |
| PAK | `out/unreal-build/MaestroCustomSongs_P.pak` — SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B |
| Installed | `D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods\` on 2026-12-18 by the app's installer (SHA-256 checked after copying; `pakchunk*.pak` unchanged; save backup taken) |

## Confirmed facts about the game (local, static)

Steam 2701700 / build 27226664, EXE `da03c161…9d816839`, UE 4.27; PAK v11 Zlib without encryption or signatures; catalog through the Asset Manager (`ContentPackage`); `TrackAsset` with hard references to 4 difficulties; `EScoreToken` Up=0…DownRight=5, `EScoreTokenType` Normal/Low/Accent; `NumInitialBeatsToSkip` 4 or 8; SoundWave with inline OGG at 48 kHz stereo; no game logs in `%LOCALAPPDATA%\Maestro\Saved\Logs`.

## Still to verify (needs the game/headset)

1. Whether the game mounts `~mods/*_P.pak` in this build.
2. Whether the menu reads the `DA_Tracks` overlay and shows the song.
3. Whether the game accepts our own `HashSignature` (the field's meaning is unknown).
4. Gesture presentation (directions, timing of appearance) and synchronization with the audio.
5. Whether scores of custom songs stay out of leaderboards (tags are empty; Steam offline mode recommended).
6. Behaviour of the orchestra animation (borrowed from another song).

## Problems found and decisions

- Repak/FModel/UModel/UE4SS were not needed: our own tools read and write the game's format; nothing was downloaded from the internet.
- Our own `ContentPackage` would not be discovered (no AssetRegistry entry) → overlay of the base `DA_Tracks` (original entries kept, DLC and unlocks untouched).
- We do not generate musician animation (curve semantics unknown); `reference` mode is the default.
- A conflict with another mod that overrides `DA_Tracks` blocks the install (the engine uses only one catalog).
- Long (hold) notes are unsupported until the mechanic is confirmed; the build lists the affected notes.

## Changed files (branch compared with `main`)

- `unreal-adapter/src/` — `pak/` (reader, uasset, properties, package, hashes, writer), `game-detector`, `catalog-probe`, `game-assets`, `gesture-mapper`, `chart-converter`, `audio-converter`, `package-reader`, `asset-generator`, `texture-generator`, `catalog-builder`, `validator`, `pak-builder`, `song-builder`, `song-states`, `game-installer`, `steam`, `diagnostics`, `event-log`
- `unreal-adapter/tests/` — `stage-b`, `stage-c`, `stage-e`, `pak-writer`, `assets-audio`
- `src/main/game-integration.ts`, `src/main/unreal-worker.ts`, `src/main/main.ts`, `src/preload/preload.ts`, `src/shared/api.ts`, `src/renderer/{game.ts,index.ts,index.html,styles.css,mods.ts,smoke.ts}`
- `scripts/{unreal-probe,unreal-build,make-test-song}.ts`, `scripts/build.mjs`, `package.json`, `tsconfig.json`, `vitest.config.mts`
- `README.md`, `SPEC.md`, `RAPORT.md`, `docs/{UNREAL_INTEGRATION,unreal-probe-report,VR_TEST_GUIDE,TROUBLESHOOTING,COMPATIBILITY}.md`, `unity-plugin/docs/game-builds.md`

Unchanged: data formats, editor, mod manager, Unity runtime and `NullGameAdapter`. No game assets were committed to the repository (paks and reports live in the ignored `out/`).

## User instructions

1. `npm install` (if not done yet), `npm start`.
2. Mod Manager → install `out/mcs_test_001-1.0.0.zip` (or run `npm run unreal:test-song` to generate it).
3. Maestro (VR) → **Detect Game** → **Rebuild Custom Songs** → **Install to Maestro** (game closed; you confirm in a dialog) → **Collect Diagnostics**.
4. **Launch Maestro**, go through the checklist in [docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md), collect diagnostics again.
5. To roll back: **Remove Custom Songs Mod**.

## Next steps

1. VR session following the guide (user) → results for the 12 criteria + diagnostics.
2. On PASS: status `IN_GAME_VERIFIED` for 27226664, gesture profile `verified-in-game`, D16 closed.
3. On FAIL: narrow down the cause (orchestra modes, `HashSignature`), possibly a UE4SS diagnostic session, only with separate consent.
4. Later: long-note mechanic, our own orchestra animation, a short song preview instead of the whole file.
