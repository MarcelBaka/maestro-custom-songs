# Raport M-UE — integracja z Maestro (Unreal)

Prowadzony zgodnie z [UNREAL_INTEGRATION.md](UNREAL_INTEGRATION.md). Ostatnia aktualizacja: 2026-12-18. Każdy fakt jest oznaczony jako
**confirmed-static** (odczytane z plików gry), **observed-runtime** (zaobserwowane w działającej grze), **hypothesis** albo **blocker**.
Raport nie zawiera danych gry, tylko metadane (nazwy klas i pól, liczby, ścieżki, skróty).

## Etap A — rozpoznanie lokalnego buildu (2026-12-17)

### Jak powtórzyć

```powershell
npx tsx scripts/unreal-probe.ts "D:\Steam\steamapps\common\Maestro" --hash-paks --out out/unreal-probe.json
```

Narzędzia: własny czytnik PAK/uasset w `unreal-adapter/src/pak/` (TypeScript, Node 26). **Nie użyto** repak, FModel, UModel ani UE4SS — nic nie zostało pobrane ani uruchomione z folderu gry. Instalacja nie została zmieniona (tylko odczyt).

### Build

| Pole | Wartość | Status |
|---|---|---|
| Steam app / build | 2701700 / 27226664 | confirmed-static |
| EXE | `Maestro-Win64-Shipping.exe`, 75 504 640 B, SHA-256 `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | confirmed-static |
| Silnik | `++UE4+Release-4.27`; dokładnego patcha nie da się odczytać — pakiety są zapisane bez wersji (`SavedByEngineVersion` = 0.0.0) | confirmed-static |
| Data EXE (manifest) | 2026-12-02 — **inny build** niż opisany przez ScarVite/Maestro-Mods (2026-08-10) | confirmed-static |

### Archiwa

| Plik | Rozmiar | SHA-256 | Mount point | Wpisy |
|---|---|---|---|---|
| pakchunk0 | 2 476 651 001 | `11eb65b2…94c1620c` | `../../../` | 26 855 |
| pakchunk1 | 30 558 984 | `6e6d34b9…42ccecf40` | `…/Content/DLC/DLC_Barbarian/` | 1 320 |
| pakchunk2 | 43 489 864 | `5728080b…0f450f716` | `…/Content/DLC/DLC_Magic/` | 1 278 |
| pakchunk3 | 7 332 668 | `c2e7a2be…aa5467629` | `…/Content/DLC/DLC_Fate/` | 368 |
| pakchunk4 | 61 812 168 | `bd13ecff…439335f78` | `…/Maestro/Content/` | 1 365 |
| pakchunk5 | 28 237 557 | `4e99d23e…37954d9e7` | `…/Content/DLC/DLC_Pirate/` | 1 232 |

Pełne skróty: `out/unreal-probe.json` (niecommitowany).

- **confirmed-static:** wszystkie archiwa to PAK **v11** (UE 4.27), indeks **niezaszyfrowany**, GUID klucza zerowy, **0 zaszyfrowanych wpisów**, kompresja wyłącznie **Zlib** (bez Oodle).
- **confirmed-static:** brak plików `.sig`, `.utoc`, `.ucas` (bez IoStore) i brak folderu `Content/Paks/~mods`.
- **confirmed-static:** pakiety mają **właściwości z tagami** (`PKG_UnversionedProperties` = 0) — zasoby można odczytać i zapisać bez mapowań `.usmap`.
- **hypothesis:** dodatkowy niepodpisany PAK w `~mods` zostanie zamontowany. Brak `.sig` tego nie dowodzi — rozstrzyga dopiero test w grze (etap D).

### Weryfikacja narzędzi na plikach gry

| Test | Wynik |
|---|---|
| Skróty nazw w tabelach nazw (`Strihash_DEPRECATED`, `StrCrc32`) | 1 766 / 1 766 zgodnych |
| Skrót ścieżki PAK v11 (FNV-64, offset + seed) | 368 / 368 zgodnych |
| Nagłówek wpisu przed danymi (`Offset` = 0) | zgodny |
| Odczyt → zapis bez zmian (bajt w bajt), zasoby utworów ze wszystkich 6 PAK | ScoreAsset 364/364, MaestroMapAsset 186/186, SoundCue 51/51, SoundWave 157/157, TrackListAsset 4/4, ContentPackage 4/4, LoudnessNRT 43/43, OrchestraConfigAsset 42/42, TrackAsset 44/46 (2 z DLC Live różnią się w nagłówku), OrchestraScoreAsset 0/48, VenueConfigAsset 0/42 |

`OrchestraScoreAsset` i `VenueConfigAsset` nie są generowane — własny utwór odwołuje się do istniejących zasobów lokalnej gry.

### Kontrakt gry (bieżący build)

**confirmed-static** — klasy i pola odczytane z zasobów; bez znaczenia semantycznego, którego nie da się potwierdzić statycznie.

```mermaid
flowchart TD
    A["TrackListAsset /Game/LEVEL/Teatro/DA_Tracks<br/>TrackAssets: SoftObject[] (22)"]
    B["TrackAsset DA_Track_*<br/>Easy/Medium/Hard/Expert: Object (twarde importy)"]
    C["MaestroMapAsset Map_*_Diff<br/>Score, FlatScreenScore, OrchestraScore: SoftObject"]
    D["ScoreAsset Score_*<br/>Sound: SoftObject"]
    E["SoundCue *_Cue (7 węzłów)"]
    F["SoundWave (OGG inline 48 kHz stereo)<br/>+ FailMode_* SoundWave"]
    G["OrchestraScoreAsset (animacje muzyków)"]
    A --> B --> C --> D --> E --> F
    C --> G
