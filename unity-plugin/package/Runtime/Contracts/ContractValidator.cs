using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Maestro.CustomSongs.Json;

namespace Maestro.CustomSongs.Contracts
{
    public static class ErrorCodes
    {
        public const string Schema = "E_SCHEMA";
        public const string NotesUnsorted = "E_NOTES_UNSORTED";
        public const string NoteDuplicate = "E_NOTE_DUPLICATE";
        public const string HoldDuration = "E_HOLD_DURATION";
        public const string NotePastEnd = "E_NOTE_PAST_END";
        public const string MissingFile = "E_MISSING_FILE";
        public const string DuplicateDifficulty = "E_DUPLICATE_DIFFICULTY";
        public const string AudioHash = "E_AUDIO_HASH";
        public const string UnsafePath = "E_UNSAFE_PATH";
    }

    public sealed class ValidationIssue
    {
        public string Code;
        public string Path;
        public string Message;
        public override string ToString() => $"{Code} {Path}: {Message}";
    }

    public class ValidationResult
    {
        public readonly List<ValidationIssue> Issues = new List<ValidationIssue>();
        public bool Ok => Issues.Count == 0;
        public IEnumerable<string> Codes => Issues.Select(i => i.Code).Distinct();
        internal void Add(string code, string path, string message) => Issues.Add(new ValidationIssue { Code = code, Path = path, Message = message });
    }

    public sealed class PackageValidation : ValidationResult
    {
        public SongManifest Manifest;
        public Dictionary<string, Beatmap> Beatmaps = new Dictionary<string, Beatmap>();
        public bool HasAudio;
    }

    /// <summary>
    /// C# mirror of src/core/validate.ts. The JSON Schemas in /schemas are the source of truth;
    /// fixtures/contracts/cases.json proves both implementations give identical verdicts.
    /// Patterns use \z instead of $ because .NET's $ also matches before a trailing newline.
    /// </summary>
    public static class ContractValidator
    {
        private const string SemVer = @"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z";
        private const string SongId = @"^[a-z0-9][a-z0-9._-]{2,63}\z";
        private const string Sha = @"^[0-9a-f]{64}\z";
        private static readonly int[] Snaps = { 1, 2, 3, 4, 6, 8, 12, 16 };
        private static readonly int[] Sides = { 40, 65, 90, 115, 140, 165 };
        private static readonly string[] DynamicsKinds = { "sustain", "cut", "contain", "crescendo", "decrescendo" };
        private static readonly string[] CueInstruments = { "tutti", "strings", "violins", "violin1", "violin2", "viola", "cello", "doubleBass", "woodwinds", "flute", "oboe", "clarinet", "bassoon", "brass", "horn", "trumpet", "trombone", "timpani", "cymbals" };

        // ---------------- song.json

        public static ValidationResult ValidateSongManifest(object json, string prefix = "song.json")
        {
            var r = new ValidationResult();
            var s = new Schema(r, prefix);
            var o = s.Obj(json, "", new[] { "formatVersion", "id", "title", "artist", "mapper", "version", "audio", "difficulties" },
                new[] { "formatVersion", "id", "title", "artist", "mapper", "version", "description", "tags", "cover", "audio", "difficulties" });
            if (o != null)
            {
                s.Const(o, "formatVersion", 1);
                s.Str(o, "id", 1, null, SongId);
                s.Str(o, "title", 1, 200);
                s.Str(o, "artist", 1, 200);
                s.Str(o, "mapper", 1, 100);
                s.Str(o, "version", null, null, SemVer);
                s.Str(o, "description", null, 2000, null, false);
                s.Str(o, "cover", null, null, @"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(png|jpg)\z", false);
                var tags = s.Arr(o, "tags", null, 20, false);
                if (tags != null) for (int i = 0; i < tags.Count; i++) s.StrValue(tags[i], $"/tags/{i}", 1, 40);
                if (o.TryGetValue("audio", out var a))
                {
                    var ao = s.Obj(a, "/audio", new[] { "file", "sha256", "durationMs" }, new[] { "file", "sha256", "durationMs", "previewStartMs", "sourceHint" });
                    if (ao != null)
                    {
                        s.Str(ao, "file", null, null, @"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(ogg|mp3|wav)\z", true, "/audio");
                        s.Str(ao, "sha256", null, null, Sha, true, "/audio");
                        s.Int(ao, "durationMs", 1, 3600000, true, "/audio");
                        s.Int(ao, "previewStartMs", 0, null, false, "/audio");
                        s.Str(ao, "sourceHint", null, 500, null, false, "/audio");
                    }
                }
                var diffs = s.Arr(o, "difficulties", 1, 8);
                if (diffs != null)
                {
                    for (int i = 0; i < diffs.Count; i++)
                    {
                        var p = $"/difficulties/{i}";
                        var d = s.Obj(diffs[i], p, new[] { "id", "name", "file", "level" }, new[] { "id", "name", "file", "level" });
                        if (d == null) continue;
                        s.Str(d, "id", null, null, @"^[a-z0-9][a-z0-9-]{0,31}\z", true, p);
                        s.Str(d, "name", 1, 40, null, true, p);
                        s.Str(d, "file", null, null, @"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.beatmap\.json\z", true, p);
                        s.Int(d, "level", 1, 20, true, p);
                    }
                }
            }
            if (!r.Ok) return r;

            var m = ToManifest(json);
            var ids = new HashSet<string>(StringComparer.Ordinal);
            var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < m.Difficulties.Count; i++)
            {
                var d = m.Difficulties[i];
                if (ids.Contains(d.Id) || files.Contains(d.File)) r.Add(ErrorCodes.DuplicateDifficulty, $"{prefix}/difficulties/{i}", $"duplicate difficulty {d.Id}");
                ids.Add(d.Id);
                files.Add(d.File);
            }
            return r;
        }

