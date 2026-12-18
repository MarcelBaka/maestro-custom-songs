# RAPORT — integracja własnych utworów z Maestro (M-UE)

**Ostatnia aktualizacja:** 2026-12-18 · gałąź `feature/unreal-integration`

## Stan w skrócie

| Etap | Stan |
|---|---|
| A — rozpoznanie buildu 27226664 | ✅ statycznie (bez uruchamiania gry) |
| B — adapter beatmap i gestów | ✅ |
| C — generator zasobów i PAK, walidacja offline | ✅ paczka `mcs_test_001` zbudowana i zwalidowana |
| D — test w goglach VR | ⏳ **przygotowany, oczekuje na sesję** ([docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md)) |
| E — integracja z aplikacją | ✅ zakładka Maestro (VR), instalator z transakcjami; nie uruchomiony na prawdziwej grze (wymaga zgody) |

Integracja **nie jest oznaczona jako działająca**: build 27226664 ma status `COMPATIBLE_STATIC`, nie `IN_GAME_VERIFIED`.

## Wykonane zadania

1. **Analiza gry (A):** PAK v11, bez szyfrowania/`.sig`/IoStore, Zlib, właściwości z tagami; własny czytnik i pisarz zweryfikowany bajt w bajt na zasobach gry (ScoreAsset 364/364, MaestroMapAsset 186/186, SoundCue 51/51, SoundWave 157/157, OrchestraScoreAsset 48/48, TrackListAsset, ContentPackage, LoudnessNRT, OrchestraConfigAsset). Enumy gestów odczytane z refleksji EXE. Łańcuch katalogu `ContentPackage → UnlockableList → DA_Tracks → TrackAsset → MaestroMapAsset → ScoreAsset → SoundCue → SoundWave` potwierdzony. AssetRegistry, OrchestraScore, tekstury, odliczanie i audio opisane w [docs/unreal-probe-report.md](docs/unreal-probe-report.md) z porównaniem do starszego buildu (ScarVite/Maestro-Mods).
2. **Adapter (B):** konwersja beatmap do IR (dokładne indeksy uderzeń, offset liczony raz, odliczanie 4 uderzenia, zakończenie i aplauz), profil gestów `maestro-27226664-v2` (lane 0=Down, 1=Left, 2=Right, 3=Up), jawne odrzucanie nut hold i >3 nut naraz.
3. **Generator (C):** SoundWave (OGG 48 kHz stereo z OGG/MP3/WAV przez ffmpeg), SoundCue, ScoreAsset VR i płaski, MaestroMapAsset (puste tagi rankingu/osiągnięć), TrackAsset, okładka Texture2D (z paczki lub generowana), OrchestraScoreAsset (tryby reference/copy/idle), nakładka `DA_Tracks`, PAK v11, walidator referencji, ścieżek, chartów, audio i tekstur.
4. **Instalator i aplikacja (E):** wykrywanie Steam, status zgodności, instalacja do `~mods` (tylko własny plik, atomowo, z dziennikiem, kopiami, naprawą, przywracaniem, kopią zapisów), wykrywanie konfliktów z innymi modami i aktualizacji gry, przyciski Detect Game / Install to Maestro / Rebuild Custom Songs / Launch Maestro / Repair Installation / Remove Custom Songs Mod / View Logs, włączanie/wyłączanie utworów, automatyczna przebudowa (bez instalacji), postęp, logi i paczka diagnostyczna.
5. **Testy, dokumentacja, CI:** nowe testy jednostkowe/integracyjne/regresyjne (niżej); dokumenty README, SPEC, UNREAL_INTEGRATION, unreal-probe-report, VR_TEST_GUIDE, TROUBLESHOOTING, COMPATIBILITY; CI (GitHub Actions) obejmuje nowe testy automatycznie (testy wymagające gry są w CI pomijane).

## Wyniki testów (uruchomione 2026-12-18)

| Polecenie | Wynik |
|---|---|
| `npm run typecheck` | bez błędów |
| `npm test` (tryb CI, bez gry) | **194 PASS**, 7 pominiętych (wymagają `MAESTRO_INSTALL_DIR`), 11 plików |
| `MAESTRO_INSTALL_DIR=D:\Steam\steamapps\common\Maestro npm test` | **201/201 PASS** |
| `npm run build` | OK |
| `npm run test:dotnet` | 93 PASS, 2 pominięte (zmienne środowiskowe — bez zmian) |
| `npm run smoke` (Electron, odizolowany katalog danych) | OK: edytor + zakładka Maestro (VR) + prawdziwe budowanie paczki z aplikacji (stan „zbudowany”) |
| `npm run unreal:build` (mcs_test_001) | `BUILT — NOT_TESTED_IN_GAME`, 0 błędów walidacji |
| Test w VR | **NOT_RUN** |
| `npm run pipeline` (Unity PlayMode) | nie uruchamiany ponownie — runtime Unity niezmieniony |

Pokrycie nowych testów: wykrywanie Steam i buildu, konwersja beatmap, mapowanie gestów, synchronizacja (czas = odliczanie + t), audio OGG/MP3/WAV, generowanie zasobów i okładek, PAK, walidacja referencji (w tym zepsuty katalog i plik poza modem), wiele utworów, aktualizacja/przywracanie/usuwanie, brak audio, uszkodzone paczki, konflikty ID i z obcymi modami, przerwane transakcje (każdy krok), naprawa, aktualizacja gry przez Steam, ścieżki ze spacjami i polskimi znakami.

