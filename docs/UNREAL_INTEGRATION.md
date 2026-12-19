# M-UE — custom song integration for Maestro (instructions for Claude Code)

Date: 2026-12-17. Status: **OPEN — the PAK route is documented for an earlier build; the current build is not verified in VR**.

> **Progress (2026-12-18):** stages A, B, C and E are implemented and tested offline; stage D (the VR test) is prepared and waiting for a headset session — [VR_TEST_GUIDE.md](VR_TEST_GUIDE.md). The test pak was installed into the game's `~mods` on 2026-12-18 with the user's consent. Findings: [unreal-probe-report.md](unreal-probe-report.md); progress: [../RAPORT.md](../RAPORT.md). Departures from the proposed module structure: `pak-builder.ts` writes the PAK itself (our own v11 writer instead of repak), plus `asset-generator.ts`, `texture-generator.ts`, `game-installer.ts`, `steam.ts`, `song-builder.ts`, `song-states.ts`. The tools repak/FModel/UModel/UE4SS were not needed and were not downloaded.

## 0. Task for Claude Code

Continue the existing project; do not start it over. First read [SPEC.md](../SPEC.md), [README.md](../README.md), [game-builds.md](../unity-plugin/docs/game-builds.md), the schemas in `schemas/` and the current manager code. Check the current state of the branch, the existing tests and any changes by the user. Do not reset or overwrite their work.

The goal of M-UE is a custom song installed by our manager, visible in the original **Maestro (Steam, PCVR)** menu, that can start a concert, play its own audio, run gestures synchronized with the music and return to the menu. A working ZIP, a generated PAK, a Unity scene or the title appearing are not, on their own, proof that the whole integration is done.

**Priority: offline PAK first, then possibly PAK + UE4SS.** Do not implement unconfirmed hooks, loaders or Unity support in the game. Do stage A first. If there is no access to the install, do only the game-independent tasks, prepare a diagnostic script and list the commands for the user. Report blockers; do not pretend tests were run. Installing modding tools, publishing a PAK to the real game folder and the VR test require agreement with the user. Do not bypass protections, licences, DRM, signatures, DLC entitlements or online systems. If an unsupported workaround is needed, stop the integration and ask about an official route.

### Fixed contracts and requirements

- Steam app id: `2701700`; analysed build: `27226664`.
- Unreal Engine 4.27; a monolithic Windows x64 EXE, OpenXR/OpenVR. The exact engine patch version of the current build needs confirmation.
- The existing version-1 formats stay unchanged: `song.json`, `<difficulty>.beatmap.json`, `index.json`, `.mcsproj`. The schemas and rules S1–S5 from SPEC are the source of truth.
- Beatmap: `timing { bpm, offsetMs, snap }`, `notes: [{ t, lane, type, durationMs? }]`; `t` in ms relative to the audio file, lane 0–3, tap/hold. Check the offset semantics in the current editor code; do not add it twice.
- The manager writes `CustomSongs/<id>/` and respects ownership, audio handling, SHA-256 checks, recovery and the lock. The adapter does not bypass these protections and does not change manually added folders.
- C# and Unity remain an independent test environment; they are not Maestro's runtime. Keep `NullGameAdapter` in the existing reference code. Do not mark the build as verified before an in-game test.
- Do not distribute game assets, extracted code or other people's music. Work with new, original data and authorized local references. Do not copy code from the reference project until its licence or the author's consent is verified.
- Do not change the game's original `pakchunk*.pak`, EXE, DLLs, saves or DLC data. Limit the results of the local analysis to metadata and reports, without committing game data.

## 1. Community finding — the main technical route