        // ---------------- beatmap

        public static ValidationResult ValidateBeatmap(object json, long? audioDurationMs = null, string prefix = "beatmap")
        {
            var r = new ValidationResult();
            var s = new Schema(r, prefix);
            var o = s.Obj(json, "", new[] { "formatVersion", "timing", "notes" }, new[] { "formatVersion", "timing", "notes", "sides", "dynamics", "cues" });
            if (o != null)
            {
                s.Const(o, "formatVersion", 1);
                if (o.TryGetValue("timing", out var t))
                {
                    var to = s.Obj(t, "/timing", new[] { "bpm", "offsetMs", "snap" }, new[] { "bpm", "offsetMs", "snap" });
                    if (to != null)
                    {
                        s.Num(to, "bpm", 20, 400, "/timing");
                        s.Num(to, "offsetMs", -10000, 10000, "/timing");
                        if (to.TryGetValue("snap", out var sn) && !(sn is double sd && Snaps.Any(x => x == sd)))
                            r.Add(ErrorCodes.Schema, prefix + "/timing/snap", "must be one of 1,2,3,4,6,8,12,16");
                    }
                }
                var notes = s.Arr(o, "notes", null, 20000);
                if (notes != null)
                {
                    for (int i = 0; i < notes.Count; i++)
                    {
                        var p = $"/notes/{i}";
                        var n = s.Obj(notes[i], p, new[] { "t", "lane", "type" }, new[] { "t", "lane", "type", "durationMs", "accent", "low" });
                        if (n == null) continue;
                        s.Int(n, "t", 0, null, true, p);
                        s.Int(n, "lane", 0, 5, true, p);
                        s.Int(n, "durationMs", 1, null, false, p);
                        if (n.TryGetValue("accent", out var ac) && !(ac is double ad && (ad == 2 || ad == 3)))
                            r.Add(ErrorCodes.Schema, prefix + p + "/accent", "must be 2 or 3");
                        if (n.TryGetValue("low", out var lo) && !(lo is bool lb && lb))
                            r.Add(ErrorCodes.Schema, prefix + p + "/low", "must be true");
                        if (n.TryGetValue("type", out var ty) && !(ty is string ts && (ts == "tap" || ts == "hold")))
                            r.Add(ErrorCodes.Schema, prefix + p + "/type", "must be tap or hold");
                    }
                }
                var sides = s.Arr(o, "sides", null, 2000, false);
                if (sides != null)
                {
                    for (int i = 0; i < sides.Count; i++)
                    {
                        var p = $"/sides/{i}";
                        var so = s.Obj(sides[i], p, new[] { "t", "side" }, new[] { "t", "side" });
                        if (so == null) continue;
                        s.Int(so, "t", 0, null, true, p);
                        if (so.TryGetValue("side", out var sv) && !(sv is double sd2 && Sides.Any(x => x == sd2)))
                            r.Add(ErrorCodes.Schema, prefix + p + "/side", "must be one of 40,65,90,115,140,165");
                    }
                }
                var dyn = s.Arr(o, "dynamics", null, 5000, false);
                if (dyn != null)
                {
                    for (int i = 0; i < dyn.Count; i++)
                    {
                        var p = $"/dynamics/{i}";
                        var d = s.Obj(dyn[i], p, new[] { "t", "endT", "kind" }, new[] { "t", "endT", "kind", "side" });
                        if (d == null) continue;
                        s.Int(d, "t", 0, null, true, p);
                        s.Int(d, "endT", 0, null, true, p);
                        if (d.TryGetValue("kind", out var kv) && !(kv is string ks && Array.IndexOf(DynamicsKinds, ks) >= 0))
                            r.Add(ErrorCodes.Schema, prefix + p + "/kind", "must be one of sustain, cut, contain, crescendo, decrescendo");
                        if (d.TryGetValue("side", out var dv) && !(dv is double dd && Sides.Any(x => x == dd)))
                            r.Add(ErrorCodes.Schema, prefix + p + "/side", "must be one of 40,65,90,115,140,165");
                    }
                }
                var cues = s.Arr(o, "cues", null, 5000, false);
                if (cues != null)
                {
                    for (int i = 0; i < cues.Count; i++)
                    {
                        var p = $"/cues/{i}";
                        var c = s.Obj(cues[i], p, new[] { "t", "instrument" }, new[] { "t", "instrument" });
                        if (c == null) continue;
                        s.Int(c, "t", 0, null, true, p);
                        if (c.TryGetValue("instrument", out var iv) && !(iv is string ins && Array.IndexOf(CueInstruments, ins) >= 0))
                            r.Add(ErrorCodes.Schema, prefix + p + "/instrument", "must be one of " + string.Join(", ", CueInstruments));
                    }
                }
            }
            if (!r.Ok) return r;

            // Times are compared as doubles, like in the TypeScript validator: converted to long, a number past
            // the 64-bit range turns negative and would pass the end-of-song check.
            var b = ToBeatmap(json);
            var keys = new HashSet<(double, int)>();
            double prevT = -1;
            var rawNotes = (List<object>)o["notes"];
            for (int i = 0; i < b.Notes.Count; i++)
            {
                var n = b.Notes[i];
                var p = $"{prefix}/notes/{i}";
                double t = Ms(rawNotes[i], "t"), duration = Ms(rawNotes[i], "durationMs");
                if (n.Type == NoteType.Hold && duration <= 0) r.Add(ErrorCodes.HoldDuration, p, "hold note requires durationMs > 0");
                if (n.Type == NoteType.Tap && duration != 0) r.Add(ErrorCodes.HoldDuration, p, "tap note must not have durationMs");
                if (audioDurationMs.HasValue && t + duration > audioDurationMs.Value)
                    r.Add(ErrorCodes.NotePastEnd, p, $"note ends at {t + duration} ms, song ends at {audioDurationMs} ms");
                if (t < prevT) r.Add(ErrorCodes.NotesUnsorted, p, "notes must be sorted by t");
                if (n.Accent != 0 && n.Low) r.Add(ErrorCodes.Schema, p, "a note cannot be both an accent (both hands) and low");
                if (!keys.Add((t, n.Lane))) r.Add(ErrorCodes.NoteDuplicate, p, "duplicate note (t, lane)");
                prevT = t;
            }
            double prevSide = -1;
            for (int i = 0; i < b.Sides.Count; i++)
            {
                var t = Ms(((List<object>)o["sides"])[i], "t");
                var p = $"{prefix}/sides/{i}";
                if (t <= prevSide) r.Add(ErrorCodes.NotesUnsorted, p, "side changes must be sorted by t, one per time");
                if (audioDurationMs.HasValue && t > audioDurationMs.Value) r.Add(ErrorCodes.NotePastEnd, p, $"side change at {t} ms, song ends at {audioDurationMs} ms");
                prevSide = t;
            }
            double prevDyn = -1;
            for (int i = 0; i < b.Dynamics.Count; i++)
            {
                var span = ((List<object>)o["dynamics"])[i];
                double t = Ms(span, "t"), endT = Ms(span, "endT");
                var p = $"{prefix}/dynamics/{i}";
                if (endT < t) r.Add(ErrorCodes.HoldDuration, p, "dynamics end before they start");
                if (t < prevDyn) r.Add(ErrorCodes.NotesUnsorted, p, "dynamics must be sorted by t");
                if (audioDurationMs.HasValue && endT > audioDurationMs.Value) r.Add(ErrorCodes.NotePastEnd, p, $"dynamics end at {endT} ms, song ends at {audioDurationMs} ms");
                prevDyn = t;
            }
            double prevCue = -1;
            for (int i = 0; i < b.Cues.Count; i++)
            {
                var t = Ms(((List<object>)o["cues"])[i], "t");
                var p = $"{prefix}/cues/{i}";
                if (t <= prevCue) r.Add(ErrorCodes.NotesUnsorted, p, "cues must be sorted by t, one per time");
                if (audioDurationMs.HasValue && t > audioDurationMs.Value) r.Add(ErrorCodes.NotePastEnd, p, $"cue at {t} ms, song ends at {audioDurationMs} ms");
                prevCue = t;
            }
            return r;
        }

