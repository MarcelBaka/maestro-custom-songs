# Maestro Custom Songs — specyfikacja

Status: wersja robocza 1.3 (2026-12-18). 1.0 odtworzono z polecenia zadania; 1.1 uwzględnia przegląd commita 3e41e69
(własność katalogów, aktualizacja bez audio) i ustalenie, że badany build gry działa na Unreal Engine 4.27. 1.2 doprecyzowuje plan M-UE: PAK jako kandydat pierwszego wyboru, UE4SS opcjonalnie. 1.3 opisuje zaimplementowany adapter i instalację w grze (§7, §7.1).
Każda decyzja dopisana tutaj, a niezawarta w poleceniu, jest oznaczona **[decyzja]**.

## 1. Cel

Narzędzia do tworzenia, dystrybucji i odtwarzania własnych utworów (custom songs) dla gry Maestro:

1. **Edytor beatmap** (Electron, TypeScript) — import audio, edycja nut, eksport paczki ZIP.
2. **Menedżer modów** (ta sama aplikacja, zakładka „Mody”) — indeks na GitHubie, instalacja, aktualizacja, usuwanie.
3. **Runtime referencyjny** (C#, Unity) — **środowisko testowe**, nie część gry: odczyt `CustomSongs/` i odtwarzanie mapy względem zegara DSP, żeby sprawdzać paczki niezależnie od gry.
4. **Integracja z grą** — osobny kamień milowy (§7). Badany build Maestro (Steam 27226664) działa na **Unreal Engine 4.27**, więc integracja wymaga adaptera Unreal; do tego czasu obowiązuje `NullGameAdapter`.

Kontrakty (§2) są niezależne od silnika: projekty `.mcsproj` i paczki oparte na `song.json`, `*.beatmap.json` i `index.json` (`formatVersion: 1`) pozostają ważne bez zmian, także po dodaniu adaptera Unreal.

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
- Menedżer zmienia wyłącznie katalogi, które sam zainstalował (§5.3); aktualizacja nie może zostawić utworu bez działającego audio (§5.4).
- Adresy `http://` dozwolone tylko dla hostów loopback (serwer testowy); poza tym wyłącznie `https://`.

### 5.1 Zabezpieczenia ścieżek

Każdy wpis ZIP jest odrzucany (`E_UNSAFE_PATH`), gdy: jest ścieżką bezwzględną lub zawiera literę dysku, zawiera `..`, `/` lub `\` (paczka jest płaska), zawiera `:` lub znak kontrolny, kończy się kropką lub spacją, ma nazwę zarezerwowaną w Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`), jest dowiązaniem symbolicznym, zaczyna się od kropki (plik ukryty — nazwy z kropką są zarezerwowane dla menedżera, np. `.install.json`), ma niedozwolone rozszerzenie, duplikuje inną nazwę bez względu na wielkość liter. Limity: 64 wpisy, 50 MB na plik nieaudio, 512 MB łącznie, współczynnik kompresji ≤ 200. Ścieżka docelowa po `resolve` musi leżeć wewnątrz katalogu stagingu. Identyfikator utworu jest walidowany wzorcem przed użyciem jako nazwy katalogu.

### 5.2 Transakcje i odzyskiwanie

Układ: `CustomSongs/<id>/`, `CustomSongs/.staging/<tx>/`, `CustomSongs/.backup/<tx>/`, `CustomSongs/.tx/<tx>.json`.

1. `prepared`: rozpakowanie i walidacja w `.staging/<tx>`; zapis paragonu `.install.json` z `txId`.
2. `swapping` (dziennik zapisany przed jakąkolwiek zmianą nazwy): `<id>` → `.backup/<tx>`, następnie `.staging/<tx>` → `<id>`.
3. `committed`: usunięcie `.backup/<tx>` i dziennika.

