# Maestro Custom Songs — specyfikacja

Status: wersja robocza 1.0 (2026-12-17). Odtworzona z polecenia zadania, bo repozytorium nie miało wcześniej SPEC.md.
Każda decyzja dopisana tutaj, a niezawarta w poleceniu, jest oznaczona **[decyzja]**.

## 1. Cel

Narzędzia do tworzenia, dystrybucji i odtwarzania własnych utworów (custom songs) dla gry Maestro:

1. **Edytor beatmap** (Electron, TypeScript) — import audio, edycja nut, eksport paczki ZIP.
2. **Menedżer modów** (ta sama aplikacja, zakładka „Mody”) — indeks na GitHubie, instalacja, aktualizacja, usuwanie.
3. **Runtime** (C#, Unity) — odczyt `CustomSongs/` i odtwarzanie mapy względem zegara DSP.
4. **Integracja z grą** — adapter wpinający runtime w grę; domyślnie `NullGameAdapter`.

## 2. Kontrakty danych

Trzy schematy JSON Schema (draft 2020-12) w `schemas/`. Są jedynym źródłem prawdy dla obu implementacji.

| Schemat | Plik w paczce / źródło | Opis |
|---|---|---|
| `song.schema.json` | `song.json` w katalogu głównym ZIP | manifest utworu |
| `beatmap.schema.json` | `<difficulty>.beatmap.json` | timing i nuty jednego poziomu |
| `index.schema.json` | `index.json` w repozytorium GitHub | katalog utworów do pobrania |

Reguły semantyczne (poza schematem), wspólne dla TS i C#:

- `S1` nuty posortowane rosnąco po `t`, bez duplikatów `(t, lane)`;
- `S2` nuta `hold` ma `durationMs > 0`, nuta `tap` nie ma `durationMs`;
- `S3` `t + (durationMs ?? 0) <= audio.durationMs` — nuta poza końcem utworu blokuje eksport i instalację;
- `S4` każdy plik wskazany w manifeście (`difficulties[].file`) istnieje w paczce; identyfikatory poziomów są unikalne;
- `S5` jeśli plik audio jest w paczce, jego SHA-256 równa się `audio.sha256`.

Wspólne dane testowe: `fixtures/contracts/cases.json` (lista przypadków: plik, schemat, oczekiwany wynik, kod błędu). Testy TS i C# przechodzą po tej samej liście i muszą dawać identyczne werdykty.

Kody błędów: `E_SCHEMA`, `E_NOTES_UNSORTED`, `E_NOTE_DUPLICATE`, `E_HOLD_DURATION`, `E_NOTE_PAST_END`, `E_MISSING_FILE`, `E_DUPLICATE_DIFFICULTY`, `E_AUDIO_HASH`, `E_UNSAFE_PATH`.

## 3. Paczka utworu (ZIP)

- Płaska struktura: wszystkie pliki w katalogu głównym, brak podkatalogów **[decyzja]**.
- Zawartość: `song.json`, pliki `*.beatmap.json`, opcjonalnie plik audio (`.ogg`, `.mp3`, `.wav`), opcjonalnie okładka (`.png`, `.jpg`).
- Dwa warianty eksportu: `<id>-<version>.zip` (z audio) i `<id>-<version>-noaudio.zip` (bez audio — użytkownik uzupełnia audio lokalnie, weryfikowane przez `audio.sha256`).
- Obie wersje muszą przejść walidację tym samym kodem, który wykonuje menedżer przed instalacją.

## 4. Edytor (Etapy 1–2)

- Import OGG, MP3, WAV; dekodowanie i odtwarzanie przez Web Audio API (play, pauza, stop, przewijanie).
- Projekt `.mcsproj` (JSON): zapis i ponowne otwarcie bez utraty danych; ścieżka audio względna do projektu, gdy to możliwe.
- Waveform na Canvas z siatką beatów, nutami i znacznikiem pozycji.
- BPM, offset, snap (1, 2, 3, 4, 6, 8, 12, 16 podziałów na beat), 4 tory (lane 0–3) **[decyzja]**.
- Edycja nut: klik dodaje tap, Alt+klik dodaje hold o długości jednego snapu, prawy klik usuwa; cofanie/ponawianie (Ctrl+Z / Ctrl+Y).
- Metronom i hitsound syntetyzowane w Web Audio, planowane z wyprzedzeniem względem `AudioContext.currentTime`.
- Eksport ZIP z audio i bez audio; eksport blokowany przy dowolnym błędzie walidacji (w szczególności `E_NOTE_PAST_END`).

## 5. Menedżer modów (Etap 3)

- Indeks: URL `index.json` (domyślnie surowy plik z repozytorium GitHub); cache w katalogu danych aplikacji z `ETag`, TTL 1 h, tryb offline korzysta z cache.
- Wyszukiwanie po tytule, artyście, autorze mapy i tagach; bez rozróżniania wielkości liter i polskich znaków diakrytycznych.
- Instalacja z indeksu (pobranie → **SHA-256 paczki przed rozpakowaniem** → walidacja → transakcja) i z lokalnego ZIP.
- Aktualizacja: porównanie semver z indeksem i instalacja nowszej wersji w transakcji.
- Uzupełnianie audio: dla paczki bez audio użytkownik wskazuje plik; SHA-256 musi równać się `audio.sha256`.
- Usuwanie utworu.
- Adresy `http://` dozwolone tylko dla hostów loopback (serwer testowy); poza tym wyłącznie `https://`.

### 5.1 Zabezpieczenia ścieżek

Każdy wpis ZIP jest odrzucany (`E_UNSAFE_PATH`), gdy: jest ścieżką bezwzględną lub zawiera literę dysku, zawiera `..`, `/` lub `\` (paczka jest płaska), zawiera `:` lub znak kontrolny, kończy się kropką lub spacją, ma nazwę zarezerwowaną w Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`), jest dowiązaniem symbolicznym, zaczyna się od kropki (plik ukryty — nazwy z kropką są zarezerwowane dla menedżera, np. `.install.json`), ma niedozwolone rozszerzenie, duplikuje inną nazwę bez względu na wielkość liter. Limity: 64 wpisy, 50 MB na plik nieaudio, 512 MB łącznie, współczynnik kompresji ≤ 200. Ścieżka docelowa po `resolve` musi leżeć wewnątrz katalogu stagingu. Identyfikator utworu jest walidowany wzorcem przed użyciem jako nazwy katalogu.

