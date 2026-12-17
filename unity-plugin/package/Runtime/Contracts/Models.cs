using System.Collections.Generic;

namespace Maestro.CustomSongs.Contracts
{
    public enum NoteType { Tap, Hold }

    public sealed class Note
    {
        public long T;
        public int Lane;
        public NoteType Type;
        public long DurationMs;
        public long EndMs => T + (Type == NoteType.Hold ? DurationMs : 0);
    }

    public sealed class Timing
    {
        public double Bpm;
        public double OffsetMs;
        public int Snap;
    }

    public sealed class Beatmap
    {
        public Timing Timing;
        public List<Note> Notes = new List<Note>();
    }

    public sealed class DifficultyRef
    {
        public string Id;
        public string Name;
        public string File;
        public int Level;
    }

    public sealed class AudioRef
    {
        public string File;
        public string Sha256;
        public long DurationMs;
    }

    public sealed class SongManifest
    {
        public string Id;
        public string Title;
        public string Artist;
        public string Mapper;
        public string Version;
        public AudioRef Audio;
        public List<DifficultyRef> Difficulties = new List<DifficultyRef>();
    }
}
