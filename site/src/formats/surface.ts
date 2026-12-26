import type { Coordinates } from "../approx/precision.ts";
import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { ParsedPart } from "../approx/diff.ts";
import type { Marks } from "../types.ts";
import { flats } from "../approx/lay.ts";
import { nearestOn } from "../approx/nearest.ts";
import { cut, outline } from "./cuts.ts";
import { remeshed, SLACK } from "./remeshed.ts";
import { allTriangles, areaOf, ownTriangles, spread } from "./spread.ts";
import { samePlane, verifySurface } from "./coverage.ts";

// Middle on middle, a part that grew is only half as far off as it grew, and may even seem to fit. If a
// size changed by more than the threshold, and not only because the facets differ, this gives the two
// shifts of a that line up one side or the other with b.
function grown(a: ParsedPart, b: ParsedPart, offset: number[], tolerance: number) {
  const ends = ({ positions: p }: ParsedPart, n: number[]) => {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const at = p[i] * n[0] + p[i + 1] * n[1] + p[i + 2] * n[2];
      min = Math.min(min, at);
      max = Math.max(max, at);
    }
    return [min, max];
  };
  let most = tolerance, shifts: number[][] | undefined;
  for (const n of [[1, 0, 0], [0, 1, 0], [0, 0, 1], ...flats(b).map((flat) => flat.n)]) {
    const from = ends(a, n), to = ends(b, n), by = Math.abs(to[1] - to[0] - from[1] + from[0]);
    if (by <= most) continue;
    most = by;
    const along = n[0] * offset[0] + n[1] * offset[1] + n[2] * offset[2];
    shifts = [0, 1].map((end) => offset.map((v, i) => v + n[i] * (to[end] - from[end] - along)));
  }
  if (shifts && !remeshed(a, b, offset, 1000, false, SLACK)?.explained) return shifts;
}

export const CLOSE = 1.1; // points this far apart, in mm, find a hole of 2 mm
const POINTS = 600000; // spread over all parts, for each direction

// Sample in both directions so removals and additions have equal weight. Corners and centres of the
// triangles find most edits. Points spread over the area find a hole inside a large flat triangle.
function sample(src: ParsedPart, target: ParsedPart, own: Uint32Array, shift: Vector3, tolerance: number, budget: number, count: number) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(target.positions, 3));
  g.setIndex(new BufferAttribute(target.index, 1));
  const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
  const tree = new MeshBVH(g, options), nearest = nearestOn(tree);
  const v = new Vector3(),
    t = new Vector3();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const { positions: p, index } = src;
  const hot = new Uint8Array(p.length / 3),
    faces = new Uint8Array(index.length / 3),
    loose = new Uint8Array(index.length / 3);
  let max = 0,
    samples = 0;
  // Marking a change only needs to know whether a point is off, and then the search can stop early.
  const beyond = (point: Vector3) => (nearest(point, hit, tolerance, 1.001 * tolerance)?.distance ?? Infinity) > tolerance;
  // The search stops at a distance that changes nothing: at most the largest one so far, and at most
  // the limit that the caller asks about.
  function check(limit: number) {
    const d = nearest(v.add(shift), hit, Math.max(tolerance / 1000, Math.min(max, limit)))?.distance;
    if (d === undefined || !Number.isFinite(d)) throw new Error("Could not measure a surface.");
    samples++;
    max = Math.max(max, d);
    return d;
  }
  const mark = (t: number) => {
    const d = check(faces[t] ? Infinity : tolerance / 10);
    if (d > tolerance) faces[t] = 1;
    if (d > tolerance / 10) loose[t] = 1;
  };
  const stride = Math.max(1, Math.ceil((4 * own.length) / budget)), seen = new Uint8Array(p.length / 3);
  for (let i = 0; i < 3 * own.length; i += stride) {
    const corner = index[3 * own[Math.floor(i / 3)] + (i % 3)];
    if (seen[corner]) continue;
    seen[corner] = 1;
    v.fromArray(p, 3 * corner);
    if (check(tolerance) > tolerance) hot[corner] = 1;
  }
  for (let i = 0; i < own.length; i += stride) {
    const [a, b, c] = [0, 1, 2].map((k) => index[3 * own[i] + k]);
    v.fromArray(p, a * 3)
      .add(t.fromArray(p, b * 3))
      .add(t.fromArray(p, c * 3))
      .multiplyScalar(1 / 3);
    mark(own[i]);
  }
  spread(src, count, (point, triangle) => {
    v.copy(point);
    mark(triangle);
  }, own);
  // Avoid interpolating a hot vertex across large unchanged planar faces.
  for (let i = 0; i < index.length; i += 3) {
    if (hot[index[i]] + hot[index[i + 1]] + hot[index[i + 2]] === 3) faces[i / 3] = 1;
  }
  const witness = (point: Vector3, face: number) => {
    // A verification witness needs the actual closest point, not an early
    // exit below the threshold. The point is already in the target's frame.
    const result = nearest(point, hit);
    if (!result || !Number.isFinite(result.distance)) throw new Error("Could not verify a surface.");
    samples++;
    max = Math.max(max, result.distance);
    if (result.distance > tolerance) faces[face] = 1;
    if (result.distance > tolerance / 10) loose[face] = 1;
    return { distance: result.distance, faceIndex: result.faceIndex };
  };
  return { max, samples, faces, loose, hot, tree, beyond, witness, measured: () => ({ max, samples }) };
}

