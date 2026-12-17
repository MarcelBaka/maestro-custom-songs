using System;
using System.IO;
using System.Linq;
using System.Reflection;
using Xunit;

namespace Maestro.CustomSongs.Tests
{
    internal static class TestPaths
    {
        public static string RepoRoot
        {
            get
            {
                var env = Environment.GetEnvironmentVariable("MCS_REPO_ROOT");
                if (!string.IsNullOrEmpty(env)) return env;
                var meta = typeof(TestPaths).Assembly.GetCustomAttributes(typeof(AssemblyMetadataAttribute), false)
                    .Cast<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "RepoRoot")?.Value;
                if (meta != null && File.Exists(Path.Combine(meta, "SPEC.md"))) return meta;
                var d = new DirectoryInfo(AppContext.BaseDirectory);
                while (d != null && !File.Exists(Path.Combine(d.FullName, "SPEC.md"))) d = d.Parent;
                return d?.FullName ?? throw new InvalidOperationException("SPEC.md not found above test directory");
            }
        }

        public static string Contracts => Path.Combine(RepoRoot, "fixtures", "contracts");

        public static string NewTempDir(string name)
        {
            var p = Path.Combine(Path.GetTempPath(), "mcs-tests", Guid.NewGuid().ToString("N").Substring(0, 8), name);
            Directory.CreateDirectory(p);
            return p;
        }
    }

    /// <summary>Fact that is skipped (visibly, with a reason) unless an environment variable is set.</summary>
    public sealed class EnvFactAttribute : FactAttribute
    {
        public EnvFactAttribute(string variable, string howToProvide)
        {
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(variable)))
                Skip = $"{variable} not set — {howToProvide}";
        }
    }
}
