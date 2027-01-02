# Troubleshooting — Maestro integration

Integration logs: the **Maestro (VR)** tab → **View Logs** (file `%APPDATA%\maestro-custom-songs\unreal\logs\unreal.log`, JSON lines). For the full picture: **Collect Diagnostics** (`…\unreal\diagnostics\mcs-diagnostics-*.json`).

## App messages

| Code / message | Meaning | What to do |
|---|---|---|
| `E_GAME_NOT_FOUND` | no game folder was set, or it has no `Maestro-Win64-Shipping.exe` | **Detect Game**; if it finds nothing, **Choose Folder…** (`…\steamapps\common\Maestro`) |
| `E_INCOMPATIBLE_BUILD` | the game EXE has a different SHA-256 from the known build 27226664, usually after a Steam update | do not install; remove the old mod (**Remove Custom Songs Mod** always works); the adapter has to be re-verified for the new build (`npm run unreal:probe`) and a profile added in `unreal-adapter/src/game-detector.ts` |
| `E_GAME_RUNNING` | Maestro is running | close the game; mod changes are only loaded at startup |
| `E_FOREIGN_PAK` | `~mods` holds a `MaestroCustomSongs_P.pak` the app did not install (e.g. copied by hand) | the app will not overwrite or remove it; delete it manually if it is our own earlier manual install |
| `E_MODIFIED_PAK` | our file was changed outside the app (SHA-256 ≠ receipt) | delete it manually and install again, or **Restore Previous Version** |
| `E_MOD_CONFLICT` | another mod also overrides `/Game/LEVEL/Teatro/DA_Tracks` (or uses our folder) | disable/remove that mod; two catalog mods cannot work at the same time, only one wins |
| `E_PAK_INVALID` | the built pak failed validation (details in the log) | **Rebuild Custom Songs**; if the error repeats, collect diagnostics |
| `E_NO_BACKUP` | no backup to restore | rebuild and install |
| status "file missing from the game" (`MISSING`) | the file disappeared from `~mods` (e.g. Steam verified the game files) | **Repair Installation** restores it from a backup |
| status "installed for an older game build" (`INSTALLED_STALE`) | the game was updated after the install | remove the mod before starting the game |

## Songs

| Status | Cause | Fix |
|---|---|---|
| needs audio | package without audio, audio not added | Mod Manager → **Add Audio** |
| "the audio was not added" — the length differs | the file is more than 2 s longer or shorter than the recording the map was made for (a live, extended or radio version) | pick the version of the song the mapper used |
| "the audio was not added" — the map goes on after the end | the file is cut short | pick a complete recording |
| "ready · your audio", but the notes are off the beat | your file starts earlier or later than the mapper's, or it is another recording | Mod Manager → **Change Audio** |
| not supported — "hold is not supported" | hold notes: the game's hold mechanic is unconfirmed | replace holds with taps in the editor |
| not supported — "simultaneous notes" | more than 3 notes at once (the game uses 1–3 tokens per beat) | spread the notes out |
| not supported — "outside the audio" | a note past the audio length | fix the map |
| not supported — "different BPM" | difficulties with different BPM | one tempo per song (this is how the editor saves) |
| "map to the same asset name" | two ids that differ only in punctuation (`a.b` and `a-b`) | change the id of one song |
| build failed — no ffmpeg | audio conversion needs ffmpeg on PATH | install ffmpeg (e.g. `winget install Gyan.FFmpeg`) and restart the app |

## In the game

| Symptom | What to check |
|---|---|
| the game crashes after the install | remove the mod; if it works without the mod, collect diagnostics and report it (we suspect `HashSignature` and the format of the new assets first) |
| the song is not in the menu | whether the file is in `Content\Paks\~mods`; whether there is a `DA_Tracks` conflict; whether the game build changed |
| silence or another song's sound | diagnostics; whether the package's audio file plays in the editor |
| musicians play "out of time" | expected: the orchestra animation comes from another song; the **Orchestra → no animation** option is an experiment |
| something is missing after removing the mod | the app only changes `~mods\MaestroCustomSongs_P.pak`; if in doubt: Steam → Properties → Installed Files → Verify integrity |

## Command-line tools

```powershell
npm run unreal:probe -- "D:\Steam\steamapps\common\Maestro" --out out/unreal-probe.json
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" <song.zip|CustomSongs\id> --out out/unreal-build
```