### 5.2 Transakcje i odzyskiwanie

Układ: `CustomSongs/<id>/`, `CustomSongs/.staging/<tx>/`, `CustomSongs/.backup/<tx>/`, `CustomSongs/.tx/<tx>.json`.

1. `prepared`: rozpakowanie i walidacja w `.staging/<tx>`; zapis paragonu `.install.json` z `txId`.
2. `swapping` (dziennik zapisany przed jakąkolwiek zmianą nazwy): `<id>` → `.backup/<tx>`, następnie `.staging/<tx>` → `<id>`.
3. `committed`: usunięcie `.backup/<tx>` i dziennika.

Odzyskiwanie przy starcie menedżera i przed każdą operacją:
- `prepared` → usuń staging i dziennik;
- `swapping`, gdy `<id>` istnieje, jest poprawny i jego paragon ma ten `txId` → zatwierdź (usuń backup);
- `swapping` w pozostałych przypadkach → usuń niepełny `<id>` i przywróć `.backup/<tx>` → `<id>`.

Runtime pomija katalogi zaczynające się od kropki.

## 6. Runtime Unity (Etap 4)

- Biblioteka `Maestro.CustomSongs` (C#, netstandard2.1, bez zależności zewnętrznych) jest współdzielona przez testy `dotnet test` i pakiet Unity.
- Skan `CustomSongs/`: walidacja tymi samymi regułami co TS; utwory niepoprawne lub bez audio są raportowane, a nie ładowane.
- Audio ładowane przez `UnityWebRequestMultimedia.GetAudioClip` z poprawnie zakodowanym URI `file://` (spacje, polskie znaki).
- Odtwarzanie: `AudioSource.PlayScheduled(dspStart)`; pozycja = `AudioSettings.dspTime - dspStart`; nuty zgłaszane przez `NoteScheduler` na podstawie tej pozycji.

## 7. Integracja z grą (Etap 5)

- Interfejs `IGameAdapter`; domyślny `NullGameAdapter` nic nie modyfikuje.
- Patche Harmony mogą być aktywne tylko dla kompilacji wpisanej do rejestru zweryfikowanych buildów (SHA-256 pliku wykonywalnego + backend + wersja loadera + potwierdzone sygnatury). Pusty rejestr = brak patchy.
- Wyniki rozpoznania gry: `unity-plugin/docs/game-builds.md`.

## 8. Definition of Done

| # | Kryterium | Etap |
|---|---|---|
| D1 | Trzy schematy JSON istnieją; walidatory TS i C# dają te same werdykty na `fixtures/contracts/cases.json` | 1 |
| D2 | Aplikacja Electron uruchamia się, importuje OGG/MP3/WAV i odtwarza przez Web Audio | 1 |
| D3 | Projekt zapisany i ponownie otwarty jest identyczny | 2 |
| D4 | Waveform, BPM, offset, snap, edycja nut, cofanie, metronom, hitsound działają | 2 |
| D5 | Eksport z audio i bez audio przechodzi walidację; nuta poza końcem blokuje eksport | 2 |
| D6 | Wyszukiwanie, cache indeksu, instalacja z indeksu i z ZIP, aktualizacja, uzupełnianie audio, usuwanie | 3 |
| D7 | SHA-256 sprawdzany przed rozpakowaniem; złośliwe ścieżki odrzucane | 3 |
| D8 | Przerwana aktualizacja pozwala odzyskać działającą wersję | 3 |
| D9 | Runtime odczytuje ZIP wyeksportowany przez edytor i zainstalowany przez menedżer, także ze ścieżki ze spacjami i polskimi znakami | 4 |
| D10 | Scena testowa odtwarza mapę względem zegara DSP | 4 |
| D11 | `game-builds.md` opisuje build gry; patche aktywne wyłącznie dla zweryfikowanego buildu, w przeciwnym razie `NullGameAdapter` | 5 |
| D12 | `npm run typecheck`, `npm test`, `dotnet test` przechodzą | wszystkie |
