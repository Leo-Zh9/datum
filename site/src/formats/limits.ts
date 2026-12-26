import type { Coordinates } from "../approx/precision.ts";
// Local import budgets. Public GitHub downloads and compressed 3MFs have separate limits.
export const maxParts = 5_000;
export const maxTriangles = 4_000_000;
export const standardBytes = 100 * 1024 * 1024;
export const binaryStlBytes = 84 + maxTriangles * 50;

// The CAD kernel needs about 1.5 s for each MB on a fast laptop. The time is for files that never end.
export const timeLimit = (bytes: number, cad: boolean) => 120_000 + (cad ? (6 * bytes) / 1000 : 0); // ms

// Two CAD kernels can work at the same time where the budget has room for both (budget.ts). Small files gain nothing.
export const together = (bytes: number, cores: number, room: boolean) => room && cores >= 4 && bytes >= 1e6;

// How long to wait for the second reader once the first file is read, which took `spent` ms. It started at the same time.
export const patience = (spent: number, ratio: number) => 5_000 + 3 * spent * ratio;

export const buffersOf = ({ parts }: { parts: { positions: Coordinates; index: Uint32Array }[] }) =>
  [...new Set(parts.flatMap((p) => [p.positions.buffer, p.index.buffer]))];

export function sizeError(file: { name: string; size: number }) {
  if (file.size <= standardBytes) return "";
  if (!/\.stl$/i.test(file.name)) return "Choose files up to 100 MB each.";
  return file.size <= binaryStlBytes ? "" : "Choose a binary STL with at most 4 million triangles (about 200 MB).";
}
