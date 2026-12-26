// Lays one mesh over another in any rotation, never mirrored, to see whether a part that moved kept
// its shape. The limit counts points and not time, so that every computer gives the same answer.

import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";
import { compact, type Coordinates } from "./precision.ts";
import { nearestOn } from "./nearest.ts";
import { spread } from "../formats/spread.ts";

export interface Body {
  positions: Coordinates;
  index: Uint32Array;
  c: number[]; // centre
  axes: number[][]; // principal axes, a right-handed frame
  moments: number[]; // of inertia about them, ascending
}

export interface Pose {
  r: number[][]; // rows of the rotation
  t: number[];
}

interface Way {
  pose: Pose;
  miss: number; // how far the points are off
}

export interface Allowance { points: number } // closest points that may still be looked up

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: number[], k: number) => [a[0] * k, a[1] * k, a[2] * k];
const plus = (a: number[], b: number[]) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => scale(a, 1 / Math.max(Math.hypot(a[0], a[1], a[2]), 1e-300));
const at = (p: ArrayLike<number>, i: number) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
export const apply = ({ r, t }: Pose, p: number[]) => [dot(r[0], p) + t[0], dot(r[1], p) + t[1], dot(r[2], p) + t[2]];
export const angleOf = ({ r }: Pose) => Math.acos(Math.min(1, Math.max(-1, (r[0][0] + r[1][1] + r[2][2] - 1) / 2)));
const inverse = ({ r, t }: Pose): Pose => {
  const back = [0, 1, 2].map((i) => [r[0][i], r[1][i], r[2][i]]);
  return { r: back, t: back.map((row) => -dot(row, t)) };
};

const after = (a: Pose, b: Pose): Pose => ({ // b first
  r: a.r.map((row) => [0, 1, 2].map((j) => row[0] * b.r[0][j] + row[1] * b.r[1][j] + row[2] * b.r[2][j])),
  t: apply(a, b.t),
});

// Turns the frame `from` onto `to` and the point p onto q.
function turn(from: number[][], to: number[][], p: number[], q: number[]): Pose {
  const r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => to[0][i] * from[0][j] + to[1][i] * from[1][j] + to[2][i] * from[2][j]));
  return { r, t: sub(q, r.map((row) => dot(row, p))) };
}

export function place(positions: Coordinates, pose: Pose) {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < out.length; i += 3) out.set(apply(pose, at(positions, i / 3)), i);
  return positions instanceof Float64Array ? out : compact(out);
}

const frame = (p: number[], q: number[]) => {
  const x = unit(p), z = unit(cross(x, q));
  return [x, cross(z, x), z];
};

// Two exports of an unchanged part mostly have the same triangles in the same order. Three corners
// far apart then give the turn, and no point is further off than the corners are.
export function sameMesh(a: Pick<Body, "positions" | "index">, b: Pick<Body, "positions" | "index">): { pose: Pose; gap: number } | null {
  const p = a.positions, q = b.positions, n = p.length / 3;
  if (n < 3 || q.length !== p.length || a.index.length !== b.index.length || !a.index.every((v, i) => v === b.index[i])) return null;
  const furthest = (off: (v: number[]) => number) => {
    let best = 0, most = -1;
    for (let i = 0; i < n; i++) {
      const d = off(sub(at(p, i), at(p, 0)));
      if (d > most) [best, most] = [i, d];
    }
    return best;
  };
  const i = furthest((v) => dot(v, v)), far = unit(sub(at(p, i), at(p, 0)));
  const j = furthest((v) => { const c = cross(far, v); return dot(c, c); });
  const side = (m: Coordinates) => frame(sub(at(m, i), at(m, 0)), sub(at(m, j), at(m, 0)));
  const pose = turn(side(p), side(q), at(p, 0), at(q, 0));
  let gap = 0;
  for (let k = 0; k < n; k++) {
    const off = sub(apply(pose, at(p, k)), at(q, k));
    gap = Math.max(gap, Math.hypot(off[0], off[1], off[2]));
  }
  return { pose, gap };
}

const area = (p: Coordinates, a: number, b: number, c: number) => scale(cross(sub(at(p, b), at(p, a)), sub(at(p, c), at(p, a))), 0.5);

// Points spread evenly over the surface, and as many centres of triangles or fewer. Those are dense at
// small shapes: the corners of a hole all lie on the flat faces, which a part without it has too.
function pointsOn(part: Body, n: number, most = n) {
  const out: number[][] = [], { positions: p, index } = part, faces = index.length / 3, centres = Math.min(most, faces);
  spread(part, n, (v) => out.push(v.toArray()));
  for (let k = 0; k < centres; k++) {
    const f = 3 * Math.floor((k * faces) / centres), [a, b, c] = [at(p, index[f]), at(p, index[f + 1]), at(p, index[f + 2])];
    out.push([0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3));
  }
  return out;
}