        private static double Ms(object item, string key) => ((Dictionary<string, object>)item).TryGetValue(key, out var v) ? (double)v : 0;

        // ---------------- index.json

        private static readonly Regex DateTimeRx = new Regex(
            @"^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt]([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]+)?([Zz]|[+-][0-9]{2}:[0-9]{2})\z", RegexOptions.CultureInvariant);

        public static ValidationResult ValidateIndex(object json)
        {
            var r = new ValidationResult();
            var s = new Schema(r, "index.json");
            var o = s.Obj(json, "", new[] { "formatVersion", "generatedAt", "songs" }, new[] { "formatVersion", "generatedAt", "songs" });
            if (o == null) return r;
            s.Const(o, "formatVersion", 1);
            if (o.TryGetValue("generatedAt", out var g))
            {
                if (!(g is string gs) || !IsDateTime(gs)) r.Add(ErrorCodes.Schema, "index.json/generatedAt", "must be date-time");
            }
            var songs = s.Arr(o, "songs", null, null);
            if (songs == null) return r;
            for (int i = 0; i < songs.Count; i++)
            {
                var p = $"/songs/{i}";
                var so = s.Obj(songs[i], p, new[] { "id", "title", "artist", "mapper", "version", "audioSha256", "packages" },
                    new[] { "id", "title", "artist", "mapper", "version", "tags", "audioSha256", "packages" });
                if (so == null) continue;
                s.Str(so, "id", null, null, SongId, true, p);
                s.Str(so, "title", 1, 200, null, true, p);
                s.Str(so, "artist", 1, 200, null, true, p);
                s.Str(so, "mapper", 1, 100, null, true, p);
                s.Str(so, "version", null, null, SemVer, true, p);
                s.Str(so, "audioSha256", null, null, Sha, true, p);
                var tags = s.Arr(so, "tags", null, null, false, p);
                if (tags != null) for (int k = 0; k < tags.Count; k++) s.StrValue(tags[k], $"{p}/tags/{k}", null, null);
                var pk = s.Arr(so, "packages", 1, null, true, p);
                if (pk == null) continue;
                for (int k = 0; k < pk.Count; k++)
                {
                    var pp = $"{p}/packages/{k}";
                    var po = s.Obj(pk[k], pp, new[] { "variant", "url", "sha256", "sizeBytes" }, new[] { "variant", "url", "sha256", "sizeBytes" });
                    if (po == null) continue;
                    if (po.TryGetValue("variant", out var v) && !(v is string vs && (vs == "full" || vs == "noaudio")))
                        r.Add(ErrorCodes.Schema, "index.json" + pp + "/variant", "must be full or noaudio");
                    s.Str(po, "url", null, null, @"^https?://", true, pp);
                    s.Str(po, "sha256", null, null, Sha, true, pp);
                    s.Int(po, "sizeBytes", 1, 536870912, true, pp);
                }
            }
            return r;
        }

