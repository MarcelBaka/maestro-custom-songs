using System;
using System.Collections.Generic;
using System.IO;
using Maestro.CustomSongs.Contracts;
using Maestro.CustomSongs.IO;

namespace Maestro.CustomSongs.Library
{
    public enum SongStatus { Ready, MissingAudio, Invalid }

    public sealed class LoadedSong
    {
        public string Directory;
        public SongStatus Status;
        public SongManifest Manifest;
        public Dictionary<string, Beatmap> Beatmaps = new Dictionary<string, Beatmap>();
        public string AudioPath;
        public List<ValidationIssue> Issues = new List<ValidationIssue>();
        public override string ToString() => $"{Path.GetFileName(Directory)} [{Status}]";
    }

    /// <summary>
    /// Scans CustomSongs/. Each song lives in CustomSongs/&lt;id&gt;/ as a flat folder.
    /// Folders starting with '.' (.staging, .backup, .tx, .trash) belong to the manager and are skipped.
    /// Songs are validated with exactly the rules the editor and manager use.
    /// </summary>
    public static class CustomSongLibrary
    {
        public const string FolderName = "CustomSongs";

        public static List<LoadedSong> Scan(string customSongsRoot)
        {
            var list = new List<LoadedSong>();
            if (!System.IO.Directory.Exists(customSongsRoot)) return list;
            var dirs = System.IO.Directory.GetDirectories(customSongsRoot);
            Array.Sort(dirs, StringComparer.Ordinal);
            foreach (var dir in dirs)
            {
                var name = Path.GetFileName(dir);
                if (name.StartsWith(".")) continue;
                list.Add(Load(dir));
            }
            return list;
        }

        public static LoadedSong Load(string dir)
        {
            var song = new LoadedSong { Directory = dir, Status = SongStatus.Invalid };
            var files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
            try
            {
                if ((new DirectoryInfo(dir).Attributes & FileAttributes.ReparsePoint) != 0)
                {
                    song.Issues.Add(new ValidationIssue { Code = ErrorCodes.UnsafePath, Path = dir, Message = "song folder is a link" });
                    return song;
                }
                foreach (var f in System.IO.Directory.GetFiles(dir))
                {
                    var n = Path.GetFileName(f);
                    if (n.StartsWith(".")) continue; // manager receipt (.install.json)
                    if (PathSafety.UnsafeEntryReason(n) != null) continue;
                    if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) != 0) continue;
                    files[n] = File.ReadAllBytes(f);
                }
            }
            catch (IOException e)
            {
                song.Issues.Add(new ValidationIssue { Code = ErrorCodes.MissingFile, Path = dir, Message = e.Message });
                return song;
            }

            var v = ContractValidator.ValidatePackageFiles(files, requireAudio: false);
            song.Issues.AddRange(v.Issues);
            if (!v.Ok) return song;
            song.Manifest = v.Manifest;
            song.Beatmaps = v.Beatmaps;
            if (!string.Equals(Path.GetFileName(dir), v.Manifest.Id, StringComparison.Ordinal))
            {
                song.Issues.Add(new ValidationIssue { Code = ErrorCodes.UnsafePath, Path = dir, Message = $"folder name does not match id {v.Manifest.Id}" });
                return song;
            }
            song.AudioPath = PathSafety.ResolveInside(dir, v.Manifest.Audio.File);
            song.Status = v.HasAudio ? SongStatus.Ready : SongStatus.MissingAudio;
            return song;
        }
    }
}