// The directions that most of the surface looks to, the largest first.
export function flats({ positions: p, index }: Pick<Body, "positions" | "index">) {
  const sum = new Map<string, number[]>();
  for (let i = 0; i < index.length; i += 3) {
    const n = area(p, index[i], index[i + 1], index[i + 2]);
    const key = unit(n).map((v) => Math.round(v * 20) + 0).join();
    sum.set(key, plus(sum.get(key) ?? [0, 0, 0], n));
  }
  return [...sum.values()].map((v) => ({ n: unit(v), area: Math.hypot(...v) })).sort((x, y) => y.area - x.area).slice(0, 12);
}

// The turns to try: along the main axes and, when two moments are so close that the axes mean
// little, around them in steps and by the largest flat faces.
function starts(a: Body, b: Body, steps: number) {
  const out: Pose[] = [];
  const add = (from: number[][], to: number[][]) => out.push(turn(from, to, a.c, b.c));
  for (const [f, g] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const x = scale(b.axes[0], f), y = scale(b.axes[1], g);
    add(a.axes, [x, y, cross(x, y)]);
  }
  const close = [0, 1, 2].filter((k) => Math.abs(b.moments[(k + 1) % 3] - b.moments[(k + 2) % 3]) < 0.05 * b.moments[2]);
  if (!close.length) return out;
  for (const k of close) {
    const i = (k + 1) % 3, j = (k + 2) % 3;
    for (let step = 0; step < steps; step++) {
      const angle = (step * 2 * Math.PI) / steps;
      for (const f of [1, -1]) {
        const to: number[][] = [];
        to[k] = scale(b.axes[k], f);
        to[i] = plus(scale(b.axes[i], Math.cos(angle)), scale(b.axes[j], Math.sin(angle)));
        to[j] = cross(to[k], to[i]);
        add(a.axes, to);
      }
    }
  }
  const fa = flats(a), fb = flats(b);
  const one = fa[0], two = fa.find((f) => Math.abs(dot(f.n, one.n)) < 0.97);
  if (!two) return out;
  const like = (x: { area: number }, y: { area: number }) => Math.abs(x.area - y.area) < 0.15 * Math.max(x.area, y.area);
  for (const p of fb) {
    for (const q of fb) {
      if (like(p, one) && like(q, two) && Math.abs(dot(p.n, q.n) - dot(one.n, two.n)) < 0.03) add(frame(one.n, two.n), frame(p.n, q.n));
    }
  }
  return out;
}