        private static bool IsDateTime(string s)
        {
            var m = DateTimeRx.Match(s);
            if (!m.Success) return false;
            int y = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), mo = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture),
                d = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture), h = int.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture),
                mi = int.Parse(m.Groups[5].Value, CultureInfo.InvariantCulture), se = int.Parse(m.Groups[6].Value, CultureInfo.InvariantCulture);
            if (mo < 1 || mo > 12 || d < 1 || d > DateTime.DaysInMonth(Math.Max(1, y), mo)) return false;
            return h <= 23 && mi <= 59 && se <= 60;
        }

        // ---------------- package (S1–S5)

        public static PackageValidation ValidatePackageFiles(IDictionary<string, byte[]> files, bool requireAudio)
        {
            var r = new PackageValidation();
            var raw = ParseFile(files, "song.json", r);
            if (raw == null) return r;
            var mv = ValidateSongManifest(raw);
            if (!mv.Ok) { r.Issues.AddRange(mv.Issues); return r; }
            var manifest = ToManifest(raw);

            foreach (var d in manifest.Difficulties)
            {
                var bRaw = ParseFile(files, d.File, r);
                if (bRaw == null) continue;
                var bv = ValidateBeatmap(bRaw, manifest.Audio.DurationMs, d.File);
                r.Issues.AddRange(bv.Issues);
                if (bv.Ok) r.Beatmaps[d.Id] = ToBeatmap(bRaw);
            }
            var cover = (raw as Dictionary<string, object>)?.TryGetValue("cover", out var c) == true ? c as string : null;
            if (cover != null && !files.ContainsKey(cover)) r.Add(ErrorCodes.MissingFile, cover, "cover missing");

            if (files.TryGetValue(manifest.Audio.File, out var audio))
            {
                if (Sha256Hex(audio) != manifest.Audio.Sha256) r.Add(ErrorCodes.AudioHash, manifest.Audio.File, "audio SHA-256 does not match song.json");
            }
            else if (requireAudio) r.Add(ErrorCodes.MissingFile, manifest.Audio.File, "audio file missing");

            if (r.Ok) { r.Manifest = manifest; r.HasAudio = audio != null; }
            return r;
        }

        private static object ParseFile(IDictionary<string, byte[]> files, string name, ValidationResult r)
        {
            if (!files.TryGetValue(name, out var bytes)) { r.Add(ErrorCodes.MissingFile, name, name + " missing"); return null; }
            try { return MiniJson.ParseUtf8(bytes) ?? new object(); }
            catch (Exception e) when (e is FormatException || e is ArgumentException) { r.Add(ErrorCodes.Schema, name, "invalid JSON: " + e.Message); return null; }
        }

        public static string Sha256Hex(byte[] data)
        {
            using (var sha = SHA256.Create())
            {
                var h = sha.ComputeHash(data);
                var c = new char[h.Length * 2];
                const string hex = "0123456789abcdef";
                for (int i = 0; i < h.Length; i++) { c[i * 2] = hex[h[i] >> 4]; c[i * 2 + 1] = hex[h[i] & 15]; }
                return new string(c);
            }
        }

        // ---------------- mapping (only call after successful validation)

        public static SongManifest ToManifest(object json)
        {
            var o = (Dictionary<string, object>)json;
            var a = (Dictionary<string, object>)o["audio"];
            var m = new SongManifest
            {
                Id = (string)o["id"], Title = (string)o["title"], Artist = (string)o["artist"], Mapper = (string)o["mapper"], Version = (string)o["version"],
                Audio = new AudioRef { File = (string)a["file"], Sha256 = (string)a["sha256"], DurationMs = (long)(double)a["durationMs"] },
            };
            foreach (Dictionary<string, object> d in (List<object>)o["difficulties"])
                m.Difficulties.Add(new DifficultyRef { Id = (string)d["id"], Name = (string)d["name"], File = (string)d["file"], Level = (int)(double)d["level"] });
            return m;
        }

        public static Beatmap ToBeatmap(object json)
        {
            var o = (Dictionary<string, object>)json;
            var t = (Dictionary<string, object>)o["timing"];
            var b = new Beatmap { Timing = new Timing { Bpm = (double)t["bpm"], OffsetMs = (double)t["offsetMs"], Snap = (int)(double)t["snap"] } };
            foreach (Dictionary<string, object> n in (List<object>)o["notes"])
            {
                b.Notes.Add(new Note
                {
                    T = (long)(double)n["t"],
                    Lane = (int)(double)n["lane"],
                    Type = (string)n["type"] == "hold" ? NoteType.Hold : NoteType.Tap,
                    DurationMs = n.TryGetValue("durationMs", out var dm) ? (long)(double)dm : 0,
                    Accent = n.TryGetValue("accent", out var ac) ? (int)(double)ac : 0,
                    Low = n.TryGetValue("low", out var lo) && lo is bool lb && lb,
                });
            }
            if (o.TryGetValue("sides", out var sl))
                foreach (Dictionary<string, object> sc in (List<object>)sl)
                    b.Sides.Add(new SideChange { T = (long)(double)sc["t"], Side = (int)(double)sc["side"] });
            if (o.TryGetValue("cues", out var cl))
                foreach (Dictionary<string, object> cc in (List<object>)cl)
                    b.Cues.Add(new Cue { T = (long)(double)cc["t"], Instrument = (string)cc["instrument"] });
            if (o.TryGetValue("dynamics", out var dl))
                foreach (Dictionary<string, object> d in (List<object>)dl)
                    b.Dynamics.Add(new Dynamics
                    {
                        T = (long)(double)d["t"],
                        EndT = (long)(double)d["endT"],
                        Kind = (string)d["kind"],
                        Side = d.TryGetValue("side", out var ds) ? (int)(double)ds : 0,
                    });
            return b;
        }

        // ---------------- tiny schema helper

        private sealed class Schema
        {
            private readonly ValidationResult _r;
            private readonly string _prefix;
            public Schema(ValidationResult r, string prefix) { _r = r; _prefix = prefix; }

            private void Err(string path, string msg) => _r.Add(ErrorCodes.Schema, _prefix + path, msg);

            public Dictionary<string, object> Obj(object v, string path, string[] required, string[] allowed)
            {
                if (!(v is Dictionary<string, object> o)) { Err(path, "must be object"); return null; }
                foreach (var k in required) if (!o.ContainsKey(k)) Err(path, $"must have required property '{k}'");
                foreach (var k in o.Keys) if (Array.IndexOf(allowed, k) < 0) Err(path, $"must NOT have additional property '{k}'");
                return o;
            }

            public void Const(Dictionary<string, object> o, string key, double value)
            {
                if (o.TryGetValue(key, out var v) && !(v is double d && d == value)) Err("/" + key, $"must be {value}");
            }

            public void Str(Dictionary<string, object> o, string key, int? min, int? max, string pattern = null, bool required = true, string at = "")
            {
                if (!o.TryGetValue(key, out var v)) return; // missing required already reported by Obj
                StrValue(v, $"{at}/{key}", min, max, pattern);
            }

            public void StrValue(object v, string path, int? min, int? max, string pattern = null)
            {
                if (!(v is string s)) { Err(path, "must be string"); return; }
                int len = CodePoints(s);
                if (min.HasValue && len < min) Err(path, $"must NOT have fewer than {min} characters");
                if (max.HasValue && len > max) Err(path, $"must NOT have more than {max} characters");
                if (pattern != null && !Regex.IsMatch(s, pattern, RegexOptions.CultureInvariant)) Err(path, $"must match pattern {pattern}");
            }

            public void Int(Dictionary<string, object> o, string key, long? min, long? max, bool required = true, string at = "")
            {
                if (!o.TryGetValue(key, out var v)) return;
                var path = $"{at}/{key}";
                if (!(v is double d) || Math.Floor(d) != d || double.IsInfinity(d)) { Err(path, "must be integer"); return; }
                if (min.HasValue && d < min) Err(path, $"must be >= {min}");
                if (max.HasValue && d > max) Err(path, $"must be <= {max}");
            }

            public void Num(Dictionary<string, object> o, string key, double min, double max, string at = "")
            {
                if (!o.TryGetValue(key, out var v)) return;
                var path = $"{at}/{key}";
                if (!(v is double d)) { Err(path, "must be number"); return; }
                if (d < min) Err(path, $"must be >= {min}");
                if (d > max) Err(path, $"must be <= {max}");
            }

            public List<object> Arr(Dictionary<string, object> o, string key, int? min, int? max, bool required = true, string at = "")
            {
                if (!o.TryGetValue(key, out var v)) return null;
                var path = $"{at}/{key}";
                if (!(v is List<object> l)) { Err(path, "must be array"); return null; }
                if (min.HasValue && l.Count < min) Err(path, $"must NOT have fewer than {min} items");
                if (max.HasValue && l.Count > max) Err(path, $"must NOT have more than {max} items");
                return l;
            }

            private static int CodePoints(string s)
            {
                int n = 0;
                for (int i = 0; i < s.Length; i++) { n++; if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) i++; }
                return n;
            }
        }
    }
}
