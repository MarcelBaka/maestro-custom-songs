# Zgodność — buildy Maestro, formaty, mody

## Buildy gry

| Steam build | EXE SHA-256 | Silnik | Profil gestów | Status |
|---|---|---|---|---|
| 27226664 (EXE 2026-12-02) | `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | UE 4.27 (patch nieznany — zasoby zapisane bez wersji) | `maestro-27226664-v2` (tokeny potwierdzone w danych gry) | **STATIC_VERIFIED** — paczki budują się i przechodzą walidację offline; **nie zweryfikowano w VR** |
| build z 2026-08-10 (opis ScarVite/Maestro-Mods) | nieznany | UE 4.27.2 | — | nieobsługiwany: brak lokalnego pomiaru |

Każdy inny EXE → `INCOMPATIBLE_BUILD`: aplikacja nie instaluje, pozwala tylko usunąć mod. Po aktualizacji gry:

1. `npm run unreal:probe -- "<folder gry>" --hash-paks`;
2. porównać z [unreal-probe-report.md](unreal-probe-report.md) (klasy, pola, enumy, układ SoundWave/Texture2D);
3. `MAESTRO_INSTALL_DIR=<folder gry> npm test` (testy na prawdziwych zasobach, m.in. zapis bajt w bajt);
4. dopisać profil w `unreal-adapter/src/game-detector.ts` (`KNOWN_BUILDS`) — dopiero wtedy instalacja jest możliwa.

`IN_GAME_VERIFIED` wolno ustawić wyłącznie po udanym teście z [VR_TEST_GUIDE.md](VR_TEST_GUIDE.md).

## Formaty projektu (bez zmian)

`song.json`, `*.beatmap.json`, `index.json` (`formatVersion: 1`) i `.mcsproj` są niezmienione. Adapter tylko je czyta; to samo ZIP działa w edytorze, menedżerze, runtime Unity i adapterze Unreal.

| Element beatmapy | W grze | Uwagi |
|---|---|---|
| `timing.bpm` | siatka `Beats` + odliczanie (`NumInitialBeatsToSkip` = 4) | jedno BPM na utwór |
| `timing.offsetMs` | przesuwa siatkę | czasy nut są już względem audio — offset nie jest doliczany drugi raz |
| `notes[].t` | `ScoreBeat.BeatIndex` (dokładny czas: odliczanie + t/1000) | błąd kwantyzacji 0 |
| `lane` 0/1/2/3 | `EScoreToken` Down(1)/Left(2)/Right(3)/Up(0) | prezentacja do potwierdzenia w VR |
| `type: tap` | `TokenType` Normal(0) | |
| `type: hold` | **nieobsługiwany** | gra nie ma typu gestu „hold”; `EDynamicsType::Sustain` dotyczy dynamiki orkiestry — budowanie zgłasza błąd zamiast gubić nuty |
| do 3 nut naraz | 1 `ScoreBeat` z 1–3 tokenami | 4 jednocześnie → błąd |
| poziomy (`difficulties`) | `TrackAsset.Easy/Medium/Hard/Expert` | sortowane po `level`; brakujące sloty dzielą mapę sąsiedniego poziomu |
| audio OGG/MP3/WAV | SoundWave OGG 48 kHz stereo (inline) | konwersja ffmpeg; wymagany ffmpeg w PATH |
| `cover` PNG/JPG | Texture2D BGRA 512×512 | bez okładki — własna generowana grafika |

## Inne mody

- Paczka nadpisuje jeden oficjalny zasób: katalog `/Game/LEVEL/Teatro/DA_Tracks` (wszystkie oryginalne wpisy zachowane, nasze dopisane). Wszystko inne jest pod `/Game/Mods/MaestroCustomSongs/`.
- Inny mod nadpisujący `DA_Tracks` (np. paczki społeczności dodające utwory tą samą metodą) jest wykrywany jako konflikt — instalacja jest blokowana, bo silnik użyje tylko jednego katalogu.
- Pliki innych modów nie są czytane poza indeksem, nigdy nie są zmieniane ani usuwane.

## Środowisko

| Składnik | Wymaganie |
|---|---|
| System | Windows 10/11 x64 (Steam, PCVR); budowanie paczek działa też bez gogli |
| ffmpeg | w PATH (sprawdzone z 9.1) |
| Node | 22.12+ (CI: 22; lokalnie 26) |
| .NET | 8 SDK dla testów rdzenia C# |
| Unity | 6000.3.29f1 — tylko środowisko testowe runtime |
