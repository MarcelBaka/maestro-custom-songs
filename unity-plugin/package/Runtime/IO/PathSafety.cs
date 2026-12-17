using System;
using System.IO;
using System.Text.RegularExpressions;

namespace Maestro.CustomSongs.IO
{
    /// <summary>C# mirror of unsafeEntryReason() in src/core/zip.ts (SPEC §5.1).</summary>
    public static class PathSafety
    {
        private static readonly string[] Allowed = { ".json", ".ogg", ".mp3", ".wav", ".png", ".jpg" };
        private static readonly Regex Reserved = new Regex(@"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly Regex SongId = new Regex(@"^[a-z0-9][a-z0-9._-]{2,63}\z", RegexOptions.CultureInvariant);

        public static string UnsafeEntryReason(string name)
        {
            if (string.IsNullOrEmpty(name) || name.Length > 128) return "empty or too long name";
            foreach (var c in name) if (c < 0x20 || c == 0x7f) return "control character";
            if (name.IndexOf('/') >= 0 || name.IndexOf('\\') >= 0) return "nested path or absolute path";
            if (name.Contains("..")) return "parent directory reference";
            if (name.IndexOf(':') >= 0) return "drive letter or alternate data stream";
            if (name.IndexOfAny(new[] { '<', '>', '"', '|', '?', '*' }) >= 0) return "character invalid on Windows";
            if (name.EndsWith(".") || name.EndsWith(" ")) return "trailing dot or space";
            if (name.StartsWith(".")) return "hidden file";
            if (Reserved.IsMatch(name)) return "reserved Windows device name";
            var ext = Path.GetExtension(name).ToLowerInvariant();
            if (Array.IndexOf(Allowed, ext) < 0) return "extension " + (ext.Length == 0 ? "(none)" : ext) + " not allowed";
            return null;
        }

        public static bool IsValidSongId(string id) => id != null && SongId.IsMatch(id) && !id.Contains("..");

        /// <summary>Combines root and a single safe file name and proves the result stays inside root.</summary>
        public static string ResolveInside(string root, string name)
        {
            var reason = UnsafeEntryReason(name);
            if (reason != null) throw new UnauthorizedAccessException($"unsafe file name '{name}': {reason}");
            var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var full = Path.GetFullPath(Path.Combine(fullRoot, name));
            if (!full.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) throw new UnauthorizedAccessException($"path escapes root: {name}");
            return full;
        }

        /// <summary>file:// URI for UnityWebRequest, with spaces and non-ASCII characters percent-encoded.</summary>
        public static string ToFileUri(string path) => new Uri(Path.GetFullPath(path)).AbsoluteUri;
    }
}
