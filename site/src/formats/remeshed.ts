import { numericNoise } from "../approx/precision.ts";
import { Box3, BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { nearestOn } from "../approx/nearest.ts";
import { cornerNumbers } from "../approx/corners.ts";
import type { ParsedPart } from "../approx/diff.ts";
import { OCCT_PARAMS } from "../approx/flatten.ts";
import { allTriangles, ownTriangles, spread } from "./spread.ts";

// Exported with other settings, a round part gets other flat facets, and its volume and area change
// without an edit. The corners of facets lie on the true surface, so in a new export every corner is
// where the facets of the old one cut the curve short, and no further out than they can cut. After an
// edit some corners are on the other side of a facet, or too far away.

const SMOOTH = Math.cos((61 * Math.PI) / 180); // a sharper edge is an edge of the part
const STEEP = Math.cos((31 * Math.PI) / 180); // facets that meet at more are only used for small curves
const SMALL = 0.05; // mm, a cut that is always possible
const LARGE = 0.15; // mm, the most that steep facets can cut
export const SLACK = 0.02; // mm, how exactly a round part can be laid on its other facets after a move
const CURVE = Math.cos((35 * Math.PI) / 180); // facets of a curve meet at less, when we make them
const PARALLEL = 1 - 1e-7; // facets of a free-form surface can be parallel to within a degree by chance
const LIMIT = 200000; // triangles, a finer mesh has no facets that could explain a difference

type Facet = { normal: Vector3; out: number; in: number; flat: boolean }; // how far it can cut on either side, and whether it is a flat face, if we made it

// The facets that touch each corner. Corners are joined by place, as many formats repeat them. Edges
// of the part are known by the directions of their two sides, and make no facets.
function facetsOf({ positions: p, index }: ParsedPart, noise: number, ofPart?: Set<string>) {
  const ids = new Map<number, number>(), [one, two] = [cornerNumbers(p), cornerNumbers(p, 11)];
  const corner = one.map((_, i) => {
    const key = (one[i] >>> 0) * 2 ** 21 + (two[i] >>> 11);
    return ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  });
  const at = (i: number) => new Vector3().fromArray(p, 3 * i);
  const facets: Facet[] = [], touching: Facet[][] = Array.from({ length: ids.size }, () => []);
  const edges = new Map<number, number[]>();
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [at(index[t]), at(index[t + 1]), at(index[t + 2])];
    const normal = b.sub(a).cross(c.sub(a)).normalize();
    const facet = { normal, out: 0, in: 0, flat: true };
    facets.push(facet);
    for (let k = 0; k < 3; k++) {
      const [from, to] = [corner[index[t + k]], corner[index[t + ((k + 1) % 3)]]];
      touching[from].push(facet);
      const key = Math.min(from, to) * ids.size + Math.max(from, to);
      if (!edges.get(key)?.push(t + k)) edges.set(key, [t + k]);
    }
  }
  // Triangles in one plane belong together.
  const plane = facets.map((_, t) => t);
  const planeOf = (t: number): number => {
    while (plane[t] !== t) t = plane[t] = plane[plane[t]];
    return t;
  };
  // Two facets of a curve that meet at an angle cut it short by at most half their width times the
  // tangent of half that angle.
  const bends: { facets: number[]; cuts: number[]; convex: boolean }[] = [], directions = new Set<string>();
  for (const sides of edges.values()) {
    if (sides.length !== 2) continue;
    const [first, second] = sides.map((side) => facets[Math.floor(side / 3)].normal), cos = first.dot(second);
    if (!(cos > SMOOTH)) continue;
    const [one, two] = sides.map((side) => {
      const t = side - (side % 3), k = side % 3;
      const [from, to, tip] = [0, 1, 2].map((n) => at(index[t + ((k + n) % 3)]));
      return { t: t / 3, normal: facets[t / 3].normal, from, tip, width: tip.clone().sub(from).cross(to.clone().sub(from)).length() / (to.distanceTo(from) || 1) };
    });
    const [off, back] = [two.tip.clone().sub(one.from).dot(one.normal), one.tip.clone().sub(two.from).dot(two.normal)];
    if (Math.max(Math.abs(off), Math.abs(back)) <= noise / 10) plane[planeOf(one.t)] = planeOf(two.t);
    else {
      const key = [first, second].map((n) => n.toArray().map((v) => Math.round(v * 200) + 0).join()).sort().join(" ");
      directions.add(key);
      if (ofPart?.has(key)) continue;
      const half = Math.sqrt(Math.max(0, 1 - cos) / (1 + cos)) / 2, most = cos > STEEP ? Infinity : LARGE;
      bends.push({ facets: [one.t, two.t], cuts: [one.width, two.width].map((width) => Math.min(width * half, most)), convex: off < 0 });
    }
  }
  // A flat that was cut into a curve is no facet of it. There the cut would be more than twice that of
  // the facet beside it, and more than twice that at their other edges. Of those edges, the largest
  // two of each plane are kept.
  const most = new Map<number, { cut: number; beside: number }[]>();
  for (const { facets: pair, cuts } of bends) {
    const planes = pair.map(planeOf);
    planes.forEach((own, i) => {
      const list = (most.get(own) ?? []).filter(({ cut, beside }) => beside !== planes[1 - i] || cut > cuts[i]);
      if (!list.some(({ beside }) => beside === planes[1 - i])) list.push({ cut: cuts[i], beside: planes[1 - i] });
      most.set(own, list.sort((x, y) => y.cut - x.cut).slice(0, 2));
    });
  }
  for (const { facets: pair, cuts, convex } of bends) {
    const planes = pair.map(planeOf);
    const others = Math.min(...planes.map((own, i) => most.get(own)!.find(({ beside }) => beside !== planes[1 - i])?.cut ?? Infinity));
    const flat = Math.max(...cuts) > 2 * Math.max(others, Math.min(...cuts));
    pair.forEach((t, i) => { facets[t][convex ? "out" : "in"] += flat ? Math.min(cuts[i], SMALL) : cuts[i]; });
  }
  // The widest cut of each plane, if it were a facet of the curve beside it. We make none that cut that much.
  const wide = new Map<number, number>();
  for (const { facets: pair, cuts } of bends) if (facets[pair[0]].normal.dot(facets[pair[1]].normal) > CURVE)
    pair.map(planeOf).forEach((own, i) => wide.set(own, Math.max(wide.get(own) ?? 0, cuts[i])));
  facets.forEach((facet, t) => { facet.flat = (wide.get(planeOf(t)) ?? Infinity) > 4 * OCCT_PARAMS.linearDeflection; });
  // A flat facet can end at a curve, which its neighbours cut.
  const near = touching.map((list) => list.reduce((most, facet) => Math.max(most, facet.out, facet.in), 0));
  const cut = (index: Uint32Array, triangle: number) => Math.max(...[0, 1, 2].map((k) => near[corner[index[3 * triangle + k]]]));
  return { facets, corner, touching, cut, directions };
}

