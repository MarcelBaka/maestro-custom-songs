# M-UE — integracja własnych utworów z Maestro (instrukcja dla Claude Code)

Data: 2026-12-17. Status: **OPEN — ścieżka PAK udokumentowana dla wcześniejszego buildu; aktualny build niezweryfikowany w VR**.

> **Stan realizacji (2026-12-18):** etapy A, B, C i E zaimplementowane i przetestowane offline; etap D (test VR) przygotowany i oczekuje na sesję w goglach — [VR_TEST_GUIDE.md](VR_TEST_GUIDE.md). Ustalenia: [unreal-probe-report.md](unreal-probe-report.md), postęp: [../RAPORT.md](../RAPORT.md). Odstępstwa od proponowanej struktury modułów: `pak-builder.ts` sam zapisuje PAK (własny pisarz v11 zamiast repak), dodatkowo `asset-generator.ts`, `texture-generator.ts`, `game-installer.ts`, `steam.ts`, `song-builder.ts`, `song-states.ts`. Narzędzia repak/FModel/UModel/UE4SS nie były potrzebne — nie zostały pobrane.

## 0. Zadanie dla Claude Code

Kontynuuj istniejący projekt, nie rozpoczynaj go od nowa. Przeczytaj najpierw [SPEC.md](../SPEC.md), [README.md](../README.md), [game-builds.md](../unity-plugin/docs/game-builds.md), schematy w `schemas/` i aktualny kod menedżera. Sprawdź bieżący stan gałęzi, istniejące testy oraz ewentualne zmiany użytkownika. Nie resetuj ani nie nadpisuj jego pracy.

Celem M-UE jest własny utwór zainstalowany naszym menedżerem, widoczny w oryginalnym menu **Maestro (Steam, PCVR)**, z możliwością rozpoczęcia koncertu, odtwarzania własnego audio, rozgrywania gestów zsynchronizowanych z muzyką i powrotu do menu. Sam działający ZIP, wygenerowany PAK, scena Unity ani pojawienie się tytułu nie są dowodem wykonania całej integracji.

**Priorytet: PAK offline, następnie ewentualnie PAK + UE4SS.** Nie implementuj niepotwierdzonych hooków, loaderów ani obsługi Unity w grze. Najpierw wykonaj etap A. Jeżeli nie ma dostępu do instalacji, wykonaj tylko zadania niezależne od gry, przygotuj skrypt diagnostyczny i wypisz polecenia dla użytkownika. Raportuj blokery, nie udawaj wykonania testów. Instalacja narzędzi modujących, publikacja PAK do prawdziwego folderu gry i test w VR wymagają uzgodnienia z użytkownikiem. Nie obchodź zabezpieczeń, licencji, DRM, podpisów, uprawnień DLC ani mechanizmów online. Jeżeli potrzebne jest niewspierane obejście, zatrzymaj integrację i zapytaj o oficjalną drogę.

### Niezmienne kontrakty i wymagania

- Steam app id: `2701700`; analizowany build: `27226664`.
- Silnik Unreal Engine 4.27; monolityczny plik EXE Windows x64, OpenXR/OpenVR. Dokładna wersja patch silnika bieżącego buildu wymaga potwierdzenia.
- Istniejące formaty wersji 1 pozostają bez zmian: `song.json`, `<difficulty>.beatmap.json`, `index.json`, `.mcsproj`. Schematy i reguły S1–S5 z SPEC są źródłem prawdy.
- Beatmap: `timing { bpm, offsetMs, snap }`, `notes: [{ t, lane, type, durationMs? }]`; `t` w ms względem pliku audio, lane 0–3, tap/hold. Sprawdź semantykę offsetu w aktualnym kodzie edytora — nie doliczaj go dwukrotnie.
- Menedżer zapisuje `CustomSongs/<id>/`, respektuje własność, obsługę audio, sumy SHA-256, odzyskiwanie i blokadę. Adapter nie omija tych zabezpieczeń ani nie zmienia ręcznie dodanych katalogów.
- C# i Unity pozostają niezależnym środowiskiem testowym; nie są runtime Maestro. Zachowaj `NullGameAdapter` w dotychczasowym kodzie referencyjnym. Nie oznaczaj builda jako zweryfikowanego przed testem in-game.
- Nie rozprowadzaj zasobów gry, wyciągniętego kodu ani cudzej muzyki. Pracuj na nowych, oryginalnych danych oraz autoryzowanych lokalnych referencjach. Nie kopiuj kodu projektu referencyjnego, dopóki nie zweryfikujesz licencji lub zgody autora.
- Nie zmieniaj oryginalnych `pakchunk*.pak`, EXE, DLL, zapisów ani danych DLC gry. Wyniki lokalnego rozpoznania ogranicz do metadanych i raportów, bez commitowania danych gry.

