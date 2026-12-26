import type { ParsedPart } from "../approx/diff.ts";
import { compareFaces, sameSolid, skinsOf } from "./exact.ts";

// The triangles of a STEP part are made here, and across a thread they can be wrong by half a
// millimetre. The file has the exact faces. This finds the solid of a part in the text of both files
// and compares it there (exact.ts). It never guesses: what it does not know or cannot find is not the same.

export const POINT = 1e-3; // mm, how far two points of the files may be apart
const NODE = 3e-3; // mm, how far a corner may be from a node of the triangles
const MIDDLE = [0.25, 0.5];
const MOST = 3000; // corners of a part, beyond this the search for its place takes too long

export type Point = number[];
// In the direction in which the face lies on its left, seen from outside. "on" is a line, or the circle that the edge
// follows against the clock about this axis. Any other curve is only known by the points along it.
export interface Edge { id: number; ends: Point[]; along: (at?: number[]) => Point[] | undefined; on?: "line" | { at: Point; axis: Point; radius: number } }
export interface Face { surface: (string | number | Point)[]; edges: Edge[]; inner: boolean }
// Points and the radii of edges are in mm. The numbers of a surface are as written, in these units. Meets are the
// corners of three faces or more.
export interface Solid { faces: Face[]; corners: Point[]; meets: Point[]; scale: number; angle: number }

export const sub = (a: Point, b: Point) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const plus = (a: Point, b: Point, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Point, b: Point) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Point) => a.map((v) => v / (Math.hypot(...a) || 1));
export const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

class Unknown extends Error {}

