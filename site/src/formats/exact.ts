import { cross, dot, far, plus, POINT, put, spline, sub, unit, type Edge, type Face, type Point, type Pose, type Solid } from "./solids.ts";

// Compares two solids of STEP files by where their faces lie, however a program wrote or split them. All faces on
// one surface count together: the surface, and the outline of what the solid has of it. The answer is that the solids
// are the same, that they changed, with the faces that differ, or that it is not known, with the reason. It never
// guesses: what may only be written in another way is not known, and neither is a difference next to it.

export const SAME = 2e-3; // mm, how far two axes, planes or ends may be apart
export const TILT = 1e-5; // the same for directions
const NEAR = 0.02; // mm, how far a difference has to be from what may only be written in another way
const FULL = 2 * Math.PI;
const WAY = Array.from({ length: 63 }, (_, i) => (i + 1) / 64); // of an edge
const OWN: Pose = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], at: [0, 0, 0] };

// A plane, cylinder, cone, sphere or torus where the part lies. "at" is a point of it, or on its axis.
export interface Shape { kind: string; at: Point; axis: Point; sizes: number[] }
export interface Skin { face: Face; shape?: Shape; corners: Point[] }
// The faces that differ are counted as the file has them, first those of the old solid and then those of the new one.
// "Changed" is about the two solids as they lie: whoever asks has to lay them on each other first.
export type Answer = "same" | { changed: number[][] } | { unknown: string };

export const turned = (pose: Pose, d: Point) => sub(put(pose, d), pose.at);
export const above = (r: { at: Point; axis: Point }, p: Point) => dot(sub(p, r.at), r.axis);
export const beside = (r: { at: Point; axis: Point }, p: Point) => Math.hypot(...cross(r.axis, sub(p, r.at)));
export const parallel = (a: Point, b: Point) => Math.hypot(...cross(a, b)) <= TILT;
// The numbers that follow a word of an entity, up to its next word.
const listed = (tokens: Face["surface"], word: string) => {
  const from = tokens.indexOf(word) + 1, to = tokens.findIndex((t, i) => i >= from && typeof t === "string");
  return from ? tokens.slice(from, to < 0 ? undefined : to).filter((t) => typeof t === "number") : [];
};
// Whether a free-form surface is written with poles, knots and weights alone. These have no unit, and the surface
// lies between its poles when no weight is negative.
const onlyPoles = (surface: Face["surface"]) => listed(surface, "RATIONAL_B_SPLINE_SURFACE").every((weight) => weight > 0) &&
  surface.every((t) => typeof t !== "string" || /^(\.[TF]\.|B_SPLINE_SURFACE(_WITH_KNOTS)?|(RATIONAL_B_SPLINE|BOUNDED)_SURFACE|(GEOMETRIC_)?REPRESENTATION_ITEM|SURFACE)$/.test(t));

export function shapeOf({ surface: [sense, kind, ...rest] }: Face, pose: Pose, { scale, angle }: { scale: number; angle: number }): Shape | undefined {
  const lengths = { PLANE: 0, CYLINDRICAL_SURFACE: 1, CONICAL_SURFACE: 1, SPHERICAL_SURFACE: 1, TOROIDAL_SURFACE: 2 }[String(kind)];
  const [, at, word, ...d] = rest;
  if (kind === "BOUNDED_SURFACE") return cylinder(sense === ".T.", rest, pose);
  if (lengths === undefined || !Array.isArray(at)) return;
  const axis = unit(turned(pose, word === "DIRECTION" ? d.slice(0, 3).map(Number) : [0, 0, 1])), numbers = kind === "PLANE" ? [] : rest.slice(kind === "SPHERICAL_SURFACE" || kind === "CYLINDRICAL_SURFACE" ? -1 : -2).map(Number);
  const place = put(pose, at), sizes = numbers.map((v, i) => (i < lengths ? v * scale : v));
  // Where a plane or a cylinder starts and which way it looks can differ between two exports.
  if (kind === "PLANE") return { kind: "PLANE", at: place, axis: axis.map((v) => (sense === ".T." ? v : -v)), sizes };
  if (kind === "CONICAL_SURFACE") {
    const slope = Math.tan(sizes[1] * angle);
    return { kind: sense + kind, at: plus(place, axis, -sizes[0] / slope), axis, sizes: [slope] };
  }
  return { kind: sense + String(kind), at: place, axis, sizes };
}