## 1. Ustalenie ze społeczności — najważniejsza ścieżka techniczna

Przeanalizowano publiczne repozytorium [ScarVite/Maestro-Mods](https://github.com/ScarVite/Maestro-Mods), commit `f629676bd579450bc9cdaf6eea262b7cadedda27`.

Według dokumentacji autora wcześniejszy Steam build (EXE z 2026-08-10, UE 4.27.2) akceptował PAK v11 w `Content/Paks/~mods/MaestroCustomSongs_P.pak` bez UE4SS. Archiwa były wtedy niezaszyfrowane, bez plików .sig i IoStore. Autor raportuje widoczność nowych utworów, ich metadanych, odtwarzanie audio i testy rozgrywki. Wskazuje też nierozwiązane kwestie synchronizacji, animacji i zachowania tagów wyników. Jest to **dowód zgłoszony przez autora dla innego builda**, a nie nasz własny test, gwarancja dla 27226664 lub zgoda na modyfikację gry.

Źródła do przeczytania:
- [TECHNICAL.md — struktura zasobów](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md)
- [Sekcja 8 — testy autora](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md#8-tests-performed)
- [Dokumentacja UE4.27 — paczki aktualizacji](https://dev.epicgames.com/documentation/unreal-engine/how-to-create-a-patch-platform-agnostic?application_version=4.27)
- [repak](https://github.com/trumank/repak) — odczyt indeksu i generowanie PAK; obsługuje V11
- [FModel](https://github.com/4sval/FModel) — inspekcja zasobów
- [UModel](https://www.gildor.org/en/projects/umodel) — opcjonalna inspekcja multimediów
- [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS), [dumpers](https://docs.ue4ss.com/feature-overview/dumpers.html), [RegisterHook](https://docs.ue4ss.com/lua-api/global-functions/registerhook.html)
- [FFmpeg](https://ffmpeg.org/)

### Porównanie metod

| Metoda | Ocena | Warunek |
|---|---|---|
| PAK z nowymi zasobami + lokalny katalog zbiorczy | Pierwszy wybór dla MVP, bez loadera DLL | Bieżący build przyjmuje dodatkowe PAK, potwierdzony format zasobów |
| PAK z nowymi zasobami + UE4SS/Lua do rejestracji | Potencjalnie docelowo, bez nakładki na katalog | Kompatybilność UE4SS, refleksja właściwości, potwierdzony mechanizm odświeżenia menu |
| UE4SS/C++ z audio runtime | Opcjonalne R&D, większe ryzyko ABI i zależności | Autoryzowany loader i potwierdzony dostęp do właściwych API |
| Własny loader DLL / Unity/Harmony | Poza zakresem MVP | Bez uzasadnienia wobec działającej hipotezy PAK |
| Oficjalne SDK | Preferowane, jeśli dostępne | Skontaktować się z Double Jack, jeśli ścieżka nieoficjalna jest niedozwolona |

## 2. Kontrakt gry do zweryfikowania

Poniższe nazwy i właściwości pochodzą z analizy wcześniejszego buildu, nie z dumpu aktualnej gry. Sprawdź je na lokalnej instalacji.

```mermaid
flowchart TD
    A["ContentPackage / DA_Content_Maestro_Vanilla"]
    B["UnlockableList / DA_Unlockables"]
    C["TrackListAsset / DA_Tracks"]
    D["TrackAsset / DA_Track_Song"]
    E["MaestroMapAsset"]
    F["ScoreAsset"]
    G["SoundCue / SoundWave"]
    H["OrchestraScoreAsset"]
    A --> B --> C --> D --> E
    E --> F --> G
    E --> H
```

| Ścieżka / klasa | Właściwości / rola |
|---|---|
| `/Game/GameLogic/DA_Content_Maestro_Vanilla` | `ContentPackage`, powiązania katalogu podstawowego |
| `/Game/GameLogic/Settings/DA_Unlockables` | `UnlockableList`, powiązania katalogów; tylko analiza, bez zmian uprawnień |
| `/Game/LEVEL/Teatro/DA_Tracks` | `TrackListAsset.TrackAssets[]`, miękkie ścieżki do utworów |
| `DA_Track_<Song>` | `TrackAsset`: Name, Composer, Easy/Medium/Hard/Expert, OrchestraConfigAsset, TrackPreview, ScoreImage, CardImage, LoudnessNRT |
| `Map_<Song>_<Diff>` | `MaestroMapAsset`: Score, FlatScreenScore, OrchestraScore, Key, ScoringKey |
| `Score_<Song>_<Diff>` | `ScoreAsset`, właściwy chart (niżej) |
| `ScoreSoundAsset/...` | SoundWave, SoundCue, LoudnessNRT; muzyka, graf odtwarzania i analiza głośności |
| `OrchestraScoreAsset` | Referencje do animacji i krzywych muzyków w czasie |

Przykładowe przestrzenie klas gry: `/Script/MaestroMeta`, `/Script/MaestroGameplay`, `/Script/MaestroMusicians`. Nie zgaduj dokładnej przynależności, sygnatur ani wymaganych pól.

Wcześniejszy projekt dopisuje referencje do `DA_Tracks.TrackAssets` przez nakładkę PAK. Oryginalny plik PAK na dysku pozostaje nietknięty. Nowe zasoby mają odrębne ścieżki w `/Game/Mods/<id>/...`. Nie należy zakładać, że dowolny nowy ContentPackage zostanie automatycznie wykryty przez statyczny AssetRegistry. Zweryfikuj mechanizm miękkich referencji i miejsce montowania.

### ScoreAsset (starszy build)

| Pole | Znaczenie |
|---|---|
| Sound | miękka referencja do SoundCue |
| Beats | rosnąca tablica czasów w sekundach, wspólna dla zdarzeń |
| NumInitialBeatsToSkip | długość count-in; wcześniej 8 kroków |
| ApplauseTime | moment zakończenia koncertu |
| ScoreBeats | gesty: BeatIndex, Tokens, TokenType |
| ScoreDynamics | dynamika: BeatIndexBegin/End, DynamicsType, instrument/anchor |
| ScoreInstruments | pozycje aktywnego instrumentu/sekcji |
| ScoreCues | wskazania: BeatIndex, Instrument |
| HashSignature | znaczenie niepotwierdzone; nie kopiować cudzej sygnatury ani nie omijać kontroli |

Zaobserwowany wcześniej EScoreToken: Up=0, Down=1, Left=2, Right=3, DownLeft=4, DownRight=5. EScoreTokenType: Normal=0, Low=1, Accent=2. Weryfikuj enum na obecnym buildzie, nie utożsamiaj wartości z lane.

Mapa to cały poprawny graf zasobów, nie tylko ScoreBeats i dźwięk. Sprawdź, czy wymagane są preview, wariant płaskoekranowy, fail-mode, loudness i animacje. Własne dane wygeneruj samodzielnie; używaj tylko dozwolonych referencji do zasobów dostępnych użytkownikowi. Nie zastępuj oficjalnej piosenki i nie manipuluj stanem odblokowań ani rankingami. Dla customów używaj unikalnych kluczy i potwierdź, że własne wyniki pozostają lokalne — same puste tagi nie są dowodem.

## 3. Etap A — rozpoznanie lokalnego buildu (bez gogli)

1. Odczytaj appmanifest Steam i istniejący `GameBuildProbe`. Przyjmij ścieżkę konfigurowalną, nie hardkoduj ścieżek użytkownika. Zapisz Steam build ID, SHA-256 EXE, wersję silnika, nazwy/rozmiary/hash PAK oraz fingerprint istotnych zasobów katalogu. Zobacz znany fingerprint w game-builds.md.
2. Ustal, czy są .pak, .sig, .utoc, .ucas, i czy indeks jest czytelny. Nie usuwaj żadnych plików. Nie szukaj kluczy szyfrujących ani nie obchodź podpisów.
3. Przy użyciu repak i FModel ustal wersję/parametry PAK (mount point), wszystkie potrzebne położenia zasobów, klasy, typy pól, importy, referencje, podział .uasset/.uexp/.ubulk, tagged/unversioned properties. Jeżeli brak mapowania do poprawnego odczytu, oznacz blocker. Nie zgaduj struktury binarnej.
4. Porównaj z sekcją 2 i ustal: jak katalog odwołuje się do utworów, jakie pola są wymagane, jak działa oś czasu, jak zapisane jest audio oraz jakie są zależności mapy.
5. Zapisz fakty w `unity-plugin/docs/game-builds.md` oraz raport `docs/unreal-probe-report.md`: confirmed-static, observed-runtime, hypothesis, blocker. W raporcie umieść wersje narzędzi i powtarzalne polecenia. Nie publikuj plików gry.
6. Jeśli podpisy/warunki gry blokują użycie modów, zakończ etap wynikiem zablokowanym i wskaż potrzebę kontaktu z twórcami. Brak plików .sig ani sukces repak list nie dowodzą, że dowolny niepodpisany PAK zostanie zamontowany; definitywna weryfikacja wymaga autoryzowanego testu w grze.

Przykładowy read-only PowerShell (dostosuj root):

```powershell
$root = "D:\Steam\steamapps\common\Maestro\WindowsNoEditor"
$pakDir = Join-Path $root "Maestro\Content\Paks"
$exe = Join-Path $root "Maestro\Binaries\Win64\Maestro-Win64-Shipping.exe"
Get-FileHash -Algorithm SHA256 -LiteralPath $exe
Get-ChildItem -LiteralPath $pakDir -Recurse -File |
    Where-Object { $_.Extension -in @(".pak", ".sig", ".utoc", ".ucas") } |
    Select-Object Name, Length, FullName

Get-ChildItem -LiteralPath $pakDir -Filter "pakchunk*.pak" -File |
    ForEach-Object {
        repak info $_.FullName
        repak list $_.FullName |
            Select-String "DA_Tracks|DA_Track_|/Map_|/Score_|ScoreSoundAsset|AssetRegistry"
    }
```

**DoD A:** powtarzalny raport aktualnego buildu, potwierdzona lub jawnie niepotwierdzona struktura katalogu, lista zależności, brak ingerencji w instalację. Test w goglach nie jest warunkiem ukończenia części statycznej. Nie myl czytelnego PAK z potwierdzonym montowaniem.

## 4. Etap B — niezależny adapter kontraktów

Proponowana organizacja (dopasuj do istniejącego kodu zamiast powielać core):

| Moduł | Zadanie |
|---|---|
| `unreal-adapter/src/package-reader.ts` | współdzielona walidacja song/beatmap/audio |
| `unreal-adapter/src/game-detector.ts` | fingerprint i profil buildu |
| `unreal-adapter/src/chart-converter.ts` | przeliczenie na neutralny IR oraz dane ScoreAsset |
| `unreal-adapter/src/gesture-mapper.ts` | jawny, wersjonowany profil lane → gest |
| `unreal-adapter/src/audio-converter.ts` | konwersja i metadane audio |
| `unreal-adapter/src/catalog-builder.ts` | agregacja referencji utworów |
| `unreal-adapter/src/pak-builder.ts` | wywołanie sprawdzonego backendu serializacji/PAK |
| `unreal-adapter/src/validator.ts` | semantyka, graf referencji i warunki publikacji |
| `unreal-adapter/tests/` | testy jednostkowe i integracyjne |

TypeScript do koordynacji i walidacji. Jeżeli potrzeba backendu binarnego w Pythonie/Rust/C#, uzasadnij wybór, zapisz wersje i licencję, nie dubluj całej aplikacji. Proponowane nazwy plików i komend to decyzje projektowe, nie istniejące API.

Mapowanie testowe dopiero po weryfikacji enum: lane 0=Down, 1=Left, 2=Right, 3=Up. Na początek tap i obowiązkowe zdarzenia początku/końca. `hold` oznacz jako nieobsługiwany przez aktualny profil; nie zamieniaj automatycznie na Sustain, nie gub nut po cichu.

Czas: docelowy czas gestu w sekundach = rzeczywisty lead-in w sekundach + `t / 1000`, o ile manifest podaje t względem oryginalnego audio. Pod BPM 120 przykładowy count-in 8 ćwierćnut to 4 s; t=500 ms daje 4,5 s. Jest to ilustracja, tempo odliczania i siatkę potwierdź z A. Mapuj do BeatIndex według jego rzeczywistej wartości czasu, wykrywaj niedopasowania, nie zakładaj stałej gęstości Beats dla wszystkich sekcji. Ustal i przetestuj dopuszczalny błąd kwantyzacji. Zapewnij poprawną ciszę count-in i zakończenie, bez podwójnego offsetu, uwzględnij latencję audio.

Testy B: deterministyczny IR z tej samej paczki, znany przykład czasu, 4 kierunki, poprawne indeksy, offset dodatni/ujemny według realnej semantyki, granica utworu, hold odrzucony z jasnym komunikatem, błędny plik i brak audio, duplikaty, nieprawidłowy profil buildu, Unicode w tytule, bezpieczeństwo identyfikatorów i ścieżek.

**DoD B:** istniejący format zgodny wstecznie, wspólne fixture kontraktów przechodzą, niezależne testy konwersji działają bez gry, bez fikcyjnych funkcji Maestro. Nie aktywuj integracji dla niezweryfikowanego buildu.

## 5. Etap C — oryginalny testowy PAK, walidacja offline

Najpierw wybierz metodę serializacji na podstawie A. repak buduje kontener PAK, nie konwertuje surowych JSON/OGG do obiektów gry. Metadane klas Maestro mogą wymagać kompatybilnego lokalnego serializatora; zwykły projekt UE4.27.2 sam nie posiada tych klas. Używaj oryginalnych własnych danych, udokumentowanych formatów i dozwolonych lokalnych referencji. Zatrzymaj etap, jeżeli nie da się zgodnie z ograniczeniami uzyskać prawidłowych zasobów.

### Audio offline (preferowane)

Starszy build ma 48 kHz stereo Ogg Vorbis w SoundWave. Dla oryginalnego sygnału syntetycznego lub własnego audio:

```powershell
ffmpeg -i input.wav -ar 48000 -ac 2 -c:a libvorbis output.ogg
```

To tylko konwersja strumienia. Utwórz zgodny SoundWave i SoundCue; dopasuj długość, liczbę próbek, kanały i częstotliwość. Zależności loudness, fail-mode i animacji zweryfikuj, zamiast wpisywać przypadkowe wartości. Dla customów można generować własne nowe krzywe i okładki. Nie wprowadzaj drugiego niezależnego zegara odtwarzania.

### Fixture do testów

- id: `mcs_test_001`
- title: Custom Song Test
- artist: MCS Test Generator
- duration: 40 s oryginalnych syntetycznych dźwięków (przed ewentualnym count-in/tail)
- BPM: 120; offset: 0; Easy; naprzemienne Down/Up, tap na znanej siatce
- dodatkowe wymagane przez grę zdarzenia start/koniec ustalić w A/B
- prosta oryginalna okładka, jeżeli wymagana

40 s daje zapas względem minimum 30 s opisanego przez projekt referencyjny. Wygeneruj ZIP normalnym procesem naszej aplikacji, z prawdziwymi SHA-256. Testy używają katalogu tymczasowego, nie instalacji gry.

### Budowa

```mermaid
flowchart TD
    A["Edytor / ZIP"] --> B["Menedżer / CustomSongs"]
    B --> C["Adapter kontraktu"]
    C --> D["Generator zasobów UE4"]
    D --> E["Jeden lokalny PAK"]
    E --> F["Menu i koncert"]
```

Docelowa potencjalna ścieżka: `WindowsNoEditor/Maestro/Content/Paks/~mods/MaestroCustomSongs_P.pak`. Zweryfikuj nazwę, mount point i priorytet na aktualnym buildzie. Dla uniknięcia kolizji z innymi modami wybierz unikalną nazwę własnego artefaktu, jeśli zachowuje działanie sufiksu _P.pak. Wszystkie nasze utwory w jednym PAK; nie nadpisuj katalogów i archiwów innych modów. Dla podejścia PAK-only wygeneruj lokalną nakładkę katalogu, zachowując istniejące wpisy, dodaj tylko unikalne własne ścieżki. Nie dystrybuuj gry lub jej pochodnych zasobów; dostarczaj źródłowe ZIP z własnym audio/mapami, lokalny compiler wytwarza artefakt do własnej kopii.

Walidacja przed instalacją:
- ponowne otwarcie PAK, mount point, referencje i companion files;
- wszystkie ścieżki bez traversal/symlinków, unikalne także z uwzględnieniem wielkości liter;
- dokładnie jeden nowy ID, niezmienione oficjalne wpisy, żadnych zmian DLC/online;
- ScoreAsset ma narastające Beats, indeksy i zakresy poprawne, gesty zgodne z profilem;
- audio poprawnie się dekoduje i długości się zgadzają;
- uwzględniono minimalny graf wymaganych zasobów;
- nieznane pole integralności/HashSignature stanowi blocker, jeśli gra wymaga jego prawidłowego wyliczenia niedostępną metodą.

**DoD C:** syntetyczny ZIP → zwalidowany zestaw nowych zasobów → PAK w katalogu testowym, powtarzalny raport zawierający fingerprint i hash artefaktu. Brak testu gry oznacza stan NOT_TESTED_IN_GAME, nie PLAYABLE.

## 6. Etap D — minimalny test w VR

Właściciel: użytkownik na Windows PCVR. Przed testem uzgodnij dopuszczalność modowania, przygotuj cofnięcie i kopię zapisu przez użytkownika, nie zmieniaj synchronizacji/ustawień konta bez zgody. Gra musi być zamknięta podczas instalacji lub usuwania. Najpierw mały, oryginalny pakiet testowy. W miarę możliwości użyj lokalnej rozgrywki bez publikacji wyników online.

Sesja 1 (PAK-only jeśli C jest gotowy):
- [ ] Gra uruchamia się bez crasha.
- [ ] Nowy tytuł pojawia się dokładnie raz, dotychczasowe utwory pozostają dostępne.
- [ ] Można wybrać Easy i rozpocząć koncert.
- [ ] Słychać własne audio, a nie muzykę innego utworu.
- [ ] Widoczne gesty odpowiadają wygenerowanym nutom; count-in i rytm są zsynchronizowane.
- [ ] Gra reaguje na prawidłowo wykonane gesty i kończy koncert.
- [ ] Powrót do menu bez awarii.

Zapisać oddzielnie PASS/FAIL/NOT_RUN dla każdej pozycji, build ID, EXE SHA-256, PAK SHA-256, wersje narzędzi, datę, kto wykonał test, obserwowane błędy. Logi Shipping mogą być niedostępne. Nie wpisuj PASS na podstawie samego logu generatora. W przypadku crasha zamknij grę, wycofaj wyłącznie nasze artefakty i sprawdź start bez moda.

Sesja 2, jeśli potrzebna: poprawki, ponowny test, opcjonalnie restart/pauza, dodatkowy utwór, usunięcie własnego PAK i potwierdzenie powrotu do katalogu podstawowego. Dwie sesje to cel, nie gwarancja. Jeżeli PAK-only nie działa, rozważ sesję diagnostyczną UE4SS z sekcji 8.

**DoD D:** wynik realnego testu powyżej, potwierdzony przez użytkownika. Build 27226664 oznacz jako kompatybilny dopiero po potwierdzonym montowaniu, poprawnym katalogu i rozgrywce. Nie zamykaj M-UE wyłącznie na podstawie wcześniejszego buildu społeczności.

## 7. Etap E — integracja z menedżerem

Po uzyskaniu działającego testu wprowadź bezpieczny, opt-in adapter desktopowy:
- źródło prawdy: aktualna lista zwalidowanych CustomSongs i fingerprint gry, nie artefakt PAK;
- świeże instalacje, aktualizacje, uzupełnianie audio, usuwanie i ręczne odświeżenie wyznaczają potrzebę rebuildu; brak audio wyklucza utwór z kompilacji, nie z listy aplikacji;
- stany: NOT_SUPPORTED, NEEDS_AUDIO, PENDING_BUILD, BUILD_FAILED, BUILT, DEPLOYED, IN_GAME_VERIFIED; odróżniaj sukces kompilacji od testu konkretnego utworu;
- domyślnie dry-run/preview, publikacja dopiero dla potwierdzonego buildu i za zgodą;
- snapshot pod istniejącą blokadą managera, kompilacja poza długą blokadą, ponowna walidacja snapshotu/fingerprintu przed publikacją pod blokadą; nie utrzymuj blokady przez czas przekraczający jej TTL. Przy zmianie danych przerwij i oznacz przebudowę jako oczekującą;
- staging, raport walidacji, hash własnego PAK i receipt identyfikujący nasze artefakty; publikacja atomowa na tym samym woluminie przy zamkniętej grze, backup i odzyskiwanie. Jeżeli istnieje plik o tej nazwie bez potwierdzonej własności, odmów nadpisania;
- błąd przebudowy nie usuwa ostatniego sprawnego PAK, UI informuje o jego nieaktualności; usunięcie ostatniego utworu usuwa tylko nasz potwierdzony PAK;
- zmiana buildu gry unieważnia profil/artefakt, blokuje publikację i sugeruje wycofanie przestarzałego moda przed uruchomieniem. Nie uruchamiaj samoczynnie niekompatybilnych modów;
- nigdy nie modyfikuj katalogu utworu ręcznego ani niepewnego. Nie cofaj zatwierdzonych transakcji menedżera przez niepowiązaną operację bez jawnego protokołu.

Dodaj testy staging/rollback, awarii kompilacji, konfliktu z obcym PAK, blokady/gry uruchomionej, niezgodnego SHA-256 i aktualizacji bez audio, reinstalacji, usunięcia ostatniego utworu, aktualizacji gry, kolizji ID i ścieżek, ponownej walidacji po zmianie snapshotu.

**DoD E:** instalacja przez obecny menedżer tworzy poprawny PAK poprzez opt-in adapter, 2 różne utwory mogą współistnieć, zmiana audio i usuwanie są bezpieczne, pełna regresja działa. Ponowny test w aktualnym buildzie potwierdza pełną ścieżkę. Uaktualnij SPEC §7 i D16 dopiero zgodnie z rzeczywistym stanem.

## 8. UE4SS i runtime — tylko jeśli uzasadnione

Jeśli potrzebna jest diagnostyka/uniknięcie nakładki na katalog:
1. Potwierdź dopuszczalność i kompatybilność UE4SS z bieżącym buildem. Postępuj według oficjalnego installation guide. Nie stosuj obejść, gdy loader jest blokowany.
2. W autoryzowanej sesji VR przejdź do menu, wygeneruj `UE4SS_ObjectDump.txt` / nagłówki refleksji (UHT/CXX) według wersji narzędzia. Opcjonalne .usmap, jeśli potrzebne. Nie wymuszaj ładowania wszystkich zasobów. Dodatkowo odczytaj obiekty w trakcie koncertu, jeśli konieczne.
3. Zidentyfikuj rzeczywiste klasy, pola i UFunctions; FindAllOf/odczyt właściwości użyj diagnostycznie. Nie zakładaj, że dump zawiera implementacje metod.
4. Jeżeli istnieje potwierdzona metoda rejestracji utworu, użyj jej. Dla hybrydy zasoby nadal pochodzą z PAK, zaś referencje do nowych TrackAsset dopisywane są na game thread po dostępności katalogu, przed jego cache'owaniem lub przez potwierdzone odświeżenie. Idempotencja, unikalność, poprawne soft refs, GC i żywotność obiektów. RegisterHook tylko dla potwierdzonego, załadowanego UFunction.
5. Sprawdź menu, wybór i pełną rozgrywkę jak w D. Jeśli brak bezpiecznej metody, wróć do PAK-only. Własny natywny importer audio nie jest warunkiem MVP.

Przykład diagnostyczny Lua (bez modyfikacji, do adaptacji po udokumentowanym uruchomieniu UE4SS):

```lua
local objects = FindAllOf("TrackListAsset")
if objects then
    for _, object in ipairs(objects) do
        if object:IsValid() then
            print(object:GetFullName())
        end
    end
end
```

Runtime audio jako osobny eksperyment: preferuj istniejące autoryzowane API. W razie jego braku, USoundWaveProcedural i QueueAudio dla PCM, UAudioComponent, zarządzanie buforem i odpowiednimi wątkami, pauza, restart, EOF, GC, synchronizacja z rzeczywistym zegarem gry. QueueAudio to natywne API, jego dostępność z Lua i ABI UE4.27 trzeba potwierdzić. Nie zakładaj, że typowy plugin UE4 skopiowany obok monolitycznego EXE zadziała. Odtwarzanie proceduralnego testowego dźwięku samo w sobie nie integruje go z mechaniką ScoreAsset.

## 9. Obowiązkowa weryfikacja i raport agenta

Uruchom istniejące polecenia, adekwatnie do dostępnego środowiska:

```sh
npm run typecheck
npm test
npm run build
npm run test:dotnet
```

Dodatkowo testuj dotychczasowy pipeline/smoke, jeżeli środowisko go obsługuje. Nowe testy adaptera dołącz do normalnej konfiguracji CI i typecheck. CI bez gry nie zawiera gry ani jej zasobów: używa oryginalnych syntetycznych fixture i testów mockowanych, nie jest dowodem działania in-game.

Po każdym etapie aktualizuj `docs/unreal-probe-report.md`: wykonane zmiany, dokładne komendy, wyniki i liczba testów (PASS/FAIL/NOT_RUN), fakty vs hipotezy, nowe zależności i licencje, ryzyka, rollback, następny krok. Nie twórz ciężkich artefaktów CI ani paczek zawierających grę. Nie commituj binariów oryginalnego Maestro, dumpów z danymi użytkownika, kluczy ani plików chronionych.

**Polecenie końcowe:** zacznij od A, następnie wykonaj B i możliwą bezpieczną część C zgodnie z wynikami analizy. Przed testem lokalnym zaproponuj użytkownikowi konkretne polecenie instalacyjne i instrukcję VR. Zamknij M-UE po D/E i rzeczywistym potwierdzeniu kryteriów; nie przed.
