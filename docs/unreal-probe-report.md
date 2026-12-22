# M-UE report — Maestro integration (Unreal)

Kept according to [UNREAL_INTEGRATION.md](UNREAL_INTEGRATION.md). Last updated: 2026-12-18. Every fact is marked as
**confirmed-static** (read from the game files), **observed-runtime** (observed in the running game), **hypothesis** or **blocker**.
The report contains no game data, only metadata (class and field names, numbers, paths, hashes).

## Stage A — analysis of the local build (2026-12-17)

### How to repeat it

```powershell
npx tsx scripts/unreal-probe.ts "D:\Steam\steamapps\common\Maestro" --hash-paks --out out/unreal-probe.json
```

Tools: our own PAK/uasset reader in `unreal-adapter/src/pak/` (TypeScript, Node 26). repak, FModel, UModel and UE4SS were **not used**; nothing was downloaded or run from the game folder. The install was not changed (read-only).

### Build

| Field | Value | Status |
|---|---|---|
| Steam app / build | 2701700 / 27226664 | confirmed-static |
| EXE | `Maestro-Win64-Shipping.exe`, 75 504 640 B, SHA-256 `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | confirmed-static |
| Engine | `++UE4+Release-4.27`; the exact patch cannot be read because packages are saved unversioned (`SavedByEngineVersion` = 0.0.0) | confirmed-static |
| EXE date (manifest) | 2026-12-02 — a **different build** from the one described by ScarVite/Maestro-Mods (2026-08-10) | confirmed-static |

### Archives

| File | Size | SHA-256 | Mount point | Entries |
|---|---|---|---|---|
| pakchunk0 | 2 476 651 001 | `11eb65b2…94c1620c` | `../../../` | 26 855 |
| pakchunk1 | 30 558 984 | `6e6d34b9…42ccecf40` | `…/Content/DLC/DLC_Barbarian/` | 1 320 |
| pakchunk2 | 43 489 864 | `5728080b…0f450f716` | `…/Content/DLC/DLC_Magic/` | 1 278 |
| pakchunk3 | 7 332 668 | `c2e7a2be…aa5467629` | `…/Content/DLC/DLC_Fate/` | 368 |
| pakchunk4 | 61 812 168 | `bd13ecff…439335f78` | `…/Maestro/Content/` | 1 365 |
| pakchunk5 | 28 237 557 | `4e99d23e…37954d9e7` | `…/Content/DLC/DLC_Pirate/` | 1 232 |

Full hashes: `out/unreal-probe.json` (not committed).

- **confirmed-static:** all archives are PAK **v11** (UE 4.27), the index is **unencrypted**, the key GUID is zero, **0 encrypted entries**, compression is **Zlib** only (no Oodle).
- **confirmed-static:** no `.sig`, `.utoc` or `.ucas` files (no IoStore) and no `Content/Paks/~mods` folder.
- **confirmed-static:** packages use **tagged properties** (`PKG_UnversionedProperties` = 0), so assets can be read and written without `.usmap` mappings.
- **hypothesis:** an extra unsigned PAK in `~mods` will be mounted. The absence of `.sig` does not prove it; only the in-game test (stage D) settles it.

### Tool verification on the game files

| Test | Result |
|---|---|
| Name hashes in name tables (`Strihash_DEPRECATED`, `StrCrc32`) | 1 766 / 1 766 match |
| PAK v11 path hash (FNV-64, offset + seed) | 368 / 368 match |
| Entry header before the data (`Offset` = 0) | matches |
| Read → write unchanged (byte for byte), song assets from all 6 PAKs | ScoreAsset 364/364, MaestroMapAsset 186/186, SoundCue 51/51, SoundWave 157/157, TrackListAsset 4/4, ContentPackage 4/4, LoudnessNRT 43/43, OrchestraConfigAsset 42/42, TrackAsset 44/46 (2 from the Live DLC differ in the header), OrchestraScoreAsset 0/48, VenueConfigAsset 0/42 |

`OrchestraScoreAsset` and `VenueConfigAsset` are not generated; a custom song references existing assets of the local game. (OrchestraScoreAsset later reached 48/48, see the stage A addendum.)

### Game contract (current build)

**confirmed-static**: classes and fields read from the assets; no semantic meaning that cannot be confirmed statically.

```mermaid
flowchart TD
    A["TrackListAsset /Game/LEVEL/Teatro/DA_Tracks<br/>TrackAssets: SoftObject[] (22)"]
    B["TrackAsset DA_Track_*<br/>Easy/Medium/Hard/Expert: Object (hard imports)"]
    C["MaestroMapAsset Map_*_Diff<br/>Score, FlatScreenScore, OrchestraScore: SoftObject"]
    D["ScoreAsset Score_*<br/>Sound: SoftObject"]
    E["SoundCue *_Cue (7 nodes)"]
    F["SoundWave (inline OGG 48 kHz stereo)<br/>+ FailMode_* SoundWave"]
    G["OrchestraScoreAsset (musician animation)"]
    A --> B --> C --> D --> E --> F
    C --> G