// The way to lay a over b that leaves the least between them, or null if the allowance ran out. It
// says nothing about how much that is: the surfaces have to be measured there.
export function lay(a: Body, b: Body, allowance: Allowance): Pose | null {
  const treeOf = ({ positions, index }: Body) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(positions, 3));
    g.setIndex(new BufferAttribute(index, 1));
    const options = { maxLeafTris: 10, indirect: true }; // leave the order of the triangles alone
    return nearestOn(new MeshBVH(g, options));
  };
  const onto = treeOf(b), from = treeOf(a);
  const point = new Vector3(), hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const nearest = (on: ReturnType<typeof nearestOn>, p: number[]) => {
    allowance.points--;
    on(point.set(p[0], p[1], p[2]), hit);
    return hit.distance;
  };
  // Moves the points a little closer to the surface: one least-squares step along the directions to
  // it. The points that are furthest away need not count, because the shapes may differ there.
  const refine = (pose: Pose, points: number[][], keep = 0.9): Way & { moved: number } => {
    const hits = points.map((x) => {
      const p = apply(pose, x), d = nearest(onto, p), f = 3 * hit.faceIndex, { x: hx, y: hy, z: hz } = hit.point;
      const n = d < 1e-6 ? unit(area(b.positions, b.index[f], b.index[f + 1], b.index[f + 2])) : [(p[0] - hx) / d, (p[1] - hy) / d, (p[2] - hz) / d];
      return { p, n, d };
    }).sort((x, y) => x.d - y.d);
    const miss = hits.reduce((sum, { d }) => sum + d * d, 0) / hits.length;
    hits.length = Math.ceil(hits.length * keep);
    const centre = scale(hits.reduce((sum, { p }) => plus(sum, p), [0, 0, 0]), 1 / hits.length);
    const m = Array.from({ length: 6 }, () => new Float64Array(7)), row = new Float64Array(7); // for a small turn and a shift
    for (const { p, n, d } of hits) {
      row.set(cross(sub(p, centre), n));
      row.set(n, 3);
      row[6] = -d;
      for (let r = 0; r < 6; r++) for (let c = r; c < 7; c++) m[r][c] += row[r] * row[c];
    }
    for (let r = 0; r < 6; r++) for (let c = 0; c < r; c++) m[r][c] = m[c][r];
    for (let i = 0; i < 6; i++) m[i][i] = m[i][i] * 1.001 + 1e-6; // a round part can turn freely: keep such turns small
    for (let i = 0; i < 6; i++) { // no pivot needed: the matrix is positive definite
      for (let r = 0; r < 6; r++) {
        if (r === i) continue;
        const f = m[r][i] / m[i][i];
        for (let c = i; c < 7; c++) m[r][c] -= f * m[i][c];
      }
    }
    const x = m.map((line, i) => line[6] / line[i]), angle = Math.hypot(x[0], x[1], x[2]), axis = unit(x);
    const sin = Math.sin(Math.min(angle, 0.5)), cos = Math.cos(Math.min(angle, 0.5));
    const spin = (v: number[]) => plus(plus(scale(v, cos), scale(cross(axis, v), sin)), scale(axis, dot(axis, v) * (1 - cos)));
    const next = (p: number[]) => plus(plus(spin(sub(p, centre)), centre), x.slice(3));
    const columns = [0, 1, 2].map((c) => spin([pose.r[0][c], pose.r[1][c], pose.r[2][c]]));
    const moved = hits.reduce((most, { p }) => { const by = sub(next(p), p); return Math.max(most, dot(by, by)); }, 0);
    return { pose: { r: [0, 1, 2].map((i) => columns.map((column) => column[i])), t: next(pose.t) }, miss, moved: Math.sqrt(moved) };
  };
  const settle = (way: Way, points: number[][], most: number, keep?: number) => {
    for (let i = 0; i < most; i++) {
      const next = refine(way.pose, points, keep);
      way = next;
      if (next.moved < 1e-3) break;
    }
    return way;
  };

  const few = pointsOn(a, 80), some = pointsOn(a, 150), byMiss = (x: Way, y: Way) => x.miss - y.miss;
  const score = (poses: Pose[], points: number[][]) =>
    poses.map((pose) => ({ pose, miss: points.reduce((sum, p) => sum + nearest(onto, apply(pose, p)), 0) })).sort(byMiss);
  const first = score(score(starts(a, b, 36), pointsOn(a, 25)).slice(0, 30).map(({ pose }) => pose), few);
  if (allowance.points < 0) return null;
  let ways: Way[] = [];
  for (const start of first.slice(0, 14)) {
    const way = settle(start, few, 3), { r } = way.pose;
    if (!ways.some(({ pose }) => dot(r[0], pose.r[0]) + dot(r[1], pose.r[1]) + dot(r[2], pose.r[2]) > 2.997)) ways.push(way); // 3 degrees
  }
  ways = ways.sort(byMiss).slice(0, 12);
  while (ways.length > 3) ways = ways.map((way) => settle(way, some, 3)).sort(byMiss).slice(0, Math.ceil(ways.length / 2));
  // A plate with one small hole nearly fits in four ways, so only the whole surface tells which is right.
  const many = [pointsOn(a, 600), pointsOn(b, 600)];
  let best = ways[0], least = Infinity;
  for (const start of ways) {
    if (allowance.points < 0) return null;
    const way = settle(start, some, 20), back = inverse(way.pose);
    let miss = 0;
    for (const p of many[0]) miss += nearest(onto, apply(way.pose, p)) ** 2;
    for (const p of many[1]) if (miss < least) miss += nearest(from, apply(back, p)) ** 2;
    if (miss < least) [best, least] = [way, miss];
  }
  // The many small triangles of a hole that became wider pull the part to one side of it, and a thin
  // plate has too little on its sides to pull it back. The least distance on average is right there.
  const even = pointsOn(a, 300, 0), back = pointsOn(b, 300, 0);
  const average = ({ pose }: Way) => {
    const inverted = inverse(pose);
    return even.reduce((sum, p) => sum + nearest(onto, apply(pose, p)), 0) + back.reduce((sum, p) => sum + nearest(from, apply(inverted, p)), 0);
  };
  const last = [best, settle(best, even, 20), settle(best, even, 20, 1)].map((way) => ({ way, off: average(way) }));
  best = last.reduce((x, y) => (y.off < x.off ? y : x)).way;
  return allowance.points < 0 ? null : best.pose;
}

// Lays pairs of parts over each other. Copies of a part are only searched for once.
export function layer(allowance: Allowance) {
  const kinds: Body[] = [], laid = new Map<Body, Map<Body, Pose | null>>();
  const copyOf = (part: Body) => {
    for (const kind of kinds) {
      const same = sameMesh(kind, part);
      if (same && same.gap < 1e-3) return { kind, pose: same.pose };
    }
    kinds.push(part);
    return { kind: part, pose: { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] } };
  };
  return (a: Body, b: Body): Pose | null => {
    const one = copyOf(a), two = copyOf(b);
    if (one.kind === two.kind) return after(two.pose, inverse(one.pose));
    const known = laid.get(one.kind) ?? new Map<Body, Pose | null>();
    laid.set(one.kind, known);
    if (!known.has(two.kind)) known.set(two.kind, allowance.points > 0 ? lay(one.kind, two.kind, allowance) : null);
    const pose = known.get(two.kind)!;
    return pose && after(two.pose, after(pose, inverse(one.pose)));
  };
}