// The entities of a file by number, as their place in the text.
export class Step {
  scale: number; // to mm
  angle = 1; // to radians
  solids: Solid[] = [];
  private text: string;
  private from = new Map<number, number>();
  constructor(bytes: Uint8Array) {
    const text = (this.text = new TextDecoder("latin1").decode(bytes)), solids: number[] = [];
    const statement = /#(\d+)\s*=\s*(?:[^;']|'[^']*')*;/g, lengths = new Map<number, number>(), degrees = new Set<number>(), used: string[] = [];
    for (let m; (m = statement.exec(text)); ) {
      const at = m.index + m[0].indexOf("=") + 1, start = text.slice(at, at + 40).trimStart();
      this.from.set(Number(m[1]), at);
      if (/^(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS)\b/.test(start)) solids.push(Number(m[1]));
      if (start[0] === "(" && /LENGTH_UNIT\s*\(/.test(m[0])) lengths.set(Number(m[1]), unitOf(m[0]));
      if (start[0] === "(" && /PLANE_ANGLE_UNIT\s*\(/.test(m[0]) && /CONVERSION_BASED_UNIT/.test(m[0])) degrees.add(Number(m[1]));
      used.push(.../GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)/.exec(m[0])?.[1].match(/\d+/g) ?? []);
    }
    // A file can have more units, for example the metre of a density. Only those of a shape count.
    const units = new Set(used.flatMap((id) => lengths.get(Number(id)) ?? []));
    if (used.some((id) => degrees.has(Number(id)))) this.angle = Math.PI / 180;
    this.scale = units.size === 1 ? [...units][0] : NaN;
    for (const id of this.scale > 0 ? solids : []) {
      try {
        this.solids.push(this.solid(id));
      } catch (error) {
        if (!(error instanceof Unknown)) throw error; // a solid that is written in another way is never found
      }
    }
  }
  // The words, numbers and references of an entity, in order. Names say nothing about the shape.
  private read(id: number) {
    const from = this.from.get(id);
    if (from === undefined) throw new Unknown();
    const token = /'(?:[^']|'')*'|#\d+|\.[A-Z_0-9]+\.|[A-Z_][A-Z_0-9]*|[-+]?\d+\.?\d*(?:E[-+]?\d+)?|[;$*]/gy;
    const tokens: (string | number)[] = [];
    let at = from;
    for (;;) {
      while (" \r\n\t(),".includes(this.text[at])) at++;
      token.lastIndex = at;
      const found = token.exec(this.text)?.[0];
      if (!found) throw new Unknown();
      if (found === ";") return tokens;
      at += found.length;
      if (found[0] !== "'") tokens.push(/^[-+\d]/.test(found) ? Number(found) : found);
    }
  }
  private point(id: number): Point {
    const [kind, ...p] = this.read(id);
    if (kind === "VERTEX_POINT") return this.point(ref(p[0]));
    if (kind !== "CARTESIAN_POINT" || p.length !== 3) throw new Unknown();
    return p.map((v) => Number(v) * this.scale);
  }
  // Everything that defines a surface: the numbers and words of it and of all it refers to.
  private surface(id: number): Face["surface"] {
    let tokens = this.read(id);
    if (tokens[0] === "CARTESIAN_POINT") return [this.point(id)];
    // The poles, knots and weights are the shape. What a file says about it in flags is only for information.
    if (tokens.some((t) => /^B_SPLINE_(CURVE|SURFACE)/.test(String(t)))) tokens = tokens.filter((t) => !/^\./.test(String(t)));
    return tokens.flatMap((t) => (typeof t === "string" && t[0] === "#" ? this.surface(ref(t)) : [t]));
  }
  // Points along a curve at these parts of the way from one end to the other. A line needs none.
  private along(id: number, a: Point, b: Point, forward: boolean, at: number[]): Point[] {
    const tokens = this.read(id), kind = tokens[0];
    if (kind === "SURFACE_CURVE" || kind === "SEAM_CURVE") return this.along(ref(tokens[1]), a, b, forward, at);
    if (kind === "LINE") return [];
    if (kind === "CIRCLE" || kind === "ELLIPSE") {
      const [, centre, axis, direction] = this.read(ref(tokens[1]));
      const c = this.point(ref(centre)), z = unit(this.read(ref(axis)).slice(1).map(Number)), d = this.read(ref(direction)).slice(1).map(Number);
      const x = unit(plus(d, z, -dot(d, z))), y = cross(z, x), [r, s = r] = tokens.slice(2).map((v) => Number(v) * this.scale);
      const angle = (p: Point) => Math.atan2(dot(sub(p, c), y) / s, dot(sub(p, c), x) / r), from = angle(a), full = 2 * Math.PI;
      const turn = (((forward ? 1 : -1) * (angle(b) - from)) % full + full) % full;
      const whole = (far(a, b) < POINT ? full : turn) * (forward ? 1 : -1);
      return at.map((part) => plus(plus(c, x, r * Math.cos(from + part * whole)), y, s * Math.sin(from + part * whole)));
    }
    // Another program can write other poles for the same curve, so these are points of the curve itself.
    const section = (word: string) => {
      const from = tokens.indexOf(word) + 1, to = tokens.findIndex((t, i) => i >= from && /^[A-Z]/.test(String(t)));
      return from ? tokens.slice(from, to < 0 ? undefined : to).filter((t) => typeof t === "number") : [];
    };
    const [degree, ...rest] = [...section("B_SPLINE_CURVE"), ...section("B_SPLINE_CURVE_WITH_KNOTS")], weights = section("RATIONAL_B_SPLINE_CURVE");
    const poles = tokens.filter((t) => typeof t === "string" && t[0] === "#").map((t) => this.point(ref(t)));
    if (rest.length % 2 || !rest.slice(0, rest.length / 2).every((times) => Number.isInteger(times) && times > 0 && times <= degree + 1)) throw new Unknown();
    const single = rest.slice(rest.length / 2), knots = single.flatMap((v, i) => Array<number>(rest[i]).fill(v));
    if (!single.length || knots.length !== poles.length + degree + 1) throw new Unknown();
    const points = spline(degree, knots, poles.map((p, i) => [...p, 1].map((v) => v * (weights[i] ?? 1))));
    if (!points.length) throw new Unknown();
    if (!forward) points.reverse();
    const nearest = (p: Point) => points.reduce((best, q, i) => (far(p, q) < far(p, points[best]) ? i : best), 0), [i, j] = [nearest(a), nearest(b)];
    if (j <= i && far(points[0], points[points.length - 1]) > POINT) throw new Unknown();
    const way = [a, ...(j > i ? points.slice(i + 1, j) : [...points.slice(i + 1), ...points.slice(1, j)]), b];
    const steps = way.slice(1).map((p, i) => far(p, way[i])), length = steps.reduce((sum, v) => sum + v, 0);
    return at.map((part) => {
      let left = part * length, i = 0;
      while (i < steps.length - 1 && left > steps[i]) left -= steps[i++];
      return plus(way[i], sub(way[i + 1], way[i]), left / (steps[i] || 1));
    });
  }
  private on(id: number, forward: boolean): Edge["on"] {
    const [kind, ...t] = this.read(id);
    if (kind === "SURFACE_CURVE" || kind === "SEAM_CURVE") return this.on(ref(t[0]), forward);
    if (kind === "LINE") return "line";
    if (kind !== "CIRCLE") return;
    const [, centre, axis] = this.read(ref(t[0])), z = unit(this.read(ref(axis)).slice(1).map(Number));
    return { at: this.point(ref(centre)), axis: z.map((v) => (forward ? v : -v)), radius: Number(t[1]) * this.scale };
  }
  private solid(id: number): Solid {
    const faces: Face[] = [], corners = new Map<string, { at: Point; faces: Set<number> }>();
    const corner = (at: Point) => {
      const key = at.map((v) => Math.round(v / POINT)).join();
      if (!corners.has(key)) corners.set(key, { at, faces: new Set() });
      corners.get(key)!.faces.add(faces.length);
      return at;
    };
    const edge = (id: number, forward: boolean): Edge => {
      const [kind, ...t] = this.read(id);
      if (kind === "ORIENTED_EDGE") return edge(ref(t[2]), forward === (t[3] === ".T."));
      if (kind !== "EDGE_CURVE") throw new Unknown();
      const ends = [corner(this.point(ref(t[0]))), corner(this.point(ref(t[1])))], sense = t[3] === ".T.";
      if (!forward) ends.reverse();
      const known = new Map<number[], Point[]>();
      const read = <T,>(what: () => T) => {
        try {
          return what();
        } catch (error) {
          if (!(error instanceof Unknown)) throw error;
        }
      };
      const along = (at = MIDDLE) => read(() => {
        if (!known.has(at)) known.set(at, this.along(ref(t[2]), ends[0], ends[1], forward === sense, at));
        return known.get(at);
      });
      return { id, ends, along, on: read(() => this.on(ref(t[2]), forward === sense)) };
    };
    const shell = (id: number, outward = true) => {
      const [kind, ...t] = this.read(id);
      if (kind === "ORIENTED_CLOSED_SHELL") return shell(ref(t[1]), outward === (t[2] === ".T.")); // a void in the solid
      if (kind !== "CLOSED_SHELL") throw new Unknown();
      for (const face of t) {
        const [name, ...parts] = this.read(ref(face)), sense = parts.pop()!, surface = parts.pop()!;
        if (name !== "ADVANCED_FACE") throw new Unknown();
        const edges = parts.flatMap((bound) => {
          const [kind, loop, same] = this.read(ref(bound)), [type, ...items] = this.read(ref(loop));
          if (kind !== "FACE_BOUND" && kind !== "FACE_OUTER_BOUND") throw new Unknown();
          if (type === "VERTEX_LOOP") return [{ id: ref(items[0]), ends: [corner(this.point(ref(items[0])))], along: () => [] }];
          if (type !== "EDGE_LOOP") throw new Unknown();
          return items.map((item) => edge(ref(item), same === ".T."));
        });
        faces.push({ surface: [(sense === ".T.") === outward ? ".T." : ".F.", ...this.surface(ref(surface))], edges, inner: !outward });
      }
    };
    this.read(id).slice(1).forEach((t) => { if (typeof t === "string" && t[0] === "#") shell(ref(t)); });
    const all = [...corners.values()];
    return { faces, corners: all.map(({ at }) => at), meets: all.filter((c) => c.faces.size > 2).map(({ at }) => at), scale: this.scale, angle: this.angle };
  }
}

