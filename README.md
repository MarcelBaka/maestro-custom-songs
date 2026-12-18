# Maestro Custom Songs

Edytor beatmap, menedżer modów i runtime referencyjny dla własnych utworów do Maestro. Specyfikacja: [SPEC.md](SPEC.md).

## Status integracji z grą

Badany build Maestro (Steam app 2701700, build **27226664**) działa na **Unreal Engine 4.27** (PCVR) — szczegóły w [docs/unreal-probe-report.md](docs/unreal-probe-report.md) i [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

- **Gotowe, niezweryfikowane w VR:** aplikacja buduje z zainstalowanych utworów paczkę `MaestroCustomSongs_P.pak` (własne zasoby UE 4.27: SoundWave, SoundCue, ScoreAsset, MaestroMapAsset, TrackAsset, okładka, nakładka katalogu `DA_Tracks`), waliduje ją offline i instaluje do `Content/Paks/~mods` gry — z kopiami, odzyskiwaniem i blokadą przy działającej grze. Oryginalne pliki gry nie są zmieniane.
- **Do potwierdzenia w goglach:** czy gra montuje paczkę, pokazuje utwór i poprawnie go odtwarza — [docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md). Do tego czasu integracja jest oznaczona jako eksperymentalna (`COMPATIBLE_STATIC`).
- Mapowanie torów: lane 0=Down, 1=Left, 2=Right, 3=Up (wartości tokenów odczytane z gry). Nuty hold nie są obsługiwane (gra nie ma gestu przytrzymania) — budowanie zgłasza je zamiast gubić.
- **Unity jest środowiskiem testowym** runtime, nie częścią gry; `NullGameAdapter` w C# pozostaje bez zmian.
- Formaty `song.json`, `*.beatmap.json`, `index.json` i projekty `.mcsproj` są niezmienione.

Postęp i wyniki testów: [RAPORT.md](RAPORT.md). Problemy: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Maestro (VR) — szybki start

1. **Menedżer modów:** zainstaluj utwory (z indeksu lub ZIP). Wymagany ffmpeg w PATH.
2. **Maestro (VR):** **Detect Game** → **Rebuild Custom Songs** → **Install to Maestro** (gra zamknięta) → **Launch Maestro**.
3. Wycofanie: **Remove Custom Songs Mod**; problemy: **Repair Installation**, **View Logs**, **Zbierz diagnostykę**.

## Zasady menedżera

- Zmienia tylko utwory, które sam zainstalował (poprawny `.install.json` zgodny z `song.json` i nazwą katalogu). Utwory dodane ręcznie są widoczne jako „Dodany ręcznie” i nie da się ich nadpisać, zaktualizować ani usunąć z aplikacji (`E_INSTALL_CONFLICT`).
- Aktualizacja do wydania bez audio przenosi dotychczasowy plik, jeśli jego SHA-256 pasuje; w przeciwnym razie prosi o „Wskaż audio do aktualizacji” i nie rusza zainstalowanej wersji.
- Zapisy w `CustomSongs/` są wykonywane pod wspólną blokadą (`CustomSongs/.lock`); odświeżanie listy tylko czyta.

| Katalog | Zawartość |
|---|---|
| `schemas/` | 3 schematy JSON (song, beatmap, index) — źródło prawdy |
| `fixtures/contracts/` | wspólne przypadki walidacji dla TS i C# (`cases.json`) |
| `fixtures/audio/` | syntetyczne próbki OGG/MP3/WAV (`npm run fixtures:audio`, wymaga ffmpeg) |
| `src/core/` | walidator, ZIP (bezpieczne ścieżki), eksport, menedżer modów z transakcjami |
| `src/main`, `src/preload`, `src/renderer` | aplikacja Electron (edytor + menedżer) |
| `unity-plugin/package/` | biblioteka C# `Maestro.CustomSongs` jako pakiet Unity (bez zależności) |
| `unity-plugin/dotnet/` | projekt .NET tej biblioteki i testy xUnit |
| `unity-plugin/unity/` | projekt Unity — środowisko testowe: scena referencyjna i testy PlayMode |
| `unity-plugin/docs/game-builds.md` | rozpoznanie buildu gry (Etap 5) |
| `unreal-adapter/` | adapter Unreal: czytnik/pisarz PAK i pakietów UE 4.27, konwersja beatmap i audio, generator zasobów, walidator, instalator gry, wykrywanie Steam |
| `docs/` | plan M-UE, raport rozpoznania, przewodnik testu VR, zgodność, rozwiązywanie problemów |

## Uruchomienie

```powershell
npm install
npm start                 # aplikacja Electron
npm run typecheck
npm test                  # vitest: kontrakty, ZIP, eksport, menedżer, edycja
npm run test:dotnet       # xUnit: walidator C#, biblioteka, harmonogram DSP, integracja
npm run smoke             # Electron: dekodowanie i odtwarzanie OGG/MP3/WAV, waveform, metronom, cofanie
npm run pipeline          # eksport → instalacja z lokalnego indeksu → dotnet → Unity PlayMode
npm run unreal:probe -- "D:\Steam\steamapps\common\Maestro"            # rozpoznanie buildu gry (tylko odczyt)
npm run unreal:test-song                                                 # syntetyczny utwór mcs_test_001
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip   # PAK do out/unreal-build
```

Testy adaptera na prawdziwych zasobach gry: ustaw `MAESTRO_INSTALL_DIR` przed `npm test` (bez tej zmiennej te testy są pomijane — tak działa CI).

CI (GitHub Actions, `.github/workflows/ci.yml`) uruchamia typecheck, testy i build desktopu oraz testy rdzenia C# na Windows.

`npm run pipeline -- --skip-unity` pomija Unity. Edytor Unity jest szukany w `C:\Program Files\Unity\Hub\Editor\<wersja z ProjectVersion.txt>` albo w `UNITY_EXE`. Pipeline kopiuje projekt Unity do `%TEMP%\mcs-unity`, bo głębokie ścieżki przekraczają MAX_PATH.

Test na prawdziwej instalacji gry: ustaw `MAESTRO_INSTALL_DIR` i uruchom `npm run test:dotnet`.

## Indeks GitHub

Menedżer czyta `index.json` (schemat `schemas/index.schema.json`) z adresu ustawionego w zakładce „Menedżer modów” albo w `MCS_INDEX_URL`. Paczki to zasoby wydań (`<id>-<wersja>.zip` i `-noaudio.zip`) z SHA-256 i rozmiarem w indeksie. Publikacja na GitHubie nie jest częścią tego repozytorium.
