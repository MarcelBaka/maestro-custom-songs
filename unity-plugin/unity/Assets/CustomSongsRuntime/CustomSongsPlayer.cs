using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Maestro.CustomSongs.Contracts;
using Maestro.CustomSongs.IO;
using Maestro.CustomSongs.Library;
using Maestro.CustomSongs.Playback;
using UnityEngine;
using UnityEngine.Networking;

namespace Maestro.CustomSongs.Unity
{
    /// <summary>
    /// Test-scene player: reads CustomSongs/, loads audio with UnityWebRequestMultimedia and plays
    /// the beatmap against the DSP clock (AudioSettings.dspTime), never against frame time.
    /// </summary>
    public sealed class CustomSongsPlayer : MonoBehaviour
    {
        public enum PlayerState { Idle, Loading, Playing, Finished, Failed }

        public struct NoteEvent
        {
            public Note Note;
            public double SongTimeMs;
            public double AudioTimeMs;
        }

        [Tooltip("Folder CustomSongs. Empty: env MCS_SONGS_ROOT, then <project or game folder>/CustomSongs.")]
        public string songsRootOverride;
        public string songId;
        public string difficultyId;
        public bool autoStart = true;
        public double startDelaySec = 0.5;
        public float noteLeadMs = 1500f;
        public float unitsPerSecond = 6f;
        public float laneSpacing = 1.2f;

        public PlayerState State { get; private set; } = PlayerState.Idle;
        public string Error { get; private set; }
        public LoadedSong Song { get; private set; }
        public Beatmap Beatmap { get; private set; }
        public AudioClip Clip { get; private set; }
        public double DspStart { get; private set; }
        public List<LoadedSong> Scanned { get; private set; } = new List<LoadedSong>();
        public readonly List<NoteEvent> Hits = new List<NoteEvent>();
        public readonly List<NoteEvent> Spawns = new List<NoteEvent>();
        /// <summary>Largest |songClock − AudioSource.time| observed while playing (ms).</summary>
        public double MaxClockDriftMs { get; private set; }

        private AudioSource _source;
        private NoteScheduler _spawn;
        private NoteScheduler _hit;
        private readonly List<(Note note, Transform t)> _visuals = new List<(Note, Transform)>();

        public static string ResolveSongsRoot(string overridePath)
        {
            if (!string.IsNullOrEmpty(overridePath)) return overridePath;
            var env = Environment.GetEnvironmentVariable("MCS_SONGS_ROOT");
            if (!string.IsNullOrEmpty(env)) return env;
            return Path.Combine(Path.GetDirectoryName(Application.dataPath) ?? ".", CustomSongLibrary.FolderName);
        }

        private IEnumerator Start()
        {
            if (autoStart) yield return LoadAndPlay();
        }

        private void Fail(string message)
        {
            Error = message;
            State = PlayerState.Failed;
            Debug.LogError("[CustomSongs] " + message);
        }

        public static AudioType AudioTypeFor(string path)
        {
            switch (Path.GetExtension(path).ToLowerInvariant())
            {
                case ".ogg": return AudioType.OGGVORBIS;
                case ".mp3": return AudioType.MPEG;
                case ".wav": return AudioType.WAV;
                default: return AudioType.UNKNOWN;
            }
        }

        public IEnumerator LoadAndPlay()
        {
            State = PlayerState.Loading;
            var root = ResolveSongsRoot(songsRootOverride);
            Scanned = CustomSongLibrary.Scan(root);
            foreach (var s in Scanned.Where(s => s.Status != SongStatus.Ready))
                Debug.LogWarning($"[CustomSongs] skipped {s}: {string.Join("; ", s.Issues)}");
            Song = Scanned.FirstOrDefault(s => s.Status == SongStatus.Ready && (string.IsNullOrEmpty(songId) || s.Manifest.Id == songId));
            if (Song == null) { Fail($"no playable song in {root}"); yield break; }

            var diff = Song.Manifest.Difficulties.FirstOrDefault(d => d.Id == difficultyId) ?? Song.Manifest.Difficulties[0];
            Beatmap = Song.Beatmaps[diff.Id];

            var uri = PathSafety.ToFileUri(Song.AudioPath);
            using (var req = UnityWebRequestMultimedia.GetAudioClip(uri, AudioTypeFor(Song.AudioPath)))
            {
                ((DownloadHandlerAudioClip)req.downloadHandler).streamAudio = false;
                yield return req.SendWebRequest();
                if (req.result != UnityWebRequest.Result.Success) { Fail($"audio load failed ({uri}): {req.error}"); yield break; }
                Clip = DownloadHandlerAudioClip.GetContent(req);
            }
            if (Clip == null) { Fail("audio clip is null"); yield break; }
            while (Clip.loadState == AudioDataLoadState.Loading) yield return null;
            if (Clip.loadState != AudioDataLoadState.Loaded) { Fail("audio data not loaded: " + Clip.loadState); yield break; }
            Clip.name = Song.Manifest.Id;

            _spawn = new NoteScheduler(Beatmap.Notes, noteLeadMs);
            _hit = new NoteScheduler(Beatmap.Notes, 0);
            // Unity objects overload ==, so `??` would not see a missing component: test explicitly.
            _source = gameObject.GetComponent<AudioSource>();
            if (_source == null) _source = gameObject.AddComponent<AudioSource>();
            _source.playOnAwake = false;
            _source.clip = Clip;
            DspStart = AudioSettings.dspTime + startDelaySec;
            _source.PlayScheduled(DspStart);
            State = PlayerState.Playing;
            Debug.Log($"[CustomSongs] playing {Song.Manifest.Id} ({Beatmap.Notes.Count} notes) from {root} at dsp {DspStart:F3}");
        }

        /// <summary>Song position from the audio DSP clock.</summary>
        public double SongTimeMs => NoteScheduler.SongTimeMs(AudioSettings.dspTime, DspStart);

        private void Update()
        {
            if (State != PlayerState.Playing) return;
            double t = SongTimeMs;
            double audioMs = _source.isPlaying ? _source.timeSamples * 1000.0 / Clip.frequency : double.NaN;
            if (!double.IsNaN(audioMs) && t > 50 && t < Clip.length * 1000 - 50)
                MaxClockDriftMs = Math.Max(MaxClockDriftMs, Math.Abs(t - audioMs));

            foreach (var n in _spawn.Poll(t))
            {
                Spawns.Add(new NoteEvent { Note = n, SongTimeMs = t, AudioTimeMs = audioMs });
                var go = GameObject.CreatePrimitive(PrimitiveType.Cube);
                go.name = $"note {n.T}ms lane {n.Lane}";
                go.transform.SetParent(transform, false);
                go.transform.localScale = new Vector3(1f, 0.3f, n.Type == NoteType.Hold ? Math.Max(0.3f, n.DurationMs / 1000f * unitsPerSecond) : 0.3f);
                _visuals.Add((n, go.transform));
            }
            foreach (var n in _hit.Poll(t)) Hits.Add(new NoteEvent { Note = n, SongTimeMs = t, AudioTimeMs = audioMs });

            for (int i = _visuals.Count - 1; i >= 0; i--)
            {
                var (note, tr) = _visuals[i];
                float z = (float)((note.T + note.DurationMs / 2.0 - t) / 1000.0 * unitsPerSecond);
                tr.localPosition = new Vector3((note.Lane - 1.5f) * laneSpacing, 0f, z);
                if (t > note.EndMs + 300) { Destroy(tr.gameObject); _visuals.RemoveAt(i); }
            }

            if (_hit.Remaining == 0 && t > Clip.length * 1000 + 100) State = PlayerState.Finished;
        }
    }
}
