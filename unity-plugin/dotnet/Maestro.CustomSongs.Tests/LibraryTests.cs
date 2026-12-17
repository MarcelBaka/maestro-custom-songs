using System;
using System.IO;
using System.Linq;
using Maestro.CustomSongs.Integration;
using Maestro.CustomSongs.Library;
using Xunit;

namespace Maestro.CustomSongs.Tests
{
    public class LibraryTests
    {
        private static string CopyPackage(string fixture, string songsRoot, string id = "fixture.song")
        {
            var dest = Path.Combine(songsRoot, id);
            Directory.CreateDirectory(dest);
            foreach (var f in Directory.GetFiles(Path.Combine(TestPaths.Contracts, "packages", fixture)))
                File.Copy(f, Path.Combine(dest, Path.GetFileName(f)));
            return dest;
        }

        [Fact]
        public void LoadsSongFromPathWithSpacesAndPolishCharacters()
        {
            var root = Path.Combine(TestPaths.NewTempDir("Gra z odstępami – Żółć Łódź"), CustomSongLibrary.FolderName);
            CopyPackage("package-full", root);
            var songs = CustomSongLibrary.Scan(root);
            var s = Assert.Single(songs);
            Assert.Equal(SongStatus.Ready, s.Status);
            Assert.Equal("fixture.song", s.Manifest.Id);
            Assert.True(File.Exists(s.AudioPath));
            Assert.Equal(4, s.Beatmaps["normal"].Notes.Count);
        }

        [Fact]
        public void ReportsMissingAudioForNoAudioPackage()
        {
            var root = TestPaths.NewTempDir("CustomSongs");
            CopyPackage("package-noaudio", root);
            Assert.Equal(SongStatus.MissingAudio, CustomSongLibrary.Scan(root).Single().Status);
        }

        [Fact]
        public void SkipsManagerFoldersAndRejectsInvalidSongs()
        {
            var root = TestPaths.NewTempDir("CustomSongs");
            Directory.CreateDirectory(Path.Combine(root, ".staging", "tx1"));
            Directory.CreateDirectory(Path.Combine(root, ".backup"));
            CopyPackage("package-note-past-end", root);
            var s = Assert.Single(CustomSongLibrary.Scan(root));
            Assert.Equal(SongStatus.Invalid, s.Status);
            Assert.Contains(s.Issues, i => i.Code == "E_NOTE_PAST_END");
        }

        [Fact]
        public void RejectsFolderNameThatDoesNotMatchId()
        {
            var root = TestPaths.NewTempDir("CustomSongs");
            CopyPackage("package-full", root, "other.name");
            Assert.Equal(SongStatus.Invalid, CustomSongLibrary.Scan(root).Single().Status);
        }

        [Fact]
        public void MissingRootGivesEmptyList() => Assert.Empty(CustomSongLibrary.Scan(Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString())));

        /// <summary>
        /// D9: reads the very package the editor exporter produced and the mod manager installed.
        /// Set by `npm run pipeline` (scripts/pipeline-e2e.ts).
        /// </summary>
        [EnvFact("MCS_PIPELINE_SONGS_ROOT", "run `npm run pipeline`, which exports, installs and then runs this test")]
        public void ReadsPackageExportedByEditorAndInstalledByManager()
        {
            var root = Environment.GetEnvironmentVariable("MCS_PIPELINE_SONGS_ROOT");
            var expectedId = Environment.GetEnvironmentVariable("MCS_PIPELINE_SONG_ID");
            Assert.Contains(" ", root);
            Assert.True(root.Any(c => c > 127), "path must contain non-ASCII characters");
            var song = CustomSongLibrary.Scan(root).Single(s => Path.GetFileName(s.Directory) == expectedId);
            Assert.Equal(SongStatus.Ready, song.Status);
            Assert.True(File.Exists(Path.Combine(song.Directory, ".install.json")), "installed by manager (receipt present)");
            Assert.NotEmpty(song.Beatmaps.Values.First().Notes);
        }
    }

    public class IntegrationTests
    {
        [Fact]
        public void NoGameMeansNullAdapter()
        {
            var a = GameAdapterFactory.Create(null);
            Assert.IsType<NullGameAdapter>(a);
            Assert.False(a.PatchesActive);
        }

        [Fact]
        public void RegistryIsEmptySoNoPatchesForAnyUnityBuild()
        {
            Assert.Empty(GameBuildRegistry.Verified);
            var a = GameAdapterFactory.Create(new GameBuildInfo { Engine = GameEngine.UnityMono, ExecutableSha256 = new string('a', 64) });
            Assert.False(a.PatchesActive);
        }

        [Fact]
        public void ProbeDetectsFakeUnityBackends()
        {
            var mono = TestPaths.NewTempDir("MonoGame");
            File.WriteAllText(Path.Combine(mono, "UnityPlayer.dll"), "");
            Directory.CreateDirectory(Path.Combine(mono, "Game_Data", "Managed"));
            File.WriteAllText(Path.Combine(mono, "Game.exe"), "exe");
            Assert.Equal(GameEngine.UnityMono, GameBuildProbe.Probe(mono).Engine);

            var il2cpp = TestPaths.NewTempDir("Il2cppGame");
            File.WriteAllText(Path.Combine(il2cpp, "UnityPlayer.dll"), "");
            File.WriteAllText(Path.Combine(il2cpp, "GameAssembly.dll"), "");
            Assert.Equal(GameEngine.UnityIl2Cpp, GameBuildProbe.Probe(il2cpp).Engine);
        }

        /// <summary>Stage 5 against the real install found on this machine (Steam app 2701700).</summary>
        [EnvFact("MAESTRO_INSTALL_DIR", "set it to the Maestro install folder, e.g. D:\\Steam\\steamapps\\common\\Maestro")]
        public void RealMaestroInstallIsUnrealAndGetsNullAdapter()
        {
            var info = GameBuildProbe.Probe(Environment.GetEnvironmentVariable("MAESTRO_INSTALL_DIR"));
            Assert.Equal(GameEngine.Unreal, info.Engine);
            Assert.Equal("4.27", info.EngineVersion);
            var a = GameAdapterFactory.Create(info);
            Assert.IsType<NullGameAdapter>(a);
            Assert.False(a.PatchesActive);
        }
    }
}