// A cylinder can be written as a free-form face: an arc with weights, and the same arc again further along the axis.
function cylinder(sense: boolean, rest: Face["surface"], pose: Pose): Shape | undefined {
  const section = (word: string) => listed(rest, word);
  const [p, q] = section("B_SPLINE_SURFACE"), numbers = section("B_SPLINE_SURFACE_WITH_KNOTS"), weights = section("RATIONAL_B_SPLINE_SURFACE");
  const poles = rest.filter((t) => Array.isArray(t)), n = poles.length / 2, k = (numbers.length - 4) / 2, long = p === 1;
  if ((p === 1) === (q === 1) || !Number.isInteger(n) || !Number.isInteger(k) || k < 2 || weights.length !== poles.length) return;
  // The numbers are the counts of the knots, first those of one direction and then the other, and the knots in the same order.
  const counts = long ? numbers.slice(2, 2 + k) : numbers.slice(0, k), single = long ? numbers.slice(-k) : numbers.slice(k + 2, 2 * k + 2);
  const pick = <T,>(list: T[], row: number) => Array.from({ length: n }, (_, i) => list[long ? row * n + i : 2 * i + row]);
  const [near, away] = [pick(poles, 0), pick(poles, 1)], [w, same] = [pick(weights, 0), pick(weights, 1)], along = sub(away[0], near[0]), degree = long ? q : p;
  if (!near.every((v, i) => far(plus(v, along), away[i]) <= SAME && Math.abs(w[i] - same[i]) <= 1e-6)) return;
  if (!counts.every((c) => Number.isInteger(c) && c > 0 && c <= degree + 1) || counts.reduce((a, b) => a + b, 0) !== n + degree + 1) return;
  const arc = spline(degree, single.flatMap((v, i) => Array<number>(counts[i]).fill(v)), near.map((v, i) => [...v, 1].map((x) => x * w[i])));
  if (arc.length < 9) return;
  const [a, b, c] = [arc[0], arc[Math.floor(arc.length / 3)], arc[Math.floor((2 * arc.length) / 3)]], [u, v] = [sub(b, a), sub(c, a)], up = cross(u, v), size = dot(up, up);
  if (size < 1e-12) return;
  const centre = plus(a, plus(cross(up, u).map((x) => x * dot(v, v)), cross(v, up), dot(u, u)), 1 / (2 * size)), radius = far(centre, a), axis = unit(along);
  if (!parallel(axis, unit(up)) || !arc.every((x) => Math.abs(far(x, centre) - radius) <= SAME / 2)) return;
  const turn = cross(sub(a, centre), sub(arc[1], a)), outward = dot(turn, along) > 0 === !long;
  return { kind: (outward === sense ? ".T." : ".F.") + "CYLINDRICAL_SURFACE", at: put(pose, centre), axis: unit(turned(pose, axis)), sizes: [radius] };
}

// The faces of a solid where it lies, in mm. Without a pose that is where the file has them.
export function skinsOf(solid: Solid, pose = OWN): Skin[] {
  const moved = (p: Point) => put(pose, p);
  return solid.faces.map((face) => {
    const edges = face.edges.map((edge) => ({ ...edge, ends: edge.ends.map(moved), along: (at?: number[]) => edge.along(at)?.map(moved),
      on: typeof edge.on === "object" ? { ...edge.on, at: moved(edge.on.at), axis: turned(pose, edge.on.axis) } : edge.on }));
    // Of a free-form face, these are its poles and directions. Its other numbers are in the units of the file.
    const surface: Face["surface"] = onlyPoles(face.surface) ? [] : [solid.scale, solid.angle];
    for (let i = 0; i < face.surface.length; i++) {
      const v = face.surface[i];
      if (v === "DIRECTION") surface.push(v, ...turned(pose, face.surface.slice(i + 1, (i += 3) + 1) as Point));
      else surface.push(Array.isArray(v) ? moved(v) : v);
    }
    // A cone without a slope or a radius that is no number lies nowhere. Such a face is only known as it is written.
    const shape = shapeOf(face, pose, solid), real = shape && [...shape.at, ...shape.axis, ...shape.sizes].every(Number.isFinite);
    return { face: { ...face, edges, surface }, shape: real ? shape : undefined, corners: edges.flatMap(({ ends }) => ends) };
  });
}

