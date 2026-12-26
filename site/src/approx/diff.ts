// Approximate revision comparison for normalized triangle meshes, shared by the
// browser worker and GitHub Action. Part descriptors drive matching and pose
// checks. The optional surface callback samples matched meshes in both directions.
// Importers apply placement transforms and convert coordinates to millimeters.

import type { Vector3 } from "three";
import { areaOf, ownTriangles, spread } from "../formats/spread.ts";
import type { Painted } from "../formats/colors.ts";
import { angleOf, apply, layer, place, sameMesh, type Body, type Pose } from "./lay.ts";
import type { Look } from "../formats/look.ts";
import type { Helpers } from "../formats/helpers.ts";
import { renderCoordinates, type Coordinates } from "./precision.ts";
import { bodiesOf, cornerNumbers, mix } from "./corners.ts";
import type { BOMLine, Change, Category, Impact, Marks, MeshData, Occurrence, Report, Scene } from "../types.ts";

export interface ParsedPart {
  name: string; // solid name, or "" when the file gives none
  node: string; // name of the component the solid was found under
  unnamed?: boolean; // the file has no name, the reader made this one up
  partOf?: number; // the same for all bodies of a part that has several
  path: string[]; // component names from the top of the file down to the solid
  positions: Coordinates; // world space, mm
  index: Uint32Array;
  changedFaces?: Uint8Array;
  outline?: () => Marks;
  gap?: number; // largest distance to the other revision, also when it is below the threshold
  grown?: () => number[][] | undefined; // shifts that line up one side, if a size changed
  beyond?: (at: Vector3) => boolean; // whether a point of it is off the other revision
  look?: Look[]; // one for each mesh of a glTF node
  painted?: Painted; // in a format whose colors are read
  shape?: string; // the same for all copies of a part in one file
  undrawn?: number; // faces that the CAD kernel could not make triangles for
  faces?: number; // of a part from an exact format
}

export interface Parsed {
  parts: ParsedPart[];
  images?: string[]; // the images on the parts of a glTF file
  disabledItems?: number; // 3MF build items excluded from printing
  helpers?: Helpers; // the volumes of a slicer project that are no bodies
  warning?: string; // what could not be read, for the reader of the report
  short?: boolean; // the reader got less memory than it asked for, so parts or triangles can be missing
  unread?: { what: string; text: string | null }; // what nobody compares, and how the file has it, null when that is not known
  besides?: string | null; // what a 3MF or OBJ file holds besides its triangles, null when that is not known
  loose?: "sorted" | "apart"; // an IGES file without solids: its surfaces were sorted into parts, or they do not meet
}

export interface Tolerances {
  volRel: number; // relative volume difference that counts as a shape change
  areaRel: number; // ... surface area
  momRel: number; // ... principal second moments, relative to the largest
  posMM: number; // centroid shift that counts as a move
  posRel: number; // ... or this fraction of the part's size, whichever is larger
  orientRel: number; // relative change of the world inertia tensor that counts as a turn
  turnPoints: number; // how many points the search for turned parts may look up in all
}

// Set from the controlled fixtures: a B-spline re-export of an unchanged screw moves
// its mesh volume by 3e-3 and its area by 1e-3 at 0.1 mm deflection.
export const DEFAULT_TOL: Tolerances = { volRel: 4e-3, areaRel: 2e-3, momRel: 2.5e-3, posMM: 0.02, posRel: 2e-4, orientRel: 3e-3, turnPoints: 1e6 };

interface Desc {
  closed: boolean;
  vol?: number; // only when the mesh is closed: one with a gap, or a flat one, encloses nothing
  area: number;
  c: [number, number, number]; // area-weighted centroid
  I: number[]; // world inertia of the surface about c: xx yy zz xy xz yz
  moments: [number, number, number]; // sorted eigenvalues of I
  size: number; // bounding box diagonal
}

interface Part extends ParsedPart {
  key: string; // normalised name
  group: string; // the key, or one group for all parts that nobody named
  label: string; // name shown to people
  d: Desc;
}

// Exporter counters carry no identity ("M3x25 SHCS:2", "Bolt (3)").
export function normaliseName(s: string): string {
  let t = s.trim().toLowerCase();
  for (;;) {
    const u = t.replace(/\s*(:\d+|\(\d+\)|<\d+>)$/, "").trim();
    if (u === t) return t;
    t = u;
  }
}

// Whether every edge is used as often in one direction as in the other. The edges are not kept: each
// adds a number made from its two ends, and takes it off again in the other direction.
function isClosed(positions: Coordinates, index: Uint32Array): boolean {
  const place = cornerNumbers(positions);
  let sum = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = place[index[t]], b = place[index[t + 1]], c = place[index[t + 2]];
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      if (from < to) sum = (sum + mix(mix(7, from), to)) | 0;
      else if (from > to) sum = (sum - mix(mix(7, to), from)) | 0;
    }
  }
  return sum === 0;
}

export function describe(positions: Coordinates, index: Uint32Array): Desc {
  // Accumulate relative to the first vertex to keep precision far from the origin.
  const ox = positions[0] ?? 0, oy = positions[1] ?? 0, oz = positions[2] ?? 0;
  let vol = 0, area = 0, cx = 0, cy = 0, cz = 0;
  const S = [0, 0, 0, 0, 0, 0]; // ∫ x_i x_j dA about (ox, oy, oz)
  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
    if (z < minz) minz = z; if (z > maxz) maxz = z;
  }
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ax = positions[a] - ox, ay = positions[a + 1] - oy, az = positions[a + 2] - oz;
    const bx = positions[b] - ox, by = positions[b + 1] - oy, bz = positions[b + 2] - oz;
    const qx = positions[c] - ox, qy = positions[c + 1] - oy, qz = positions[c + 2] - oz;
    // cross (b - a) x (c - a)
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = qx - ax, vy = qy - ay, vz = qz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const A = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    area += A;
    vol += (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
    const sx = ax + bx + qx, sy = ay + by + qy, sz = az + bz + qz;
    cx += (A * sx) / 3; cy += (A * sy) / 3; cz += (A * sz) / 3;
    // ∫ x x^T dA over a triangle = A/12 (Σ v v^T + (Σ v)(Σ v)^T)
    const k = A / 12;
    S[0] += k * (ax * ax + bx * bx + qx * qx + sx * sx);
    S[1] += k * (ay * ay + by * by + qy * qy + sy * sy);
    S[2] += k * (az * az + bz * bz + qz * qz + sz * sz);
    S[3] += k * (ax * ay + bx * by + qx * qy + sx * sy);
    S[4] += k * (ax * az + bx * bz + qx * qz + sx * sz);
    S[5] += k * (ay * az + by * bz + qy * qz + sy * sz);
  }
  const ar = area || 1;
  const mx = cx / ar, my = cy / ar, mz = cz / ar;
  // move second moments to the centroid, then inertia I = tr(C) Id - C
  const C = [
    S[0] - area * mx * mx, S[1] - area * my * my, S[2] - area * mz * mz,
    S[3] - area * mx * my, S[4] - area * mx * mz, S[5] - area * my * mz,
  ];
  const tr = C[0] + C[1] + C[2];
  const I = [tr - C[0], tr - C[1], tr - C[2], -C[3], -C[4], -C[5]];
  const size = Math.hypot(maxx - minx, maxy - miny, maxz - minz) || 0;
  const closed = isClosed(positions, index);
  return {
    closed,
    vol: closed && Math.abs(vol) > 1e-6 * area * size ? Math.abs(vol) : undefined,
    area,
    c: [mx + ox, my + oy, mz + oz],
    I,
    moments: eigenSym3(I).values,
    size: Number.isFinite(size) ? size : 0,
  };
}

type Triple = [number, number, number];