```

| Klasa | Pola (typ) |
|---|---|
| `TrackListAsset` (`/Script/MaestroMeta`) | TrackAssets: SoftObject[] |
| `TrackAsset` (`/Script/MaestroMeta`) | Easy, Medium, Hard, Expert, OrchestraConfigAsset: Object; Name, Composer, ComposerDescription, Year, Description: Text (string table); TrackPreview, ScoreImage, CardImage, LoudnessNRT: SoftObject |
| `MaestroMapAsset` (`/Script/MaestroMeta`) | Score, FlatScreenScore, OrchestraScore, Icon: SoftObject; CachedDuration: Float; AchievementTag_FiveStars, LeaderboardTag: GameplayTag; ScoringKey, Key: Name; Name: Text; bIsReleased, bUnlockedByDefault, bUnlockedByDefault_Switch: Bool |
| `ScoreAsset` (`/Script/MaestroGameplay`) | Sound: SoftObject; Beats: Float[]; NumInitialBeatsToSkip: Int; ApplauseTime: Float; ScoreBeats: ScoreBeat[]; ScoreDynamics: ScoreDynamics[]; ScoreInstruments: ScoreInstrument[]; ScoreCues: ScoreCue[]; HashSignature: Str |
| `ScoreBeat` | BeatIndex: Int; Tokens: Byte[]; TokenType: Byte |
| `ScoreDynamics` | DynamicsType: Enum EDynamicsType (Crescendo, Cut, Sustain); Instrument: Name; MusicianIds: Name[]; BeatIndexBegin/End: Int |
| `ScoreInstrument` / `ScoreCue` | BeatIndexBegin / BeatIndex: Int; Instrument: Name |
| `SoundCue` | graf: Attenuation → Mixer → 2× ParamCrossFade (`Roto`, `Fade`) → 2× WavePlayer (utwór i `FailMode_*`) |
| `SoundWave` | NumChannels, SampleRate, Duration, TotalSamples + natywnie: 1 format `OGG10000-1-1-1-1-1`, dane Ogg Vorbis w `.uexp` (BULKDATA_ForceInlinePayload), GUID |

Obserwacje z danych (**confirmed-static**, wartości liczbowe):
- `Beats` to mapa tempa w sekundach od początku audio, z nierównymi odstępami (np. 811 uderzeń w 238 s).
- `NumInitialBeatsToSkip` zależy od utworu (4 lub 8); `ApplauseTime` ≈ długość audio.
- `Tokens` przyjmują wartości 0–5, po 1–3 na uderzenie; `TokenType` 0 lub 2.
- Utwory podstawowej gry są w `DA_Tracks`; DLC i wydarzenia mają własne katalogi (`DA_Tracks_Barbarian`, `_Magic`, `_Fate`, `_Classical`, `_Pirate`, `_Live`, `_Christmas`) podpięte przez `ContentPackage`.

Hipotezy i blokery:
- ~~hypothesis: znaczenie wartości `Tokens`~~ → **confirmed-static (2026-12-18)**, patrz „Uzupełnienie etapu A”.
- **hypothesis / ryzyko:** `HashSignature` (32 znaki hex, różne dla każdego poziomu). Nie jest MD5 nazwy, ścieżki, tablicy `Beats`, danych chartu ani plików. Nieznane, czy gra go sprawdza. Generator **nie kopiuje** cudzej sygnatury; wpisuje własny skrót chartu. Jeśli gra odrzuci utwór, to jest pierwszy podejrzany.
- **hypothesis:** dopisanie miękkiej referencji do nakładki `DA_Tracks` wystarczy, by utwór pojawił się w menu (tak raportuje projekt społeczności dla starszego buildu).
- **ryzyko:** pola `LeaderboardTag` i `AchievementTag_FiveStars` łączą mapę z rankingami online i osiągnięciami. Generator ustawia je na pusty tag (`None`); trzeba potwierdzić w grze, że wynik custom nie trafia do rankingów.

### Uzupełnienie etapu A (2026-12-18)

Build zweryfikowany ponownie: Steam 27226664, ten sam SHA-256 EXE i archiwów.

**Enumy gestów — confirmed-static.** Odczytane z tablic refleksji w `Maestro-Win64-Shipping.exe` (pary „wskaźnik na nazwę → wartość int64”, bez uruchamiania gry):

| Enum | Wartości |
|---|---|
| `EScoreToken` | Up=0, Down=1, Left=2, Right=3, DownLeft=4, DownRight=5, Count=6 |
| `EScoreTokenType` | Normal=0, Low=1, Accent=2, Count=3 |
| `EDynamicsType` | Crescendo=0, Decrescendo=1, Sustain=2, Contain=3, Fermata=4, Cut=5, Count=6 |

Wniosek: gesty to wyłącznie tokeny kierunku na uderzeniu; „Sustain” jest typem dynamiki sekcji orkiestry, nie gestem przytrzymania — nuty `hold` pozostają nieobsługiwane. Wyszukiwanie typów poziomu trudności (`EDifficulty`, `ETrackDifficulty`) nic nie dało — poziomy to po prostu pola `TrackAsset.Easy/Medium/Hard/Expert`.

**Jak gra znajduje utwory — confirmed-static.**
1. `Maestro/Config/DefaultGame.ini`: Asset Manager skanuje `/Game` w poszukiwaniu `PrimaryAssetType="ContentPackage"` (`/Script/MaestroMeta.ContentPackage`, `bIsEditorOnly=False`); EXE zawiera komunikat „No UContentPackage found !”.
2. `ContentPackage` (`DA_Content_Maestro_Vanilla`; DLC: `DA_Content_<DLC>` z `DLCKey`, `bIsBasicContentSwitch`, `Order`) → `UnlockableLists`.
3. `UnlockableList` (`DA_Unlockables`) importuje `TrackListAsset` `DA_Tracks` (oraz batuty, dłonie, kostiumy, sale).
4. `DA_Tracks.TrackAssets` → `TrackAsset`.

`AssetRegistry.bin` (5,8 MB) zawiera tylko zasoby gry (212 wystąpień `DA_Track_`, 0 ścieżek `/Game/Mods/`). Własny `ContentPackage` w modzie nie byłby więc znaleziony przez skan (brak wpisu w rejestrze), a katalogi DLC są powiązane z uprawnieniami (`DLCKey`) — dlatego paczka **nadpisuje podstawowy `DA_Tracks`** (wszystkie wpisy zachowane) i niczego nie dodaje do DLC ani odblokowań. To ta sama metoda, którą społeczność opisała dla starszego buildu; dla 27226664 montowanie i odczyt nakładki pozostają **NOT_TESTED_IN_GAME**.

**OrchestraScoreAsset — confirmed-static.** `MusiciansScoreAssets: Map<Name, Object>` (14 instrumentów) → `WindScoreAsset` / `StringScoreAsset` / `PercussionScoreAsset` (`/Script/MaestroAnimation`) z krzywymi `CursorCurve`, `PitchCurve`, `IdleCurve`, `LookAtCurve` (CurveFloat). Zapis bajt w bajt: 48/48 po dodaniu obsługi `MapProperty`. Krzywe są zgrane z muzyką konkretnego utworu; ich semantyki nie znamy — generator nie wymyśla animacji (tryby: `reference`, `copy`, `idle`).

**Tekstury — confirmed-static.** Okładki albumów: `Texture2D` `PF_DXT1` 1024×1024; karty kompozytorów: `PF_B8G8R8A8`, 1 mipmapa w `.uexp`, `NeverStream`, `TEXTUREGROUP_UI`. Odbudowa karty z jej własnymi pikselami daje identyczne bajty (weryfikuje `SkipOffset` i offset danych mipmapy).

### Porównanie z dokumentacją społeczności (ScarVite/Maestro-Mods @ f629676)

| Temat | Starszy build (2026-08-10, wg autora) | Build 27226664 (zmierzone lokalnie) |
|---|---|---|
| Silnik / PAK | UE 4.27.2, PAK v11, bez szyfrowania i `.sig` | UE 4.27 (patch nieznany), PAK v11, bez szyfrowania, `.sig`, IoStore |
| Kompresja | — | Zlib (bez Oodle) |
| Łańcuch katalogu | `DA_Content_Maestro_Vanilla → DA_Unlockables → DA_Tracks → DA_Track_*` | to samo + skan Asset Managera `ContentPackage` (confirmed-static) |
| `TrackAsset` poziomy | miękkie ścieżki | **twarde** importy (`ObjectProperty`) |
| `NumInitialBeatsToSkip` | 8 | 4 lub 8 zależnie od utworu |
| `EScoreToken` | Up..DownRight = 0..5 | potwierdzone z refleksji EXE |
| `HashSignature` | znaczenie niepotwierdzone | jw.; nie jest MD5 nazwy/ścieżki/Beats/chartu |
| Właściwości | — | z tagami (bez `.usmap`) |
| `MaestroMapAsset` | Score, FlatScreenScore, OrchestraScore, Key, ScoringKey | + `CachedDuration`, `LeaderboardTag`, `AchievementTag_FiveStars`, `bIsReleased`, `bUnlockedByDefault(_Switch)` |
| Montowanie `~mods/*_P.pak` | działa (test autora) | **niesprawdzone** |

Kod projektu społeczności nie był kopiowany — implementacja jest własna (czytnik/pisarz PAK i pakietów w `unreal-adapter/src/pak/`).

**DoD A:** spełnione dla części statycznej — powtarzalny raport, struktura katalogu potwierdzona statycznie, lista zależności, brak ingerencji w instalację. Montowanie dodatkowych PAK: **NOT_TESTED_IN_GAME**.

## Etap B — adapter kontraktów (2026-12-18)

Moduły w `unreal-adapter/src/`: `package-reader.ts` (walidacja paczki tym samym kodem co edytor i menedżer), `game-detector.ts` (odcisk buildu, profile), `gesture-mapper.ts`, `chart-converter.ts`, `audio-converter.ts`.

- Czas: `t` z beatmapy to ms od początku pliku audio (edytor już wlicza `offsetMs` przy przyciąganiu) — **offset nie jest doliczany drugi raz**; offset przesuwa tylko siatkę uderzeń. Czas gestu w grze = `leadIn + t/1000`, `leadIn` = `NumInitialBeatsToSkip` × 60/BPM (4 uderzenia).
- `Beats` = count-in + siatka utworu + dokładny czas każdej nuty → błąd kwantyzacji 0 (test < 1 µs), wartości float32, ściśle rosnące.
- Nuty w tej samej chwili → jeden `ScoreBeat` z kilkoma tokenami (gra używa 1–3). Więcej niż 3, duplikat toru, `hold` → jawny błąd z listą nut; nic nie jest gubione po cichu.
- Profil `maestro-27226664-hypothesis-v1`: lane 0=Down(1), 1=Left(2), 2=Right(3), 3=Up(0); status **hypothesis**. Zastąpiony 2026-12-18 przez `maestro-27226664-v2` (to samo mapowanie torów, wartości tokenów potwierdzone z refleksji EXE, status `tokens-confirmed-static`).
- Audio: ffmpeg → Ogg Vorbis 48 kHz stereo z ciszą count-in i 2 s ciszy na końcu; wynik sprawdzany parserem Ogg (kanały, częstotliwość, liczba próbek).

Testy: `unreal-adapter/tests/stage-b.test.ts` — 20 PASS (bez gry, w CI).

## Etap C — testowy PAK, walidacja offline (2026-12-18)

Zależności: brak nowych pakietów npm; ffmpeg lokalny (wersja 9.1, gyan.dev). Własny pisarz PAK v11 i pakietów UE 4.27 (`unreal-adapter/src/pak/`), sprawdzony odczytem→zapisem bajt w bajt na zasobach gry.

Generator (`asset-generator.ts`, `catalog-builder.ts`) tworzy pod `/Game/Mods/MaestroCustomSongs/MCS_<id>/` na podstawie lokalnych szablonów utworu Dvořák „From the New World”:

| Zasób | Co jest własne | Co jest referencją do gry |
|---|---|---|
| `SW_*` SoundWave | Ogg, kanały, częstotliwość, długość, próbki, GUID | — |
| `Cue_*` SoundCue | oba odtwarzacze (utwór i FailMode) → nasz SoundWave, długość | tłumienie, klasa i submix dźwięku |
| `Score_*`, `Score_*_Flat_*` | Beats, count-in, aplauz, ScoreBeats, puste Dynamics/Cues, 1 ScoreInstrument, własny `HashSignature` (MD5 naszego chartu) | — |
| `Map_*` | Score/Flat, długość, klucze `MCS_*`, nazwa, **puste** tagi rankingu i osiągnięcia, odblokowane | OrchestraScore, ikona |
| `DA_Track_*` | 4 poziomy → nasze mapy, teksty (niezależne od kultury), podgląd = nasz SoundWave | OrchestraConfig, okładka, karta, LoudnessNRT |
| nakładka `DA_Tracks` | dopisane nasze utwory na końcu | wszystkie 22 oryginalne wpisy w oryginalnej kolejności |

Walidator (`validator.ts`) po zbudowaniu ponownie otwiera PAK i sprawdza: wersję/mount point/brak szyfrowania, bezpieczne i unikalne ścieżki, brak plików poza katalogiem moda i nakładką, parsowanie każdego pakietu, istnienie każdej referencji (w paczce lub w grze), zachowanie oficjalnych wpisów katalogu, rosnące `Beats`, zakresy `ScoreBeat` i tokenów, puste tagi rankingu, zgodność SoundWave z Ogg i offset danych.

### Paczka testowa

```powershell
npm run unreal:test-song
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip
```

| Pole | Wartość |
|---|---|
| ZIP | `out/mcs_test_001-1.0.0.zip`, SHA-256 `76e3026d618f10e504767ac8280bb7f66bf2c828425a8354ef326c5e9e3c2ea5`, 37 nut |
| PAK | `out/unreal-build/MaestroCustomSongs_P.pak`, SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B, 16 plików / 8 pakietów (SoundWave, SoundCue, 2× ScoreAsset, MaestroMapAsset, TrackAsset, Texture2D okładki, nakładka `DA_Tracks`) |
| Walidacja | 0 błędów; ostrzeżenia: profil gestów `tokens-confirmed-static`; NOT_TESTED_IN_GAME |
| Powtarzalność | ten sam SHA-256 z wiersza poleceń, z aplikacji (proces roboczy) i z innej ścieżki roboczej |
| Odwołania do gry | dźwiękowa infrastruktura (tłumienie, klasa, submix), orkiestra i animacje Dvořáka, analiza głośności, tabela tekstów |

Uzupełnienia 2026-12-18: własna okładka (`Texture2D` BGRA 512×512 z obrazu paczki przez ffmpeg albo proceduralna), tryby orkiestry (`reference` domyślnie, `copy`, `idle`), wejście OGG/MP3/WAV, walidacja tekstur.

Ryzyka: `HashSignature`, montowanie `~mods` w tym buildzie, animacje orkiestry z innego utworu, kolizja z innymi modami nadpisującymi `DA_Tracks` (wykrywana i blokowana przez instalator).

**DoD C:** spełnione. Stan: **NOT_TESTED_IN_GAME**.

## Etap D — przygotowany, czeka na sesję VR

[VR_TEST_GUIDE.md](VR_TEST_GUIDE.md): 12 kryteriów akceptacji, instalacja z aplikacji lub ręczna, wycofanie, diagnostyka przed/po. Do folderu gry nic nie zostało skopiowane — instalacja wymaga zgody i wykonuje ją użytkownik (przycisk **Install to Maestro**).

## Etap E — integracja z aplikacją (2026-12-18)

Kod: `unreal-adapter/src/steam.ts`, `game-installer.ts`, `song-builder.ts`, `song-states.ts`, `diagnostics.ts`, `event-log.ts`; `src/main/game-integration.ts`, `src/main/unreal-worker.ts`; zakładka **Maestro (VR)** (`src/renderer/game.ts`).

- Wykrywanie gry: rejestr Steam → `libraryfolders.vdf` → `appmanifest_2701700.acf`; na tym komputerze: `D:\Steam\steamapps\common\Maestro`, build 27226664.
- Instalacja do `Content\Paks\~mods\MaestroCustomSongs_P.pak`: tylko nasz plik (SHA-256 vs paragon w danych aplikacji), odmowa przy działającej grze, nieznanym buildzie, nieważnej paczce, obcym/zmienionym pliku i konflikcie `DA_Tracks`; kopia → weryfikacja → atomowy `rename`, dziennik transakcji, kopie poprzednich wersji (5), kopia `SaveGames` przed pierwszą instalacją, naprawa i przywracanie.
- Aplikacja: przyciski Detect Game, Install to Maestro, Rebuild Custom Songs, Launch Maestro (Steam), Repair Installation, Remove Custom Songs Mod, View Logs, przywracanie, diagnostyka; stany utworów (NOT_SUPPORTED, NEEDS_AUDIO, DISABLED, PENDING_BUILD, BUILD_FAILED, BUILT, DEPLOYED, IN_GAME_VERIFIED); włączanie/wyłączanie utworów; automatyczna przebudowa po zmianach (bez automatycznej instalacji); postęp budowania.
- Testy: `unreal-adapter/tests/stage-e.test.ts` (19, bez danych gry), `assets-audio.test.ts` (10, w tym 3 z grą); test dymny Electrona renderuje zakładkę i wykonuje prawdziwe budowanie w odizolowanym katalogu danych.

**DoD E:** spełnione poza testem w grze — instalacja/aktualizacja/usuwanie działają na sztucznej instalacji gry; ponowny test w aktualnym buildzie (VR) jest wymagany do zamknięcia M-UE.