export function sameShape(a: Shape, b: Shape) {
  if (a.kind !== b.kind || a.sizes.length !== b.sizes.length || !a.sizes.every((v, i) => Math.abs(v - b.sizes[i]) <= SAME)) return false;
  if (a.kind.endsWith("SPHERICAL_SURFACE")) return far(a.at, b.at) <= SAME;
  if (!parallel(a.axis, b.axis)) return false;
  if (a.kind === "PLANE") return dot(a.axis, b.axis) > 0 && Math.abs(above(a, b.at)) <= SAME;
  if (a.kind.endsWith("CYLINDRICAL_SURFACE")) return beside(a, b.at) <= SAME;
  return far(a.at, b.at) <= SAME && (dot(a.axis, b.axis) > 0 || a.kind.endsWith("TOROIDAL_SURFACE"));
}

// Free-form faces with the same numbers and poles.
export const sameFree = (a: Skin, b: Skin) => !a.shape && !b.shape && a.face.surface.length === b.face.surface.length && a.face.surface.every((v, i) => {
  const w = b.face.surface[i];
  return Array.isArray(v) ? Array.isArray(w) && far(v, w) <= SAME : typeof v === "number" ? Math.abs(v - Number(w)) <= 1e-5 : v === w;
});
export const sameSurface = (a: Skin, b: Skin) => (a.shape && b.shape ? sameShape(a.shape, b.shape) : sameFree(a, b));

// Whether these faces leave the part no way to slide or to turn. A part on one pin can still turn about it.
export function held(skins: Skin[]) {
  const sum = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const fixed = skins.flatMap(({ shape }) => (shape && (shape.kind === "PLANE" || shape.kind.endsWith("CYLINDRICAL_SURFACE")) ? [shape] : []));
  for (const { kind, axis } of fixed) for (const i of [0, 1, 2]) for (const j of [0, 1, 2]) {
    sum[i][j] += kind === "PLANE" ? axis[i] * axis[j] : (i === j ? 1 : 0) - axis[i] * axis[j];
  }
  const [pin] = fixed.filter(({ kind }) => kind !== "PLANE");
  const turns = fixed.every(({ axis }) => Math.hypot(...cross(axis, fixed[0].axis)) < 0.1) && !fixed.some((s) => s.kind !== "PLANE" && beside(pin, s.at) > 1);
  return !turns && dot(sum[0], cross(sum[1], sum[2])) > 0.01;
}

// A stretch of an outline, from one place on a line or a circle to the next. The face lies on its left when it
// runs the way of the line or against the clock about the axis, and on its right when "way" is -1.
interface Span { from: number; to: number; side: number; way: number; face: number }
// A line through "at" along "axis", or a circle about them. A place on it is the distance along the line in mm, or
// the angle from x about the axis.
interface Carrier { at: Point; axis: Point; radius: number; x: Point; spans: Span[] }
interface Used { edge: Edge; side: number; face: number }
// All faces of both solids on one surface, by their numbers in the old solid and in the new one, and their edges.
// "into" is the sheet that it turned out to be one surface with.
interface Sheet { skin: Skin; faces: number[][]; edges: Used[]; into?: Sheet }
// A place where the solids differ, with points of it and the faces there: those on a surface that the other solid
// does not have, and those with a stretch of edge that the other has not. A face that only grew over such an edge
// is not among them. "ends" marks a stretch of edge, which is only as certain as the corners that it runs between.
interface Difference { faces: number[][]; points: Point[]; ends?: boolean }
// The least and the most of each coordinate of something that may only be written in another way, if that is known.
type Box = Point[] | undefined;

const boxOf = (points: Point[], by = 0): Box => (points.length ? [-1, 1].map((k) => [0, 1, 2].map((i) => k * (Math.max(...points.map((p) => k * p[i])) + by))) : undefined);
// A free-form face lies between its poles, if it is written with poles alone.
const between = ({ face: { surface } }: Skin) => (onlyPoles(surface) ? boxOf(surface.filter((t) => Array.isArray(t))) : undefined);

