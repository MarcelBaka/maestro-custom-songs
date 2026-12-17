using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Maestro.CustomSongs.Library;

namespace Maestro.CustomSongs.Integration
{
    public enum GameEngine { Unknown, UnityMono, UnityIl2Cpp, Unreal }

    public sealed class GameBuildInfo
    {
        public string InstallDir;
        public GameEngine Engine;
        public string EngineVersion;
        public string ExecutablePath;
        public string ExecutableSha256;
        public string LoaderName;
        public string LoaderVersion;
        public override string ToString() => $"{Engine} {EngineVersion} exe={ExecutableSha256}";
    }

    /// <summary>A game build whose hook signatures were confirmed by hand and recorded in docs/game-builds.md.</summary>
    public sealed class VerifiedBuild
    {
        public string ExecutableSha256;
        public GameEngine Engine;
        public string LoaderName;
        public string LoaderVersion;
        /// <summary>Confirmed hook targets, e.g. "SongDatabase.LoadAll()".</summary>
        public string[] ConfirmedSignatures;
    }

    /// <summary>
    /// Only builds listed here may receive Harmony patches. The list is empty on purpose:
    /// no build of Maestro has been verified (see unity-plugin/docs/game-builds.md — the shipped game is Unreal Engine 4.27).
    /// </summary>
    public static class GameBuildRegistry
    {
        public static readonly IReadOnlyList<VerifiedBuild> Verified = new VerifiedBuild[0];

        public static VerifiedBuild Find(GameBuildInfo info) =>
            info == null ? null : Verified.FirstOrDefault(v =>
                string.Equals(v.ExecutableSha256, info.ExecutableSha256, StringComparison.OrdinalIgnoreCase) &&
                v.Engine == info.Engine &&
                v.LoaderName == info.LoaderName && v.LoaderVersion == info.LoaderVersion &&
                v.ConfirmedSignatures != null && v.ConfirmedSignatures.Length > 0);
    }

    public interface IGameAdapter
    {
        string Name { get; }
        /// <summary>True only when the adapter actually modifies the game.</summary>
        bool PatchesActive { get; }
        void Initialize(IReadOnlyList<LoadedSong> songs);
        void Shutdown();
    }

    /// <summary>Default adapter: does not touch the game. Songs stay available to the standalone test scene.</summary>
    public sealed class NullGameAdapter : IGameAdapter
    {
        public string Name => "null";
        public bool PatchesActive => false;
        public string Reason { get; }
        public int SongCount { get; private set; }
        public NullGameAdapter(string reason) { Reason = reason; }
        public void Initialize(IReadOnlyList<LoadedSong> songs) { SongCount = songs.Count; }
        public void Shutdown() { }
    }

    public static class GameAdapterFactory
    {
        /// <summary>
        /// Factory for a patching adapter. Unset in this repository: no Harmony patches exist until a build is verified.
        /// </summary>
        public static Func<GameBuildInfo, VerifiedBuild, IGameAdapter> PatchingAdapterFactory;

        public static IGameAdapter Create(GameBuildInfo info)
        {
            if (info == null) return new NullGameAdapter("game not found");
            if (info.Engine == GameEngine.Unreal) return new NullGameAdapter($"game runs on Unreal {info.EngineVersion}; Harmony/Unity hooks cannot apply");
            if (info.Engine == GameEngine.Unknown) return new NullGameAdapter("unknown engine");
            var verified = GameBuildRegistry.Find(info);
            if (verified == null) return new NullGameAdapter("build not in verified registry");
            if (PatchingAdapterFactory == null) return new NullGameAdapter("no patching adapter compiled in");
            return PatchingAdapterFactory(info, verified);
        }
    }