Odzyskiwanie przy starcie menedżera i na początku każdej operacji zapisu — zawsze pod blokadą z §5.3 (nigdy podczas odświeżania listy):
- `prepared` → usuń staging i dziennik;
- `swapping`, gdy `<id>` istnieje, jest poprawny i jego paragon ma ten `txId` → zatwierdź (usuń backup);
- `swapping` w pozostałych przypadkach → usuń niepełny `<id>` i przywróć `.backup/<tx>` → `<id>`.

Runtime pomija katalogi zaczynające się od kropki.

### 5.3 Własność katalogów i blokada

Katalog `CustomSongs/<id>/` jest **zarządzany** przez aplikację tylko wtedy, gdy zawiera poprawny `.install.json` (wszystkie pola paragonu) oraz identyfikator z paragonu, identyfikator z `song.json` i nazwa katalogu są równe, a wersja z paragonu równa się wersji z `song.json` **[decyzja: zmiana wersji poza aplikacją też oznacza ręczną ingerencję]**. Pozostałe katalogi to:

- **ręczne** — brak `.install.json` (utwór skopiowany przez użytkownika);
- **niepewne** — paragon uszkodzony, niekompletny albo niezgodny z manifestem lub katalogiem; `song.json` nie jest obiektem JSON (np. `null`); katalog jest dowiązaniem albo nie jest katalogiem. Uszkodzony utwór nigdy nie blokuje wczytania listy.

Instalacja z ZIP i z indeksu, aktualizacja, uzupełnianie audio i usuwanie odmawiają kodem `E_INSTALL_CONFLICT` dla katalogu ręcznego lub niepewnego i nie zmieniają w nim żadnego bajtu. Instalacja z indeksu sprawdza własność także przed pobraniem. UI pokazuje taki utwór ze statusem „Dodany ręcznie” i bez akcji zarządzania; nie jest proponowany do aktualizacji.

Sprawdzenie własności, odzyskiwanie, staging i zatwierdzenie wykonują się pod **jedną blokadą** katalogu `CustomSongs`: kolejka w procesie oraz plik `CustomSongs/.lock` (`pid`, token, czas) między procesami. Protokół pliku:

- `.lock` powstaje atomowo z kompletną treścią (zapis do prywatnego pliku tymczasowego, potem hard link; `EEXIST` = zajęte). Na systemach plików bez hard linków — wyłączne utworzenie pliku.
- Blokada jest przeterminowana, gdy jej proces nie żyje albo jest starsza niż 10 min. Blokada nieczytelna (w trakcie tworzenia lub uszkodzona) **nigdy** nie jest uznawana za porzuconą na podstawie treści — dopiero gdy plik jest starszy niż 10 min.
- Każde usunięcie `.lock` (przejęcie przeterminowanej i zwolnienie własnej) odbywa się pod krótką blokadą przejęcia `.lock.takeover`, po ponownym odczycie i porównaniu tokenu. Dwa procesy nie mogą więc obu uznać tej samej blokady za martwą i skasować sobie nawzajem nowych. Blokada przejęcia starsza niż 30 s należy do procesu, który padł, i jest usuwana.
- Po 30 s oczekiwania operacja kończy się `E_LOCKED`. Odświeżanie listy jest wyłącznie odczytem: nie uruchamia odzyskiwania i niczego nie zapisuje, więc nie usunie stagingu trwającej instalacji.

### 5.4 Audio przy instalacji i aktualizacji

Gdy instalowana paczka nie zawiera audio:

1. **Świeża instalacja** (brak katalogu) — instalacja przebiega, utwór ma stan „Wymaga audio” i akcję „Uzupełnij audio”.
2. **Podmiana zarządzanego katalogu** — ścieżka bieżącego audio jest brana z **poprzedniego** `song.json`. Jeśli SHA-256 tego pliku równa się `audio.sha256` nowej wersji, plik jest kopiowany do stagingu pod nazwą z **nowego** manifestu.
3. Jeśli sumy się różnią albo pliku brakuje, a poprzednia wersja była grywalna (poprawna i z audio), operacja kończy się `E_AUDIO_REQUIRED` (szczegóły: oczekiwany SHA-256 i nazwa pliku) **przed** utworzeniem stagingu; poprzednia wersja zostaje bez zmian. UI pokazuje akcję „Wskaż audio do aktualizacji”; wskazany plik jest weryfikowany SHA-256 przed blokadą (`E_AUDIO_HASH` przy niezgodności), a anulowanie dialogu niczego nie zmienia.
4. Jeśli poprzednia wersja nie miała audio, aktualizacja do innej wersji bez audio jest dozwolona (nic grywalnego nie ginie).

