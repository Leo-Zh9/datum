// Bounded, directed surface-to-surface comparison for small triangle sets. The
// sample pass is still useful for quick alignment and for marking likely edits.
// This pass covers the continuous triangles, not just those sampled points.
import { Triangle, Vector3 } from "three";
import type { ParsedPart } from "../approx/diff.ts";

type Point = [number, number];
type Ring = Point[];
type Piece = [Vector3, Vector3, Vector3];
type Distance = { distance: number; faceIndex: number };
export type Coverage = { lower: number; upper: number; complete: boolean };
export type Allowance = { remaining: number };

const cross = (a: Point, b: Point, p: Point) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

// Partition a convex polygon into the portions on either side of a line.
// Adjacent portions share their interpolated intersection points.
function split(ring: Ring, a: Point, b: Point, inset: number): [Ring, Ring] {
  const side = ring.map((p) => cross(a, b, p) - inset * Math.hypot(b[0] - a[0], b[1] - a[1]));
  const inside: Ring = [], outside: Ring = [];
  ring.forEach((p, i) => {
    const j = (i + 1) % ring.length, d = side[i], e = side[j];
    if (d >= 0) inside.push(p);
    if (d <= 0) outside.push(p);
    if ((d < 0 && e > 0) || (d > 0 && e < 0)) {
      const t = d / (d - e), q: Point = [p[0] + t * (ring[j][0] - p[0]), p[1] + t * (ring[j][1] - p[1])];
      inside.push(q);
      outside.push(q);
    }
  });
  // A polygon lying entirely on the clipping line belongs to the residual,
  // rather than being counted twice.
  return side.every((d) => d === 0) ? [[], ring] : [inside, outside];
}

const verticesOf = (part: ParsedPart, face: number): Piece =>
  [0, 1, 2].map((i) => new Vector3().fromArray(part.positions, 3 * part.index[3 * face + i])) as Piece;
const longest = ([a, b, c]: Piece) => Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));

// A convex source triangle fits within max distance of its vertices to one
// convex target triangle. This often proves an entire region at once, even
// when the closest target triangle changes between the source vertices.
// The alternative bound uses the 1-Lipschitz distance-to-surface function:
// d(p) <= d(centre) + max |p-centre| for every p of the source triangle.
function upperOf(piece: Piece, centre: Vector3, hit: Distance, targets: Piece[], lower: number, pad: number) {
  let upper = hit.distance + Math.max(...piece.map((v) => v.distanceTo(centre)));
  const face = targets[hit.faceIndex];
  if (face) {
    const triangle = new Triangle(...face), near = new Vector3();
    const convex = Math.max(...piece.map((v) => v.distanceTo(triangle.closestPointToPoint(v, near))));
    if (Number.isFinite(convex)) upper = Math.min(upper, convex);
  }
  return Math.max(lower, upper + pad);
}

function quarters([a, b, c]: Piece): Piece[] {
  const ab = a.clone().lerp(b, 0.5), bc = b.clone().lerp(c, 0.5), ca = c.clone().lerp(a, 0.5);
  return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
}