```

| Class | Fields (type) |
|---|---|
| `TrackListAsset` (`/Script/MaestroMeta`) | TrackAssets: SoftObject[] |
| `TrackAsset` (`/Script/MaestroMeta`) | Easy, Medium, Hard, Expert, OrchestraConfigAsset: Object; Name, Composer, ComposerDescription, Year, Description: Text (string table); TrackPreview, ScoreImage, CardImage, LoudnessNRT: SoftObject |
| `MaestroMapAsset` (`/Script/MaestroMeta`) | Score, FlatScreenScore, OrchestraScore, Icon: SoftObject; CachedDuration: Float; AchievementTag_FiveStars, LeaderboardTag: GameplayTag; ScoringKey, Key: Name; Name: Text; bIsReleased, bUnlockedByDefault, bUnlockedByDefault_Switch: Bool |
| `ScoreAsset` (`/Script/MaestroGameplay`) | Sound: SoftObject; Beats: Float[]; NumInitialBeatsToSkip: Int; ApplauseTime: Float; ScoreBeats: ScoreBeat[]; ScoreDynamics: ScoreDynamics[]; ScoreInstruments: ScoreInstrument[]; ScoreCues: ScoreCue[]; HashSignature: Str |
| `ScoreBeat` | BeatIndex: Int; Tokens: Byte[]; TokenType: Byte |
| `ScoreDynamics` | DynamicsType: Enum EDynamicsType (Crescendo, Cut, Sustain); Instrument: Name; MusicianIds: Name[]; BeatIndexBegin/End: Int |
| `ScoreInstrument` / `ScoreCue` | BeatIndexBegin / BeatIndex: Int; Instrument: Name |
| `SoundCue` | graph: Attenuation → Mixer → 2× ParamCrossFade (`Roto`, `Fade`) → 2× WavePlayer (the song and `FailMode_*`) |
| `SoundWave` | NumChannels, SampleRate, Duration, TotalSamples + native: 1 format `OGG10000-1-1-1-1-1`, Ogg Vorbis data in `.uexp` (BULKDATA_ForceInlinePayload), GUID |

Observations from the data (**confirmed-static**, numeric values):
- `Beats` is a tempo map in seconds from the start of the audio, with uneven spacing (e.g. 811 beats in 238 s).
- `NumInitialBeatsToSkip` depends on the song (4 or 8); `ApplauseTime` ≈ audio length.
- `Tokens` take values 0–5, 1–3 per beat; `TokenType` is 0 or 2.
- Base-game songs are in `DA_Tracks`; DLCs and events have their own catalogs (`DA_Tracks_Barbarian`, `_Magic`, `_Fate`, `_Classical`, `_Pirate`, `_Live`, `_Christmas`) attached through `ContentPackage`.

Hypotheses and blockers:
- ~~hypothesis: the meaning of the `Tokens` values~~ → **confirmed-static (2026-12-18)**, see "Stage A addendum".
- **hypothesis / risk:** `HashSignature` (32 hex characters, different for each difficulty). It is not an MD5 of the name, the path, the `Beats` array, the chart data or the files. Unknown whether the game checks it. The generator **does not copy** someone else's signature; it writes its own chart hash. If the game rejects the song, this is the first suspect.
- **hypothesis:** adding a soft reference to the `DA_Tracks` overlay is enough for the song to appear in the menu (as the community project reports for the older build).
- **risk:** the fields `LeaderboardTag` and `AchievementTag_FiveStars` link a map to online leaderboards and achievements. The generator sets them to an empty tag (`None`); it must be confirmed in game that custom scores do not reach the leaderboards.

### Stage A addendum (2026-12-18)

Build re-verified: Steam 27226664, the same SHA-256 for the EXE and archives.

**Gesture enums — confirmed-static.** Read from the reflection tables in `Maestro-Win64-Shipping.exe` ("pointer to name → int64 value" pairs, without running the game):

| Enum | Values |
|---|---|
| `EScoreToken` | Up=0, Down=1, Left=2, Right=3, DownLeft=4, DownRight=5, Count=6 |
| `EScoreTokenType` | Normal=0, Low=1, Accent=2, Count=3 |
| `EDynamicsType` | Crescendo=0, Decrescendo=1, Sustain=2, Contain=3, Fermata=4, Cut=5, Count=6 |

Conclusion: gestures are only direction tokens on a beat; "Sustain" is a dynamics type of an orchestra section, not a hold gesture, so `hold` notes stay unsupported. Searching for difficulty types (`EDifficulty`, `ETrackDifficulty`) found nothing; difficulties are simply the fields `TrackAsset.Easy/Medium/Hard/Expert`.

**How the game finds songs — confirmed-static.**
1. `Maestro/Config/DefaultGame.ini`: the Asset Manager scans `/Game` for `PrimaryAssetType="ContentPackage"` (`/Script/MaestroMeta.ContentPackage`, `bIsEditorOnly=False`); the EXE contains the message "No UContentPackage found !".
2. `ContentPackage` (`DA_Content_Maestro_Vanilla`; DLC: `DA_Content_<DLC>` with `DLCKey`, `bIsBasicContentSwitch`, `Order`) → `UnlockableLists`.
3. `UnlockableList` (`DA_Unlockables`) imports the `TrackListAsset` `DA_Tracks` (plus batons, hands, costumes, venues).
4. `DA_Tracks.TrackAssets` → `TrackAsset`.

`AssetRegistry.bin` (5.8 MB) contains only game assets (212 occurrences of `DA_Track_`, 0 `/Game/Mods/` paths). Our own `ContentPackage` in a mod would therefore not be found by the scan (no registry entry), and the DLC catalogs are tied to entitlements (`DLCKey`). That is why the pak **overrides the base `DA_Tracks`** (all entries kept) and adds nothing to DLCs or unlocks. It is the same method the community described for the older build; for 27226664, mounting and reading the overlay remain **NOT_TESTED_IN_GAME**.

**OrchestraScoreAsset — confirmed-static.** `MusiciansScoreAssets: Map<Name, Object>` (14 instruments) → `WindScoreAsset` / `StringScoreAsset` / `PercussionScoreAsset` (`/Script/MaestroAnimation`) with the curves `CursorCurve`, `PitchCurve`, `IdleCurve`, `LookAtCurve` (CurveFloat). Byte-for-byte writing: 48/48 after adding `MapProperty` support. The curves are synchronized with a specific song's music; we do not know their semantics, so the generator does not invent animation (modes: `reference`, `copy`, `idle`).

**Textures — confirmed-static.** Album covers: `Texture2D` `PF_DXT1` 1024×1024; composer cards: `PF_B8G8R8A8`, 1 mip in `.uexp`, `NeverStream`, `TEXTUREGROUP_UI`. Rebuilding a card from its own pixels gives identical bytes (verifies `SkipOffset` and the mip data offset).

### Comparison with the community documentation (ScarVite/Maestro-Mods @ f629676)

| Topic | Older build (2026-08-10, per the author) | Build 27226664 (measured locally) |
|---|---|---|
| Engine / PAK | UE 4.27.2, PAK v11, no encryption and no `.sig` | UE 4.27 (patch unknown), PAK v11, no encryption, `.sig` or IoStore |
| Compression | — | Zlib (no Oodle) |
| Catalog chain | `DA_Content_Maestro_Vanilla → DA_Unlockables → DA_Tracks → DA_Track_*` | the same + Asset Manager scan for `ContentPackage` (confirmed-static) |
| `TrackAsset` difficulties | soft paths | **hard** imports (`ObjectProperty`) |
| `NumInitialBeatsToSkip` | 8 | 4 or 8 depending on the song |
| `EScoreToken` | Up..DownRight = 0..5 | confirmed from EXE reflection data |
| `HashSignature` | meaning unconfirmed | likewise; it is not an MD5 of the name/path/Beats/chart |
| Properties | — | tagged (no `.usmap`) |
| `MaestroMapAsset` | Score, FlatScreenScore, OrchestraScore, Key, ScoringKey | + `CachedDuration`, `LeaderboardTag`, `AchievementTag_FiveStars`, `bIsReleased`, `bUnlockedByDefault(_Switch)` |
| Mounting `~mods/*_P.pak` | works (the author's test) | **not checked** |

No code from the community project was copied; the implementation is our own (the PAK and package reader/writer in `unreal-adapter/src/pak/`).

**DoD A:** met for the static part: a repeatable report, the catalog structure confirmed statically, a dependency list, no changes to the install. Mounting extra PAKs: **NOT_TESTED_IN_GAME**.

## Stage B — contract adapter (2026-12-18)

Modules in `unreal-adapter/src/`: `package-reader.ts` (package validation with the same code as the editor and manager), `game-detector.ts` (build fingerprint, profiles), `gesture-mapper.ts`, `chart-converter.ts`, `audio-converter.ts`.

- Time: `t` in the beatmap is ms from the start of the audio file (the editor already includes `offsetMs` when snapping), so **the offset is not added a second time**; the offset only shifts the beat grid. Gesture time in the game = `leadIn + t/1000`, where `leadIn` = `NumInitialBeatsToSkip` × 60/BPM (4 beats).
- `Beats` = count-in + the song's grid + the exact time of each note → zero quantization error (test < 1 µs), float32 values, strictly increasing.
- Notes at the same moment → one `ScoreBeat` with several tokens (the game uses 1–3). More than 3, a duplicate lane or `hold` → an explicit error with the list of notes; nothing is silently dropped.
- Profile `maestro-27226664-hypothesis-v1`: lane 0=Down(1), 1=Left(2), 2=Right(3), 3=Up(0); status **hypothesis**. Replaced on 2026-12-18 by `maestro-27226664-v2` (the same lane mapping, token values confirmed from EXE reflection data, status `tokens-confirmed-static`).
- Audio: ffmpeg → Ogg Vorbis 48 kHz stereo with count-in silence and 2 s of silence at the end; the result is checked with an Ogg parser (channels, sample rate, sample count).

Tests: `unreal-adapter/tests/stage-b.test.ts` — 20 PASS (no game needed, runs in CI).

## Stage C — test PAK, offline validation (2026-12-18)

Dependencies: no new npm packages; local ffmpeg (version 9.1, gyan.dev). Our own PAK v11 and UE 4.27 package writer (`unreal-adapter/src/pak/`), checked by read→write byte for byte on the game's assets.

The generator (`asset-generator.ts`, `catalog-builder.ts`) creates assets under `/Game/Mods/MaestroCustomSongs/MCS_<id>/` from local templates of Dvořák's "From the New World":

| Asset | What is our own | What references the game |
|---|---|---|
| `SW_*` SoundWave | Ogg, channels, sample rate, length, samples, GUID | — |
| `Cue_*` SoundCue | both players (song and FailMode) → our SoundWave, length | attenuation, sound class and submix |
| `Score_*`, `Score_*_Flat_*` | Beats, count-in, applause, ScoreBeats, empty Dynamics/Cues, 1 ScoreInstrument, our own `HashSignature` (MD5 of our chart) | — |
| `Map_*` | Score/Flat, length, `MCS_*` keys, name, **empty** leaderboard and achievement tags, unlocked | OrchestraScore, icon |
| `DA_Track_*` | 4 difficulties → our maps, texts (culture-invariant), preview = our SoundWave | OrchestraConfig, cover, card, LoudnessNRT |
| `DA_Tracks` overlay | our songs appended at the end | all 22 original entries in the original order |

After the build, the validator (`validator.ts`) reopens the PAK and checks: version/mount point/no encryption, safe and unique paths, no files outside the mod folder and the overlay, that every package parses, that every reference exists (in the pak or in the game), that the official catalog entries are kept, increasing `Beats`, `ScoreBeat` and token ranges, empty leaderboard tags, SoundWave consistency with the Ogg data, and the data offset.

### Test pak

```powershell
npm run unreal:test-song
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip
```

| Field | Value |
|---|---|
| ZIP | `out/mcs_test_001-1.0.0.zip`, SHA-256 `76e3026d618f10e504767ac8280bb7f66bf2c828425a8354ef326c5e9e3c2ea5`, 37 notes |
| PAK | `out/unreal-build/MaestroCustomSongs_P.pak`, SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B, 16 files / 8 packages (SoundWave, SoundCue, 2× ScoreAsset, MaestroMapAsset, TrackAsset, cover Texture2D, `DA_Tracks` overlay) |
| Validation | 0 errors; warnings: gesture profile `tokens-confirmed-static`; NOT_TESTED_IN_GAME |
| Reproducibility | the same SHA-256 from the command line, from the app (worker process) and from another working path |
| References to the game | audio infrastructure (attenuation, class, submix), the Dvořák orchestra and animation, loudness analysis, string table |

Additions on 2026-12-18: our own cover (`Texture2D` BGRA 512×512 from the package's image through ffmpeg, or procedural), orchestra modes (`reference` by default, `copy`, `idle`), OGG/MP3/WAV input, texture validation.

Risks: `HashSignature`, mounting `~mods` in this build, orchestra animation from another song, a collision with other mods that override `DA_Tracks` (detected and blocked by the installer).

**DoD C:** met. Status: **NOT_TESTED_IN_GAME**.

## Stage D — prepared, waiting for the VR session

[VR_TEST_GUIDE.md](VR_TEST_GUIDE.md): 12 acceptance criteria, install from the app or by hand, rollback, diagnostics before/after. On 2026-12-18 the test pak was installed into the game's `~mods` with the user's consent, through the app's installer (SHA-256 checked, `pakchunk*.pak` unchanged). Headset session 2026-12-20: mounting and the `DA_Tracks` overlay **work in game** (the song is listed, starts, gestures on time); the song's own audio is **not heard** — see [VR_TEST_GUIDE.md](VR_TEST_GUIDE.md#results).

## Stage E — app integration (2026-12-18)

Code: `unreal-adapter/src/steam.ts`, `game-installer.ts`, `song-builder.ts`, `song-states.ts`, `diagnostics.ts`, `event-log.ts`; `src/main/game-integration.ts`, `src/main/unreal-worker.ts`; the **Maestro (VR)** tab (`src/renderer/game.ts`).

- Game detection: Steam registry → `libraryfolders.vdf` → `appmanifest_2701700.acf`; on this computer: `D:\Steam\steamapps\common\Maestro`, build 27226664.
- Install to `Content\Paks\~mods\MaestroCustomSongs_P.pak`: only our own file (SHA-256 vs the receipt in the app data); refused when the game is running, the build is unknown, the pak is invalid, the file is foreign/changed, or there is a `DA_Tracks` conflict; copy → verify → atomic `rename`, a transaction journal, backups of previous versions (5), a `SaveGames` backup before the first install, repair and restore.
- App: the buttons Detect Game, Install to Maestro, Rebuild Custom Songs, Launch Maestro (Steam), Repair Installation, Remove Custom Songs Mod, View Logs, restore, diagnostics; song states (NOT_SUPPORTED, NEEDS_AUDIO, DISABLED, PENDING_BUILD, BUILD_FAILED, BUILT, DEPLOYED, IN_GAME_VERIFIED); enabling/disabling songs; automatic rebuild after changes (never automatic install); build progress.
- Tests: `unreal-adapter/tests/stage-e.test.ts` (19, no game data), `assets-audio.test.ts` (10, including 3 with the game); the Electron smoke test renders the tab and runs a real build in an isolated data folder.

**DoD E:** met except for the in-game test: install/update/removal work on a fake game install and the test pak is installed into the real game; a VR test on the current build is required to close M-UE.