// Eigenvalues of a symmetric 3x3 matrix (xx yy zz xy xz yz), ascending, and their unit
// eigenvectors as a right-handed frame. Jacobi sweeps.
function eigenSym3(m: number[]): { values: Triple; axes: number[][] } {
  const a = [
    [m[0], m[3], m[4]],
    [m[3], m[1], m[5]],
    [m[4], m[5], m[2]],
  ];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (a[p][q] === 0) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (const n of [a, v]) for (const row of n) {
        const x = row[p], y = row[q];
        row[p] = c * x - s * y;
        row[q] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk;
        a[q][k] = s * apk + c * aqk;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  const [x, y] = order.map((i) => v.map((row) => row[i]));
  const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return { values: order.map((i) => a[i][i]) as Triple, axes: [x, y, z] };
}

// The ten products x_i x_j x_k that make up a third moment, and how often each occurs.
const CUBIC = [[0, 0, 0, 1], [1, 1, 1, 1], [2, 2, 2, 1], [0, 0, 1, 3], [0, 0, 2, 3], [0, 1, 1, 3], [1, 1, 2, 3], [0, 2, 2, 3], [1, 2, 2, 3], [0, 1, 2, 6]];
// Points and weights that integrate a cubic over a triangle exactly.
const CUBATURE = [[1 / 3, 1 / 3, 1 / 3, -27 / 48], [0.6, 0.2, 0.2, 25 / 48], [0.2, 0.6, 0.2, 25 / 48], [0.2, 0.2, 0.6, 25 / 48]];

interface Frame { axes: number[][]; third: number[] }

// The part's principal axes, and the third moments of its surface along them without units.
// Null when two principal moments nearly agree, because the axes are then arbitrary.
function frameOf({ d, positions, index }: Part): Frame | null {
  const { values, axes } = eigenSym3(d.I);
  if (Math.min(values[1] - values[0], values[2] - values[1]) < 0.01 * values[2]) return null;
  const [X, Y, Z] = axes;
  const third = new Array<number>(10).fill(0);
  const corner = (i: number, axis: number[]) =>
    (positions[i] - d.c[0]) * axis[0] + (positions[i + 1] - d.c[1]) * axis[1] + (positions[i + 2] - d.c[2]) * axis[2];
  for (let t = 0; t < index.length; t += 3) {
    const i = index[t] * 3, j = index[t + 1] * 3, k = index[t + 2] * 3;
    const ax = corner(i, X), ay = corner(i, Y), az = corner(i, Z);
    const bx = corner(j, X), by = corner(j, Y), bz = corner(j, Z);
    const cx = corner(k, X), cy = corner(k, Y), cz = corner(k, Z);
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const area = 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    for (const [f, g, h, weight] of CUBATURE) {
      const x = f * ax + g * bx + h * cx, y = f * ay + g * by + h * cy, z = f * az + g * bz + h * cz, m = weight * area;
      third[0] += m * x * x * x; third[1] += m * y * y * y; third[2] += m * z * z * z;
      third[3] += m * x * x * y; third[4] += m * x * x * z; third[5] += m * x * y * y; third[6] += m * y * y * z;
      third[7] += m * x * z * z; third[8] += m * y * z * z; third[9] += m * x * y * z;
    }
  }
  const radius = Math.sqrt((values[0] + values[1] + values[2]) / 2 / d.area);
  return { axes, third: third.map((m) => m / (d.area * radius ** 3)) };
}

// Whether these flips of the axes leave a part as it stood.
const upright = (a: Frame, b: Frame, s: Signs) =>
  s.reduce((sum, sign, i) => sum + sign * a.axes[i].reduce((dot, v, k) => dot + v * b.axes[i][k], 0), 0) > 1 + 2 * Math.cos(TURN);

// Sampled gap in mm that facets alone can leave between a coarse round part and the same part
// turned. A shape counts as different from every turned copy only beyond it.
const FACET_GAP = 0.5;

type Signs = number[]; // which principal axes to flip

// The ways to turn a onto b that its third moments allow, best first, and the best way to
// mirror it. Turning and mirroring leave volume, area and inertia alone, but a mirror image
// changes the sign of some third moments. `opposite` means that only the mirror image agrees.
function orient(a: Frame, b: Frame): { turns: Signs[]; mirror: Signs; opposite: boolean } {
  const ways = Array.from({ length: 8 }, (_, flip) => {
    const s = [0, 1, 2].map((i) => (flip & (1 << i) ? -1 : 1));
    const off = Math.sqrt(CUBIC.reduce((sum, [i, j, k, n], m) => sum + n * (a.third[m] - s[i] * s[j] * s[k] * b.third[m]) ** 2, 0));
    return { off, s };
  }).sort((x, y) => x.off - y.off);
  const turns = ways.filter(({ s }) => s[0] * s[1] * s[2] > 0), mirror = ways.find(({ s }) => s[0] * s[1] * s[2] < 0)!;
  return {
    // Meshing a part again changes its moments by up to 2e-4.
    turns: turns.filter(({ off }) => off <= 3 * turns[0].off + 1e-3).map(({ s }) => s),
    mirror: mirror.s,
    opposite: turns[0].off > 1e-3 && turns[0].off > 3 * mirror.off, // a symmetric part agrees both ways
  };
}

function corners(p: Part) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.positions.length; i++) {
    const v = p.positions[i], k = i % 3;
    if (v < low[k]) low[k] = v;
    if (v > high[k]) high[k] = v;
  }
  return [...low, ...high];
}

// How far apart the corners of two bounding boxes are, with a moved by offset.
function boxGap(a: Part, b: Part, offset: number[]): number {
  const from = corners(a), to = corners(b);
  return Math.max(...from.map((v, i) => Math.abs(v + offset[i % 3] - to[i])));
}

// How far a pose takes the corner of a's box that it moves most, seen from where the model went.
function reach(a: Part, pose: Pose, shift: number[]) {
  const box = corners(a);
  return Math.max(...[0, 1, 2, 3, 4, 5, 6, 7].map((n) => {
    const corner = [0, 1, 2].map((i) => box[i + 3 * ((n >> i) & 1)]);
    return dist(corner, apply(pose, corner), shift);
  }));
}

// The area and the centre of the surface of each body. Other facets hardly change them.
function centresOf(part: Part, bodies: number[]) {
  const sums = new Map<number, number[]>(), at = (i: number) => [0, 1, 2].map((k) => part.positions[3 * part.index[i] + k]);
  bodies.forEach((body, t) => {
    const area = areaOf(part, Uint32Array.of(t)), sum = sums.get(body) ?? sums.set(body, [0, 0, 0, 0]).get(body)!;
    [0, 1, 2].map((k) => at(3 * t + k)).forEach((corner) => corner.forEach((v, k) => { sum[k] += (area * v) / 3; }));
    sum[3] += area;
  });
  return [...sums.values()].filter((sum) => sum[3] > 0).map(([x, y, z, area]) => ({ area, c: [x / area, y / area, z / area] }));
}

// Whether the outline and every body went the way that the centre of the whole part went. Then it moved, also
// if other facets hide that. After an edit, one side or some bodies are where they were.
function allWent(a: Part, b: Part, shift: number[]) {
  const way = a.d.c.map((v, i) => b.d.c[i] - v), moved = dist(shift, way, [0, 0, 0]);
  if (boxGap(a, b, way) > 0.5 * moved) return false;
  const old = centresOf(a, bodiesOf(a)), now = centresOf(b, bodiesOf(b));
  return old.length === now.length && old.length <= 1000 && old.every(({ c }) => now.some((other) => dist(c, other.c, way) <= 0.25 * moved));
}

// Whether several bodies went along with a slight turn, and all but one of them at most. If only one moved,
// that is the edit. A body in the middle of the turn stays in both cases.
function together(a: Part, b: Part, bodies: number[], pose: Pose, shift: number[]) {
  const old = centresOf(a, bodies), now = centresOf(b, bodiesOf(b)), noise = 0.05; // mm
  if (old.length !== now.length || old.length > 1000) return false;
  let moved = 0, astray = 0;
  for (const { c } of old) {
    const to = apply(pose, c);
    const [from, off] = now.map((other) => [dist(c, other.c, shift), dist(to, other.c, [0, 0, 0])]).reduce((x, y) => (Math.min(...y) < Math.min(...x) ? y : x));
    if (from > noise) moved++;
    if (off > Math.max(noise, 0.25 * from)) astray++;
  }
  return moved > 1 && astray < Math.max(1, moved - 1) && astray <= 1;
}

// Whether a part can have moved to this place as a whole. When one of several bodies moved, a slight turn
// takes that one along and hardly moves the others, and it hides in round bodies. A half turn can swap two
// equal ones. But then other bodies still are where they were. It is sure when several bodies went along.
function carried(a: Part, b: Part, pose: Pose, shift: number[]): false | "maybe" | "sure" {
  const box = corners(a), size = dist(box.slice(0, 3), box.slice(3), [0, 0, 0]), slight = angleOf(pose) <= 10 * TURN;
  if (angleOf(pose) * size <= DEFAULT_TOL.posMM) return "maybe";
  const bodies = bodiesOf(a), one = bodies.every((body) => body === bodies[0]);
  const own = shift.some(Boolean) ? null : ownTriangles(a, b)[0]; // the triangles that are not where they were
  if (own && slight && own.length < 0.95 * bodies.length) return false;
  // With the same number of triangles this is no other export. Then the triangles of each body tell whether it
  // went along.
  if (own && slight && a.index.length === b.index.length) {
    const all = new Map<number, number>(), went = new Map<number, number>();
    for (const body of bodies) all.set(body, (all.get(body) ?? 0) + 1);
    for (const t of own) went.set(bodies[t], (went.get(bodies[t]) ?? 0) + 1);
    return [...all].every(([body, count]) => (went.get(body) ?? 0) > count / 2) && (one ? "maybe" : "sure");
  }
  if (slight) return one ? "maybe" : together(a, b, bodies, pose, shift) && "sure";
  if (one || !own) return "maybe";
  // Bodies that are where they were, although the turn takes them elsewhere. Some fall on others by chance, but
  // not most of the model.
  const stayed = new Map<number, number[]>(), moved = new Set(own.map((t) => bodies[t]));
  bodies.forEach((body, t) => { if (!moved.has(body)) (stayed.get(body) ?? stayed.set(body, []).get(body)!).push(t); });
  const left = [...stayed.values()].filter((list) => {
    const centre = [0, 1, 2].map((i) => list.reduce((sum, t) => sum + [0, 1, 2].reduce((all, k) => all + a.positions[3 * a.index[3 * t + k] + i], 0), 0) / (3 * list.length));
    return dist(centre, apply(pose, centre), shift) > DEFAULT_TOL.posMM;
  });
  return areaOf(a, Uint32Array.from(left.flat())) < 0.45 * a.d.area && "maybe";
}

// Whether two parts are equally long along each axis. If not, a turn cannot be a hole that moved.
function sameBox(a: Part, b: Part) {
  const from = corners(a), to = corners(b);
  return [0, 1, 2].every((i) => Math.abs(from[i + 3] - from[i] - to[i + 3] + to[i]) <= 0.01);
}

