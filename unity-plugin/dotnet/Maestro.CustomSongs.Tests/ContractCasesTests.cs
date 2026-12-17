using System.Collections.Generic;
using System.IO;
using System.Linq;
using Maestro.CustomSongs.Contracts;
using Maestro.CustomSongs.Json;
using Xunit;

namespace Maestro.CustomSongs.Tests
{
    public class ContractCasesTests
    {
        public static IEnumerable<object[]> Cases()
        {
            var root = (Dictionary<string, object>)MiniJson.ParseUtf8(File.ReadAllBytes(Path.Combine(TestPaths.Contracts, "cases.json")));
            foreach (Dictionary<string, object> c in (List<object>)root["cases"]) yield return new object[] { (string)c["name"] };
        }

        private static Dictionary<string, object> Case(string name)
        {
            var root = (Dictionary<string, object>)MiniJson.ParseUtf8(File.ReadAllBytes(Path.Combine(TestPaths.Contracts, "cases.json")));
            return ((List<object>)root["cases"]).Cast<Dictionary<string, object>>().Single(c => (string)c["name"] == name);
        }

        [Theory]
        [MemberData(nameof(Cases))]
        public void SameVerdictAsTypeScript(string name)
        {
            var c = Case(name);
            var kind = (string)c["kind"];
            var path = Path.Combine(TestPaths.Contracts, (string)c["path"]);
            ValidationResult r;
            if (kind == "package")
            {
                var files = Directory.GetFiles(path).ToDictionary(Path.GetFileName, File.ReadAllBytes);
                r = ContractValidator.ValidatePackageFiles(files, c.TryGetValue("requireAudio", out var ra) && ra is bool b && b);
            }
            else
            {
                var json = MiniJson.ParseUtf8(File.ReadAllBytes(path));
                long? dur = c.TryGetValue("audioDurationMs", out var d) ? (long?)(long)(double)d : null;
                r = kind == "song" ? ContractValidator.ValidateSongManifest(json)
                  : kind == "beatmap" ? ContractValidator.ValidateBeatmap(json, dur)
                  : ContractValidator.ValidateIndex(json);
            }
            var expected = ((List<object>)c["codes"]).Cast<string>().OrderBy(x => x).ToArray();
            Assert.Equal((bool)c["valid"], r.Ok);
            Assert.Equal(expected, r.Codes.OrderBy(x => x).ToArray());
        }

        [Fact]
        public void AllThreeSchemasExist()
        {
            foreach (var s in new[] { "song", "beatmap", "index" })
                Assert.True(File.Exists(Path.Combine(TestPaths.RepoRoot, "schemas", s + ".schema.json")));
        }
    }
}
