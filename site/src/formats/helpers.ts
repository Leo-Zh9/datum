import type { Coordinates } from "../approx/precision.ts";
import { count, leftOut } from "./remarks.ts";

// A volume of a slicer project that is no body: the object that it belongs to, and its triangles in there.
export type Helper = { owner: string; positions: Coordinates; index: Uint32Array };
export type Helpers = Map<string, Helper[]>;

// A slicer writes the last digits anew when it saves.
const near = (a: ArrayLike<number>, b: ArrayLike<number>, by: number) =>
  a.length === b.length && Array.prototype.every.call(a, (v, i) => Math.abs(v - b[i]) <= by);
const same = (a: Helper, b: Helper) => a.owner === b.owner && near(a.positions, b.positions, 0.01) && near(a.index, b.index, 0);

// How many there are and how many differ. Where the object stands on the plate makes no difference.
export function compareHelpers(base: Helpers = new Map(), head: Helpers = new Map()) {
  const counts: [string, number][] = [],
    differing: string[] = [];
  for (const noun of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const left = [...(base.get(noun) ?? [])],
      now = head.get(noun) ?? [],
      all = Math.max(left.length, now.length);
    let kept = 0;
    for (const helper of now) {
      const i = left.findIndex((old) => same(old, helper));
      if (i < 0) continue;
      left.splice(i, 1);
      kept++;
    }
    counts.push([noun, all]);
    if (all > kept) differing.push(count(all - kept, noun) + (all - kept === 1 ? " differs" : " differ"));
  }
  return counts.length ? leftOut(counts, differing.length ? differing.join(", ") + "." : "") : undefined;
}
