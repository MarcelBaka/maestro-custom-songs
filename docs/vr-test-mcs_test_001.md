# Test w VR — `mcs_test_001` (etap D, sesja 1)

Wykonuje: właściciel instalacji, na Windows PCVR. Claude Code **nie** kopiuje plików do folderu gry — robisz to sam poleceniami niżej.

## Co testujemy

| Element | Wartość |
|---|---|
| Build gry | Steam 27226664, EXE SHA-256 `da03c161…9d816839` |
| Paczka | `out/unreal-build/MaestroCustomSongs_P.pak`, SHA-256 `224c8ae4cfa67615895ceaa600825eb7ba9baeb333be3420d83d5fb855644736`, 210 569 B |
| Utwór | **Custom Song Test** — MCS Test Generator, 40 s syntetycznego dźwięku (ton 330 Hz + kliknięcie co 0,5 s, 120 BPM) |
| Poziomy | Easy, Medium, Hard i Expert wskazują tę samą mapę Easy |
| Mapa | po 2 s count-in (4 uderzenia): od 4,0 s co 1 s gest, naprzemiennie **Down**, **Up** (37 gestów, ostatni w 40,0 s) |
| Zapożyczone z gry (referencje, nie kopie) | orkiestra, animacje muzyków i analiza głośności utworu Dvořáka, okładka „From the New World” |

Gesty Down/Up to **hipoteza** (`maestro-27226664-hypothesis-v1`: token 1 = Down, 0 = Up). Test ma to rozstrzygnąć.

## Zanim zaczniesz

1. Zamknij grę i SteamVR.
2. Zdecyduj o kopii zapisów gry (Steam Cloud lub ręczna kopia) — paczka nie zmienia zapisów, ale to pierwszy test.
3. Najlepiej uruchom Steam w **trybie offline**, żeby żaden wynik custom nie trafił do rankingów online (tagi rankingów są puste, ale to niezweryfikowane).
4. Sprawdź, czy w folderze `~mods` nie ma innych modów nadpisujących `DA_Tracks` — kolidowałyby z tą paczką.

## Instalacja (PowerShell, gra zamknięta)

```powershell
$mods = "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods"
New-Item -ItemType Directory -Force -Path $mods | Out-Null
Copy-Item "C:\Users\kulo\Documents\maestro-custom-songs\out\unreal-build\MaestroCustomSongs_P.pak" $mods
(Get-FileHash "$mods\MaestroCustomSongs_P.pak" -Algorithm SHA256).Hash
```

Hash musi być `224C8AE4CFA67615895CEAA600825EB7BA9BAEB333BE3420D83D5FB855644736`.

## Wycofanie (gra zamknięta)

Usuwa wyłącznie naszą paczkę; oryginalne `pakchunk*.pak` nie były zmieniane.

```powershell
Remove-Item "D:\Steam\steamapps\common\Maestro\WindowsNoEditor\Maestro\Content\Paks\~mods\MaestroCustomSongs_P.pak"
```

Po wycofaniu uruchom grę bez moda i sprawdź, że startuje normalnie.

## Lista kontrolna — wpisz PASS / FAIL / NOT_RUN

| # | Sprawdzenie | Wynik | Uwagi |
|---|---|---|---|
| 1 | Gra uruchamia się bez crasha | | |
| 2 | „Custom Song Test” pojawia się w menu **dokładnie raz**; pozostałe utwory nadal są dostępne | | |
| 3 | Można wybrać poziom (Easy) i rozpocząć koncert | | |
| 4 | Słychać **nasz** dźwięk (ton + kliknięcia), nie muzykę Dvořáka | | |
| 5 | Pierwszy gest pojawia się po ok. 4 s, potem co sekundę; gesty idą w rytm kliknięć | | |
| 6 | Kierunki: naprzemiennie dół / góra (jeśli inne — zapisz jakie) | | |
| 7 | Gra reaguje na poprawnie wykonane gesty | | |
| 8 | Koncert kończy się (aplauz ok. 41,75 s) | | |
| 9 | Powrót do menu bez awarii | | |
| 10 | Po wycofaniu paczki gra startuje i utworu nie ma | | |

Zapisz też: datę, kto testował, czy Steam był offline, co dokładnie się stało przy pierwszym FAIL (komunikat, moment, zrzut ekranu z gogli lub z podglądu SteamVR).

## Jak czytać wyniki

- **1 FAIL (crash przy starcie):** wycofaj paczkę. Podejrzane: format którejś nowej klasy lub `HashSignature`.
- **2 FAIL (brak w menu, gra działa):** gra nie montuje `~mods` w tym buildzie albo menu nie czyta nakładki `DA_Tracks`. Kolejny krok: diagnostyka (np. UE4SS) — wymaga osobnej zgody.
- **4 FAIL:** problem z SoundWave/SoundCue.
- **5–6 inne niż oczekiwane:** popraw profil gestów — to dokładnie ta informacja, której brakuje.
- Wszystko PASS: build 27226664 można oznaczyć jako zweryfikowany w grze dla tej ścieżki, a profil gestów jako potwierdzony.
