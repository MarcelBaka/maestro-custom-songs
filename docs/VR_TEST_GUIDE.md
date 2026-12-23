# VR test — "Custom Song Test" (M-UE, stage D)

Goal: one short headset session that settles whether a custom song works in Maestro. Everything that does not need the headset is already done (build, offline validation, an installer with backups and recovery).

## What we are testing

| Item | Value |
|---|---|
| Game build | Steam app 2701700, build **27226664**, EXE SHA-256 `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` |
| Pak | `MaestroCustomSongs_P.pak`, SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B |
| Song | **Custom Song Test** — MCS Test Generator, 40 s of synthetic sound (a 330 Hz tone plus a click every 0.5 s, 120 BPM), its own cover (a gradient with rings) |
| Difficulties | Easy/Medium/Hard/Expert all point to the same map (the package has only Easy) |
| Map | 2 s count-in (4 beats), then **from 4.0 s, one gesture every 1 s**: alternating **Down**, **Up** — 37 gestures, the last at 40.0 s, applause at 41.75 s, map end at 44 s |
| Borrowed from the game (references) | the orchestra and musician animation of the Dvořák piece (they will not match our sound), loudness analysis, audio infrastructure |

The gesture values (Up=0, Down=1, …) were read from the game itself (reflection data in the EXE). In VR we check how the game presents them.

## 1. Preparation (no headset, about 3 min)

1. Close Maestro and SteamVR.
2. Recommended: Steam in **offline mode** (Steam → Go Offline). The leaderboard and achievement tags in the pak are empty, but we would rather nothing reaches the online leaderboards.
3. In the Maestro Custom Songs app:
   1. **Mod Manager** → install `out/mcs_test_001-1.0.0.zip` (Install from ZIP…) if it is not there yet.
   2. **Maestro (VR)** → **Detect Game** (it should show `D:\Steam\steamapps\common\Maestro` and "statically compatible").
   3. **Rebuild Custom Songs** → song status "built".
   4. **Install to Maestro** → confirm. Mod status: "installed".
   5. **Collect Diagnostics** (the "before test" state).

Without the app (PowerShell, game closed):

```powershell
npm run unreal:test-song
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip
$mods = "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods"
New-Item -ItemType Directory -Force -Path $mods | Out-Null
Copy-Item "out\unreal-build\MaestroCustomSongs_P.pak" $mods
(Get-FileHash "$mods\MaestroCustomSongs_P.pak" -Algorithm SHA256).Hash
```

This route does not write the app's receipt, so the Maestro (VR) tab will show the file as "foreign" and will not remove it; remove it with the command in section 4.

## 2. Headset session (about 10 min)

Start the game with the **Launch Maestro** button (Steam: `steam://rungameid/2701700`). Record PASS / FAIL / NOT_RUN:

| # | Criterion | Result | Notes |
|---|---|---|---|
| 1 | Maestro starts without crashing | | |
| 2 | "Custom Song Test" appears in the menu (exactly once) | | |
| 3 | The original songs are still available | | |
| 4 | A difficulty can be chosen (Easy) | | |
| 5 | The concert starts | | |
| 6 | Our **own** audio is heard (tone + clicks), not Dvořák | | |
| 7 | Gestures appear at the right moments: the first about 4 s after the start, then every second | | |
| 8 | Synchronization: gestures line up with the clicks; directions alternate down/up (if different, write down which) | | |
| 9 | The concert ends (applause at about 41–42 s) | | |
| 10 | The game returns to the menu | | |
| 11 | Starting this song again works | | |
| 12 | After removing the mod (section 4) the game returns to its original state | | |

Also note: whether Steam was offline, and exactly what you see at the first FAIL (message, moment, a capture from the SteamVR mirror).

## 3. After the session (no headset)

