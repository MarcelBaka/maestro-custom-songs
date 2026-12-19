# Maestro game builds — integration analysis (Stage 5)

Status as of 2026-12-17. Data collected from the local install without running the game. Nothing in the install was changed.

## Examined build

| Field | Value | Source |
|---|---|---|
| Steam app id | 2701700 | `D:\Steam\steamapps\appmanifest_2701700.acf` |
| Steam build id | 27226664 | `buildid` in the same file |
| Folder | `D:\Steam\steamapps\common\Maestro\WindowsNoEditor` | — |
| Executable | `Maestro\Binaries\Win64\Maestro-Win64-Shipping.exe` (75 504 640 B, manifest date 2026-12-02) | `Manifest_NonUFSFiles_Win64.txt` |
| EXE SHA-256 | `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | `Get-FileHash` |
| **Engine** | **Unreal Engine 4.27** (`++UE4+Release-4.27` in the exe) | `GameBuildProbe.FindUnrealVersion` |
| Assets | `Maestro\Content\Paks\pakchunk0…5-WindowsNoEditor.pak` (≈2.65 GB) | — |
| Linking | monolithic (game logic in one exe, no modular DLLs) | contents of `Binaries\Win64` |
| VR | OpenXR (`openxr_loader.dll`), OpenVR 1.5.17, SteamVR bindings (Index, Vive, Rift, WMR) | `Engine\Binaries\ThirdParty`, `Config\SteamVRBindings` |
| Engine audio | libogg / libvorbis (UE4) | `Engine\Binaries\ThirdParty` |

Automated test: `IntegrationTests.RealMaestroInstallIsUnrealAndGetsNullAdapter` (`MAESTRO_INSTALL_DIR=D:\Steam\steamapps\common\Maestro`). Result: **passed** — the probe returns `Unreal 4.27` and the factory returns `NullGameAdapter`.

## Conclusion

The brief assumed a Unity game (choosing the Mono or IL2CPP backend, a BepInEx/MelonLoader loader, Harmony patches). **The installed Maestro is not a Unity game**, so:

- the Mono/IL2CPP backend **cannot be determined** because it does not exist (no `UnityPlayer.dll`, `GameAssembly.dll`, `*_Data/Managed`);
- **there is no Unity loader** to verify;
- **Harmony cannot hook in**: it patches .NET methods, and the game is native UE4 C++ code;
- **no hook-point signatures were confirmed**.

Therefore `GameBuildRegistry.Verified` is empty, `GameAdapterFactory.PatchingAdapterFactory` is not set, and `GameAdapterFactory.Create` returns `NullGameAdapter` with the reason `game runs on Unreal 4.27; Harmony/Unity hooks cannot apply`. The repository contains no Harmony code and no patch is active.

The modules that do not depend on the integration work and are tested: contracts, editor, manager and the Unity runtime (the test scene as a reference player).

## What is missing to close stage 5

The stage stays open: the in-game test on build 27226664 has not been run. Unity is only a reference environment.

### Analysis update — 2026-12-17

[ScarVite/Maestro-Mods](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md) was identified. The author reports extra songs working in an older build from 2026-08-10 (UE 4.27.2) with a PAK in `Content/Paks/~mods`, containing new assets and an overlay of `/Game/LEVEL/Teatro/DA_Tracks`. This is an external report, not a measurement of our build. At that time there was no encryption and no .sig files; this had not yet been checked for our build.

### Stage A — measurement of build 27226664 (2026-12-17, read-only)

Details and the command to repeat it: [docs/unreal-probe-report.md](../../docs/unreal-probe-report.md).

- All 6 `pakchunk*.pak`: PAK **v11**, index and entries **unencrypted**, **Zlib** compression; no `.sig`, `.utoc`, `.ucas` and no `~mods` folder.
- Packages with **tagged properties**: assets can be read and written without mappings.
- Catalog structure as in the older build: `DA_Tracks` (TrackListAsset, 22 songs) → `DA_Track_*` (TrackAsset) → `Map_*` (MaestroMapAsset) → `Score_*` (ScoreAsset) → `*_Cue` (SoundCue) → SoundWave (inline OGG, 48 kHz stereo).
- Mounting an extra PAK and gameplay: **not verified in game**. The compatibility entry stays empty.
- 2026-12-18: `EScoreToken`/`EScoreTokenType`/`EDynamicsType` values read from the EXE's reflection data; the catalog chain `ContentPackage → UnlockableList → DA_Tracks` confirmed statically. The Unreal adapter (`unreal-adapter/`) has the profile `maestro-27226664-v2` (`COMPATIBLE_STATIC`). Unity/`NullGameAdapter` are unchanged; they concern the test environment, not the game.

**Further M-UE plan** — [technical instructions for Claude Code](../../docs/UNREAL_INTEGRATION.md):

1. Read-only analysis of the current build's PAKs: signatures, version, classes and properties, audio and map dependencies.
2. An adapter for the unchanged contracts and a generator of our own assets/PAK in staging.
3. An authorized test of a synthetic song on Windows PCVR.
4. Integration with the manager once it is confirmed to work.

UE4SS is an optional diagnostic tool, or an alternative for runtime registration if the PAK-only route proves insufficient. No hooks are assumed, no protections are bypassed and no compatibility entry is activated without a real test. The earlier Harmony suggestion does not apply to the identified Unreal build.

## Entry template for a verified build

| Field | Value |
|---|---|
| Steam build id | |
| EXE SHA-256 | |
| Engine / backend | |
| Loader + version | |
| Confirmed signatures (class::method, parameters, return type) | |
| How it was confirmed (dump, decompilation, in-game test) | |
| Date and person | |
