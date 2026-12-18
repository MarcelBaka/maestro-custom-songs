# Rozwiązywanie problemów — integracja z Maestro

Logi integracji: zakładka **Maestro (VR)** → **View Logs** (plik `%APPDATA%\maestro-custom-songs\unreal\logs\unreal.log`, JSON lines). Pełny obraz sytuacji: **Zbierz diagnostykę** (`…\unreal\diagnostics\mcs-diagnostics-*.json`).

## Komunikaty aplikacji

| Kod / komunikat | Znaczenie | Co zrobić |
|---|---|---|
| `E_GAME_NOT_FOUND` | nie wskazano folderu gry albo nie ma w nim `Maestro-Win64-Shipping.exe` | **Detect Game**; jeśli nie znajdzie — **Wskaż folder…** (`…\steamapps\common\Maestro`) |
| `E_INCOMPATIBLE_BUILD` | EXE gry ma inny SHA-256 niż znany build 27226664 — zwykle aktualizacja przez Steam | nie instaluj; usuń stary mod (**Remove Custom Songs Mod** działa zawsze); adapter trzeba ponownie zweryfikować dla nowego buildu (`npm run unreal:probe`), dopisać profil w `unreal-adapter/src/game-detector.ts` |
| `E_GAME_RUNNING` | Maestro działa | zamknij grę; zmiany modów są wczytywane tylko przy starcie |
| `E_FOREIGN_PAK` | w `~mods` jest plik `MaestroCustomSongs_P.pak`, którego aplikacja nie instalowała (np. skopiowany ręcznie) | aplikacja go nie nadpisze ani nie usunie; usuń go ręcznie, jeśli to nasza wcześniejsza ręczna instalacja |
| `E_MODIFIED_PAK` | nasz plik został zmieniony poza aplikacją (SHA-256 ≠ paragon) | usuń ręcznie i zainstaluj ponownie albo **Przywróć poprzednią wersję** |
| `E_MOD_CONFLICT` | inny mod też nadpisuje `/Game/LEVEL/Teatro/DA_Tracks` (albo używa naszego folderu) | wyłącz/usuń tamten mod; dwa mody katalogu nie mogą działać jednocześnie — wygrywa jeden |
| `E_PAK_INVALID` | zbudowana paczka nie przeszła walidacji (szczegóły w logu) | **Rebuild Custom Songs**; jeśli błąd się powtarza — diagnostyka |
| `E_NO_BACKUP` | brak kopii do przywrócenia | przebuduj i zainstaluj |
| stan „brak pliku w grze” (`MISSING`) | plik zniknął z `~mods` (np. weryfikacja plików gry w Steam) | **Repair Installation** — przywraca z kopii |
| stan „zainstalowany dla starszego buildu” (`INSTALLED_STALE`) | gra zaktualizowana po instalacji | usuń mod przed uruchomieniem gry |

## Utwory

| Stan | Przyczyna | Rozwiązanie |
|---|---|---|
| wymaga audio | paczka bez audio, audio nieuzupełnione | Menedżer modów → **Uzupełnij audio** |
| nieobsługiwany — „hold is not supported” | nuty hold: mechanika przytrzymania w grze niepotwierdzona | zamień hold na tapy w edytorze |
| nieobsługiwany — „simultaneous notes” | więcej niż 3 nuty naraz (gra używa 1–3 tokenów na uderzenie) | rozdziel nuty |
| nieobsługiwany — „outside the audio” | nuta poza długością audio | popraw mapę |
| nieobsługiwany — „different BPM” | poziomy z różnym BPM | jedno tempo na utwór (tak zapisuje edytor) |
| „map to the same asset name” | dwa ID różniące się tylko interpunkcją (`a.b` i `a-b`) | zmień ID jednego utworu |
| błąd budowania — brak ffmpeg | konwersja audio wymaga ffmpeg w PATH | zainstaluj ffmpeg (np. `winget install Gyan.FFmpeg`) i uruchom aplikację ponownie |

## W grze

| Objaw | Co sprawdzić |
|---|---|
| gra się wysypuje po instalacji | usuń mod; jeśli bez moda działa — diagnostyka i zgłoszenie (najpierw podejrzewamy `HashSignature` i format nowych zasobów) |
| utworu nie ma w menu | czy plik jest w `Content\Paks\~mods`; czy nie ma konfliktu `DA_Tracks`; czy build gry się nie zmienił |
| cisza lub dźwięk innego utworu | diagnostyka; czy plik audio paczki odtwarza się w edytorze |
| muzycy grają „nie w rytm” | oczekiwane: animacje orkiestry pochodzą z innego utworu; opcja **Orkiestra → bez animacji** to eksperyment |
| po usunięciu moda czegoś brakuje | aplikacja zmienia tylko `~mods\MaestroCustomSongs_P.pak`; w razie wątpliwości: Steam → Właściwości → Zainstalowane pliki → Sprawdź spójność |

## Narzędzia wiersza poleceń

```powershell
npm run unreal:probe -- "D:\Steam\steamapps\common\Maestro" --out out/unreal-probe.json
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" <song.zip|CustomSongs\id> --out out/unreal-build
```