1. Close the game.
2. **Collect Diagnostics** (the "after test" state). The JSON file in `%APPDATA%\maestro-custom-songs\unreal\diagnostics\` contains the install state, our logs and any game logs/dumps from `%LOCALAPPDATA%\Maestro\Saved` (in this build the game usually writes no logs).
3. Send the results table and both diagnostics files.

## 4. Rollback (criterion 12)

In the app: **Remove Custom Songs Mod** (removes only our file, after checking its SHA-256; backups stay in the app data). Manually, with the game closed:

```powershell
Remove-Item "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods\MaestroCustomSongs_P.pak"
```

Then start the game and check that the song is gone and everything else works. The original `pakchunk*.pak` files are never changed. Backup of the game's saves from before the first install: `%APPDATA%\maestro-custom-songs\unreal\save-backups\`.

## Reading the results

| Symptom | Most likely cause | Next step |
|---|---|---|
| 1 FAIL (crash on start) | a format defect in a new asset or a rejected `HashSignature` | remove the mod; diagnostics; as a test, rebuild with orchestra "own copy"/"no animation" to narrow it down |
| 2 FAIL, game runs | the game does not mount `~mods` in this build, or the menu does not read the `DA_Tracks` overlay | diagnostic session (UE4SS), needs separate consent |
| 3 FAIL | another mod overrides `DA_Tracks` (the app blocks such an install) | check the conflict list on the tab |
| 6 FAIL | SoundWave/SoundCue | diagnostics + a description of the sound |
| 7–8 not as expected | the count-in (`NumInitialBeatsToSkip`) or token presentation | write down what you saw; the gesture profile gets corrected |
| all PASS | — | build 27226664 is marked verified in game; the gesture profile as confirmed |

## Results

### 2026-12-20 — first headset session (by the user)

Pak `879d3f94…` (SHA-256 checked before the session), installed through the app; Maestro started from Steam with SteamVR. Steam online/offline was not recorded.

| # | Criterion | Result |
|---|---|---|
| 1 | Maestro starts without crashing | PASS |
| 2 | "Custom Song Test" appears in the menu (once) | PASS |
| 3 | The original songs are still available | PASS |
| 4 | A difficulty can be chosen | PASS |
| 5 | The concert starts | PASS |
| 6 | Our own audio is heard | **FAIL** — silence (no Dvořák either) |
| 7 | Gestures at the right moments | PASS |
| 8 | Gestures in sync, directions alternating | PASS |
| 9 | The concert ends (applause) | PASS |
| 10 | Back to the menu | PASS |
| 11 | Starting the song again works | PASS |
| 12 | Rollback restores the original game | NOT_RUN |

Conclusions: build 27226664 mounts `~mods` paks and reads the `DA_Tracks` overlay; the chart (beats, count-in, tokens, applause) is read as generated, and the `HashSignature` we write is accepted (or not checked). Open: the SoundWave/SoundCue path (criterion 6), then criterion 12. Status: `IN_GAME_PARTIAL`.

#### Criterion 6 (silence) — what was ruled out offline

- The audio in the pak is fine: the Ogg extracted from `SW_MCS_mcs_test_001` decodes as 44 s Vorbis, 48 kHz stereo, mean −17.8 dB, peak −5.2 dB.
- The SoundWave has the same layout as the game's Dvořák wave: same properties (Volume 1.4, PlayWhenSilent, 48 kHz, 2 channels), same bulk flags (`0x48`, inline), and the payload offset equals the header size plus the Ogg position in `.uexp`, exactly as in the original.
- The SoundCue keeps the game's graph (attenuation, mixer, `Roto` and `Fade` crossfades); both wave players point to our wave.
- The game writes no logs in this build (`%LOCALAPPDATA%\Maestro\Saved` holds only settings and the save), so there is no error to read.

**Cause, found on 2026-12-21:** the sound cue also holds a hard reference (an import) to its wave. The import kept the template's object name, so it named a wave that does not exist in our package. The generator now renames the import with its object, and the validator refuses a pak with an import that leads nowhere.

### 2026-12-21 — build 27226664, recorded run

A second custom song (4:38, 326 gestures) played once on Normal from the menu to the score screen, pak `b9627824…`, recorded from the game window and compared with the chart.

| Point | Result |
|---|---|
| Our own audio (criterion 6) | **PASS** — the recording matches the song at a constant offset from start to end |
| Menu | a song whose id ends in a number (`_2020`) was missing before; it is listed since asset names no longer end in one |
| Gestures | 31 of 326 missed: ordinary 11 of 283, small blue `low` notes 19 of 38, accents 1 of 5. A missed gesture turns into a red triangle under the line |
| Long lines | drawn yellow (`sustain`) and blue (`contain`); on the notes' own side they hid the notes, so they now go beside them |

Fixed before that run: notes on a beat used to get a second beat less than 1 ms away, and some gestures were not caught; beats are now at least 50 ms apart, as in the game's own charts.

Not covered by this run: circles (`cues`) and long lines beside the notes (see the next run).

### 2026-12-22 — build 27226664, player's report

The same song, map 1.1.0 with circles and long lines beside the notes, pak `65536b426035…`. The result is what the player reported after playing; the run was not recorded, so there are no counts.

| Point | Result |
|---|---|
| Circles (`cues`) | **PASS** — they register |
| Long lines beside the notes | **PASS** — they register |

**Not tested yet:** criterion 12 (rollback). Status stays `IN_GAME_PARTIAL`.

### 2026-12-23 — build 27226664, performers

Pak `a3c91fba…`: one song with the orchestra and the choir, one with the small choir only.

| Point | Result |
|---|---|
| Orchestra and choir | **PASS** (recorded) — a 3-minute song played on Normal to the score screen; the choir stands in an arc of three rows behind the orchestra |
| Circles | 15 of 17 visibly hit; for the other two the player looked away |
| Small choir | **PASS** (player's report, not recorded) — the small choir is on the stage |

Not covered: the whole choir alone, the string group, the soloists, the jazz band, own mixes, and rollback (criterion 12).