// Points on a B-spline, sixteen for each piece between two knots. A pole is [x, y, z, 1] times its weight.
export function spline(degree: number, knots: number[], poles: number[][]): Point[] {
  const points: Point[] = [];
  for (let k = degree; k < poles.length; k++) {
    if (!(knots[k + 1] > knots[k])) continue;
    for (let i = points.length ? 1 : 0; i <= 16; i++) {
      const u = knots[k] + ((knots[k + 1] - knots[k]) * i) / 16, d = poles.slice(k - degree, k + 1);
      for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) {
        const from = knots[j + k - degree], t = (u - from) / (knots[j + 1 + k - r] - from);
        d[j] = d[j].map((v, c) => (1 - t) * d[j - 1][c] + t * v);
      }
      points.push(d[degree].slice(0, 3).map((v) => v / d[degree][3]));
    }
  }
  return points;
}

const ref = (token: string | number | undefined) => {
  if (typeof token !== "string" || token[0] !== "#") throw new Unknown();
  return Number(token.slice(1));
};

function unitOf(text: string) {
  const name = /CONVERSION_BASED_UNIT\s*\(\s*'([^']*)'/.exec(text)?.[1].toUpperCase();
  if (name) return { INCH: 25.4, FOOT: 304.8 }[name] ?? NaN;
  const prefix = /SI_UNIT\s*\(\s*(\$|\.\w+\.)\s*,\s*\.METRE\./.exec(text)?.[1];
  return { $: 1000, ".MILLI.": 1, ".CENTI.": 10, ".MICRO.": 1e-3 }[prefix ?? ""] ?? NaN;
}

export type Pose = { x: Point; y: Point; z: Point; at: Point }; // where the axes and the origin of the solid go
export const put = (pose: Pose, p: Point) => plus(plus(plus(pose.at, pose.x, p[0]), pose.y, p[1]), pose.z, p[2]);

