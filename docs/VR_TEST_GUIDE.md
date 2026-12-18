# Test w VR — „Custom Song Test” (M-UE, etap D)

Cel: jedna krótka sesja w goglach, która rozstrzygnie, czy własny utwór działa w Maestro. Wszystko, co nie wymaga gogli, jest już zrobione (budowa, walidacja offline, instalator z kopiami i odzyskiwaniem).

## Co testujemy

| Element | Wartość |
|---|---|
| Build gry | Steam app 2701700, build **27226664**, EXE SHA-256 `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` |
| Paczka | `MaestroCustomSongs_P.pak`, SHA-256 `879d3f94d041eff8e31faab2a093a7c1f0a8cddf14fd45edb1e5756ef286626c`, 1 260 944 B |
| Utwór | **Custom Song Test** — MCS Test Generator, 40 s syntetycznego dźwięku (ton 330 Hz + kliknięcie co 0,5 s, 120 BPM), własna okładka (gradient z pierścieniami) |
| Poziomy | Easy/Medium/Hard/Expert wskazują tę samą mapę (paczka ma tylko Easy) |
| Mapa | 2 s odliczania (4 uderzenia), potem **od 4,0 s co 1 s** gest: na przemian **Down**, **Up** — 37 gestów, ostatni w 40,0 s, aplauz w 41,75 s, koniec mapy 44 s |
| Pożyczone z gry (referencje) | orkiestra i animacje muzyków utworu Dvořáka (nie będą zgrane z naszym dźwiękiem), analiza głośności, dźwiękowa infrastruktura |

Wartości gestów (Up=0, Down=1, …) są odczytane z samej gry (refleksja w EXE). W VR sprawdzamy, jak gra je pokazuje.

## 1. Przygotowanie (bez gogli, ok. 3 min)

1. Zamknij Maestro i SteamVR.
2. Zalecane: Steam w **trybie offline** (Steam → Tryb offline). Tagi rankingów i osiągnięć w paczce są puste, ale wolimy, żeby nic nie trafiło do rankingów online.
3. W aplikacji Maestro Custom Songs:
   1. **Menedżer modów** → zainstaluj `out/mcs_test_001-1.0.0.zip` (Instaluj z pliku ZIP…), jeśli go jeszcze nie ma.
   2. **Maestro (VR)** → **Detect Game** (powinno pokazać `D:\Steam\steamapps\common\Maestro` i „zgodny statycznie”).
   3. **Rebuild Custom Songs** → stan utworu „zbudowany”.
   4. **Install to Maestro** → potwierdź. Stan modu: „zainstalowany”.
   5. **Zbierz diagnostykę** (stan „przed testem”).

Bez aplikacji (PowerShell, gra zamknięta):

```powershell
npm run unreal:test-song
npm run unreal:build -- "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip
$mods = "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods"
New-Item -ItemType Directory -Force -Path $mods | Out-Null
Copy-Item "out\unreal-build\MaestroCustomSongs_P.pak" $mods
(Get-FileHash "$mods\MaestroCustomSongs_P.pak" -Algorithm SHA256).Hash
```

Ta droga nie zapisuje paragonu aplikacji — zakładka Maestro (VR) pokaże wtedy plik jako „obcy” i nie będzie go usuwać; usuń go poleceniem z sekcji 4.

## 2. Sesja w goglach (ok. 10 min)

Uruchom grę przyciskiem **Launch Maestro** (Steam: `steam://rungameid/2701700`). Zapisz PASS / FAIL / NOT_RUN:

| # | Kryterium | Wynik | Uwagi |
|---|---|---|---|
| 1 | Maestro uruchamia się bez awarii | | |
| 2 | „Custom Song Test” pojawia się w menu (dokładnie raz) | | |
| 3 | Oryginalne utwory pozostają dostępne | | |
| 4 | Można wybrać poziom trudności (Easy) | | |
| 5 | Koncert uruchamia się | | |
| 6 | Słychać **własne** audio (ton + kliknięcia), nie Dvořáka | | |
| 7 | Gesty pojawiają się w dobrych momentach: pierwszy ok. 4 s po starcie, potem co sekundę | | |
| 8 | Synchronizacja: gesty zgrane z kliknięciami; kierunki na przemian dół/góra (jeśli inne — zapisz jakie) | | |
| 9 | Koncert się kończy (aplauz ok. 41–42 s) | | |
| 10 | Gra wraca do menu | | |
| 11 | Ponowne uruchomienie tego utworu działa | | |
| 12 | Po usunięciu moda (sekcja 4) gra wraca do oryginalnego stanu | | |

Zanotuj także: czy Steam był offline, co dokładnie widać przy pierwszym FAIL (komunikat, moment, zrzut z podglądu SteamVR).

## 3. Po sesji (bez gogli)

1. Zamknij grę.
2. **Zbierz diagnostykę** (stan „po teście”) — plik JSON w `%APPDATA%\maestro-custom-songs\unreal\diagnostics\` zawiera stan instalacji, nasze logi i ewentualne logi/zrzuty gry z `%LOCALAPPDATA%\Maestro\Saved` (w tym buildzie gra zwykle nie zapisuje logów).
3. Przekaż tabelę wyników i oba pliki diagnostyki.

## 4. Wycofanie (kryterium 12)

W aplikacji: **Remove Custom Songs Mod** (usuwa tylko nasz plik, sprawdzając jego SHA-256; kopie zostają w danych aplikacji). Ręcznie, przy zamkniętej grze:

```powershell
Remove-Item "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods\MaestroCustomSongs_P.pak"
```

Potem uruchom grę i sprawdź, że utwór zniknął, a reszta działa. Oryginalne `pakchunk*.pak` nie są nigdy zmieniane. Kopia zapisów gry sprzed pierwszej instalacji: `%APPDATA%\maestro-custom-songs\unreal\save-backups\`.

## Jak czytać wyniki

| Objaw | Najbardziej prawdopodobna przyczyna | Następny krok |
|---|---|---|
| 1 FAIL (crash przy starcie) | wada formatu nowego zasobu lub odrzucony `HashSignature` | usuń mod; diagnostyka; testowo przebuduj z orkiestrą „własna kopia”/„bez animacji”, żeby zawęzić |
| 2 FAIL, gra działa | gra nie montuje `~mods` w tym buildzie albo menu nie czyta nakładki `DA_Tracks` | sesja diagnostyczna (UE4SS) — wymaga osobnej zgody |
| 3 FAIL | inny mod nadpisuje `DA_Tracks` (aplikacja blokuje taką instalację) | sprawdź listę konfliktów w zakładce |
| 6 FAIL | SoundWave/SoundCue | diagnostyka + opis dźwięku |
| 7–8 inne niż oczekiwane | odliczanie (`NumInitialBeatsToSkip`) lub prezentacja tokenów | zapisz obserwacje — poprawka profilu gestów |
| wszystkie PASS | — | build 27226664 oznaczamy jako zweryfikowany w grze; profil gestów jako potwierdzony |