## Paczka testowa

| | |
|---|---|
| ZIP | `out/mcs_test_001-1.0.0.zip` — SHA-256 `76e3026d618f10e504767ac8280bb7f66bf2c828425a8354ef326c5e9e3c2ea5` |
| PAK | `out/unreal-build/MaestroCustomSongs_P.pak` — SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B |
| Docelowo | `D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods\` (jeszcze nie skopiowano) |

## Potwierdzone informacje o grze (lokalnie, statycznie)

Steam 2701700 / build 27226664, EXE `da03c161…9d816839`, UE 4.27; PAK v11 Zlib bez szyfrowania i podpisów; katalog przez Asset Manager (`ContentPackage`); `TrackAsset` z twardymi referencjami do 4 poziomów; `EScoreToken` Up=0…DownRight=5, `EScoreTokenType` Normal/Low/Accent; `NumInitialBeatsToSkip` 4 lub 8; SoundWave z OGG inline 48 kHz stereo; brak logów gry w `%LOCALAPPDATA%\Maestro\Saved\Logs`.

## Do weryfikacji (wymaga gry/gogli)

1. Czy gra montuje `~mods/*_P.pak` w tym buildzie.
2. Czy menu czyta nakładkę `DA_Tracks` i pokazuje utwór.
3. Czy gra akceptuje własny `HashSignature` (znaczenie pola nieznane).
4. Prezentacja gestów (kierunki, moment pojawienia się) i synchronizacja z audio.
5. Czy wyniki własnych utworów nie trafiają do rankingów (tagi puste; zalecany tryb offline Steam).
6. Zachowanie animacji orkiestry (pożyczone z innego utworu).

## Wykryte problemy i decyzje

- Repak/FModel/UModel/UE4SS nie były potrzebne — własne narzędzia odczytują i zapisują format gry; niczego nie pobierano z internetu.
- Własny `ContentPackage` nie zostałby wykryty (brak wpisu w AssetRegistry) → nakładka podstawowego `DA_Tracks` (oryginalne wpisy zachowane, DLC i odblokowania nietknięte).
- Animacji muzyków nie generujemy (nieznana semantyka krzywych) — tryb `reference` domyślnie.
- Konflikt z innym modem nadpisującym `DA_Tracks` blokuje instalację (silnik użyje tylko jednego katalogu).
- Długie nuty (hold) nieobsługiwane do czasu potwierdzenia mechaniki — budowanie podaje listę nut.

## Zmienione pliki (gałąź względem `main`)

- `unreal-adapter/src/` — `pak/` (reader, uasset, properties, package, hashes, writer), `game-detector`, `catalog-probe`, `game-assets`, `gesture-mapper`, `chart-converter`, `audio-converter`, `package-reader`, `asset-generator`, `texture-generator`, `catalog-builder`, `validator`, `pak-builder`, `song-builder`, `song-states`, `game-installer`, `steam`, `diagnostics`, `event-log`
- `unreal-adapter/tests/` — `stage-b`, `stage-c`, `stage-e`, `pak-writer`, `assets-audio`
- `src/main/game-integration.ts`, `src/main/unreal-worker.ts`, `src/main/main.ts`, `src/preload/preload.ts`, `src/shared/api.ts`, `src/renderer/{game.ts,index.ts,index.html,styles.css,mods.ts,smoke.ts}`
- `scripts/{unreal-probe,unreal-build,make-test-song}.ts`, `scripts/build.mjs`, `package.json`, `tsconfig.json`, `vitest.config.mts`
- `README.md`, `SPEC.md`, `RAPORT.md`, `docs/{UNREAL_INTEGRATION,unreal-probe-report,VR_TEST_GUIDE,TROUBLESHOOTING,COMPATIBILITY}.md`, `unity-plugin/docs/game-builds.md`

Bez zmian: formaty danych, edytor, menedżer modów, runtime Unity i `NullGameAdapter`. Do repozytorium nie trafiły żadne zasoby gry (paczki i raporty są w ignorowanym `out/`).

## Instrukcja dla użytkownika

1. `npm install` (jeśli nie było), `npm start`.
2. Menedżer modów → zainstaluj `out/mcs_test_001-1.0.0.zip` (lub `npm run unreal:test-song`, by go wygenerować).
3. Maestro (VR) → **Detect Game** → **Rebuild Custom Songs** → **Install to Maestro** (gra zamknięta; potwierdzasz w oknie) → **Zbierz diagnostykę**.
4. **Launch Maestro**, przejdź listę z [docs/VR_TEST_GUIDE.md](docs/VR_TEST_GUIDE.md), zbierz diagnostykę ponownie.
5. Wycofanie: **Remove Custom Songs Mod**.

## Kolejne kroki

1. Sesja VR wg przewodnika (użytkownik) → wyniki 12 kryteriów + diagnostyka.
2. Przy PASS: status `IN_GAME_VERIFIED` dla 27226664, profil gestów `verified-in-game`, zamknięcie D16.
3. Przy FAIL: zawężenie przyczyny (tryby orkiestry, `HashSignature`), ewentualnie sesja diagnostyczna UE4SS — po osobnej zgodzie.
4. Później: mechanika długich nut, własne animacje orkiestry, podgląd fragmentu utworu (preview) zamiast całego pliku.