// The shifts that put a side of a's box on the same side of b's, for each axis: one if the box
// kept its size or a side stayed, two if either side may tell.
function boxShifts(a: Part, b: Part, shift: number[]) {
  const from = corners(a), to = corners(b);
  return [0, 1, 2].reduce<number[][]>((all, i) => {
    const [near, far] = [to[i] - from[i], to[i + 3] - from[i + 3]].sort((x, y) => Math.abs(x - shift[i]) - Math.abs(y - shift[i]));
    const two = Math.abs(near - far) > 1e-3 && Math.abs(near - shift[i]) > 1e-3;
    return all.flatMap((t) => (two ? [near, far] : [near]).map((v) => [...t, v]));
  }, [[]]);
}

// A copy of a, placed on b with the given flips of their principal axes.
function turnTo(a: Part, b: Part, fa: Frame, fb: Frame, s: Signs): Pose {
  const r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => [0, 1, 2].reduce((sum, k) => sum + fb.axes[k][i] * s[k] * fa.axes[k][j], 0)));
  return { r, t: b.d.c.map((v, i) => v - r[i].reduce((sum, w, j) => sum + w * a.d.c[j], 0)) };
}
// A symmetric part fits after several turns. Copies should all get the same one.
const smallest = (poses: Pose[]) => {
  const size = ({ r }: Pose) => Math.round(100 * (r[0][0] + r[1][1] + r[2][2])), first = ({ r }: Pose) => Math.round(100 * r[0][0]);
  return poses.sort((p, q) => size(q) - size(p) || first(q) - first(p));
};
const lying = (part: Part, pose: Pose): Part => ({ ...part, positions: place(part.positions, pose) });

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);

function sameShape(a: Desc, b: Desc, tol: Tolerances): boolean {
  if (rel(a.area, b.area) > tol.areaRel) return false;
  if (a.vol !== undefined && b.vol !== undefined && rel(a.vol, b.vol) > tol.volRel) return false;
  const scale = Math.max(a.moments[2], b.moments[2], 1e-12);
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.moments[i] - b.moments[i]) / scale > tol.momRel) return false;
  }
  return true;
}

function poseChange(a: Desc, b: Desc, shift: number[], tol: Tolerances) {
  const dx = b.c[0] - shift[0] - a.c[0], dy = b.c[1] - shift[1] - a.c[1], dz = b.c[2] - shift[2] - a.c[2];
  const moved = Math.hypot(dx, dy, dz);
  let num = 0, den = 0;
  for (let i = 0; i < 6; i++) {
    const w = i < 3 ? 1 : 2;
    num += w * (a.I[i] - b.I[i]) ** 2;
    den += w * Math.max(a.I[i] ** 2, b.I[i] ** 2);
  }
  const turned = Math.sqrt(num / (den || 1));
  const limit = Math.max(tol.posMM, tol.posRel * Math.max(a.size, b.size));
  return { moved, turned, isMoved: moved > limit, isTurned: turned > tol.orientRel };
}

const dist = (a: number[], b: number[], s: number[]) =>
  Math.hypot(b[0] - s[0] - a[0], b[1] - s[1] - a[1], b[2] - s[2] - a[2]);

// Body names some exporters give every solid (Fusion 360: "SOLID"); the component
// name says more. "Part001"-style names are kept: they still tell a person which part.
export const GENERIC = /^(solid|body|shape|brep)?\s*\d*$/i;
// Names that a program made up. Their number says little: one more part shifts all that follow.
const MADE_UP = /^(unnamed|((solid|body|shape|brep|object|mesh|part__feature|open cascade step translator [\d.]+)[\s_]*)?[\d.]*)$/;
const NAMELESS = "#";

function prepare(parsed: Parsed): Part[] {
  return parsed.parts.map((p) => {
    const own = GENERIC.test(p.name.trim()) ? "" : p.name;
    const raw = own || p.node || p.name || "unnamed";
    const key = normaliseName(raw);
    return { ...p, key, group: MADE_UP.test(key) ? NAMELESS : key, label: raw, d: describe(p.positions, p.index) };
  });
}

type Kind = [base: Part[], head: Part[]];

// Parts without a name, grouped by shape.
function byShape(bs: Part[], hs: Part[], tol: Tolerances) {
  const head = new Set(hs), groups: Kind[] = [];
  let first: Part | undefined;
  for (const p of [...bs, ...hs].sort((x, y) => x.d.area - y.d.area)) {
    if (!first || !sameShape(first.d, p.d, tol)) {
      first = p;
      groups.push([[], []]);
    }
    groups.at(-1)![head.has(p) ? 1 : 0].push(p);
  }
  return groups;
}

const AGREE = 0.05; // mm between the shifts of parts that moved together
const TRIES = 50;

// The exporter may move the whole model. Take the shift that most parts of unchanged shape agree
// on, by the rules of `datum diff` (docs/revisions.md): held by at least 3 parts and twice the
// next group, and by more than twice as many kinds of part as stayed where they were. Copies
// count as far as one shift explains them. If none does, those that stayed count against it. Copies of
// one part alone are no model.
function registration(groups: Kind[], tol: Tolerances) {
  const zero = [0, 0, 0];
  const together = (t: number[], bs: Part[], hs: Part[]) => pairsAt(t, bs, hs, tol, (b, h) => sameShape(b.d, h.d, tol)).length;
  type Vote = { t: number[]; n: number; rounded: string };
  const votes: Vote[] = [], popular = new Map<string, number>();
  for (const [bs, hs] of groups) {
    if (!bs.length || !hs.length) continue;
    let t = [0, 1, 2].map((i) => bs.reduce((sum, b) => sum - b.d.c[i], 0) / bs.length + hs.reduce((sum, h) => sum + h.d.c[i], 0) / hs.length);
    let n = bs.length === hs.length ? together(t, bs, hs) : 0;
    if (!n) [t, n] = [zero, together(zero, bs, hs)]; // they went different ways: only those that stayed say something
    if (!n) continue;
    const rounded = t.map((v) => Math.round(v / AGREE)).join();
    votes.push({ t, n, rounded });
    popular.set(rounded, (popular.get(rounded) ?? 0) + n);
  }
  // Rounding can split parts that moved together, so it only says whom to try first.
  votes.sort((a, b) => popular.get(b.rounded)! - popular.get(a.rounded)!);
  const size = (list: Vote[]) => list.reduce((sum, v) => sum + v.n, 0);
  const largest = (left: Vote[]) => {
    let group: Vote[] = [];
    for (let i = 0; i < TRIES && size(left) > size(group); i++) {
      const near = (v: Vote) => dist(left[0].t, v.t, zero) <= AGREE;
      const found = left.filter(near), rest = left.filter((v) => !near(v));
      if (size(found) > size(group)) group = found;
      left = rest;
    }
    return group;
  };
  const group = largest(votes), chosen = new Set(group);
  const next = size(largest(votes.filter((v) => !chosen.has(v))));
  if (size(group) < 3 || size(group) < 2 * next) return null;
  // The one in the middle: an outlier would make the others look moved.
  const spread = ({ t }: Vote) => group.reduce((sum, v) => sum + v.n * dist(t, v.t, zero), 0);
  const { t } = group.slice(0, TRIES).map((v) => ({ t: v.t, off: spread(v) })).reduce((a, b) => (b.off < a.off ? b : a));
  // The parts must have moved further than they are apart. Otherwise some were only nudged.
  if (Math.hypot(...t) <= Math.max(tol.posMM, 2 * group.reduce((most, v) => Math.max(most, dist(t, v.t, zero)), 0))) return null;
  // Screws can move on their own, however many there are. That is no shift of the model.
  let moved = 0, stayed = 0;
  for (const [bs, hs] of groups) {
    if (!bs.length || !hs.length) continue;
    const went = together(t, bs, hs), still = together(zero, bs, hs);
    const from = bs[0].d.c, to = hs[0].d.c;
    const kinds = Math.max(1, Math.min(Math.max(went, still), new Set(bs.map((b) => b.key)).size)); // each number is a kind of its own
    if (went > still) moved += kinds;
    else if (still || (bs.length === 1 && hs.length === 1 && !sameShape(bs[0].d, hs[0].d, tol) && 2 * dist(from, to, zero) < dist(from, to, t))) stayed += kinds;
  }
  return moved > 1 && moved > 2 * stayed ? { t, next } : null;
}