// Returns a conservative upper bound for unprocessed triangles too, using a
// single known target vertex. Refine only where that bound might matter.
export function verifySurface(
  source: ParsedPart,
  target: ParsedPart,
  shift: Vector3,
  tolerance: number,
  initial: number,
  witness: (point: Vector3, face: number) => Distance,
  allowance: Allowance,
): Coverage {
  const targets = Array.from({ length: target.index.length / 3 }, (_, i) => verticesOf(target, i));
  const sources = Array.from({ length: source.index.length / 3 }, (_, i) => verticesOf(source, i).map((v) => v.add(shift)) as Piece);
  const scale = Math.max(1, ...sources.flat().map((p) => p.length()), ...targets.flat().map((p) => p.length()));
  // Float64 working arithmetic, with a guard for roundoff in local projection,
  // half-plane intersection and point-distance arithmetic. Input/mesh
  // tessellation precision is separate and is not improved by this pass.
  const pad = scale * Number.EPSILON * 1024;
  let lower = Math.max(0, initial - pad), upper = 0;
  const epsilon = tolerance / 4;
  const goal = () => lower > tolerance ? lower + epsilon : tolerance;
  const fallback = Math.max(lower, ...sources.flat().map((p) => p.distanceTo(targets[0][0]))) + pad;
  const spend = () => {
    if (allowance.remaining <= 0) return false;
    allowance.remaining--;
    return true;
  };

  for (let face = 0; face < sources.length; face++) {
    const piece = sources[face], [a, b, c] = piece;
    const u = b.clone().sub(a), normal = u.clone().cross(c.clone().sub(a));
    let residual: Piece[] = [piece];
    // Broad planar shortcut, including independently triangulated plate
    // faces: project near-coplanar target triangles onto the source plane,
    // subtract their footprints, and refine only the remaining polygons.
    if (u.length() > pad && normal.length() > pad * Math.max(longest(piece), 1)) {
      u.normalize();
      normal.normalize();
      const v = normal.clone().cross(u);
      const flatten = (p: Vector3): Point => {
        const local = p.clone().sub(a);
        return [local.dot(u), local.dot(v)];
      };
      const lift = ([x, y]: Point) => a.clone().addScaledVector(u, x).addScaledVector(v, y);
      let rings: Ring[] = [piece.map(flatten)];
      for (const triangle of targets) {
        if (!rings.length) break;
        if (!spend()) return { lower, upper: fallback, complete: false };
        const height = Math.max(...triangle.map((p) => Math.abs(p.clone().sub(a).dot(normal))));
        if (height + pad > tolerance / 8) continue;
        const flat = triangle.map(flatten);
        const orientation = cross(flat[0], flat[1], flat[2]);
        if (Math.abs(orientation) <= pad * Math.max(1, longest(triangle))) continue;
        if (orientation < 0) flat.reverse();
        const next: Ring[] = [];
        for (const ring of rings) {
          if (!spend()) return { lower, upper: fallback, complete: false };
          let rest = ring;
          for (let i = 0; i < 3 && rest.length; i++) {
            // Inset instead of expanding the projected target. A narrow
            // residual along an edge gets an ordinary distance bound below.
            const [inside, outside] = split(rest, flat[i], flat[(i + 1) % 3], pad);
            if (outside.length) next.push(outside);
            rest = inside;
          }
          if (rest.length) upper = Math.max(upper, height + 2 * pad);
          if (next.length > 256) return { lower, upper: fallback, complete: false };
        }
        rings = next;
      }
      residual = rings.flatMap((ring) => {
        const points = ring.map(lift);
        // Degenerate residuals, including lines and points, still belong to
        // the surface and need a bound as well.
        if (points.length < 3) return [[points[0], points.at(-1)!, points.at(-1)!] as Piece];
        return points.slice(1, -1).map((p, i) => [points[0], p, points[i + 2]] as Piece);
      });
    }

    // Refine uncertain residual regions. Even if the work cap is hit, the
    // reported lower value is witnessed, and the upper value remains valid.
    const stack = residual;
    while (stack.length) {
      if (!spend()) return { lower, upper: fallback, complete: false };
      const next = stack.pop()!, centre = next[0].clone().add(next[1]).add(next[2]).divideScalar(3);
      const hit = witness(centre, face);
      lower = Math.max(lower, hit.distance - pad);
      const bound = upperOf(next, centre, hit, targets, hit.distance, pad);
      if (bound <= goal()) {
        upper = Math.max(upper, bound);
        continue;
      }
      if (longest(next) <= pad) return { lower, upper: fallback, complete: false };
      stack.push(...quarters(next));
    }
  }
  return { lower, upper: Math.max(lower, upper), complete: true };
}

// Flat polygonal input has no curved analytic face that different facets
// might merely approximate. Test the combined mesh in the chosen alignment.
export function samePlane(a: ParsedPart, b: ParsedPart, shift: Vector3, tolerance: number) {
  let normal = new Vector3(), origin = new Vector3();
  for (let i = 0; i < a.index.length / 3; i++) {
    const [p, q, r] = verticesOf(a, i);
    origin = p.add(shift);
    normal = q.add(shift).sub(origin).cross(r.add(shift).sub(origin));
    if (normal.lengthSq() > 0) break;
  }
  if (!normal.lengthSq()) return false;
  normal.normalize();
  for (const [part, offset] of [[a, shift], [b, new Vector3()]] as const) {
    const point = new Vector3();
    for (let i = 0; i < part.positions.length; i += 3) {
      point.fromArray(part.positions, i).add(offset);
      const pad = 1024 * Number.EPSILON * Math.max(1, origin.length(), point.length());
      if (pad > tolerance / 16 || Math.abs(point.sub(origin).dot(normal)) > pad) return false;
    }
  }
  return true;
}