Przed zatwierdzeniem cała zawartość stagingu jest walidowana regułami S1–S5; jeśli zastępuje grywalny utwór, audio jest wymagane. Podmiana jest zatwierdzana dopiero dla kompletnej paczki.

## 6. Runtime referencyjny Unity — środowisko testowe (Etap 4)

Unity służy do sprawdzania paczek i timingu poza grą; nie jest środowiskiem docelowym Maestro.

- Biblioteka `Maestro.CustomSongs` (C#, netstandard2.1, bez zależności zewnętrznych) jest współdzielona przez testy `dotnet test` i pakiet Unity.
- Skan `CustomSongs/`: walidacja tymi samymi regułami co TS; utwory niepoprawne lub bez audio są raportowane, a nie ładowane.
- Audio ładowane przez `UnityWebRequestMultimedia.GetAudioClip` z poprawnie zakodowanym URI `file://` (spacje, polskie znaki).
- Odtwarzanie: `AudioSource.PlayScheduled(dspStart)`; pozycja = `AudioSettings.dspTime - dspStart`; nuty zgłaszane przez `NoteScheduler` na podstawie tej pozycji.

## 7. Integracja z grą (Etap 5) — osobny kamień milowy

Stan rozpoznania (szczegóły i dowody: `unity-plugin/docs/game-builds.md`): build Steam **27226664** (app 2701700) to **Unreal Engine 4.27**, monolityczny `Maestro-Win64-Shipping.exe`, PCVR przez OpenXR/OpenVR. Nie ma w nim Mono/IL2CPP ani loadera Unity, więc Harmony nie ma się w co wpiąć.

- Interfejs `IGameAdapter`; domyślny i jedyny aktywny adapter to `NullGameAdapter` — niczego w grze nie modyfikuje.
- Rejestr zweryfikowanych buildów (`GameBuildRegistry`) jest pusty; patch może być aktywny wyłącznie dla wpisu z SHA-256 pliku wykonywalnego, silnikiem, loaderem z wersją i potwierdzonymi sygnaturami. Dla Unreal `GameAdapterFactory` zawsze zwraca `NullGameAdapter`.
- **Kamień milowy M-UE: adapter Unreal** (otwarty, integracja niezweryfikowana w grze; etapy A–C i E zaimplementowane 2026-12-18, etap D — test VR — oczekuje, zob. RAPORT.md). Szczegółowa instrukcja dla Claude Code, źródła, kolejność prac i kryteria akceptacji: [docs/UNREAL_INTEGRATION.md](docs/UNREAL_INTEGRATION.md) **[decyzja]**.
  1. rozpocząć od read-only analizy PAK i zasobów aktualnego buildu; wcześniejszy mod społecznościowy raportuje działanie PAK z dodatkowymi utworami, lecz nie potwierdza zgodności z 27226664. Preferować osobny lokalny adapter PAK, UE4SS rozważyć do diagnostyki lub późniejszej rejestracji runtime;
  2. ustalić kontrakt gry — jak gra reprezentuje utwór, poziom i nuty (gesty dyrygenckie) — i potwierdzić strukturę zasobów lub rzeczywiste punkty wpięcia, jeśli potrzebne;
  3. dopiero potem zdefiniować **odwzorowanie** `lane`/`type`/`durationMs` z `beatmap.json` na gesty gry **[decyzja odłożona: bez kontraktu gry nie zgadujemy]**; odwzorowanie jest warstwą adaptera i nie zmienia formatów z §2;
  4. test akceptacyjny w goglach Windows PCVR: syntetyczna paczka zainstalowana przez menedżer **pojawia się w menu Maestro i da się ją uruchomić**. Dopiero ten wynik zamyka M-UE.
- **Stan implementacji (2026-12-18):** moduł `unreal-adapter/` buduje z zainstalowanych utworów jedną paczkę `MaestroCustomSongs_P.pak` (zasoby pod `/Game/Mods/MaestroCustomSongs/<MCS_id>/` + nakładka podstawowego `DA_Tracks` z zachowaniem wszystkich oryginalnych wpisów), waliduje ją offline i instaluje opt-in do `Content/Paks/~mods` (§7.1). Mapowanie: lane 0=Down, 1=Left, 2=Right, 3=Up na `EScoreToken` (wartości odczytane z refleksji gry); `hold` nieobsługiwany i zgłaszany; odliczanie 4 uderzenia; audio OGG Vorbis 48 kHz stereo z ciszą odliczania. Build 27226664 ma status `COMPATIBLE_STATIC`, nie `IN_GAME_VERIFIED`.
- Wymagane do testu: właściwy build gry, Windows PCVR (gogle + SteamVR/OpenXR) i zgoda na modyfikację lokalnej instalacji. Nie omijać zabezpieczeń. Formatów §2, oryginalnych PAK/EXE i referencyjnego runtime Unity nie zmieniać w ramach adaptera. Weryfikacja statyczna i generowanie PAK nie zamykają M-UE.

### 7.1 Instalacja w grze

- Zapisywany i usuwany jest wyłącznie plik `~mods/MaestroCustomSongs_P.pak`, którego SHA-256 zgadza się z paragonem w danych aplikacji. Obcy plik o tej nazwie (`FOREIGN`) lub zmieniony poza aplikacją (`MODIFIED`) nie jest nadpisywany ani usuwany. `pakchunk*.pak` i inne mody nigdy nie są zmieniane.
- Instalacja jest blokowana, gdy gra działa (`E_GAME_RUNNING`), build EXE nie ma profilu (`E_INCOMPATIBLE_BUILD`), paczka nie przechodzi walidacji (`E_PAK_INVALID`) albo inny mod nadpisuje `DA_Tracks` lub używa folderu moda (`E_MOD_CONFLICT`).
- Podmiana: kopia do `~mods/*.mcs-new` → weryfikacja SHA-256 → dziennik → atomowy `rename`; odzyskiwanie przy każdej operacji; kopie zainstalowanych wersji (domyślnie 5) do przywracania i naprawy; kopia `SaveGames` przed pierwszą instalacją.
- Zmiana EXE po aktualizacji gry: mod ma stan `INSTALLED_STALE`, instalacja jest zablokowana, usunięcie zawsze możliwe.
- Budowanie wyklucza utwory niepoprawne, bez audio, wyłączone lub nieobsługiwane (hold, >3 nuty naraz) z podaniem powodu; pozostałe trafiają do paczki. Zmiana utworów oznacza paczkę do przebudowy; przebudowa może być automatyczna, instalacja — nigdy.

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
| D12 | `npm run typecheck`, `npm test`, `npm run build`, `dotnet test` przechodzą lokalnie i w CI | wszystkie |
| D13 | Katalog ręczny lub z niepewnym paragonem: każda operacja zapisu zwraca `E_INSTALL_CONFLICT`, pliki bez zmian; UI „Dodany ręcznie” | 3 |
| D14 | Aktualizacja do wersji bez audio nigdy nie zostawia utworu bez grywalnego audio (§5.4), także po anulowaniu lub przerwaniu | 3 |
| D15 | Własność i zatwierdzenie pod wspólną blokadą; odświeżanie listy tylko czyta | 3 |
| D16 | Własny utwór pojawia się w menu Maestro i da się go uruchomić (adapter Unreal, test PCVR) | M-UE |
| D17 | Paczka budowana i walidowana offline dla buildu 27226664; instalacja, aktualizacja, przywracanie, naprawa i usuwanie bezpieczne (§7.1) | M-UE |