// The same for a model that was turned, which no shift explains. Two parts of the same shape tell how
// the model could have turned. That turn has to put at least 3 parts where they are now, twice as many
// as stayed or as any other turn explains of the rest, and more than twice as many kinds as stayed.
// A shift can explain the equal parts of a symmetric frame that turned, so the turn has to explain more.
function turnOf(groups: Kind[], tol: Tolerances, shift?: number[]) {
  const kinds = groups.flatMap(([bs, hs]) => byShape(bs, hs, tol)).filter(([bs, hs]) => bs.length && hs.length)
    .sort(([a, x], [b, y]) => a.length * x.length - b.length * y.length || b[0].d.area - a[0].d.area);
  const total = kinds.reduce((sum, [bs, hs]) => sum + Math.min(bs.length, hs.length), 0);
  const fits = (bs: Part[], hs: Part[], offset = [0, 0, 0]) =>
    pairsAt(offset, bs, hs, tol, (b, h) => sameShape(b.d, h.d, tol) && !poseChange(b.d, h.d, [0, 0, 0], tol).isTurned).map(([b]) => b);
  const still = kinds.map(([bs, hs]) => fits(bs, hs).length), stayed = still.reduce((sum, n) => sum + n, 0);
  const shifted = shift ? kinds.reduce((sum, [bs, hs]) => sum + fits(bs, hs, shift).length, 0) : 0;
  if (total < 3 || 2 * stayed > total || shifted === total) return null;
  const poses: Pose[] = [];
  for (const [[b], hs] of kinds) {
    for (const h of hs) {
      if (poses.length >= TRIES) break;
      const same = sameMesh(b, h), fb = frameOf(b), fh = frameOf(h);
      if (same && same.gap < 1e-3) poses.push(same.pose);
      else if (fb && fh) poses.push(...orient(fb, fh).turns.map((s) => turnTo(b, h, fb, fh, s)));
    }
  }
  const tries = poses.filter((pose) => angleOf(pose) >= TURN).map((pose) => {
    const went = kinds.map(([bs, hs]) => fits(bs.map((b) => turned(b, pose)), hs).length);
    return { pose, went, n: went.reduce((sum, v) => sum + v, 0) };
  });
  if (!tries.length) return null;
  // A symmetric model fits in several ways. The smallest turn says enough.
  const best = tries.reduce((x, y) => (y.n > x.n || (y.n === x.n && angleOf(y.pose) < angleOf(x.pose) - 1e-3) ? y : x));
  const next = Math.max(stayed, ...tries.map(({ went }) => went.reduce((sum, v, i) => sum + Math.max(0, v - best.went[i]), 0)));
  if (best.n < 3 || best.n < 2 * next || best.n <= shifted) return null;
  let moved = 0, left = 0;
  kinds.forEach(([bs], i) => {
    const count = Math.max(1, Math.min(Math.max(best.went[i], still[i]), new Set(bs.map((b) => b.key)).size));
    if (best.went[i] > still[i]) moved += count;
    else if (still[i] > best.went[i]) left += count;
  });
  return moved > 1 && moved > 2 * left ? { pose: best.pose, next } : null;
}

// Where a part is after a turn, without its triangles.
function turned(part: Part, pose: Pose): Part {
  const [xx, yy, zz, xy, xz, yz] = part.d.I, m = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]], { r } = pose;
  const at = (i: number, j: number) => r[i].reduce((sum, a, k) => sum + a * r[j].reduce((inner, b, l) => inner + b * m[k][l], 0), 0);
  const c = apply(pose, part.d.c) as Desc["c"];
  return { ...part, d: { ...part.d, c, I: [at(0, 0), at(1, 1), at(2, 2), at(0, 1), at(0, 2), at(1, 2)] } };
}

// Whether a part reaches about as far in every direction around an axis. A hexagon does within 13 %,
// a square only within 29 %, and its moments are equal all the same.
function roundAbout({ positions: p, c, axes }: Body, k: number) {
  const [u, v] = [axes[(k + 1) % 3], axes[(k + 2) % 3]], reach = new Array<number>(36).fill(0);
  const ways = reach.map((_, i) => [Math.cos((i * Math.PI) / 18), Math.sin((i * Math.PI) / 18)]);
  for (let i = 0; i < p.length; i += 3) {
    const [x, y] = [u, v].map((w) => (p[i] - c[0]) * w[0] + (p[i + 1] - c[1]) * w[1] + (p[i + 2] - c[2]) * w[2]);
    ways.forEach(([cos, sin], n) => { reach[n] = Math.max(reach[n], x * cos + y * sin); });
  }
  return Math.min(...reach) > 0.85 * Math.max(...reach);
}

// The turn as a quaternion, and the part's own axis if a round part only turned about that.
function turnOfPart(body: Body, { r }: Pose) {
  const { axes, moments } = body, digits = (list: number[]) => list.map((v) => Math.round(v * 1e6) / 1e6 + 0); // no -0
  const size = (v: number) => Math.sqrt(Math.max(0, v)) / 2;
  const signs = [r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]].map((v) => (v < 0 ? -1 : 1));
  const turn = [size(1 + r[0][0] + r[1][1] + r[2][2]), ...[0, 1, 2].map((i) => signs[i] * size(1 + 2 * r[i][i] - r[0][0] - r[1][1] - r[2][2]))];
  const own = axes.find((axis, k) => rel(moments[(k + 1) % 3], moments[(k + 2) % 3]) < 0.01 &&
    r.reduce((sum, row, i) => sum + axis[i] * row.reduce((inner, v, j) => inner + v * axis[j], 0), 0) > Math.cos(TURN) && roundAbout(body, k));
  return { turn: digits(turn), ...(own && { own_axis: digits(own) }) };
}

function greedyPairs(bs: Part[], hs: Part[], cost: (b: Part, h: Part) => number | null) {
  // Merge per-part rankings instead of allocating a tuple for every possible pair.
  // All costs are nonnegative. Take exact matches first in stable input order.
  const out: [Part, Part][] = [];
  if (!bs.length || !hs.length) return out;
  const used = new Uint8Array(hs.length);
  const weights = new Float64Array(hs.length);
  const columns = new Uint16Array(hs.length); // imports are capped at 5,000 parts
  const rows: { part: Part; order: Uint16Array; next: number; best: number }[] = [];
  for (const part of bs) {
    let n = 0;
    for (let j = 0; j < hs.length; j++) {
      if (used[j]) continue;
      const c = cost(part, hs[j]);
      if (c === null) continue;
      if (c === 0) {
        used[j] = 1;
        out.push([part, hs[j]]);
        n = 0;
        break;
      }
      weights[j] = c;
      columns[n++] = j;
    }
    if (!n) continue;
    const order = columns.slice(0, n).sort((a, b) => weights[a] - weights[b]);
    rows.push({ part, order, next: 0, best: weights[order[0]] });
  }
  for (;;) {
    let winner: typeof rows[number] | undefined;
    for (const row of rows) {
      const { order, part } = row;
      if (row.next >= order.length) continue;
      if (used[order[row.next]]) {
        while (row.next < order.length && used[order[row.next]]) row.next++;
        if (row.next === order.length) continue;
        row.best = cost(part, hs[order[row.next]])!;
      }
      if (!winner || row.best < winner.best) winner = row;
    }
    if (!winner) break;
    const j = winner.order[winner.next];
    used[j] = 1;
    out.push([winner.part, hs[j]]);
    winner.next = winner.order.length;
  }
  return out;
}

// Same-shape copies that sit `offset` apart, within tolerance. Heads are sorted along a skew
// direction, so each lookup reads the few parts near one plane, not every copy.
const along = (c: number[]) => c[0] + Math.SQRT2 * c[1] + Math.sqrt(3) * c[2];

function pairsAt(offset: number[], bs: Part[], hs: Part[], tol: Tolerances, alike: (b: Part, h: Part) => boolean) {
  const heads = hs.map((h) => ({ h, at: along(h.d.c) })).sort((x, y) => x.at - y.at);
  const size = Math.max(0, ...hs.map((h) => h.d.size), ...bs.map((b) => b.d.size));
  const reach = Math.sqrt(6) * Math.max(tol.posMM, tol.posRel * size) + 1e-9;
  const used = new Set<Part>();
  const out: [Part, Part][] = [];
  for (const b of bs) {
    const at = along(b.d.c) + along(offset);
    let lo = 0, hi = heads.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (heads[mid].at < at - reach) lo = mid + 1;
      else hi = mid;
    }
    let best: Part | undefined, least = Infinity;
    for (; lo < heads.length && heads[lo].at <= at + reach; lo++) {
      const { h } = heads[lo];
      if (used.has(h)) continue;
      const pose = poseChange(b.d, h.d, offset, tol);
      if (pose.isMoved || pose.isTurned || pose.moved >= least || !alike(b, h)) continue;
      best = h; least = pose.moved;
    }
    if (!best) continue;
    used.add(best);
    out.push([b, best]);
  }
  return out;
}

const EDIT_POINTS = 1000; // for each revision of an edited part

