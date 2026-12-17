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

export function searchIndex(index: SongIndex, query: string): IndexSong[] {
  const tokens = searchKey(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [...index.songs];
  return index.songs.filter((s) => {
    const hay = searchKey([s.title, s.artist, s.mapper, s.id, ...(s.tags ?? [])].join(" "));
    return tokens.every((t) => hay.includes(t));
  });
}
