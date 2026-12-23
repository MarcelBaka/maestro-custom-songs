import { playersOf, type EnsembleId, type Player } from "./ensemble";

/**
 * Where the musicians sit, seen from the conductor: metres to the right, metres ahead, height of the floor.
 * Measured from the stage setups of the installed game (build 27226664) and rounded to 10 cm, so the preview in
 * the app has everyone in the right place. The choir is not in the seat list: its place is an
 * estimate from a recording of the game.
 */
export type Spot = [right: number, ahead: number, up: number];
export type Seating = Partial<Record<Player, Spot[]>>;

export const CLASSICAL_SEATS: Seating = {
  trombone: [[0.7, 8.9, 0.7], [-0.6, 9, 0.7]],
  horn: [[1.9, 8.5, 0.7], [2.7, 8.1, 0.7], [3.6, 7.6, 0.7]],
  doubleBass: [[1.6, 2.2, 0], [3, 3.6, 0], [4.4, 4.5, 0.4], [4.6, 3.5, 0.4]],
  cello: [[1.7, 1.1, 0], [3.3, 2.4, 0], [3.5, 1.1, 0], [4.7, 2.5, 0.2], [4.7, 1.3, 0.2], [6.1, 2.6, 0.4], [6.1, 1.3, 0.4]],
  viola: [[2.4, 4.7, 0], [-0.3, 3.1, 0], [0.7, 3, 0], [-0.6, 4.7, 0], [0.3, 4.7, 0], [1.2, 4.4, 0], [-1.8, 5.8, 0], [-0.9, 6.1, 0], [0.1, 6.2, 0], [1, 6, 0], [1.9, 5.6, 0]],
  bassoon: [[1.5, 7.2, 0.4], [2.4, 6.7, 0.4], [0.5, 7.4, 0.4]],
  trumpet: [[-2.9, 8.4, 0.7], [-1.8, 8.8, 0.7]],
  clarinet: [[3.3, 6.2, 0.4], [3.9, 5.4, 0.4]],
  flute: [[-0.6, 7.4, 0.4], [-2.7, 6.8, 0.4], [-1.7, 7.2, 0.4]],
  timpani: [[-5.1, 8.9, 0.9]],
  cymbals: [[-3.6, 10.2, 1]],
  violin1: [[-1.8, 0.9, 0], [-1.6, 1.8, 0], [-2.7, 1, 0], [-2.7, 2.2, 0], [-4, 1, 0], [-3.9, 2.1, 0], [-3.7, 3.1, 0], [-5.2, 1.4, 0.2], [-5.1, 2.5, 0.2], [-6.5, 1.5, 0.4], [-6.5, 2.7, 0.4], [-4.9, 3.6, 0.4]],
  violin2: [[-1.1, 2.7, 0], [-2.3, 3.3, 0], [-1.6, 4.2, 0], [-3.2, 4.1, 0], [-2.7, 5, 0], [-4.7, 4.6, 0.4]],
  oboe: [[-4.2, 5.4, 0.4], [-3.5, 6.2, 0.4]],
};

export const FULL_SEATS: Seating = {
  bassDrum: [[-7.2, 7.3, 1]],
  trombone: CLASSICAL_SEATS.trombone!,
  horn: [[1.9, 8.5, 0.7], [2.7, 8.1, 0.7]],
  doubleBass: CLASSICAL_SEATS.doubleBass!,
  cello: CLASSICAL_SEATS.cello!,
  viola: CLASSICAL_SEATS.viola!,
  bassoon: [[1.5, 7.2, 0.4], [0.5, 7.4, 0.4]],
  clarinet: [[2.4, 6.7, 0.4], [3.3, 6.2, 0.4], [3.9, 5.4, 0.4]],
  trumpet: CLASSICAL_SEATS.trumpet!,
  flute: CLASSICAL_SEATS.flute!,
  tuba: [[3.6, 7.6, 0.7]],
  piano: [[3.1, 9.4, 1]],
  timpani: CLASSICAL_SEATS.timpani!,
  cymbals: [[-3.6, 9.9, 1]],
  violin1: CLASSICAL_SEATS.violin1!,
  violin2: CLASSICAL_SEATS.violin2!,
  oboe: CLASSICAL_SEATS.oboe!,
};

export const STRINGS_SEATS: Seating = {
  doubleBass: [[1.6, 2.2, 0]],
  cello: [[1.7, 1.1, 0], [3, 3.6, 0], [3.3, 2.4, 0]],
  harpsichord: [[1, 7.4, 0.4]],
  viola: [[-0.3, 3.1, 0], [0.7, 3, 0], [-0.6, 4.7, 0], [0.3, 4.7, 0], [1.2, 4.4, 0]],
  violinSolo: [[-1.6, 1.8, 0]],
  violin1: [[-2.7, 1, 0], [-2.7, 2.2, 0], [-4, 1, 0], [-3.9, 2.1, 0], [-3.7, 3.1, 0]],
  violin2: [[-2.3, 3.3, 0], [-1.6, 4.2, 0], [-3.2, 4.1, 0], [-2.7, 5, 0]],
};

export const JAZZ_SEATS: Seating = {
  trombone: [[1.5, 7.2, 0.4], [2.4, 6.7, 0.4], [3.3, 6.2, 0.4], [0.5, 7.4, 0.4]],
  drums: [[6.1, 7.8, 1]],
  piano: [[3.1, 9.7, 1]],
  saxophone: [[-0.6, 4.7, 0], [0.3, 4.7, 0], [1.2, 4.4, 0], [-1.6, 4.2, 0]],
  doubleBass: [[-2.3, 3.3, 0]],
  trumpet: [[-4.2, 5.4, 0.4], [-3.5, 6.2, 0.4], [-2.7, 6.8, 0.4], [-1.7, 7.2, 0.4]],
};

/**
 * One choir group: a third of the three rows that run without a gap in an arc behind the whole orchestra, from the
 * bass drum to past the tuba (estimated from a recording of the game, 2026-12-23).
 */
const choirGroup = (third: number): Spot[] =>
  [0, 1, 2].flatMap((row) => Array.from({ length: 9 }, (_, i): Spot => {
    const angle = ((-41 + (third * 9 + i + (row % 2) * 0.5) * 3.1) * Math.PI) / 180, away = 12 + row * 0.8;
    const at = (m: number) => Math.round(m * 10) / 10;
    return [at(Math.sin(angle) * away), at(Math.cos(angle) * away), 1.5 + row * 0.45];
  }));
const CHOIR_SEATS: Seating = { choirLeft: choirGroup(0), choirCenter: choirGroup(1), choirRight: choirGroup(2) };

export interface Figure { player: Player; right: number; ahead: number; up: number; /** stable number for looks and timing */ seed: number }

/** Everyone on the stage for a choice of performers, the furthest first. */
export function figuresOf(id: EnsembleId): Figure[] {
  // the soloist sits right in front of the conductor (see CENTRE_SEAT in the adapter)
  const plan: Seating = id === "soloViolin" ? { violinSolo: [STRINGS_SEATS.viola![0]!] } : id === "orchestra" ? CLASSICAL_SEATS : id === "jazz" ? JAZZ_SEATS : id === "strings" ? STRINGS_SEATS : FULL_SEATS;
  const out: Figure[] = [];
  for (const player of playersOf(id)) for (const [right, ahead, up] of { ...plan, ...CHOIR_SEATS }[player] ?? []) out.push({ player, right, ahead, up, seed: 0 });
  out.sort((a, b) => b.ahead - a.ahead || a.right - b.right);
  out.forEach((f, i) => (f.seed = (i * 7919) % 101));
  return out;
}