The public repository [ScarVite/Maestro-Mods](https://github.com/ScarVite/Maestro-Mods), commit `f629676bd579450bc9cdaf6eea262b7cadedda27`, was analysed.

According to the author's documentation, an earlier Steam build (EXE from 2026-08-10, UE 4.27.2) accepted a PAK v11 in `Content/Paks/~mods/MaestroCustomSongs_P.pak` without UE4SS. The archives were then unencrypted, with no .sig files and no IoStore. The author reports new songs being visible with their metadata, audio playback and gameplay tests. They also point out unresolved issues with synchronization, animation and the behaviour of score tags. This is **evidence reported by the author for a different build**, not our own test, a guarantee for 27226664 or permission to modify the game.

Sources to read:
- [TECHNICAL.md — asset structure](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md)
- [Section 8 — the author's tests](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md#8-tests-performed)
- [UE4.27 documentation — patch paks](https://dev.epicgames.com/documentation/unreal-engine/how-to-create-a-patch-platform-agnostic?application_version=4.27)
- [repak](https://github.com/trumank/repak) — index reading and PAK generation; supports V11
- [FModel](https://github.com/4sval/FModel) — asset inspection
- [UModel](https://www.gildor.org/en/projects/umodel) — optional media inspection
- [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS), [dumpers](https://docs.ue4ss.com/feature-overview/dumpers.html), [RegisterHook](https://docs.ue4ss.com/lua-api/global-functions/registerhook.html)
- [FFmpeg](https://ffmpeg.org/)

### Comparison of methods

| Method | Assessment | Condition |
|---|---|---|
| PAK with new assets + a local aggregate catalog | First choice for the MVP, no DLL loader | The current build accepts extra PAKs; the asset format is confirmed |
| PAK with new assets + UE4SS/Lua for registration | Potentially the long-term route, without a catalog overlay | UE4SS compatibility, property reflection, a confirmed menu refresh mechanism |
| UE4SS/C++ with runtime audio | Optional R&D, higher ABI and dependency risk | An authorized loader and confirmed access to the right APIs |
| Our own DLL loader / Unity/Harmony | Out of scope for the MVP | Not justified given the working PAK hypothesis |
| Official SDK | Preferred if available | Contact Double Jack if the unofficial route is not allowed |

## 2. Game contract to verify

The names and properties below come from the analysis of the earlier build, not from a dump of the current game. Check them on the local install.

```mermaid
flowchart TD
    A["ContentPackage / DA_Content_Maestro_Vanilla"]
    B["UnlockableList / DA_Unlockables"]
    C["TrackListAsset / DA_Tracks"]
    D["TrackAsset / DA_Track_Song"]
    E["MaestroMapAsset"]
    F["ScoreAsset"]
    G["SoundCue / SoundWave"]
    H["OrchestraScoreAsset"]
    A --> B --> C --> D --> E
    E --> F --> G
    E --> H
```

| Path / class | Properties / role |
|---|---|
| `/Game/GameLogic/DA_Content_Maestro_Vanilla` | `ContentPackage`, links to the base catalog |
| `/Game/GameLogic/Settings/DA_Unlockables` | `UnlockableList`, catalog links; analysis only, no entitlement changes |
| `/Game/LEVEL/Teatro/DA_Tracks` | `TrackListAsset.TrackAssets[]`, soft paths to songs |
| `DA_Track_<Song>` | `TrackAsset`: Name, Composer, Easy/Medium/Hard/Expert, OrchestraConfigAsset, TrackPreview, ScoreImage, CardImage, LoudnessNRT |
| `Map_<Song>_<Diff>` | `MaestroMapAsset`: Score, FlatScreenScore, OrchestraScore, Key, ScoringKey |
| `Score_<Song>_<Diff>` | `ScoreAsset`, the actual chart (below) |
| `ScoreSoundAsset/...` | SoundWave, SoundCue, LoudnessNRT; music, playback graph and loudness analysis |
| `OrchestraScoreAsset` | References to musician animation and curves over time |

Example game class namespaces: `/Script/MaestroMeta`, `/Script/MaestroGameplay`, `/Script/MaestroMusicians`. Do not guess exact membership, signatures or required fields.

The earlier project appends references to `DA_Tracks.TrackAssets` through a PAK overlay. The original PAK file on disk stays untouched. New assets have separate paths under `/Game/Mods/<id>/...`. Do not assume that any new ContentPackage will be discovered automatically by the static AssetRegistry. Verify the soft-reference mechanism and the mount point.

### ScoreAsset (older build)

| Field | Meaning |
|---|---|
| Sound | soft reference to a SoundCue |
| Beats | an increasing array of times in seconds, shared by events |
| NumInitialBeatsToSkip | count-in length; previously 8 steps |
| ApplauseTime | the moment the concert ends |
| ScoreBeats | gestures: BeatIndex, Tokens, TokenType |
| ScoreDynamics | dynamics: BeatIndexBegin/End, DynamicsType, instrument/anchor |
| ScoreInstruments | positions of the active instrument/section |
| ScoreCues | cues: BeatIndex, Instrument |
| HashSignature | meaning unconfirmed; do not copy someone else's signature or bypass a check |

Previously observed EScoreToken: Up=0, Down=1, Left=2, Right=3, DownLeft=4, DownRight=5. EScoreTokenType: Normal=0, Low=1, Accent=2. Verify the enum on the current build; do not equate the values with lanes.

A map is the whole valid asset graph, not just ScoreBeats and the sound. Check whether a preview, a flat-screen variant, fail mode, loudness and animation are required. Generate your own data yourself; use only allowed references to assets the user has. Do not replace an official song and do not manipulate unlock state or leaderboards. Use unique keys for custom songs and confirm that their scores stay local; empty tags alone are not proof.

## 3. Stage A — analysis of the local build (no headset)

1. Read the Steam appmanifest and the existing `GameBuildProbe`. Take a configurable path; do not hard-code user paths. Record the Steam build ID, the EXE SHA-256, the engine version, PAK names/sizes/hashes and a fingerprint of the relevant catalog assets. See the known fingerprint in game-builds.md.
2. Determine whether there are .pak, .sig, .utoc and .ucas files and whether the index is readable. Do not delete any files. Do not look for encryption keys or bypass signatures.
3. Using repak and FModel, determine the PAK version/parameters (mount point), all needed asset locations, classes, field types, imports, references, the .uasset/.uexp/.ubulk split, and tagged/unversioned properties. If a mapping needed for correct reading is missing, mark a blocker. Do not guess the binary structure.
4. Compare with section 2 and determine: how the catalog references songs, which fields are required, how the timeline works, how audio is stored and what the map's dependencies are.
5. Record the facts in `unity-plugin/docs/game-builds.md` and the report `docs/unreal-probe-report.md`: confirmed-static, observed-runtime, hypothesis, blocker. Include tool versions and repeatable commands in the report. Do not publish game files.
6. If signatures or the game's terms block mods, end the stage with a blocked result and point out the need to contact the developers. The absence of .sig files or a successful `repak list` does not prove that an arbitrary unsigned PAK will be mounted; definitive verification needs an authorized in-game test.

Example read-only PowerShell (adjust the root):

```powershell
$root = "D:\Steam\steamapps\common\Maestro\WindowsNoEditor"
$pakDir = Join-Path $root "Maestro\Content\Paks"
$exe = Join-Path $root "Maestro\Binaries\Win64\Maestro-Win64-Shipping.exe"
Get-FileHash -Algorithm SHA256 -LiteralPath $exe
Get-ChildItem -LiteralPath $pakDir -Recurse -File |
    Where-Object { $_.Extension -in @(".pak", ".sig", ".utoc", ".ucas") } |
    Select-Object Name, Length, FullName

Get-ChildItem -LiteralPath $pakDir -Filter "pakchunk*.pak" -File |
    ForEach-Object {
        repak info $_.FullName
        repak list $_.FullName |
            Select-String "DA_Tracks|DA_Track_|/Map_|/Score_|ScoreSoundAsset|AssetRegistry"
    }
```

**DoD A:** a repeatable report of the current build, a confirmed or explicitly unconfirmed catalog structure, a dependency list, no changes to the install. The headset test is not a condition for finishing the static part. Do not confuse a readable PAK with confirmed mounting.

## 4. Stage B — an independent contract adapter

Proposed organization (fit it to the existing code instead of duplicating the core):

| Module | Task |
|---|---|
| `unreal-adapter/src/package-reader.ts` | shared song/beatmap/audio validation |
| `unreal-adapter/src/game-detector.ts` | build fingerprint and profile |
| `unreal-adapter/src/chart-converter.ts` | conversion to a neutral IR and ScoreAsset data |
| `unreal-adapter/src/gesture-mapper.ts` | an explicit, versioned lane → gesture profile |
| `unreal-adapter/src/audio-converter.ts` | audio conversion and metadata |
| `unreal-adapter/src/catalog-builder.ts` | aggregation of song references |
| `unreal-adapter/src/pak-builder.ts` | calls a proven serialization/PAK backend |
| `unreal-adapter/src/validator.ts` | semantics, reference graph and publishing conditions |
| `unreal-adapter/tests/` | unit and integration tests |

TypeScript for coordination and validation. If a binary backend in Python/Rust/C# is needed, justify the choice, record versions and licence, and do not duplicate the whole app. The proposed file and command names are design decisions, not existing APIs.

The test mapping only after the enum is verified: lane 0=Down, 1=Left, 2=Right, 3=Up. Start with tap and the mandatory start/end events. Mark `hold` as unsupported by the current profile; do not convert it to Sustain automatically and do not silently drop notes.

Time: the target gesture time in seconds = the real lead-in in seconds + `t / 1000`, provided the manifest gives t relative to the original audio. At 120 BPM an example count-in of 8 quarter notes is 4 s; t=500 ms gives 4.5 s. This is an illustration; confirm the count-in tempo and grid in A. Map to BeatIndex by its actual time value, detect mismatches, and do not assume a constant density of Beats for all sections. Establish and test the allowed quantization error. Ensure correct count-in silence and ending, no double offset, and account for audio latency.

Tests for B: a deterministic IR from the same package, a known timing example, 4 directions, correct indices, positive/negative offset according to the real semantics, the song boundary, hold rejected with a clear message, a bad file and missing audio, duplicates, an invalid build profile, Unicode in the title, safety of ids and paths.

**DoD B:** the existing format is backwards compatible, the shared contract fixtures pass, independent conversion tests run without the game, no fictional Maestro functions. Do not activate the integration for an unverified build.

## 5. Stage C — an original test PAK, offline validation

First choose the serialization method based on A. repak builds a PAK container; it does not convert raw JSON/OGG into game objects. Maestro's class metadata may need a compatible local serializer; a plain UE4.27.2 project does not have these classes. Use original data of your own, documented formats and allowed local references. Stop the stage if valid assets cannot be produced within the constraints.

### Offline audio (preferred)

The older build has 48 kHz stereo Ogg Vorbis in SoundWave. For an original synthetic signal or your own audio:

```powershell
ffmpeg -i input.wav -ar 48000 -ac 2 -c:a libvorbis output.ogg
```

This is only a stream conversion. Create a compatible SoundWave and SoundCue; match the length, sample count, channels and sample rate. Verify the loudness, fail-mode and animation dependencies instead of writing arbitrary values. For custom songs you may generate new curves and covers of your own. Do not introduce a second independent playback clock.

### Test fixture

- id: `mcs_test_001`
- title: Custom Song Test
- artist: MCS Test Generator
- duration: 40 s of original synthetic sound (before any count-in/tail)
- BPM: 120; offset: 0; Easy; alternating Down/Up, taps on a known grid
- extra start/end events required by the game to be established in A/B
- a simple original cover, if required

40 s leaves headroom over the 30 s minimum described by the reference project. Generate the ZIP through our app's normal process, with real SHA-256 values. Tests use a temporary folder, not the game install.

### Build

```mermaid
flowchart TD
    A["Editor / ZIP"] --> B["Manager / CustomSongs"]
    B --> C["Contract adapter"]
    C --> D["UE4 asset generator"]
    D --> E["One local PAK"]
    E --> F["Menu and concert"]
```

The likely target path: `WindowsNoEditor/Maestro/Content/Paks/~mods/MaestroCustomSongs_P.pak`. Verify the name, mount point and priority on the current build. To avoid collisions with other mods, choose a unique name for our artifact if it keeps the _P.pak suffix working. All our songs go into one PAK; do not overwrite other mods' catalogs and archives. For the PAK-only approach, generate a local catalog overlay that keeps the existing entries and adds only unique paths of our own. Do not distribute the game or assets derived from it; ship source ZIPs with your own audio/maps, and a local compiler produces the artifact for the user's own copy.

Validation before installing:
- reopening the PAK, mount point, references and companion files;
- all paths without traversal/symlinks, unique also case-insensitively;
- exactly one new ID, official entries unchanged, no DLC/online changes;
- ScoreAsset has increasing Beats, correct indices and ranges, gestures consistent with the profile;
- the audio decodes correctly and the lengths match;
- the minimal graph of required assets is covered;
- an unknown integrity field/HashSignature is a blocker if the game requires it to be computed by an unavailable method.

**DoD C:** synthetic ZIP → a validated set of new assets → a PAK in a test folder, with a repeatable report containing the fingerprint and the artifact hash. No game test means the status NOT_TESTED_IN_GAME, not PLAYABLE.

## 6. Stage D — a minimal VR test

Owner: the user on Windows PCVR. Before the test, agree that modding is acceptable, prepare a rollback and a save backup by the user, and do not change sync/account settings without consent. The game must be closed while installing or removing. Start with a small, original test package. Where possible, play locally without publishing scores online.

Session 1 (PAK-only, if C is ready):
- [ ] The game starts without crashing.
- [ ] The new title appears exactly once; the existing songs remain available.
- [ ] Easy can be chosen and the concert started.
- [ ] Our own audio is heard, not another song's music.
- [ ] The visible gestures match the generated notes; the count-in and rhythm are synchronized.
- [ ] The game reacts to correctly performed gestures and ends the concert.
- [ ] Returning to the menu without a crash.

Record PASS/FAIL/NOT_RUN separately for each item, plus the build ID, EXE SHA-256, PAK SHA-256, tool versions, date, who ran the test and any errors observed. Shipping logs may be unavailable. Do not write PASS based only on the generator's log. On a crash, close the game, roll back only our artifacts and check that it starts without the mod.

Session 2, if needed: fixes, a repeat test, optionally restart/pause, an extra song, removing our PAK and confirming the return to the base catalog. Two sessions are a goal, not a guarantee. If PAK-only does not work, consider a UE4SS diagnostic session from section 8.

**DoD D:** the result of the real test above, confirmed by the user. Mark build 27226664 as compatible only after confirmed mounting, a correct catalog and gameplay. Do not close M-UE based only on the community's earlier build.

## 7. Stage E — manager integration

Once a test works, introduce a safe, opt-in desktop adapter:
- source of truth: the current list of validated CustomSongs and the game fingerprint, not the PAK artifact;
- fresh installs, updates, adding audio, removal and a manual refresh determine the need for a rebuild; missing audio excludes a song from the build, not from the app's list;
- states: NOT_SUPPORTED, NEEDS_AUDIO, PENDING_BUILD, BUILD_FAILED, BUILT, DEPLOYED, IN_GAME_VERIFIED; distinguish a successful build from a test of a specific song;
- dry run/preview by default, publishing only for a confirmed build and with consent;
- a snapshot under the manager's existing lock, building outside the long lock, re-validating the snapshot/fingerprint under the lock before publishing; do not hold the lock longer than its TTL. If the data changes, abort and mark the rebuild as pending;
- staging, a validation report, the hash of our PAK and a receipt identifying our artifacts; atomic publishing on the same volume with the game closed, backup and recovery. If a file with this name exists without confirmed ownership, refuse to overwrite it;
- a failed rebuild does not remove the last working PAK, and the UI says it is out of date; removing the last song removes only our confirmed PAK;
- a game build change invalidates the profile/artifact, blocks publishing and suggests removing the outdated mod before starting. Never run incompatible mods on your own;
- never modify a manual or uncertain song folder. Do not roll back committed manager transactions through an unrelated operation without an explicit protocol.

Add tests for staging/rollback, build failure, a conflict with a foreign PAK, the lock/a running game, a mismatched SHA-256 and an update without audio, reinstalling, removing the last song, a game update, id and path collisions, and re-validation after the snapshot changes.

**DoD E:** installing through the current manager produces a valid PAK through the opt-in adapter, 2 different songs can coexist, changing audio and removal are safe, the full regression passes. A repeat test on the current build confirms the full route. Update SPEC §7 and D16 only according to the actual state.

## 8. UE4SS and runtime — only if justified

If diagnostics are needed, or to avoid the catalog overlay:
1. Confirm that UE4SS is acceptable and compatible with the current build. Follow the official installation guide. Do not use workarounds when the loader is blocked.
2. In an authorized VR session, go to the menu and generate `UE4SS_ObjectDump.txt` / reflection headers (UHT/CXX) according to the tool version. Optionally a .usmap, if needed. Do not force-load all assets. Also read objects during a concert, if necessary.
3. Identify the real classes, fields and UFunctions; use FindAllOf/property reads for diagnostics. Do not assume the dump contains method implementations.
4. If a confirmed method for registering a song exists, use it. For a hybrid, assets still come from the PAK, and references to new TrackAssets are appended on the game thread once the catalog is available, before it is cached, or through a confirmed refresh. Idempotency, uniqueness, correct soft refs, GC and object lifetime. RegisterHook only for a confirmed, loaded UFunction.
5. Check the menu, selection and full gameplay as in D. If there is no safe method, go back to PAK-only. A native audio importer of our own is not a condition for the MVP.

A diagnostic Lua example (no modifications; adapt after UE4SS has been started in a documented way):

```lua
local objects = FindAllOf("TrackListAsset")
if objects then
    for _, object in ipairs(objects) do
        if object:IsValid() then
            print(object:GetFullName())
        end
    end
end
```

Runtime audio as a separate experiment: prefer an existing authorized API. Without one: USoundWaveProcedural and QueueAudio for PCM, UAudioComponent, buffer management and the right threads, pause, restart, EOF, GC, synchronization with the game's real clock. QueueAudio is a native API; its availability from Lua and the UE4.27 ABI must be confirmed. Do not assume that a typical UE4 plugin copied next to a monolithic EXE will work. Playing a procedural test sound does not by itself integrate it with the ScoreAsset mechanics.

## 9. Mandatory verification and agent report

Run the existing commands, as the available environment allows:

```sh
npm run typecheck
npm test
npm run build
npm run test:dotnet
```

Also test the existing pipeline/smoke if the environment supports it. Add the new adapter tests to the normal CI and typecheck configuration. CI without the game contains neither the game nor its assets: it uses original synthetic fixtures and mocked tests and is not proof that anything works in game.

After each stage, update `docs/unreal-probe-report.md`: changes made, exact commands, results and test counts (PASS/FAIL/NOT_RUN), facts vs hypotheses, new dependencies and licences, risks, rollback, next step. Do not create heavy CI artifacts or packages containing the game. Do not commit original Maestro binaries, dumps with user data, keys or protected files.

**Final instruction:** start with A, then do B and the safe part of C according to the analysis results. Before the local test, propose a concrete install command and VR instructions to the user. Close M-UE after D/E and real confirmation of the criteria, not before.