function side(part: ParsedPart, noise: number) {
  const g = new BufferGeometry(), index = part.index.slice(); // the tree sorts it
  g.setAttribute("position", new BufferAttribute(part.positions, 3));
  g.setIndex(new BufferAttribute(index, 1));
  let facets: ReturnType<typeof facetsOf> | undefined; // slow to find, and an edit often shows with those of one side
  return {
    part, nearest: nearestOn(new MeshBVH(g)), index,
    get facets() { return (facets ??= facetsOf(part, noise)); },
    leaveOut(ofPart: Set<string>) { facets = facetsOf(part, noise, ofPart); },
  };
}

// The largest distance between two surfaces, and whether other facets explain it. Without the need for
// the distance, it stops at the first point that they do not explain.
export function remeshed(a: ParsedPart, b: ParsedPart, offset: number[], points: number, distance: boolean, slack = 0) {
  if ((a.index.length + b.index.length) / 3 > LIMIT) return;
  const shift = new Vector3().fromArray(offset);
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, moved = new Vector3(), away = new Vector3();
  // Rounding in the files is no edit.
  let reach = 0;
  for (const { positions } of [a, b]) for (const v of positions) reach = Math.max(reach, Math.abs(v));
  const box = new Box3().setFromArray(a.positions).getSize(new Vector3());
  const precise = a.positions instanceof Float64Array || b.positions instanceof Float64Array;
  const noise = Math.min(0.002, 1e-4 * box.length()) + (precise ? numericNoise(a.positions, b.positions) : 2e-6 * reach);
  const [one, two] = [side(a, noise), side(b, noise)];
  let gap = 0, explained = true, samples = 0;
  const look = (distance: boolean) => {
    for (const [from, to, step] of [[one, two, shift], [two, one, shift.clone().negate()]] as const) {
      const { corner, touching } = to.facets;
      const check = (point: Vector3, triangle?: number) => {
        if (!explained && !distance) return;
        if (!to.nearest(moved.copy(point).add(step), hit)) throw new Error("Could not measure a surface.");
        samples++;
        gap = Math.max(gap, hit.distance);
        if (hit.distance <= noise + slack || !explained) return;
        // Both meshes lie on the same side of the curve, so a point is at most as far away as the coarser one cuts.
        if (triangle !== undefined) {
          explained = hit.distance <= 1.1 * Math.max(from.facets.cut(from.part.index, triangle), to.facets.cut(to.index, hit.faceIndex)) + noise + slack;
          return;
        }
        // A corner is on the curve, so it also has to be on the right side of the other facets.
        away.subVectors(moved, hit.point);
        explained = [0, 1, 2].some((k) => touching[corner[to.index[3 * hit.faceIndex + k]]].some((facet) => {
          const along = away.dot(facet.normal);
          return Math.abs(along) >= 0.8 * hit.distance && along <= 1.1 * facet.out + noise + slack && along >= -1.1 * facet.in - noise - slack;
        }));
      };
      const point = new Vector3(), { positions } = from.part;
      for (let i = 0; i < positions.length; i += 3) check(point.fromArray(positions, i));
      spread(from.part, points, check);
    }
  };
  look(distance);
  // Other settings turn the facets of a curve. Where the same two directions meet in both meshes, that
  // is an edge of the part, such as a bevel, and explains nothing.
  if (explained) {
    const shared = new Set([...one.facets.directions].filter((key) => two.facets.directions.has(key)));
    if (shared.size) {
      for (const each of [one, two]) each.leaveOut(shared);
      look(false);
    }
  }
  // The same triangles with other corners are no other facets. Something moved the corners.
  if (explained && a.index.length === b.index.length) {
    const [p, q] = [one.facets.corner, two.facets.corner];
    explained = a.index.some((corner, i) => p[corner] !== q[b.index[i]]);
  }
  return { gap, explained, samples };
}