function sheetsOf(sides: Skin[][]) {
  const sheets: Sheet[] = [], known = new Map<string, Sheet[]>();
  sides.forEach((skins, side) => skins.forEach((skin, face) => {
    const { shape } = skin, values = !shape ? [] : shape.kind === "PLANE" ? shape.axis.map((v) => 50 * v) : shape.sizes;
    // Two numbers that are nearly the same share one of the two cells of 0.05 that each of them is in.
    const keys = values.reduce((all, v) => all.flatMap((key) => [key + "," + Math.floor(20 * v), key + ";" + Math.floor(20 * v + 0.5)]), [shape?.kind ?? "free" + skin.face.surface.length]);
    // Nearly the same does not pass on: a face can be like two others that are not like each other. Then all three
    // are one surface, or the answer would hang on which of them a file has first.
    const [first, ...more] = new Set(keys.flatMap((key) => known.get(key) ?? []).filter((one) => sameSurface(one.skin, skin)).map(whole));
    const sheet = first ?? { skin, faces: [[], []], edges: [] };
    if (!first) for (const key of keys) known.set(key, [...(known.get(key) ?? []), sheet]);
    if (!first) sheets.push(sheet);
    for (const other of more) other.into = sheet;
    sheet.faces[side].push(face);
    for (const edge of skin.face.edges) if (edge.ends.length > 1) sheet.edges.push({ edge, side, face });
  }));
  for (const sheet of sheets) if (sheet.into) {
    sheet.faces.forEach((faces, side) => whole(sheet).faces[side].push(...faces));
    whole(sheet).edges.push(...sheet.edges);
  }
  return sheets.filter((sheet) => !sheet.into);
}
const whole = (sheet: Sheet): Sheet => (sheet.into ? whole(sheet.into) : sheet);

// The same ends, and the same points on the way between them.
function sameEdge(x: Edge, y: Edge) {
  const [one, two] = [x.along(), y.along()];
  return !!one && !!two && one.length === two.length && x.ends.every((p, k) => far(p, y.ends[k]) <= POINT) && one.every((p, k) => far(p, two[k]) <= 0.02 * far(p, x.ends[0]) + POINT);
}

// Where the outline of what the two solids have of one surface differs. A file can cut that into faces in any way: an
// edge between two faces of the surface runs both ways and is no outline, and a corner in the middle of an edge
// changes nothing. So each line and circle is walked once, with all its edges of both solids.
function outlines({ skin, edges }: Sheet, found: Difference[], doubt: (box: Box, why: string) => void) {
  const carriers: Carrier[] = [], loose: Used[][] = [[], []], long = ({ edge: { ends } }: Used) => far(ends[0], ends[1]);
  // A short edge says little about the way of its line, so the long ones come first.
  for (const { edge: { ends: [a, b] }, side, face } of edges.filter(({ edge }) => edge.on === "line").sort((p, q) => long(q) - long(p))) {
    let line = carriers.find((c) => !c.radius && beside(c, a) <= SAME && beside(c, b) <= SAME);
    if (!line) carriers.push((line = { at: a, axis: unit(sub(b, a)), radius: 0, x: [], spans: [] }));
    const [from, to] = [above(line, a), above(line, b)];
    line.spans.push({ from: Math.min(from, to), to: Math.max(from, to), side, way: Math.sign(to - from), face });
  }
  for (const used of edges) {
    const { edge: { on, ends: [a, b] }, side, face } = used;
    if (on === "line") continue;
    // A curve that is no line and no circle is only known as it is written.
    if (!on || !(on.radius > 0) || ![a, b].every((p) => Math.abs(far(p, on.at) - on.radius) <= SAME && Math.abs(above(on, p)) <= SAME)) {
      loose[side].push(used);
      continue;
    }
    let circle = carriers.find((c) => c.radius && Math.abs(c.radius - on.radius) <= SAME && far(c.at, on.at) <= SAME && Math.hypot(...cross(c.axis, on.axis)) * on.radius <= SAME);
    if (!circle) carriers.push((circle = { ...on, x: unit(cross(on.axis, Math.abs(on.axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0])), spans: [] }));
    const { at, axis, x } = circle, way = Math.sign(dot(axis, on.axis)), angle = (p: Point) => (Math.atan2(dot(sub(p, at), cross(axis, x)), dot(sub(p, at), x)) + FULL) % FULL;
    const [from, to] = (way > 0 ? [a, b] : [b, a]).map(angle), turn = far(a, b) < POINT ? FULL : (to - from + FULL) % FULL;
    for (const [start, end] of from + turn > FULL ? [[from, FULL], [0, from + turn - FULL]] : [[from, from + turn]]) circle.spans.push({ from: start, to: end, side, way, face });
  }
  for (const { at, axis, radius, x, spans } of carriers) {
    const least = radius ? POINT / radius : POINT, sum = [0, 0];
    const ends = spans.flatMap((span) => [{ at: span.from, span, by: span.way }, { at: span.to, span, by: -span.way }]).sort((p, q) => p.at - q.at);
    // A run is a stretch where the two solids do not have the same outline. "both" is how much of it they have
    // the other way round, which no solid has that is written as the others are.
    let run: { from: number; to: number; both: number } | undefined;
    ends.forEach(({ at: here, span, by }, i) => {
      sum[span.side] += by;
      const next = ends[i + 1]?.at ?? here, differ = sum[0] !== sum[1];
      if (next > here && differ) {
        run ??= { from: here, to: here, both: 0 };
        run.to = next;
        if (sum[0] && sum[1]) run.both += next - here;
      }
      if (!run || (next > here ? differ : i < ends.length - 1)) return;
      const { from, to, both } = run, middle = (from + to) / 2;
      run = undefined;
      if (to - from <= least) return; // the corners of two files are that far apart
      if (both > least) return doubt(undefined, "edges that run the other way");
      // What one file has less of a free-form face, it may have as a face that is written in another way.
      if (!skin.shape) return doubt(between(skin), "free-form faces with another outline");
      const point = (place: number) => (radius ? plus(plus(at, x, radius * Math.cos(place)), cross(axis, x), radius * Math.sin(place)) : plus(at, axis, place));
      found.push({ ends: true, points: [from, middle, to].map(point), faces: [0, 1].map((side) => spans.filter((s) => s.side === side && Math.min(s.to, to) - Math.max(s.from, from) > least).map((s) => s.face)) });
    });
  }
  const outer = loose.map((mine) => {
    const times = new Map<number, number>();
    for (const { edge } of mine) times.set(edge.id, (times.get(edge.id) ?? 0) + 1);
    return mine.filter(({ edge }) => times.get(edge.id) === 1);
  });
  const left = outer[0].filter(({ edge }) => {
    const i = outer[1].findIndex((other) => sameEdge(edge, other.edge));
    return i < 0 || !outer[1].splice(i, 1);
  });
  for (const { edge } of [...left, ...outer[1]]) {
    const way = edge.along(WAY), points = way && [edge.ends[0], ...way, edge.ends[1]];
    // Between two of its points a curve does not go further than they are apart.
    doubt(points && boxOf(points, Math.max(...points.map((p, i) => (i ? far(p, points[i - 1]) : 0)))), points ? "curved edges that the files write in another way" : "curved edges that could not be read");
  }
}