// The nodes of the triangles, by place. Every face has nodes of its own, so a corner is there for each.
export class Nodes {
  private cells = new Map<string, { at: Point; times: number }>();
  constructor({ positions: p }: ParsedPart, shift: number[]) {
    for (let i = 0; i < p.length; i += 3) {
      const at = [p[i] + shift[0], p[i + 1] + shift[1], p[i + 2] + shift[2]], known = this.near(at, POINT);
      if (known) known.times++;
      else this.cells.set(this.cell(at).join(), { at, times: 1 });
    }
  }
  private cell = (p: Point) => p.map((v) => Math.floor(v / NODE));
  // The cells around that of the point, by their numbers. A point moved by the width of a cell and divided
  // again can land in the same cell or two further: a hair below zero it always does.
  near(p: Point, limit = NODE) {
    const [i, j, k] = this.cell(p);
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
      const found = this.cells.get([i + x, j + y, k + z].join());
      if (found && far(found.at, p) <= limit) return found;
    }
  }
  get corners() { return [...this.cells.values()].filter(({ times }) => times > 2).map(({ at }) => at); }
  holds = (solid: Solid, pose: Pose) => solid.corners.every((p) => this.near(put(pose, p)));
}

const frame = (a: Point, b: Point, c: Point) => {
  const x = unit(sub(b, a)), z = unit(cross(x, sub(c, a)));
  return [x, cross(z, x), z];
};

// All places where every corner of the solid lies on a node. Three corners give a place.
export function* places(solid: Solid, nodes: Nodes): Generator<Pose> {
  const { meets } = solid, all = nodes.corners;
  if (meets.length < 4 || all.length > MOST) return;
  const furthest = (measure: (p: Point) => number) => meets.reduce((x, y) => (measure(y) > measure(x) ? y : x));
  const a = meets[0], b = furthest((p) => far(p, a)), line = unit(sub(b, a));
  const c = furthest((p) => Math.hypot(...cross(line, sub(p, a)))), from = frame(a, b, c);
  // Corners in one plane lie the same way after a turn over.
  if (Math.abs(dot(from[2], sub(furthest((p) => Math.abs(dot(from[2], sub(p, a)))), a))) < 0.05) return;
  const [ab, ac, bc] = [far(a, b), far(a, c), far(b, c)], is = (p: Point, q: Point, d: number) => Math.abs(far(p, q) - d) <= 2 * NODE;
  for (const p of all) for (const q of all) {
    if (!is(p, q, ab)) continue;
    for (const r of all) {
      if (!is(p, r, ac) || !is(q, r, bc)) continue;
      const to = frame(p, q, r), axis = (i: number) => [0, 1, 2].map((k) => from[0][i] * to[0][k] + from[1][i] * to[1][k] + from[2][i] * to[2][k]);
      const pose = { x: axis(0), y: axis(1), z: axis(2), at: [0, 0, 0] };
      pose.at = sub(p, put(pose, a));
      if (nodes.holds(solid, pose)) yield pose;
    }
  }
}

// The solids of two STEP files, read when a part is first looked up.
export function solidsOf(base: Uint8Array, head: Uint8Array) {
  let files: Step[] | undefined;
  return () => (files ??= [new Step(base), new Step(head)]);
}

// Every solid that a part could be, with a place of it.
export const fits = (file: Step, part: ParsedPart, nodes: Nodes) => file.solids.filter((s) => s.faces.length === part.faces)
  .flatMap((solid) => { const pose = places(solid, nodes).next().value; return pose ? [{ solid, pose }] : []; });

// Says where a new part with the same exact faces lies: here, where the old part is after this shift, or
// elsewhere, turned by so many radians. Says nothing when it is not certain that the faces are the same.
export function exactFaces(files: ReturnType<typeof solidsOf>) {
  return (a: ParsedPart, b: ParsedPart, shift: number[]): "here" | number | undefined => {
    const [old, now] = files();
    const [before, after] = [new Nodes(a, shift), new Nodes(b, [0, 0, 0])], [ones, others] = [fits(old, a, before), fits(now, b, after)];
    if (!ones.length || !others.length) return;
    const [{ solid, pose }] = ones, [{ solid: other }] = others;
    // A file can write a solid from another point, so two of them are also compared where the part lies.
    const laid = (x: (typeof ones)[0], y: (typeof ones)[0]) => compareFaces(skinsOf(x.solid, x.pose), skinsOf(y.solid, y.pose)) === "same";
    // Several solids can fit the corners of one part. Then nobody knows which of them it is, unless they are one shape.
    if (![ones, others].every((all) => all.every((one) => sameSolid(all[0].solid, one.solid) || laid(all[0], one)))) return;
    if (!sameSolid(solid, other)) return laid(ones[0], others[0]) ? "here" : undefined;
    if (after.holds(other, pose)) return "here";
    // A regular part has several places. It turned at least by the least of them.
    return Math.min(...[...places(other, after)].map((place) => {
      const cos = (dot(pose.x, place.x) + dot(pose.y, place.y) + dot(pose.z, place.z) - 1) / 2;
      return Math.acos(Math.min(1, Math.max(-1, cos)));
    }));
  };
}