// The largest distance between flat faces that lie side by side. Triangles follow a flat face exactly,
// so nothing but the file can move it.
export function flatGap(a: ParsedPart, b: ParsedPart, offset: number[]) {
  if ((a.index.length + b.index.length) / 3 > LIMIT) return 0;
  const shift = new Vector3().fromArray(offset), [one, two] = [side(a, 0.0002), side(b, 0.0002)];
  const [ownA, ownB] = shift.lengthSq() ? [allTriangles(a), allTriangles(b)] : ownTriangles(a, b);
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }, point = new Vector3(), corner = new Vector3();
  let gap = 0;
  for (const [from, to, own, step] of [[one, two, ownA, shift], [two, one, ownB, shift.clone().negate()]] as const) {
    for (const t of own) {
      const { flat, normal } = from.facets.facets[t];
      if (!flat) continue;
      point.set(0, 0, 0);
      for (let k = 0; k < 3; k++) point.addScaledVector(corner.fromArray(from.part.positions, 3 * from.part.index[3 * t + k]), 1 / 3);
      if (!to.nearest(point.add(step), hit) || hit.distance <= gap) continue;
      const along = Math.abs(corner.subVectors(point, hit.point).dot(normal));
      if (along > 0.999 * hit.distance && to.facets.touching[to.facets.corner[to.index[3 * hit.faceIndex]]].some((facet) => facet.flat && facet.normal.dot(normal) > PARALLEL))
        gap = hit.distance;
    }
  }
  return gap;
}
