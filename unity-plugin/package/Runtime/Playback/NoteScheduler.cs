using System;
using System.Collections.Generic;
using Maestro.CustomSongs.Contracts;

namespace Maestro.CustomSongs.Playback
{
    /// <summary>
    /// Engine-independent note timing. The song clock is derived from the audio DSP clock:
    /// songTimeMs = (dspNow - dspStart) * 1000. It never uses frame time, so it cannot drift from audio.
    /// </summary>
    public sealed class NoteScheduler
    {
        private readonly List<Note> _notes;
        private readonly double _leadMs;
        private int _next;

        public NoteScheduler(IEnumerable<Note> notes, double leadMs = 0)
        {
            _notes = new List<Note>(notes);
            _notes.Sort((a, b) => a.T != b.T ? a.T.CompareTo(b.T) : a.Lane.CompareTo(b.Lane));
            _leadMs = leadMs;
        }

        public int Remaining => _notes.Count - _next;
        public int Total => _notes.Count;

        public static double SongTimeMs(double dspNow, double dspStart) => (dspNow - dspStart) * 1000.0;

        /// <summary>Returns notes whose spawn time (t - lead) is due at songTimeMs, each exactly once.</summary>
        public List<Note> Poll(double songTimeMs)
        {
            var due = new List<Note>();
            while (_next < _notes.Count && _notes[_next].T - _leadMs <= songTimeMs) due.Add(_notes[_next++]);
            return due;
        }

        /// <summary>Seek: forget notes before songTimeMs (used when starting mid-song).</summary>
        public void SeekTo(double songTimeMs)
        {
            _next = 0;
            while (_next < _notes.Count && _notes[_next].T - _leadMs < songTimeMs) _next++;
        }

        /// <summary>Hit judgement against the DSP song time; returns signed error in ms or null when outside the window.</summary>
        public static double? Judge(Note note, double songTimeMs, double windowMs)
        {
            var err = songTimeMs - note.T;
            return Math.Abs(err) <= windowMs ? err : (double?)null;
        }
    }
}
