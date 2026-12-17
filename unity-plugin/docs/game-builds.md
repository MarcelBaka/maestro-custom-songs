# Buildy gry Maestro — rozpoznanie integracji (Etap 5)

Stan na 2026-12-17. Dane zebrane z lokalnej instalacji bez uruchamiania gry. Nic w instalacji nie zostało zmienione.

## Zbadany build

| Pole | Wartość | Źródło |
|---|---|---|
| Steam app id | 2701700 | `D:\Steam\steamapps\appmanifest_2701700.acf` |
| Steam build id | 27226664 | `buildid` w tym samym pliku |
| Folder | `D:\Steam\steamapps\common\Maestro\WindowsNoEditor` | — |
| Plik wykonywalny | `Maestro\Binaries\Win64\Maestro-Win64-Shipping.exe` (75 504 640 B, data w manifeście 2026-12-02) | `Manifest_NonUFSFiles_Win64.txt` |
| SHA-256 exe | `da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839` | `Get-FileHash` |
| **Silnik** | **Unreal Engine 4.27** (`++UE4+Release-4.27` w exe) | `GameBuildProbe.FindUnrealVersion` |
| Zasoby | `Maestro\Content\Paks\pakchunk0…5-WindowsNoEditor.pak` (≈2,65 GB) | — |
| Linkowanie | monolityczne (logika gry w jednym exe, bez modułowych DLL) | zawartość `Binaries\Win64` |
| VR | OpenXR (`openxr_loader.dll`), OpenVR 1.5.17, wiązania SteamVR (Index, Vive, Rift, WMR) | `Engine\Binaries\ThirdParty`, `Config\SteamVRBindings` |
| Audio silnika | libogg / libvorbis (UE4) | `Engine\Binaries\ThirdParty` |

Test automatyczny: `IntegrationTests.RealMaestroInstallIsUnrealAndGetsNullAdapter` (`MAESTRO_INSTALL_DIR=D:\Steam\steamapps\common\Maestro`). Wynik: **zaliczony** — sonda zwraca `Unreal 4.27`, fabryka zwraca `NullGameAdapter`.

## Wniosek

Polecenie zakładało grę na Unity (wybór backendu Mono albo IL2CPP, loader BepInEx/MelonLoader, patche Harmony). **Zainstalowany Maestro nie jest grą na Unity**, więc:

- backendu Mono/IL2CPP **nie da się ustalić**, bo nie istnieje (brak `UnityPlayer.dll`, `GameAssembly.dll`, `*_Data/Managed`);
- **nie ma loadera Unity** do zweryfikowania;
- **Harmony nie może się wpiąć** — patchuje metody .NET, a gra jest natywnym kodem C++ UE4;
- **nie potwierdzono żadnych sygnatur punktów wpięcia**.

Dlatego `GameBuildRegistry.Verified` jest pusty, `GameAdapterFactory.PatchingAdapterFactory` nie jest ustawiony, a `GameAdapterFactory.Create` zwraca `NullGameAdapter` z powodem `game runs on Unreal 4.27; Harmony/Unity hooks cannot apply`. W repozytorium nie ma kodu Harmony i żaden patch nie jest aktywny.

Moduły niezależne od integracji działają i są przetestowane: kontrakty, edytor, menedżer i runtime Unity (scena testowa jako odtwarzacz referencyjny).

## Czego brakuje do zamknięcia etapu 5

Etap pozostaje **zablokowany** i jest prowadzony jako kamień milowy **M-UE** (adapter Unreal) w SPEC.md §7; Unity pozostaje środowiskiem testowym. Test w grze nie został wykonany (2026-12-17): w tej sesji nie było zgody na zewnętrzne narzędzie modujące ani możliwości przejścia testu w goglach. Do zamknięcia potrzebny jest jeden z dwóch warunków:

1. **Decyzja o zmianie celu integracji na Unreal (zalecane).** Trzeba zaktualizować §7 SPEC.md. Realna ścieżka to [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) (wstrzykiwanie przez proxy DLL, dostęp przez refleksję UObject, mody Lua/C++). Wtedy należy:
   - sprawdzić, czy UE4SS obsługuje ten build 4.27 (wymaga uruchomienia gry z UE4SS i wygenerowania dumpu — **potrzebny zestaw Windows PCVR**, bo gra startuje w VR);
   - na podstawie dumpu (`UE4SS_ObjectDump.txt`, CXXHeaderDump) zidentyfikować klasę katalogu utworów i funkcję ładowania mapy, a następnie potwierdzić ich sygnatury i wpisać je do tej tabeli;
   - napisać adapter Unreal (mod UE4SS), który czyta `CustomSongs/` tym samym kontraktem (schematy w `/schemas`, reguły S1–S5);
   - przeprowadzić test akceptacyjny w goglach: utwór zainstalowany przez menedżer pojawia się w grze i gra się zgodnie z mapą.
2. **Unity-owy build Maestro** (jeśli taki istnieje, np. inna platforma lub wersja deweloperska): uruchomić `GameBuildProbe.Probe` na jego folderze, ustalić backend i loader, potwierdzić sygnatury, a następnie dodać wpis `VerifiedBuild` (SHA-256 exe, backend, loader + wersja, sygnatury) i adapter Harmony aktywowany wyłącznie dla tego wpisu.

Testu, którego brakuje, nie da się wykonać na tej maszynie bez gogli PCVR i bez decyzji z punktu 1: „utwór z `CustomSongs/` jest widoczny i grywalny w Maestro”.

## Szablon wpisu dla zweryfikowanego buildu

| Pole | Wartość |
|---|---|
| Steam build id | |
| SHA-256 exe | |
| Silnik / backend | |
| Loader + wersja | |
| Potwierdzone sygnatury (klasa::metoda, parametry, zwracany typ) | |
| Jak potwierdzono (dump, dekompilacja, test w grze) | |
| Data i osoba | |