export function compareFaces(old: Skin[], now: Skin[]): Answer {
  const found: Difference[] = [], boxes: Box[] = [], kept: Skin[] = [], sides = [old, now];
  let reason = "";
  const doubt = (box: Box, why: string) => { boxes.push(box); reason ||= why; };
  for (const sheet of sheetsOf(sides)) {
    const { skin, faces } = sheet, side = faces.findIndex((all) => all.length);
    if (faces.every((all) => all.length)) {
      if (skin.shape) kept.push(skin);
      outlines(sheet, found, doubt);
    } else if (skin.shape) found.push({ faces, points: faces[side].flatMap((i) => sides[side][i].corners) });
    else for (const i of faces[side]) doubt(between(sides[side][i]), "free-form faces that the files write in another way");
  }
  if (!found.length && !boxes.length) return "same";
  // What is only written in another way lies where it was, so a surface with a corner elsewhere is a real difference.
  // A corner next to it can lie a little elsewhere in each file, and with it the edges that end there.
  const clear = (p: Point) => boxes.every((box) => box && p.some((v, i) => v < box[0][i] - NEAR || v > box[1][i] + NEAR));
  const sure = boxes.length ? found.filter(({ points, ends }) => (ends ? points.every(clear) : points.some(clear))) : found;
  if (!sure.length) return { unknown: reason };
  const changed = [0, 1].map((side) => [...new Set(sure.flatMap(({ faces }) => faces[side]))].sort((a, b) => a - b));
  // A solid can lie elsewhere as a whole, or be written from another point. So a face of each has to be where it was,
  // and the surfaces that stayed have to hold the solid. A solid that looks the same after a turn can still pass.
  if (!held(kept) || changed.some((faces, side) => faces.length === sides[side].length)) return { unknown: "no faces that stayed where they were" };
  return { changed };
}

// Whether two solids are the same as their files have them. An assembly asks this again for each copy of a part.
const asked = new WeakMap<Solid, WeakMap<Solid, boolean>>();
export function sameSolid(a: Solid, b: Solid) {
  const known = asked.get(a) ?? asked.set(a, new WeakMap()).get(a)!;
  if (!known.has(b)) known.set(b, a === b || compareFaces(skinsOf(a), skinsOf(b)) === "same");
  return known.get(b)!;
}
