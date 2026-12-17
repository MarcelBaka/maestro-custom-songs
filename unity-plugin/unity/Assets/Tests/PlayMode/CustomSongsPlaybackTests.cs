using System;
using System.Collections;
using System.IO;
using System.Linq;
using Maestro.CustomSongs.Library;
using Maestro.CustomSongs.Unity;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.TestTools;

namespace Maestro.CustomSongs.Tests.PlayMode
{
    public class CustomSongsPlaybackTests
    {
        /// <summary>
        /// The CustomSongs folder under test. Prefer the one produced by `npm run pipeline`
        /// (ZIP exported by the editor and installed by the manager); otherwise copy the shared fixture
        /// into a temp folder whose path contains spaces and Polish characters.
        /// </summary>
        private static string SongsRoot(out string expectedId)
        {
            var pipeline = Environment.GetEnvironmentVariable("MCS_PIPELINE_SONGS_ROOT");
            if (!string.IsNullOrEmpty(pipeline))
            {
                expectedId = Environment.GetEnvironmentVariable("MCS_PIPELINE_SONG_ID");
                return pipeline;
            }
            var repo = Environment.GetEnvironmentVariable("MCS_REPO_ROOT");
            Assume.That(!string.IsNullOrEmpty(repo), "set MCS_PIPELINE_SONGS_ROOT (npm run pipeline) or MCS_REPO_ROOT");
            var root = Path.Combine(Path.GetTempPath(), "mcs-unity", "Ścieżka z odstępami – Żółć", CustomSongLibrary.FolderName);
            var dest = Path.Combine(root, "fixture.song");
            Directory.CreateDirectory(dest);
            foreach (var f in Directory.GetFiles(Path.Combine(repo, "fixtures", "contracts", "packages", "package-full")))
                File.Copy(f, Path.Combine(dest, Path.GetFileName(f)), true);
            expectedId = "fixture.song";
            return root;
        }

        [UnityTest]
        [Timeout(60000)]
        public IEnumerator PlaysInstalledSongAgainstDspClock()
        {
            var root = SongsRoot(out var expectedId);
            Assert.That(root, Does.Contain(" "), "path must contain spaces");
            Assert.That(root.Any(c => c > 127), "path must contain non-ASCII characters");

            var go = new GameObject("player");
            var player = go.AddComponent<CustomSongsPlayer>();
            player.autoStart = false;
            player.songsRootOverride = root;
            player.songId = expectedId;
            yield return player.LoadAndPlay();
            Assert.AreEqual(CustomSongsPlayer.PlayerState.Playing, player.State, player.Error);

            // the clip was decoded by UnityWebRequestMultimedia and matches song.json
            Assert.AreEqual(player.Song.Manifest.Audio.DurationMs / 1000.0, player.Clip.length, 0.06, "clip length");

            double deadline = Time.realtimeSinceStartupAsDouble + player.Clip.length + 10;
            while (player.State == CustomSongsPlayer.PlayerState.Playing && Time.realtimeSinceStartupAsDouble < deadline) yield return null;
            Assert.AreEqual(CustomSongsPlayer.PlayerState.Finished, player.State, "playback did not finish (DSP clock not advancing?)");

            // every note fired exactly once, in order, never before its time on the DSP clock
            Assert.AreEqual(player.Beatmap.Notes.Count, player.Hits.Count);
            foreach (var h in player.Hits)
            {
                Assert.GreaterOrEqual(h.SongTimeMs, h.Note.T, $"note {h.Note.T} fired early");
                Assert.Less(h.SongTimeMs - h.Note.T, 120, $"note {h.Note.T} fired {h.SongTimeMs - h.Note.T:F1} ms late");
            }
            // the DSP-based song clock follows the audio actually playing
            Assert.Less(player.MaxClockDriftMs, 80, "DSP song clock drifts from AudioSource position");
            Debug.Log($"[CustomSongs] verified {player.Hits.Count} notes; max lateness {player.Hits.Max(h => h.SongTimeMs - h.Note.T):F1} ms; clock drift {player.MaxClockDriftMs:F1} ms");
            UnityEngine.Object.Destroy(go);
        }

#if UNITY_EDITOR
        [UnityTest]
        [Timeout(60000)]
        public IEnumerator TestSceneAutoStartsFromEnvironment()
        {
            var root = SongsRoot(out var expectedId);
            Environment.SetEnvironmentVariable("MCS_SONGS_ROOT", root);
            const string scene = "Assets/Scenes/CustomSongsTest.unity";
            Assume.That(File.Exists(scene), "run SceneBuilder.Build first");
            yield return UnityEditor.SceneManagement.EditorSceneManager.LoadSceneAsyncInPlayMode(scene, new LoadSceneParameters(LoadSceneMode.Single));
            var player = UnityEngine.Object.FindFirstObjectByType<CustomSongsPlayer>();
            Assert.NotNull(player);
            double deadline = Time.realtimeSinceStartupAsDouble + 10;
            while (player.State != CustomSongsPlayer.PlayerState.Playing && player.State != CustomSongsPlayer.PlayerState.Failed && Time.realtimeSinceStartupAsDouble < deadline) yield return null;
            Assert.AreEqual(CustomSongsPlayer.PlayerState.Playing, player.State, player.Error);
            Assert.AreEqual(expectedId, player.Song.Manifest.Id);
            yield return new WaitForSeconds(1f);
            Assert.Greater(player.Spawns.Count, 0, "notes spawned in the scene");
        }
#endif
    }
}
