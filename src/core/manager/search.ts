import type { IndexSong, SongIndex } from "../types";

/** Case- and diacritic-insensitive key (ł is not decomposed by NFD, so it is mapped explicitly). */
export function searchKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .toLowerCase();
}

/** True when every word of the query is somewhere in the song's texts. */
export function matchesSong(s: { title: string; artist: string; mapper: string; id: string; tags?: string[] }, query: string): boolean {
  const hay = searchKey([s.title, s.artist, s.mapper, s.id, ...(s.tags ?? [])].join(" "));
  return searchKey(query).split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
}

export function searchIndex(index: SongIndex, query: string): IndexSong[] {
  return index.songs.filter((s) => matchesSong(s, query));
}