function normalOf({ positions: p, index }: ParsedPart, t: number) {
  const [a, b, c] = [3 * index[3 * t], 3 * index[3 * t + 1], 3 * index[3 * t + 2]];
  const u = [0, 1, 2].map((i) => p[b + i] - p[a + i]), v = [0, 1, 2].map((i) => p[c + i] - p[a + i]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return n.map((x) => x / (Math.hypot(...n) || 1));
}

type Found = Record<string, number | boolean>;

interface Measured {
  found?: Found; // what the surface check says, if the gap is above the threshold
  gap: number;
  grown?: ParsedPart["grown"];
  marks: Pick<ParsedPart, "changedFaces" | "outline">[];
  from: ParsedPart; // the old shape, turned to where it was measured
  offset: number[];
  pose?: Pose; // how it was turned to there
}

// The check marks the faces that differ, so it gets copies until one place is chosen. A quick look is
// enough to rule a place out.
function measureAt(check: SurfaceCheck, from: Part, h: Part, offset: number[], quick = false): Measured {
  const one = { ...from }, two = { ...h };
  const found = check(one, two, offset, quick);
  return { found, gap: two.gap ?? Number(found?.max_sample_mm ?? 0), grown: two.grown, marks: [one, two].map(marksOf), from, offset };
}

const TURN = (0.5 * Math.PI) / 180; // a turn by less is said as a shift

const marksOf = ({ changedFaces, outline }: ParsedPart) => ({ changedFaces, outline });

type SurfaceCheck = (
  a: ParsedPart, b: ParsedPart, shift: number[], quick?: boolean,
) => Record<string, number> | undefined;

// Whether other triangles alone explain a difference, as after an export with other settings. "same"
// is no change, and "unclear" may be one. "exact" is none either: the files have the same faces, here
// or elsewhere, turned by so many radians. Otherwise it is one, with the evidence when that says more.
export type SecondLook = (
  a: ParsedPart, b: ParsedPart, shift: number[], sampled: Found | undefined, meanGap: number, moved: boolean,
) => "same" | "unclear" | { exact: "here" | number } | Record<string, number> | undefined;

// The old part of a pair where it lies on the new one without a turn of its own, or undefined when no such place was
// found. Many parts fit after several turns, so a turn does not say which face became which.
export type Laid = Pick<Measured, "from" | "offset">;

export function approximateDiff(
  baseIn: Parsed, headIn: Parsed, tol: Tolerances = DEFAULT_TOL, surface?: SurfaceCheck, look?: SecondLook,
): { report: Report; scene: Scene; opened: number; compared: { parts: ParsedPart[]; shift: number[]; laid: (Laid | undefined)[] } } {
  let base = prepare(baseIn);
  const old = base, head = prepare(headIn);
  const groupByName = (parts: Part[]) => {
    const groups = new Map<string, Part[]>();
    for (const p of parts) {
      const list = groups.get(p.group) ?? [];
      list.push(p);
      groups.set(p.group, list);
    }
    return groups;
  };
  let before = groupByName(base);
  const after = groupByName(head);
  const kindsOf = () => [...before].flatMap(([k, bs]): Kind[] => {
    const hs = after.get(k) ?? [];
    return k === NAMELESS ? byShape(bs, hs, tol) : k ? [[bs, hs]] : [];
  });
  const shifted = registration(kindsOf(), tol), turn = turnOf(kindsOf(), tol, shifted?.t);
  if (turn) {
    // From here on the old parts are where the turned model has them.
    base = prepare({ ...baseIn, parts: baseIn.parts.map((p) => ({ ...p, positions: place(p.positions, turn.pose) })) });
    before = groupByName(base);
  }
  const reg = turn ? { t: [0, 0, 0], next: turn.next } : shifted;
  const shift = reg?.t ?? [0, 0, 0];
  const oldOf = new Map(base.map((p, i) => [p, old[i]]));
  const stood = (p: Part) => oldOf.get(p)!.d.c;

  // 1. same normalised name: copies that stayed put, then copies that moved with
  // something else, then same shape first and nearest position
  const pairs: [Part, Part][] = [];
  const paired = new Set<Part>();
  const take = (found: [Part, Part][]) => {
    pairs.push(...found);
    for (const p of found.flat()) paired.add(p);
  };
  const free = (ps: Part[]) => ps.filter((p) => !paired.has(p));
  // Left- and right-hand versions of a part measure the same. Each part remembers the first
  // one seen of its shape, and whether it is that one's mirror image.
  const frames = new Map<Part, Frame | null>();
  const frame = (p: Part) => {
    if (!frames.has(p)) frames.set(p, frameOf(p));
    return frames.get(p)!;
  };
  const kinds: Part[] = [], hands = new Map<Part, { kind: Part; mirrored: boolean }>();
  const handOf = (p: Part) => {
    let hand = hands.get(p);
    if (!hand) {
      let kind = kinds.find((k) => sameShape(k.d, p.d, tol));
      if (!kind) kinds.push((kind = p));
      const f = frame(kind), g = frame(p);
      hands.set(p, (hand = { kind, mirrored: kind !== p && f !== null && g !== null && orient(f, g).opposite }));
    }
    return hand;
  };
  const opposite = (b: Part, h: Part) => {
    const f = frame(b), g = frame(h);
    if (!f || !g) return false;
    const one = handOf(b), two = handOf(h);
    if (one.kind === two.kind && frame(one.kind)) return one.mirrored !== two.mirrored;
    return sameShape(b.d, h.d, tol) && orient(f, g).opposite;
  };
  const alike = (b: Part, h: Part) => sameShape(b.d, h.d, tol) && !opposite(b, h);
  const named: [Part[], Part[]][] = [];
  for (const [k, bs] of before) {
    const hs = after.get(k);
    if (!k || !hs) continue;
    take(pairsAt(shift, bs, hs, tol, (b, h) => sameShape(b.d, h.d, tol)));
    if (reg) { // left behind by the model
      const at = new Map(free(bs).map((b) => [oldOf.get(b)!, b]));
      take(pairsAt([0, 0, 0], [...at.keys()], free(hs), tol, alike).map(([b, h]) => [at.get(b)!, h]));
    }
    named.push([bs, hs]);
  }
  // The same shape in the same place under another name was renamed, if no part of the other
  // revision has its name, or if two different parts swapped theirs. Otherwise the name counts.
  const inPlace = pairsAt(shift, free(base), free(head), tol, alike);
  const swaps = new Map(inPlace.map((pair) => [JSON.stringify(pair.map((p) => p.group)), pair[0]]));
  take(inPlace.filter(([b, h]) => {
    const other = swaps.get(JSON.stringify([h.group, b.group]));
    return (other && !alike(b, other)) || [b, h].every((p, i) => p.group === NAMELESS || !(i ? before : after).has(p.group));
  }));
  const groups = named.map(([bs, hs]) => ({ bs: free(bs), hs: free(hs) })).map((g) => ({ ...g, sameCount: g.bs.length === g.hs.length }));
  // Identical copies cannot say which one went where, and the nearest one is often
  // wrong. A part with a single moved copy can, so its offset is tried on the others.
  const offsets = new Map<string, number[]>();
  for (const { bs, hs, sameCount } of groups) {
    const b = free(bs), h = free(hs);
    if (!sameCount || b.length !== 1) continue;
    const offset = [0, 1, 2].map((i) => h[0].d.c[i] - b[0].d.c[i]);
    if (pairsAt(offset, b, h, tol, alike).length) offsets.set(offset.map((v) => v.toFixed(2)).join(), offset);
  }
  // Evenly spaced copies can fit an offset by chance, so offsets only count when they
  // explain every copy that moved.
  const followed = (bs: Part[], hs: Part[]) => {
    const found = new Map<Part, Part>(), used = new Set<Part>();
    // The group's own average shift comes first: it fits every copy when they moved together.
    const mean = (ps: Part[], i: number) => ps.reduce((sum, p) => sum + p.d.c[i], 0) / (ps.length || 1);
    const together = [0, 1, 2].map((i) => mean(hs, i) - mean(bs, i));
    const fits = [together, ...offsets.values()].map((o) => pairsAt(o, bs, hs, tol, alike)).sort((x, y) => y.length - x.length);
    for (const [b, h] of fits.flat()) {
      if (found.has(b) || used.has(h)) continue;
      found.set(b, h); used.add(h);
    }
    return found.size === bs.length ? [...found] : [];
  };
  // Different shapes that may still be one part: about the same size and place.
  const similar = (b: Part, h: Part) => rel(b.d.size, h.d.size) <= 0.25 && rel(b.d.area, h.d.area) <= 0.5;
  const near = (b: Part, h: Part) => {
    const d = dist(b.d.c, h.d.c, shift);
    return d <= 0.25 * Math.max(b.d.size, h.d.size) && similar(b, h) ? d : null;
  };
  for (const { bs, hs, sameCount } of groups) {
    if (sameCount) take(followed(free(bs), free(hs)));
    const scale = Math.max(...bs.map((p) => p.d.size), ...hs.map((p) => p.d.size), 1);
    take(greedyPairs(free(bs), free(hs), (b, h) => {
      const d = dist(b.d.c, h.d.c, shift);
      // When the count changed, "this one moved" and "one went, another came" both
      // fit; only parts that stayed roughly in place are paired then.
      if (!sameCount && (d > 0.5 * Math.max(b.d.size, h.d.size) || opposite(b, h))) return null;
      if (alike(b, h)) return d / scale;
      if (!sameCount && !similar(b, h)) return null; // a body was split, or several became one
      const guess = b.group === NAMELESS && near(b, h) === null; // the number is all that is left
      if (guess && b.key !== h.key) return null;
      return d / scale + (opposite(b, h) ? 2e6 : 1e6) + (guess ? 2e6 : 0);
    }));
  }
  // 2. leftovers with the same shape under another name: renamed (or anonymous)
  const copies = new Map<string, number>();
  for (const p of base) copies.set(p.key, (copies.get(p.key) ?? 0) + 1);
  for (const p of head) copies.set(p.key, (copies.get(p.key) ?? 0) - 1);
  const elsewhere = (b: Part, h: Part) => b.group !== h.group || (b.group === NAMELESS && (b.key !== h.key || !copies.get(b.key)));
  const left = () => [free(base), free(head)];
  let [lb, lh] = left();
  const renamed = greedyPairs(lb, lh, (b, h) =>
    elsewhere(b, h) && sameShape(b.d, h.d, tol) ? dist(b.d.c, h.d.c, shift) + (opposite(b, h) ? 1e9 : 0) : null);
  pairs.push(...renamed);
  for (const p of renamed.flat()) paired.add(p);

  // Which head parent each base parent became: the one most of its paired children
  // went to. Parents are component paths, so this survives renamed sub-assemblies.
  const parentOf = (p: Part) => p.path.slice(0, -1).join(" / ");
  const parentVotes = new Map<string, Map<string, number>>();
  for (const [b, h] of pairs) {
    const v = parentVotes.get(parentOf(b)) ?? new Map<string, number>();
    v.set(parentOf(h), (v.get(parentOf(h)) ?? 0) + 1);
    parentVotes.set(parentOf(b), v);
  }
  const parentMap = new Map([...parentVotes].map(([b, v]) => [b, [...v].sort((x, y) => y[1] - x[1])[0][0]]));

  if (surface && base.length === 1 && head.length === 1 && !pairs.length) {
    pairs.push([base[0], head[0]]);
    paired.add(base[0]); paired.add(head[0]);
  }

  // 3. leftovers renamed and reshaped: same parent, overlapping in place, similar size. Parts that
  // nobody named may also have moved, if their number is the same.
  [lb, lh] = left();
  const reshaped = greedyPairs(lb, lh, (b, h) => {
    if ((b.group === h.group && b.group !== NAMELESS) || (parentMap.get(parentOf(b)) ?? parentOf(b)) !== parentOf(h)) return null;
    return near(b, h) ?? (b.key === h.key && similar(b, h) ? 1e6 + dist(b.d.c, h.d.c, shift) : null);
  });
  pairs.push(...reshaped);
  for (const p of reshaped.flat()) paired.add(p);

  const bi = new Map(base.map((p, i) => [p, i])), hi = new Map(head.map((p, i) => [p, i]));
  const changes: Change[] = [];
  const add = (c: Omit<Change, "level">) => changes.push({ level: "part", ...c });

  // Copies can be paired crosswise, so one pair is no proof. Parts were replaced by their mirror
  // image only if the new revision has that many fewer of the old hand and more of the other,
  // whatever they are called. Nothing is certain while a part that may be the real counterpart
  // is left out of that count: one of that name that changed shape or is missing, or one of
  // nearly the same shape whose hand cannot be told.
  const counted: { part: Part; replaced: boolean }[] = [];
  const handReplaced = (b: Part) => {
    let entry = counted.find(({ part }) => alike(part, b));
    if (!entry) {
      const count = (ps: Part[], other: boolean) => ps.filter((p) => sameShape(b.d, p.d, tol) && opposite(b, p) === other).length;
      const near = { ...tol, volRel: 5 * tol.volRel, areaRel: 5 * tol.areaRel, momRel: 5 * tol.momRel };
      const certain = [...base, ...head].every((p) => !sameShape(b.d, p.d, near) || (sameShape(b.d, p.d, tol) && frame(p) !== null));
      const claims = pairs.filter(([p, q]) => alike(b, p) && opposite(p, q)).length;
      const net = Math.min(count(base, false) - count(head, false), count(head, true) - count(base, true));
      counted.push((entry = { part: b, replaced: certain && claims <= net }));
    }
    return entry.replaced;
  };

  const lays = layer({ points: tol.turnPoints });
  const bodyOf = (p: Part): Body => {
    if (!bodies.has(p)) {
      const { values, axes } = eigenSym3(p.d.I);
      bodies.set(p, { positions: p.positions, index: p.index, c: p.d.c, moments: values, axes });
    }
    return bodies.get(p)!;
  };
  const bodies = new Map<Part, Body>();
  // Measures an edited part where it went, if that is clear, and otherwise where it was. Points on the
  // surface tell, by how many of them are off, on all of it or only on what lies across a shift. A new
  // place has to leave less than half as many off as where the part was and as every other place, and
  // those that are off there must not have stayed. Nearly the same place is no other place.
  const measureEdit = (b: Part, h: Part, check: SurfaceCheck) => {
    type Points = { side: number; at: Vector3 }[];
    type Place = Measured & {
      along: number[]; turned: boolean; moved: number; unclear: boolean;
      off: (list: Points) => boolean[]; share: (list: Points) => number; closely: () => Place;
    };
    const spots = new Map<string, Points>();
    const points = (move: number[] = []) => {
      const known = spots.get(move.join()), list: Points = known ?? [];
      if (known) return known;
      [b, h].forEach((part, side) => {
        const weight = (t: number) => move.length ? Math.abs(normalOf(part, t).reduce((sum, v, i) => sum + v * move[i], 0)) : 1;
        spread(part, EDIT_POINTS, (at) => list.push({ side, at: at.clone() }), undefined, weight);
      });
      spots.set(move.join(), list);
      return list;
    };
    const measure = (offset: number[], quick: boolean, pose?: Pose): Place => {
      const one = pose ? { ...b, positions: place(b.positions, pose) } : { ...b }, two = { ...h };
      const found = check(one, two, offset, quick), seen = new Map<Points, boolean[]>();
      const off = (list: Points) => {
        if (!seen.has(list)) seen.set(list, list.map(({ side, at }) =>
          (side ? two : one).beyond?.(pose && !side ? at.clone().fromArray(apply(pose, at.toArray())) : at) ?? false));
        return seen.get(list)!;
      };
      const share = (list: Points) => off(list).filter(Boolean).length / (list.length || 1);
      const turned = !!pose && angleOf(pose) >= TURN;
      const moved = pose ? dist(b.d.c, apply(pose, b.d.c), shift) : dist(shift, offset, [0, 0, 0]);
      let close: Place | undefined;
      const result = { from: one, offset, pose, found, gap: two.gap ?? Number(found?.max_sample_mm ?? 0), grown: two.grown, marks: [one, two].map(marksOf), along: offset.map((v, i) => v - shift[i]), off, share, turned, moved, unclear: false, closely: () => (quick ? (close ??= measure(offset, false, pose)) : result) };
      return result;
    };
    const shifts = boxShifts(b, h, shift).filter((t) => dist(shift, t, [0, 0, 0]) > tol.posMM);
    const apart = boxGap(b, h, shift), stay = measure(shift, apart > 1 && shifts.some((t) => 2 * boxGap(b, h, t) <= apart)); // in mm
    const places = shifts.filter((t) => 2 * boxGap(b, h, t) <= stay.gap && stay.share(points(t.map((v, i) => v - shift[i]))) > 0.5)
      .map((t) => measure(t, true));
    // Other facets leave a round part a little smaller on some sides, but its centre stays.
    if (places.length) {
      const quick = measure([0, 1, 2].map((i) => h.d.c[i] - b.d.c[i]), true), middle = quick.found ? quick : quick.closely();
      if (!middle.found && !middle.grown?.()) return middle;
    }
    const fewest = Math.min(...places.map((p) => p.share(points(p.along))));
    const best = places.filter((p) => p.share(points(p.along)) <= fewest + 0.02).sort((x, y) => x.moved - y.moved)[0];
    const better = (now: Place, before: Place, list: Points) => {
      const [off, was] = [now.off(list), before.off(list)], few = 2 * now.share(list);
      return before.share(list) > few && off.filter((v, i) => v && !was[i]).length <= 0.05 * few * list.length;
    };
    const clear = best && [points(best.along), points()].some((list) => better(best, stay, list) &&
      places.every((p) => 3 * dist(p.along, best.along, [0, 0, 0]) <= best.moved || p.share(list) > 2 * best.share(list)));
    const shifted = clear ? best : stay;
    const left = shifted.share(points());
    // Small features turned with a round part leave most of it as it was. Then the turn has to explain
    // nearly all of the difference, and it only can if the sizes are nearly the same.
    const alone = left <= 0.3, close = (x: number, y: number) => rel(x, y) < 0.05;
    const alike = close(b.d.area, h.d.area) && b.d.moments.every((v, i) => close(v, h.d.moments[i]));
    if (alone && !(shifted.found && alike)) return shifted.closely();
    // A place only a little beside the other one can be a middle way that brings more within the threshold.
    const pose = lays(bodyOf(b), bodyOf(h)), near = 4 * Number(shifted.found?.threshold_mm ?? 0);
    const other = pose && points().some(({ side, at }) => !side && dist(at.toArray(), apply(pose, at.toArray()), shifted.offset) > near);
    const laid = other && measure([0, 0, 0], true, pose);
    const rival = alone ? shifted : best;
    // A part that stayed was more likely edited.
    const least = rival && (shifted === stay ? 0.125 : 0.25) * rival.closely().gap;
    const along = laid && carried(b, h, pose, shift);
    if (laid && along && least && alike && laid.gap <= least && laid.closely().gap <= least) return laid.closely();
    // Several bodies that all went along say more than the points, of which some always fit by chance.
    if (laid && along === "sure" && 2 * laid.share(points()) < shifted.share(points())) return laid.closely();
    if (alone) return shifted.closely();
    if (laid && along && better(laid, shifted, points()) && (!best || laid.share(points()) < 0.8 * best.share(points()))) return laid.closely(); // a turn is more to claim than a shift
    // Two shapes that lie beside each other and fit nowhere: how far apart they are is no size of an edit.
    const from = corners(b), to = corners(h);
    return { ...shifted.closely(), unclear: shifted === stay && [0, 1, 2].some((i) => from[i] + shift[i] > to[i + 3] || to[i] > from[i + 3] + shift[i]) };
  };

  // Finds where the old shape lies on the new one: where it was, shifted, or turned. The first place
  // where it fits wins. If it fits nowhere it was edited, and the simplest place that is about as good
  // as any counts.
  const locate = (b: Part, h: Part, pc: ReturnType<typeof poseChange>, check: SurfaceCheck, turns: Pose[], cannotTurn: boolean) => {
    type Place = Measured & { kind: "stay" | "shift" | "turn"; moved: number; compared: boolean; closely: () => Place; aligned: () => Place };
    const at = (kind: Place["kind"], from: Part, offset: number[], centre: number[], pose?: Pose): Place => {
      const by = (to: number[], quick = true): Place => {
        const found = measureAt(check, from, h, to, quick);
        if (quick && !found.found) return by(to, false); // it seems to fit
        const moved = kind === "stay" ? 0 : dist(b.d.c, centre.map((v, i) => v + to[i] - offset[i]), shift);
        let close: Place | undefined;
        const result: Place = { ...found, pose, kind, moved, compared: true, closely: () => (quick ? (close ??= by(to, false)) : result), aligned: () => result };
        return result;
      };
      const place = by(offset, kind !== "stay" || pc.isMoved || pc.isTurned);
      // A size that changed is an edit, also if the middle fits. One side then stays in line.
      let side: Place | undefined;
      const aligned = () => (side ??= place.grown?.()?.map((to) => by(to))
        .reduce((x, y) => (y.gap < 0.99 * x.gap || (0.99 * y.gap <= x.gap && y.moved < x.moved) ? y : x)) ?? place);
      return place.found ? { ...place, aligned } : aligned(); // slow, so only for a place that counts
    };
    let stay: Place | undefined;
    const stayed = () => (stay ??= at("stay", b, shift, b.d.c));
    // A part only moved if that explains much more than an edit where it was. Growth on one side alone
    // is half as far off from the middle, and an edit near the mirrored place almost fits after half a
    // turn, of which inertia says nothing.
    const simplest = (places: Place[]): Place => {
      // A quick look finds no more than a close one, so it can rule a place out.
      const best = places.slice(1).reduce((x, y) => {
        if (y.gap >= 0.75 * x.gap) return x;
        const place = y.aligned().closely();
        return place.gap < 0.75 * x.gap ? place : x;
      }, places[0].aligned().closely());
      const enough = (gap: number) => (best.kind === "turn" && !pc.isTurned ? 0.25 : 0.45) * gap <= best.gap;
      return best.kind !== "stay" && enough(boxGap(b, h, shift)) && enough(stayed().aligned().closely().gap) ? stayed().aligned().closely() : best;
    };
    if (!pc.isMoved && !pc.isTurned && !stayed().found) return stayed();
    const boxes = boxShifts(b, h, shift); // a box that kept its size says more than a centre, which an edit shifts
    const offset = boxes.length === 1 ? boxes[0] : [0, 1, 2].map((i) => h.d.c[i] - b.d.c[i]);
    const shifted = dist(shift, offset, [0, 0, 0]) > tol.posMM ? at("shift", b, offset, b.d.c.map((v, i) => v + offset[i])) : stayed();
    if (!shifted.found) return simplest([shifted]);
    const lie = (pose: Pose, from = lying(b, pose)) => at(angleOf(pose) < TURN ? "shift" : "turn", from, [0, 0, 0], apply(pose, b.d.c), pose);
    // A place that fits has to explain most of the difference as well. A shift that takes no corner further
    // than the threshold is none: a long part that turns a little gets a larger box, which looks like growth.
    // If the surfaces are further apart than that where the part was, it is not the shift but an edit.
    const fits = (place: Place): Place => !carried(b, h, place.pose!, shift) ? simplest([shifted]) :
      place.kind === "shift" && !pc.isMoved && !pc.isTurned && reach(b, place.pose!, shift) <= Number(shifted.found!.threshold_mm)
        ? (measureAt(check, b, h, shift, false).found ? stayed().closely() : { ...place, kind: "stay", moved: 0 }) : simplest([place]);
    // The axes often give the turn at once. They lean a little after an edit, which can hide a small
    // one, so only a close fit counts. Surfaces are at least as far apart as their boxes.
    const most = Number(shifted.found.threshold_mm) / 2, rest: (() => Place)[] = [];
    for (const turn of turns) {
      const from = lying(b, turn), place = boxGap(from, h, [0, 0, 0]) <= most ? lie(turn, from) : null;
      if (place && place.gap <= most) return fits(place);
      rest.push(() => place ?? lie(turn, from));
    }
    if (cannotTurn && !pc.isTurned) return simplest([shifted]);
    const pose = lays(bodyOf(b), bodyOf(h));
    if (!pose) return turns.length || !(pc.isMoved || pc.isTurned) ? simplest([shifted, ...rest.map((place) => place())]) : { ...shifted, found: undefined, marks: [{}, {}], compared: false };
    const laid = lie(pose);
    return laid.found && carried(b, h, pose, shift) ? simplest([shifted, laid]) : fits(laid);
  };

  const unclear = new Set([...base, ...head].filter((p) => !paired.has(p)).map((p) => p.key));
  for (const [b, h] of pairs) if (!sameShape(b.d, h.d, tol)) unclear.add(b.key).add(h.key);

  let agreeing = 0; // pairs that moved with the model
  const laid: (Laid | undefined)[] = [];
  let alone: number[] | undefined; // where the only part went
  for (const [b, h] of pairs) {
    const occ = { base: [bi.get(b)!], head: [hi.get(h)!] };
    const same = sameShape(b.d, h.d, tol);
    const pc = poseChange(b.d, h.d, shift, tol);
    let sampled: Found | undefined;
    let reflected = false;
    let gap: number | undefined; // between the old shape and the new one where it is now, if that was measured
    let also: { turned: boolean; moved: number } | undefined; // the move of a part that was edited too
    let turned = pc.isTurned; // inertia is the same after some turns, so the surfaces can tell more
    let where: Pick<Measured, "from" | "offset" | "pose"> | undefined;
    const settle = (place: Omit<Measured, "grown">) => {
      where = place;
      sampled = place.found;
      gap = place.gap;
      Object.assign(b, place.marks[0]);
      Object.assign(h, place.marks[1]);
    };
    if (surface && !same) {
      const place = measureEdit(b, h, surface);
      settle(place.unclear ? { ...place, found: { position_unclear: true }, marks: [{}, {}] } : place);
      if (place.unclear) where = undefined;
      if (place.moved > 0 || place.turned) also = place;
    } else if (surface) {
      const fb = frame(b), fh = frame(h), way = fb && fh && orient(fb, fh);
      const otherHand = opposite(b, h);
      if (way && otherHand && handReplaced(b)) {
        const on = (s: Signs) => measureAt(surface, lying(b, turnTo(b, h, fb, fh, s)), h, [0, 0, 0]);
        reflected = !on(way.mirror).found && on(way.turns[0]).gap > FACET_GAP;
      }
      // Two parts of opposite hands may only have been paired crosswise. That is no edit.
      const crossed = otherHand && !handReplaced(b);
      if (crossed) {
        if (!pc.isMoved && !pc.isTurned) settle(measureAt(surface, b, h, shift));
      } else if (!reflected) {
        const place = locate(b, h, pc, surface, way ? smallest(way.turns.map((s) => turnTo(b, h, fb!, fh!, s))) : [], !!way && way.turns.every((s) => upright(fb!, fh!, s)));
        settle(place);
        if (place.found && place.kind !== "stay") also = { turned: place.kind === "turn", moved: place.moved };
        // A shift counts at any size when the surfaces lie further apart than the threshold without it. A long
        // part can also be turned so little that only its ends went anywhere.
        else if (place.kind === "shift" && !pc.isMoved && !pc.isTurned) also = { turned: !!place.pose && place.moved < 0.9 * reach(b, place.pose, shift), moved: place.moved };
        // An edit shifts the centre and the axes as well. If the part fits best where it was, it did not move.
        if (place.kind === "stay" && place.compared && !place.found && !(pc.isMoved && allWent(b, h, shift))) pc.isMoved = turned = false;
        turned ||= !place.found && place.kind === "turn";
        if (!place.compared) gap = undefined;
      }
    }

    laid.push(where && where.from.positions === b.positions ? where : undefined);
    const closed = b.d.vol !== undefined && h.d.vol !== undefined;
    let meshed: "same" | "unclear" | undefined;
    if (look && !reflected && where && (!same || sampled)) {
      // Two volumes cannot differ by more than the area times the distance between the surfaces.
      const seen = look(where.from, h, where.offset, sampled, closed ? Math.abs(b.d.vol! - h.d.vol!) / Math.max(b.d.area, h.d.area) : 0, where.from.positions !== b.positions || where.offset !== shift);
      if (seen === "same" || seen === "unclear") meshed = seen;
      else if (seen && "exact" in seen) {
        [meshed, sampled, gap] = ["same", undefined, 0];
        for (const part of [b, h]) Object.assign(part, { changedFaces: undefined, outline: undefined });
        const by = seen.exact as "here" | number;
        if (by !== "here" && (by >= TURN || pc.isMoved)) also = { turned: by >= TURN, moved: pc.isMoved ? pc.moved : 0 };
        else if (!also) pc.isMoved = turned = false;
      } else sampled = seen ?? sampled;
    }
    if ((!same && meshed !== "same") || sampled || reflected) {
      // A face that only one of the two shows is no difference between them.
      const gap = (b.undrawn ?? 0) !== (h.undrawn ?? 0);
      add({
        category: gap || meshed ? "geometry_inconclusive" : "geometry_modified", name: h.label, occ,
        // The gap to a mirror image says nothing more.
        evidence: gap ? { undrawn: true } : reflected ? { mirrored: true } : meshed ? { ...sampled, remeshed: true } : sampled,
        before: { ...(closed && { volume_mm3: b.d.vol }), area_mm2: b.d.area },
        after: { ...(closed && { volume_mm3: h.d.vol }), area_mm2: h.d.area },
      });
    }
    // The centre and the axes of a round part depend on its facets. It only moved if they do not explain that.
    if (look && same && !reflected && !sampled && (pc.isMoved || turned) && boxGap(b, h, shift) <= FACET_GAP && look(b, h, shift, undefined, 0, false) === "same") {
      pc.isMoved = turned = false;
    }
    const placed = also || (same && !reflected && !sampled && (pc.isMoved || turned));
    // An edited part went along with the model if its centre is nearer to there than to where it was.
    if (!placed && (same || dist(b.d.c, h.d.c, shift) <= dist(stood(b), h.d.c, [0, 0, 0]))) agreeing++;
    if (placed) {
      if (base.length === 1 && head.length === 1 && where) {
        const { r, t } = where.pose ?? { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
        alone = r.flatMap((row, i) => [...row, t[i] + where!.offset[i]]);
      }
      add({
        category: "position_modified", name: h.label, occ,
        before: stood(b), after: h.d.c,
        evidence: {
          centroid_moved_mm: also ? also.moved : pc.isMoved ? pc.moved : 0,
          turned: also ? also.turned : turned,
          ...((also ? also.turned : turned) && where?.pose && turnOfPart(bodyOf(b), where.pose)), // to tell copies apart
          ...(!also && turned && sameBox(b, h) && { same_shape_after_turn: true }), // a hole that moved to the mirrored place looks the same
          // Always one of these two: what is left between the shapes, or that nobody looked.
          ...(gap === undefined ? { shape_compared: false } : { shape_gap_mm: gap }),
        },
      });
    }
    const want = parentMap.get(parentOf(b));
    if (want !== undefined && want !== parentOf(h)) {
      add({ category: "hierarchy_changed", name: h.label, occ, before: parentOf(b), after: parentOf(h) });
    }
    if (b.label !== h.label && b.group !== h.group) {
      add({ category: "metadata_changed", name: h.label, field: "name", before: b.label, after: h.label, occ });
    }
  }
  for (const b of base) if (!paired.has(b)) add({ category: "removed", name: b.label, occ: { base: [bi.get(b)!], head: [] } });
  for (const h of head) if (!paired.has(h)) add({ category: "added", name: h.label, occ: { base: [], head: [hi.get(h)!] } });

  // BOM by name. A name paired with another name (a rename) is one line, so a
  // rename is not reported as one part gone and another arrived.
  const group = new Map<string, string>();
  const find = (k: string): string => {
    const g = group.get(k);
    if (g === undefined || g === k) return k;
    const r = find(g);
    group.set(k, r);
    return r;
  };
  const nameKey = (p: Part, side: string) => `${side}:${p.key || p.label}`;
  const link = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) group.set(ra, rb);
  };
  for (const [ps, side] of [[base, "base"], [head, "head"]] as const) {
    for (const p of ps) if (p.group !== NAMELESS || !paired.has(p)) link(nameKey(p, side), `name:${p.key || p.label}`);
  }
  for (const [b, h] of pairs) if (b.key !== h.key || b.group === NAMELESS) link(nameKey(b, "base"), nameKey(h, "head"));
  const bom = new Map<string, BOMLine & { names: Map<string, number> }>(), whole = new Set<string>();
  for (const [ps, side] of [[base, "base"], [head, "head"]] as const) {
    for (const p of ps) {
      const k = find(nameKey(p, side));
      const l = bom.get(k) ?? { name: "", kind: "part", base_qty: 0, head_qty: 0, delta: 0, names: new Map<string, number>() };
      if (p.partOf === undefined || !whole.has(side + p.partOf)) l[`${side}_qty`]++;
      if (p.partOf !== undefined) whole.add(side + p.partOf); // its other bodies are no more parts
      const n = p.label.replace(/\s*(:\d+|\(\d+\))$/, "");
      l.names.set(n, (l.names.get(n) ?? 0) + 1);
      bom.set(k, l);
    }
  }
  const bomLines: BOMLine[] = [...bom.values()].map(({ names, ...l }) => {
    const sorted = [...names].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
    const name = sorted[0][0] + (sorted.length > 1 ? ` (and ${sorted.length - 1} other name${sorted.length > 2 ? "s" : ""})` : "");
    return { ...l, name, delta: l.head_qty - l.base_qty };
  });
  for (const l of bomLines) {
    if (l.delta !== 0) changes.push({ category: "quantity_changed", level: "name", name: l.name, before: l.base_qty, after: l.head_qty, occ: { base: [], head: [] } });
  }
  // BOM by identical mesh: parts grouped by shape. A changed part counts in the
  // group of its head counterpart, as in `datum diff`, so a reshaped part is not
  // listed as one shape gone and another arrived.
  // A part with several bodies is one piece.
  type Cluster = { rep: Desc[]; names: Map<string, number>; base: number; head: number };
  const clusters: Cluster[] = [];
  const clusterOf = new Map<Part, Cluster>();
  const partner = new Map(pairs.map(([b, h]) => [b, h]));
  const samePieces = (one: Desc[], two: Desc[]) => {
    if (one.length !== two.length) return false;
    const rest = [...two];
    return one.every((d) => {
      const i = rest.findIndex((other) => sameShape(d, other, tol));
      if (i >= 0) rest.splice(i, 1);
      return i >= 0;
    });
  };
  for (const [ps, side] of [[head, "head"], [base, "base"]] as const) {
    const pieces = new Map<number | Part, Part[]>();
    for (const p of ps) pieces.set(p.partOf ?? p, [...(pieces.get(p.partOf ?? p) ?? []), p]);
    for (const bodies of pieces.values()) {
      const h = side === "base" ? bodies.map((p) => partner.get(p)).find(Boolean) : undefined, shape = bodies.map((p) => p.d);
      let cl = h ? clusterOf.get(h) : clusters.find((c) => samePieces(c.rep, shape));
      if (!cl) {
        cl = { rep: shape, names: new Map(), base: 0, head: 0 };
        clusters.push(cl);
      }
      for (const p of bodies) clusterOf.set(p, cl);
      cl[side]++;
      cl.names.set(bodies[0].label, (cl.names.get(bodies[0].label) ?? 0) + 1);
    }
  }
  const geometryBom: BOMLine[] = clusters
    .filter((c) => c.base !== c.head)
    .map((c) => {
      const name = [...c.names.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
      return { name, kind: "part", base_qty: c.base, head_qty: c.head, delta: c.head - c.base };
    });

  // top-level components that contain a change
  const impacted = new Map<string, Set<string>>();
  for (const c of changes) {
    if (c.category === "quantity_changed" || c.category === "metadata_changed") continue;
    const p = c.occ.head.length ? head[c.occ.head[0]] : base[c.occ.base[0]];
    if (!p || p.path.length < 2) continue;
    const top = p.path[0];
    const s = impacted.get(top) ?? new Set<string>();
    s.add(`${c.name}: ${c.category}`);
    impacted.set(top, s);
  }
  const impactedList: Impact[] = [...impacted.entries()].map(([name, because]) => ({ head: name, name, because: [...because] }));

  const counts: Record<string, number> = {};
  for (const c of changes) counts[c.category] = (counts[c.category] ?? 0) + 1;

  // The bodies of a part are listed below it and have its name, which is said once.
  const pathOf = ({ path, partOf }: Part) => (partOf !== undefined && path.at(-1) === path.at(-2) ? path.slice(0, -1) : path);
  const sceneSide = (ps: Part[], side: "base" | "head", offset: number): Occurrence[] => {
    const priority: Category[] = ["removed", "added", "geometry_modified", "geometry_inconclusive", "position_modified", "hierarchy_changed"];
    const status: Category[] = [];
    for (const c of changes) {
      const rank = priority.indexOf(c.category);
      if (rank < 0 || (side === "base" ? c.category === "added" : c.category === "removed")) continue;
      for (const i of c.occ[side])
        if (!status[i] || rank < priority.indexOf(status[i])) status[i] = c.category;
    }
    return ps.map((p, i) => ({
      id: String(i), def: p.shape, name: p.label, path: pathOf(p).join(" / "), unnamed: p.unnamed, partOf: p.partOf,
      m: render[side === "base" ? i : base.length + i].m, g: offset + i, s: status[i],
      undrawn: p.undrawn,
    }));
  };

  const render = [...base, ...head].map((p) => renderCoordinates((oldOf.get(p) ?? p).positions));
  const meshes: MeshData[] = [...base, ...head].map((p, i) => ({
    positions: render[i].positions, index: p.index, changedFaces: p.changedFaces, outline: p.outline,
  }));
  const scene: Scene = {
    pairs: pairs.map(([b, h]) => [bi.get(b)!, hi.get(h)!]),
    registration: turn ? turn.pose.r.flatMap((row, i) => [...row, turn.pose.t[i]])
      : reg ? [1, 0, 0, reg.t[0], 0, 1, 0, reg.t[1], 0, 0, 1, reg.t[2]] : alone ?? null,
    meshes,
    base: sceneSide(base, "base", 0),
    head: sceneSide(head, "head", base.length),
  };
  const report: Report = {
    mode: "approximate",
    registration: reg && {
      // For a turn, how far the middle of the model went. The origin can be far from it.
      translation_mm: turn ? middleOf(base).map((v, i) => v - middleOf(old)[i]) : reg.t,
      rotation_deg: turn ? (angleOf(turn.pose) * 180) / Math.PI : 0, next_largest_group: reg.next,
      agreeing_occurrences: agreeing, of_occurrences: pairs.length,
    },
    reframed_placements: 0,
    symmetric_spins: 0,
    counts,
    changes,
    bom: bomLines.sort((a, b) => a.name.localeCompare(b.name)),
    geometry_bom: geometryBom,
    impacted_assemblies: impactedList,
  };
  const opened = pairs.filter(([b, h]) => b.d.closed && !h.d.closed).length;
  return { report, scene, opened, compared: { parts: base, shift, laid } };
}

function middleOf(parts: Part[]) {
  const area = parts.reduce((sum, { d }) => sum + d.area, 0);
  return [0, 1, 2].map((i) => parts.reduce((sum, { d }) => sum + (d.area * d.c[i]) / area, 0));
}
