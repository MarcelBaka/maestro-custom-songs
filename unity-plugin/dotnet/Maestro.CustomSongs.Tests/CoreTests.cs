using System;
using System.Collections.Generic;
using System.Linq;
using Maestro.CustomSongs.Contracts;
using Maestro.CustomSongs.IO;
using Maestro.CustomSongs.Json;
using Maestro.CustomSongs.Playback;
using Xunit;

namespace Maestro.CustomSongs.Tests
{
    public class MiniJsonTests
    {
        [Fact]
        public void ParsesNestedValues()
        {
            var o = (Dictionary<string, object>)MiniJson.Parse("{\"a\":[1,2.5,-3e2,true,null,\"\\u0141\\u00f3d\\u017a\"],\"b\":{}}");
            var a = (List<object>)o["a"];
            Assert.Equal(new object[] { 1.0, 2.5, -300.0, true, null, "Łódź" }, a.ToArray());
        }

        [Theory]
        [InlineData("{,}")]
        [InlineData("[1,]")]
        [InlineData("01")]
        [InlineData("\"a")]
        [InlineData("{} x")]
        [InlineData("NaN")]
        [InlineData("\"\\u 41 \"")]
        [InlineData("\"\\u+041\"")]
        [InlineData("\"\\u00g1\"")]
        public void RejectsInvalid(string s) => Assert.Throws<FormatException>(() => MiniJson.Parse(s));

        [Fact]
        public void LastDuplicateKeyWins() => Assert.Equal(2.0, ((Dictionary<string, object>)MiniJson.Parse("{\"a\":1,\"a\":2}"))["a"]);
    }

    public class PathSafetyTests
    {
        [Theory]
        [InlineData("../evil.json")]
        [InlineData("..\\evil.json")]
        [InlineData("/abs.json")]
        [InlineData("C:\\Windows\\x.json")]
        [InlineData("C:x.json")]
        [InlineData("dir/song.json")]
        [InlineData("song.json:ads")]
        [InlineData("CON.json")]
        [InlineData("nul")]
        [InlineData("lpt1.ogg")]
        [InlineData("trailing.json ")]
        [InlineData("trailing.json.")]
        [InlineData("evil.exe")]
        [InlineData("evil.dll")]
        [InlineData(".hidden.json")]
        [InlineData("a\u0000b.json")]
        [InlineData("q?.json")]
        public void RejectsSameNamesAsTypeScript(string name) => Assert.NotNull(PathSafety.UnsafeEntryReason(name));

        [Theory]
        [InlineData("song.json")]
        [InlineData("normal.beatmap.json")]
        [InlineData("audio.ogg")]
        [InlineData("cover.png")]
        [InlineData("Łódź.json")]
        public void AcceptsSafeNames(string name) => Assert.Null(PathSafety.UnsafeEntryReason(name));

        [Fact]
        public void ResolveInsideRefusesEscape()
        {
            Assert.Throws<UnauthorizedAccessException>(() => PathSafety.ResolveInside("C:\\songs\\a", "..\\b.json"));
            Assert.EndsWith("song.json", PathSafety.ResolveInside("C:\\songs\\a", "song.json"));
        }

        [Fact]
        public void FileUriEncodesSpacesAndPolishCharacters()
        {
            var uri = PathSafety.ToFileUri("C:\\Gry z spacją\\Żółć\\audio.ogg");
            Assert.StartsWith("file:///C:/", uri);
            Assert.Contains("%20", uri);
            Assert.DoesNotContain(" ", uri);
            Assert.Equal("C:\\Gry z spacją\\Żółć\\audio.ogg", new Uri(uri).LocalPath);
        }

        [Theory]
        [InlineData("my-song", true)]
        [InlineData("a.b_c-1", true)]
        [InlineData("..", false)]
        [InlineData("a..b", false)]
        [InlineData("UPPER", false)]
        [InlineData("x", false)]
        public void SongIds(string id, bool ok) => Assert.Equal(ok, PathSafety.IsValidSongId(id));
    }

    public class NoteSchedulerTests
    {
        private static List<Note> Notes() => new List<Note>
        {
            new Note { T = 1000, Lane = 1 }, new Note { T = 0, Lane = 0 }, new Note { T = 500, Lane = 2 }, new Note { T = 500, Lane = 0 },
        };

        [Fact]
        public void EmitsEachNoteOnceInOrderAgainstDspClock()
        {
            var s = new NoteScheduler(Notes());
            double dspStart = 100.25;
            Assert.Single(s.Poll(NoteScheduler.SongTimeMs(100.25, dspStart)));
            Assert.Empty(s.Poll(NoteScheduler.SongTimeMs(100.70, dspStart)));
            var due = s.Poll(NoteScheduler.SongTimeMs(100.75, dspStart));
            Assert.Equal(new[] { 0, 2 }, due.Select(n => n.Lane).ToArray());
            Assert.Empty(s.Poll(NoteScheduler.SongTimeMs(100.75, dspStart)));
            Assert.Single(s.Poll(NoteScheduler.SongTimeMs(200, dspStart)));
            Assert.Equal(0, s.Remaining);
        }

        [Fact]
        public void LeadTimeSpawnsEarly()
        {
            var s = new NoteScheduler(Notes(), leadMs: 600);
            Assert.Equal(3, s.Poll(0).Count);
        }

        [Fact]
        public void SeekSkipsPastNotes()
        {
            var s = new NoteScheduler(Notes());
            s.SeekTo(600);
            Assert.Equal(1, s.Remaining);
        }

        [Fact]
        public void Judge()
        {
            Assert.Equal(-20, NoteScheduler.Judge(new Note { T = 1000 }, 980, 50));
            Assert.Null(NoteScheduler.Judge(new Note { T = 1000 }, 900, 50));
        }
    }
}
