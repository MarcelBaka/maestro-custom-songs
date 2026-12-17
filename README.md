# Maestro Custom Songs

Edytor beatmap, menedżer modów i runtime dla własnych utworów do Maestro. Specyfikacja: [SPEC.md](SPEC.md).

| Katalog | Zawartość |
|---|---|
| `schemas/` | 3 schematy JSON (song, beatmap, index) — źródło prawdy |
| `fixtures/contracts/` | wspólne przypadki walidacji dla TS i C# (`cases.json`) |
| `fixtures/audio/` | syntetyczne próbki OGG/MP3/WAV (`npm run fixtures:audio`, wymaga ffmpeg) |
| `src/core/` | walidator, ZIP (bezpieczne ścieżki), eksport, menedżer modów z transakcjami |
| `src/main`, `src/preload`, `src/renderer` | aplikacja Electron (edytor + menedżer) |
| `unity-plugin/package/` | biblioteka C# `Maestro.CustomSongs` jako pakiet Unity (bez zależności) |
| `unity-plugin/dotnet/` | projekt .NET tej biblioteki i testy xUnit |
| `unity-plugin/unity/` | projekt Unity ze sceną testową i testami PlayMode |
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

`npm run pipeline -- --skip-unity` pomija Unity. Edytor Unity jest szukany w `C:\Program Files\Unity\Hub\Editor\<wersja z ProjectVersion.txt>` albo w `UNITY_EXE`. Pipeline kopiuje projekt Unity do `%TEMP%\mcs-unity`, bo głębokie ścieżki przekraczają MAX_PATH.

Test na prawdziwej instalacji gry: ustaw `MAESTRO_INSTALL_DIR` i uruchom `npm run test:dotnet`.

## Indeks GitHub

Menedżer czyta `index.json` (schemat `schemas/index.schema.json`) z adresu ustawionego w zakładce „Menedżer modów” albo w `MCS_INDEX_URL`. Paczki to zasoby wydań (`<id>-<wersja>.zip` i `-noaudio.zip`) z SHA-256 i rozmiarem w indeksie. Publikacja na GitHubie nie jest częścią tego repozytorium.
