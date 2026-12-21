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
        /// <summary>Both hands (Maestro's accent): 0 = no, 2 or 3 = the gesture counts that many times.</summary>
        public int Accent;
        /// <summary>Hand held low (Maestro's Low type).</summary>
        public bool Low;
        public long EndMs => T + (Type == NoteType.Hold ? DurationMs : 0);
    }

    /// <summary>From time T on, this side of the orchestra (Maestro section position, 90 = centre) plays.</summary>
    public sealed class SideChange
    {
        public long T;
        public int Side;
    }

    /// <summary>What a section does from T to EndT: sustain (hold), cut (release), contain (hold low), crescendo, decrescendo.</summary>
    public sealed class Dynamics
    {
        public long T;
        public long EndT;
        public string Kind;
        /// <summary>0 = the side playing at T.</summary>
        public int Side;
    }

    /// <summary>A cue: the player points at these musicians at time T.</summary>
    public sealed class Cue
    {
        public long T;
        public string Instrument;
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
        /// <summary>Optional game elements (empty when the beatmap does not use them).</summary>
        public List<SideChange> Sides = new List<SideChange>();
        public List<Dynamics> Dynamics = new List<Dynamics>();
        public List<Cue> Cues = new List<Cue>();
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
