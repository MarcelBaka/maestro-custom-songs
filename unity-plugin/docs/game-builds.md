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

Etap pozostaje otwarty — test w grze na buildzie 27226664 nie został wykonany. Unity jest wyłącznie środowiskiem referencyjnym.

### Aktualizacja rozpoznania — 2026-12-17

Zidentyfikowano [ScarVite/Maestro-Mods](https://github.com/ScarVite/Maestro-Mods/blob/f629676bd579450bc9cdaf6eea262b7cadedda27/TECHNICAL.md). Autor raportuje działające dodatkowe utwory w starszym buildzie z 2026-08-10 (UE 4.27.2) dzięki PAK w `Content/Paks/~mods`, z nowymi zasobami oraz nakładką na `/Game/LEVEL/Teatro/DA_Tracks`. To rozpoznanie zewnętrzne, nie pomiar naszego buildu. Wtedy nie było szyfrowania ani plików .sig; ten stan nie został jeszcze sprawdzony dla naszego builda.

### Etap A — pomiar buildu 27226664 (2026-12-17, tylko odczyt)

Szczegóły i polecenie do powtórzenia: [docs/unreal-probe-report.md](../../docs/unreal-probe-report.md).

- Wszystkie 6 `pakchunk*.pak`: PAK **v11**, indeks i wpisy **niezaszyfrowane**, kompresja **Zlib**; brak `.sig`, `.utoc`, `.ucas` i folderu `~mods`.
- Pakiety z **właściwościami z tagami** — zasoby czytelne i zapisywalne bez mapowań.
- Struktura katalogu jak w starszym buildzie: `DA_Tracks` (TrackListAsset, 22 utwory) → `DA_Track_*` (TrackAsset) → `Map_*` (MaestroMapAsset) → `Score_*` (ScoreAsset) → `*_Cue` (SoundCue) → SoundWave (OGG inline, 48 kHz stereo).
- Montowanie dodatkowego PAK i rozgrywka: **niezweryfikowane w grze**. Wpis kompatybilności pozostaje pusty.
- 2026-12-18: wartości `EScoreToken`/`EScoreTokenType`/`EDynamicsType` odczytane z refleksji EXE; łańcuch katalogu `ContentPackage → UnlockableList → DA_Tracks` potwierdzony statycznie. Adapter Unreal (`unreal-adapter/`) ma profil `maestro-27226664-v2` (`COMPATIBLE_STATIC`). Unity/`NullGameAdapter` bez zmian — dotyczą środowiska testowego, nie gry.

**Dalszy plan M-UE** — [instrukcja techniczna dla Claude Code](../../docs/UNREAL_INTEGRATION.md):

1. Read-only analiza PAK aktualnego buildu: podpisy, wersja, klasy i właściwości, zależności audio i map.
2. Adapter niezmienionych kontraktów oraz generator własnych zasobów/PAK w stagingu.
3. Autoryzowany test syntetycznego utworu na Windows PCVR.
4. Integracja z managerem po potwierdzeniu działania.

UE4SS jest opcjonalnym narzędziem diagnostycznym lub alternatywą do rejestracji runtime, jeżeli ścieżka PAK-only okaże się niewystarczająca. Nie zakłada się żadnych hooków, nie omija zabezpieczeń i nie aktywuje wpisu kompatybilności bez rzeczywistego testu. Wcześniejsza sugestia Harmony nie ma zastosowania do rozpoznanego buildu Unreal.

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