    /// <summary>Identifies the engine of a game install folder without executing anything from it.</summary>
    public static class GameBuildProbe
    {
        public static GameBuildInfo Probe(string installDir)
        {
            if (!Directory.Exists(installDir)) return null;
            var info = new GameBuildInfo { InstallDir = installDir, Engine = GameEngine.Unknown };

            var unityPlayer = Directory.GetFiles(installDir, "UnityPlayer.dll", SearchOption.TopDirectoryOnly).FirstOrDefault();
            if (unityPlayer != null)
            {
                var dataDir = Directory.GetDirectories(installDir, "*_Data").FirstOrDefault();
                bool il2cpp = File.Exists(Path.Combine(installDir, "GameAssembly.dll")) ||
                              (dataDir != null && File.Exists(Path.Combine(dataDir, "il2cpp_data", "Metadata", "global-metadata.dat")));
                info.Engine = il2cpp ? GameEngine.UnityIl2Cpp : GameEngine.UnityMono;
                if (dataDir != null)
                {
                    info.ExecutablePath = Path.Combine(installDir, Path.GetFileName(dataDir).Replace("_Data", "") + ".exe");
                }
                DetectLoader(installDir, info);
            }
            else
            {
                var shipping = Directory.GetFiles(installDir, "*-Win64-Shipping.exe", SearchOption.AllDirectories).FirstOrDefault();
                bool paks = Directory.GetFiles(installDir, "*.pak", SearchOption.AllDirectories).Any();
                if (shipping != null && paks)
                {
                    info.Engine = GameEngine.Unreal;
                    info.ExecutablePath = shipping;
                    info.EngineVersion = FindUnrealVersion(shipping);
                }
            }
            if (info.ExecutablePath != null && File.Exists(info.ExecutablePath))
            {
                using (var s = File.OpenRead(info.ExecutablePath))
                using (var sha = System.Security.Cryptography.SHA256.Create())
                    info.ExecutableSha256 = BitConverter.ToString(sha.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
            }
            return info;
        }

        private static void DetectLoader(string dir, GameBuildInfo info)
        {
            if (Directory.Exists(Path.Combine(dir, "BepInEx", "core"))) info.LoaderName = "BepInEx";
            else if (Directory.Exists(Path.Combine(dir, "MelonLoader"))) info.LoaderName = "MelonLoader";
        }

        /// <summary>Finds the "++UE4+Release-x.yy" build string embedded in the executable.</summary>
        public static string FindUnrealVersion(string exe)
        {
            var marker = "++UE4+Release-";
            foreach (var enc in new Encoding[] { Encoding.Unicode, Encoding.ASCII })
            {
                var pat = enc.GetBytes(marker);
                using (var fs = File.OpenRead(exe))
                {
                    var buf = new byte[1 << 20];
                    var carry = new byte[0];
                    int read;
                    while ((read = fs.Read(buf, 0, buf.Length)) > 0)
                    {
                        var chunk = new byte[carry.Length + read];
                        Buffer.BlockCopy(carry, 0, chunk, 0, carry.Length);
                        Buffer.BlockCopy(buf, 0, chunk, carry.Length, read);
                        int idx = IndexOf(chunk, pat);
                        if (idx >= 0 && idx + pat.Length + 16 * (enc == Encoding.Unicode ? 2 : 1) <= chunk.Length)
                        {
                            var tail = enc.GetString(chunk, idx + pat.Length, 16 * (enc == Encoding.Unicode ? 2 : 1));
                            var v = new string(tail.TakeWhile(c => char.IsDigit(c) || c == '.').ToArray());
                            if (v.Length > 0) return v;
                        }
                        int keep = Math.Min(chunk.Length, 128);
                        carry = new byte[keep];
                        Buffer.BlockCopy(chunk, chunk.Length - keep, carry, 0, keep);
                    }
                }
            }
            return null;
        }

        private static int IndexOf(byte[] hay, byte[] needle)
        {
            for (int i = 0; i <= hay.Length - needle.Length; i++)
            {
                int j = 0;
                while (j < needle.Length && hay[i + j] == needle[j]) j++;
                if (j == needle.Length) return i;
            }
            return -1;
        }
    }
}
