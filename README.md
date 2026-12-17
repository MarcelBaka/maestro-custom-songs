# Maestro Custom Songs

Edytor beatmap, menedżer modów i runtime referencyjny dla własnych utworów do Maestro. Specyfikacja: [SPEC.md](SPEC.md).

## Status integracji z grą

Badany build Maestro (Steam app 2701700, build **27226664**) działa na **Unreal Engine 4.27** (PCVR, OpenXR/OpenVR) — szczegóły w [unity-plugin/docs/game-builds.md](unity-plugin/docs/game-builds.md).

- **Unity jest środowiskiem testowym**, nie celem integracji: scena referencyjna sprawdza, że paczki z `CustomSongs/` ładują się i grają względem zegara DSP.
- Utwory **nie pojawiają się jeszcze w grze**. Działający adapter Unreal to osobny kamień milowy (SPEC §7, M-UE). Istnieje udokumentowana ścieżka PAK dla poprzedniego buildu Maestro; zgodność z 27226664 wymaga weryfikacji. Preferujemy analizę i generator PAK, a UE4SS tylko w razie potrzeby. Do czasu potwierdzenia aktywny jest wyłącznie `NullGameAdapter`; żadnych patchy.
- **Następne zadanie dla Claude Code: [docs/UNREAL_INTEGRATION.md](docs/UNREAL_INTEGRATION.md)** — źródła, analiza buildu, adapter beatmap, PAK, test PCVR i integracja z menedżerem. Zacznij od etapu A.
- Odwzorowanie torów/nut na gesty dyrygenckie zostanie ustalone dopiero po potwierdzeniu kontraktu gry. Formaty `song.json`, `*.beatmap.json`, `index.json` i projekty `.mcsproj` pozostają kompatybilne.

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

## Uruchomienie

```powershell
npm install
npm start                 # aplikacja Electron
npm run typecheck
npm test                  # vitest: kontrakty, ZIP, eksport, menedżer, edycja
npm run test:dotnet       # xUnit: walidator C#, biblioteka, harmonogram DSP, integracja
npm run smoke             # Electron: dekodowanie i odtwarzanie OGG/MP3/WAV, waveform, metronom, cofanie
npm run pipeline          # eksport → instalacja z lokalnego indeksu → dotnet → Unity PlayMode
```

CI (GitHub Actions, `.github/workflows/ci.yml`) uruchamia typecheck, testy i build desktopu oraz testy rdzenia C# na Windows.

`npm run pipeline -- --skip-unity` pomija Unity. Edytor Unity jest szukany w `C:\Program Files\Unity\Hub\Editor\<wersja z ProjectVersion.txt>` albo w `UNITY_EXE`. Pipeline kopiuje projekt Unity do `%TEMP%\mcs-unity`, bo głębokie ścieżki przekraczają MAX_PATH.

Test na prawdziwej instalacji gry: ustaw `MAESTRO_INSTALL_DIR` i uruchom `npm run test:dotnet`.

## Indeks GitHub

Menedżer czyta `index.json` (schemat `schemas/index.schema.json`) z adresu ustawionego w zakładce „Menedżer modów” albo w `MCS_INDEX_URL`. Paczki to zasoby wydań (`<id>-<wersja>.zip` i `-noaudio.zip`) z SHA-256 i rozmiarem w indeksie. Publikacja na GitHubie nie jest częścią tego repozytorium.
