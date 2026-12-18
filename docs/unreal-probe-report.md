# Raport M-UE — integracja z Maestro (Unreal)

Prowadzony zgodnie z [UNREAL_INTEGRATION.md](UNREAL_INTEGRATION.md). Każdy fakt jest oznaczony jako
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
- **hypothesis:** znaczenie wartości `Tokens` (Up=0, Down=1, Left=2, Right=3, DownLeft=4, DownRight=5 — z rozpoznania starszego buildu). Zakres wartości się zgadza, semantyka niepotwierdzona.
- **hypothesis / ryzyko:** `HashSignature` (32 znaki hex, różne dla każdego poziomu). Nie jest MD5 nazwy, ścieżki, tablicy `Beats`, danych chartu ani plików. Nieznane, czy gra go sprawdza. Generator **nie kopiuje** cudzej sygnatury; wpisuje własny skrót chartu. Jeśli gra odrzuci utwór, to jest pierwszy podejrzany.
- **hypothesis:** dopisanie miękkiej referencji do nakładki `DA_Tracks` wystarczy, by utwór pojawił się w menu (tak raportuje projekt społeczności dla starszego buildu).
- **ryzyko:** pola `LeaderboardTag` i `AchievementTag_FiveStars` łączą mapę z rankingami online i osiągnięciami. Generator ustawia je na pusty tag (`None`); trzeba potwierdzić w grze, że wynik custom nie trafia do rankingów.

**DoD A:** spełnione dla części statycznej — powtarzalny raport, struktura katalogu potwierdzona statycznie, lista zależności, brak ingerencji w instalację. Montowanie dodatkowych PAK: **NOT_TESTED_IN_GAME**.

## Etap B — adapter kontraktów (2026-12-18)

Moduły w `unreal-adapter/src/`: `package-reader.ts` (walidacja paczki tym samym kodem co edytor i menedżer), `game-detector.ts` (odcisk buildu, profile), `gesture-mapper.ts`, `chart-converter.ts`, `audio-converter.ts`.

- Czas: `t` z beatmapy to ms od początku pliku audio (edytor już wlicza `offsetMs` przy przyciąganiu) — **offset nie jest doliczany drugi raz**; offset przesuwa tylko siatkę uderzeń. Czas gestu w grze = `leadIn + t/1000`, `leadIn` = `NumInitialBeatsToSkip` × 60/BPM (4 uderzenia).
- `Beats` = count-in + siatka utworu + dokładny czas każdej nuty → błąd kwantyzacji 0 (test < 1 µs), wartości float32, ściśle rosnące.
- Nuty w tej samej chwili → jeden `ScoreBeat` z kilkoma tokenami (gra używa 1–3). Więcej niż 3, duplikat toru, `hold` → jawny błąd z listą nut; nic nie jest gubione po cichu.
- Profil `maestro-27226664-hypothesis-v1`: lane 0=Down(1), 1=Left(2), 2=Right(3), 3=Up(0); status **hypothesis**.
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
| PAK | `out/unreal-build/MaestroCustomSongs_P.pak`, SHA-256 `224c8ae4cfa67615895ceaa600825eb7ba9baeb333be3420d83d5fb855644736`, 210 569 B, 14 plików / 7 pakietów |
| Walidacja | 0 błędów; ostrzeżenia: profil gestów to hipoteza; NOT_TESTED_IN_GAME |
| Raport | `out/unreal-build/build-report.json` (niecommitowany) |
| Powtarzalność | dwa budowania → identyczny SHA-256 PAK (test) |

Testy: `unreal-adapter/tests/stage-c.test.ts` + `pak-writer.test.ts` — bez gry 6 PASS (w CI), z `MAESTRO_INSTALL_DIR` dodatkowo 4 PASS (budowanie 2 utworów, powtarzalność, walidator odrzuca plik poza modem i okrojony katalog, odmowa nut hold).

Ryzyka: `HashSignature` (niezrozumiane pole — jeśli gra je weryfikuje, utwór może zostać odrzucony), montowanie `~mods` w tym buildzie, animacje orkiestry i analiza głośności pochodzą z innego utworu (nie zsynchronizują się z naszym dźwiękiem), kolizja z innymi modami nadpisującymi `DA_Tracks`.

Rollback: usunięcie `~mods\MaestroCustomSongs_P.pak`; oryginalne archiwa nie są zmieniane.

**DoD C:** spełnione — syntetyczny ZIP → zwalidowane zasoby → PAK w katalogu testowym, powtarzalny raport z odciskiem i skrótem. Stan: **NOT_TESTED_IN_GAME**.

## Etap D — przygotowany, nie wykonany

Instrukcja i lista kontrolna: [vr-test-mcs_test_001.md](vr-test-mcs_test_001.md). Właściciel: użytkownik (Windows PCVR). Do folderu gry nic nie zostało skopiowane.

## Etap E — nierozpoczęty

Wymaga wyniku D.