// How closely the parts without a difference were looked at: the largest distance between two points,
// in mm. And the largest distance found for each part, by the vertices of its old revision.
export type Closeness = {
  apart: number; gaps: Map<Coordinates, number>;
  // A candidate fit where bounded verification could not settle the threshold.
  unverified?: Set<ParsedPart["positions"]>;
};

// A quick look takes fewer points: enough to see that a part does not fit, but not that it does.
export function surfaces(tolerance: number, count: number, area = 0, look: Closeness = { apart: 0, gaps: new Map() }, least = 2000) {
  const budget = Math.max(512, Math.min(100000, Math.floor(500000 / count)));
  const allowance = { pieces: 20000 }; // shared by all parts, so that many edits stay fast
  const verification = { remaining: 240000 }; // bounded extra work for the entire comparison
  const v = new Vector3(), t = new Vector3();
  return (a: ParsedPart, b: ParsedPart, offset: number[], quick = false): Record<string, number> | undefined => {
    const shift = new Vector3().fromArray(offset);
    const keep = (gap: number) => {
      b.gap = gap;
      if (2 * gap > tolerance) b.grown = () => grown(a, b, offset, tolerance);
    };
    const verified = () => { if (!quick) look.unverified?.delete(b.positions); };
    const measured = (gap: number) => {
      keep(gap);
      if (!quick && !look.gaps.has(a.positions)) look.gaps.set(a.positions, gap);
    };
    // The same mesh with every vertex within the threshold needs no sampling.
    if (a.positions.length === b.positions.length && a.index.length === b.index.length && a.index.every((n, i) => n === b.index[i])) {
      let most = 0;
      for (let i = 0; i < a.positions.length && most <= tolerance; i += 3)
        most = Math.max(most, v.fromArray(a.positions, i).add(shift).distanceTo(t.fromArray(b.positions, i)));
      if (most <= tolerance) {
        keep(most);
        verified();
        return;
      }
    }
    const back = shift.clone().negate();
    const [ownA, ownB] = shift.lengthSq() ? [allTriangles(a), allTriangles(b)] : ownTriangles(a, b);
    if (!ownA.length && !ownB.length) {
      measured(0);
      verified();
      return;
    }
    // Large parts get more of the points. Small ones always get some.
    const sizes = [areaOf(a, ownA), areaOf(b, ownB)];
    const points = sizes.map((size) => quick ? 1000 : Math.ceil(Math.max(least, Math.min(size / CLOSE ** 2, area ? (POINTS * size) / area : POINTS / count))));
    const most = quick ? Math.min(budget, 2000) : budget;
    const left = sample(a, b, ownA, shift, tolerance, most, points[0]),
      right = sample(b, a, ownB, back, tolerance, most, points[1]);
    // The bounded pass is deliberately restricted to small mesh pairs for
    // now. A small number of large triangles is especially vulnerable to
    // holes missed by the fixed sampling grid.
    const bounded = !quick && a.index.length <= 768 && b.index.length <= 768 &&
      (a.index.length * b.index.length) / 9 <= 8192;
    let bounds: Record<string, number> = {};
    let planar = false;
    if (bounded) {
      const local = { remaining: Math.min(60000, Math.max(0, verification.remaining)) };
      const start = local.remaining;
      const ab = verifySurface(a, b, shift, tolerance, left.max > tolerance / 1000 ? left.max : 0, left.witness, local);
      const ba = verifySurface(b, a, back, tolerance, right.max > tolerance / 1000 ? right.max : 0, right.witness, local);
      verification.remaining -= Math.min(start, start - local.remaining);
      const lower = Math.max(ab.lower, ba.lower), upper = Math.max(ab.upper, ba.upper);
      planar = samePlane(a, b, shift, tolerance);
      bounds = {
        surface_lower_mm: lower, surface_upper_mm: upper,
        surface_refinement_complete: Number(ab.complete && ba.complete),
        ...(planar && { surface_planar: 1 }),
      };
      const uncertain = lower <= tolerance && upper > tolerance;
      if (uncertain) {
        (look.unverified ??= new Set()).add(b.positions);
      } else if (upper <= tolerance) {
        verified();
      }
    }
    const max = Math.max(left.measured().max, right.measured().max);
    measured(max);
    if (max > tolerance) {
      let marks: Marks[] | undefined;
      const exact = () => {
        // An opening can be entirely absent from one revision: its rim
        // belongs to triangles whose own distance to the uncut sheet is zero.
        // Their edges still define the outline of the changed region.
        const rim = (marks: typeof left) => planar ? { ...marks, loose: new Uint8Array(marks.faces.length).fill(1) } : marks;
        const onB = outline(a, shift, rim(left)), onA = outline(b, back, rim(right));
        const cutsA = cut(a, left.faces, onA, right.tree, (at) => left.beyond(at.add(shift)), tolerance, allowance);
        const cutsB = cut(b, right.faces, onB, left.tree, (at) => right.beyond(at.add(back)), tolerance, allowance);
        return [{ changedFaces: left.faces, changedCuts: cutsA }, { changedFaces: right.faces, changedCuts: cutsB }];
      };
      a.changedFaces = left.faces;
      b.changedFaces = right.faces;
      const moved = new Vector3();
      a.beyond = (at) => left.beyond(moved.copy(at).add(shift));
      b.beyond = (at) => right.beyond(moved.copy(at).add(back));
      a.outline = () => (marks ??= exact())[0];
      b.outline = () => (marks ??= exact())[1];
      return { max_sample_mm: max, threshold_mm: tolerance, samples: left.measured().samples + right.measured().samples, ...bounds };
    }
    if (!quick && !bounded) look.apart = Math.max(look.apart, ...sizes.map((size, i) => Math.sqrt(size / points[i])));
  };
}
