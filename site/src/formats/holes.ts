import type { ParsedPart } from "../approx/diff.ts";
import { above, beside, held, parallel, SAME, sameFree, sameShape, sameSolid, sameSurface, shapeOf, type Shape, type Skin } from "./exact.ts";
import { cross, dot, far, fits, Nodes, plus, put, sub, unit, type Point, type Pose, type Solid, type Step, type solidsOf } from "./solids.ts";

// Names the round holes of a reshaped STEP part that came, went, moved or have another diameter. Both
// the text of the file and the triangles have to show them. In doubt it says nothing.

// Diameters in mm. A hole that is new has none before, one that is gone has none after, and one that moved
// has the same twice, with the distance if that is certain.
export interface RoundFaces { hollow: boolean; before?: number; after?: number; distance?: number; count: number }

const SECTORS = 36;
const MOST = 24; // of them have a wall. A rounded edge has a quarter of a turn and the end of a slot half of it, but a flat side or a key can cut a hole.
const STEPS = Array.from({ length: 63 }, (_, i) => (i + 1) / 64); // of an edge

// All walls of one radius about one axis that go around it, from low to high along it.
interface Round { radius: number; outside: boolean; at: Point; axis: Point; low: number; high: number; walls: Set<Skin> }

const sameAxis = (a: Round, b: Round, by = SAME) => parallel(a.axis, b.axis) && beside(a, b.at) <= by && beside(a, plus(b.at, b.axis, b.high)) <= by;

// How far the wall of a face reaches along the axis, for each part of the turn that it covers.
function sweep({ face }: Skin, r: Round, x: Point, y: Point): [number, number][] | undefined {
  const reach: [number, number][] = [];
  const mark = (angle: number, height: number) => {
    const i = ((Math.floor((angle / (2 * Math.PI)) * SECTORS) % SECTORS) + SECTORS) % SECTORS, [low, high] = reach[i] ?? [Infinity, -Infinity];
    reach[i] = [Math.min(low, height), Math.max(high, height)];
  };
  for (const { ends, along } of face.edges) {
    const middle = along(STEPS);
    if (!middle) return;
    const points = [ends[0], ...middle, ends[ends.length - 1]].map((p) => ({ angle: Math.atan2(dot(sub(p, r.at), y), dot(sub(p, r.at), x)), height: above(r, p) }));
    points.slice(1).forEach((q, i) => {
      const p = points[i], by = Math.atan2(Math.sin(q.angle - p.angle), Math.cos(q.angle - p.angle)), n = Math.ceil((Math.abs(by) / (2 * Math.PI)) * SECTORS * 2) + 1;
      for (let k = 0; k <= n; k++) mark(p.angle + (by * k) / n, p.height + ((q.height - p.height) * k) / n);
    });
  }
  return reach;
}

// The cylinder faces of a solid by axis and radius.
function rounds(skins: Skin[]) {
  const found: Round[] = [];
  for (const skin of skins) {
    const { shape } = skin;
    if (!shape?.kind.endsWith("CYLINDRICAL_SURFACE") || skin.face.inner) continue; // a closed room is no hole
    const one = { radius: shape.sizes[0], outside: shape.kind.startsWith(".T."), at: shape.at, axis: shape.axis, low: 0, high: 0, walls: new Set([skin]) };
    const known = found.find((r) => r.outside === one.outside && Math.abs(r.radius - one.radius) <= SAME && sameAxis(r, one));
    if (known) known.walls.add(skin);
    else found.push(one);
  }
  return found;
}

const winding = ({ positions: p, index }: ParsedPart, shift: number[], [x, y, z]: Point) => {
  let sum = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [p[3 * index[i + k]] + shift[0] - x, p[3 * index[i + k] + 1] + shift[1] - y, p[3 * index[i + k] + 2] + shift[2] - z]);
    const [l, m, n] = [Math.hypot(...a), Math.hypot(...b), Math.hypot(...c)];
    sum += Math.atan2(dot(a, cross(b, c)), l * m * n + dot(a, b) * n + dot(b, c) * l + dot(c, a) * m);
  }
  return sum / (2 * Math.PI);
};

// An edge as points in a row, with the face on its left, and how far a point may be from their line.
interface Line { skin: Skin; points: Point[]; near: number }

class Side {
  skins: Skin[];
  rounds: Round[] = [];
  private part: ParsedPart;
  private shift: number[];
  private arcs?: { shape: Shape; p: Point; into: Point }[]; // the bent edges of flat faces, and the way into the face
  constructor(solid: Solid, pose: Pose, file: Step, part: ParsedPart, shift: number[]) {
    [this.part, this.shift] = [part, shift];
    const moved = (p: Point) => put(pose, p);
    this.skins = solid.faces.map((face) => {
      const edges = face.edges.map(({ id, ends, along }) => ({ id, ends: ends.map(moved), along: (at?: number[]) => along(at)?.map(moved) }));
      const surface = face.surface.map((v) => (Array.isArray(v) ? moved(v) : v)); // of a free-form face, these are its poles
      return { face: { ...face, edges, surface }, shape: shapeOf(face, pose, file), corners: edges.flatMap(({ ends }) => ends) };
    });
    for (const r of rounds(this.skins)) if (this.closed(r)) this.rounds.push(r);
  }
  // The outlines of all areas of one surface, without the faces that go with a named hole. A file can split such
  // an area into faces in any way. An edge that cannot be read is no line, and then the answer is undefined.
  outlines(done: Set<Skin>): Line[] | undefined {
    const users = new Map<number, Skin[]>(), all: Line[] = [];
    for (const skin of this.skins) for (const { id } of skin.face.edges) users.set(id, [...(users.get(id) ?? []), skin]);
    for (const skin of this.skins) for (const { id, ends, along } of skin.face.edges) {
      const [a, b] = users.get(id)!;
      if (done.has(a) || (b && done.has(b)) || (b && (a === b || sameSurface(a, b))) || ends.length < 2) continue;
      const middle = along(STEPS);
      if (!middle) return;
      const points = [ends[0], ...middle, ends[1]], step = middle.length ? points.reduce((most, p, i) => Math.max(most, i ? far(p, points[i - 1]) : 0), 0) : 0;
      all.push({ skin, points, near: 0.01 + 0.05 * step });
    }
    return all;
  }
  // Whether the walls go around the axis at one height, or one of them does as it climbs, as in a thread.
  private closed(r: Round) {
    const x = unit(cross(r.axis, Math.abs(r.axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0])), y = cross(r.axis, x);
    const reaches = [...r.walls].map((wall) => sweep(wall, r, x, y));
    if (!reaches.every((reach) => reach !== undefined)) return false;
    const all = reaches.flatMap((reach) => reach.flat());
    [r.low, r.high] = [all.reduce((m, v) => Math.min(m, v), Infinity), all.reduce((m, v) => Math.max(m, v), -Infinity)];
    const { low, high } = r, levels = Array.from({ length: 40 }, (_, i) => low + ((high - low) * (i + 0.5)) / 40);
    [r.at, r.low, r.high] = [plus(r.at, r.axis, low), 0, high - low];
    if (r.high < 0.05) return false;
    return reaches.some((reach) => Object.keys(reach).length >= MOST) || levels.some((level) =>
      Array.from({ length: SECTORS }).filter((_, k) => reaches.some((reach) => reach[k] && reach[k][0] <= level && reach[k][1] >= level)).length >= MOST);
  }
  // Whether the triangles have nodes around the axis on this wall.
  drawn(r: Round) {
    const { positions: p } = this.part, x = unit(cross(r.axis, Math.abs(r.axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0])), y = cross(r.axis, x), seen = new Set<number>();
    for (let i = 0; i < p.length && seen.size < 4; i += 3) {
      const at = [p[i] + this.shift[0], p[i + 1] + this.shift[1], p[i + 2] + this.shift[2]], height = above(r, at);
      if (height < -SAME || height > r.high + SAME || Math.abs(beside(r, at) - r.radius) > 3e-3) continue;
      const d = sub(at, r.at);
      seen.add(Math.floor((Math.atan2(dot(d, y), dot(d, x)) / Math.PI) * 3 + 3) % 6);
    }
    return seen.size >= 4;
  }
  // The planes that end a hole or a shaft: the flat face lies on the inside of the wall. Around an opening it lies outside.
  floors(r: Round): Shape[] {
    this.arcs ??= this.skins.flatMap(({ face, shape }) => (shape?.kind !== "PLANE" ? [] : face.edges.flatMap(({ along }) => {
      const [p, q] = along([0.5, 0.51]) ?? [];
      return p ? [{ shape, p, into: cross(shape.axis, sub(q, p)) }] : [];
    })));
    return this.arcs.filter(({ p, into }) => {
      const height = above(r, p);
      return Math.abs(beside(r, p) - r.radius) <= SAME && height >= -SAME && height <= r.high + SAME && dot(into, sub(plus(r.at, r.axis, height), p)) > 0;
    }).map(({ shape }) => shape);
  }
  // Whether there is material all along the axis, or none.
  has(material: boolean, { at, axis, high }: Round) {
    return [0.2, 0.5, 0.8].every((part) => Math.abs(winding(this.part, this.shift, plus(at, axis, part * high + 1e-4)) - Number(material)) < 0.2);
  }
}

// What changed about the holes of a part, and whether something else changed too.
export function changedHoles(files: ReturnType<typeof solidsOf>) {
  return (a: ParsedPart, b: ParsedPart, shift: number[]): { faces: RoundFaces[]; others: boolean } | undefined => {
    const [old, now] = files();
    const read = (file: typeof old, part: ParsedPart, by: number[]) => {
      const found = fits(file, part, new Nodes(part, by));
      if (!found.length || !found.every(({ solid }) => solid === found[0].solid || sameSolid(solid, found[0].solid))) return;
      return new Side(found[0].solid, found[0].pose, file, part, by);
    };
    const before = read(old, a, shift), after = read(now, b, [0, 0, 0]);
    return before && after && compareSides(before, after);
  };
}

function compareSides(before: Side, after: Side): { faces: RoundFaces[]; others: boolean } | undefined {
  // All walls of the text have to be there in the triangles, or the part does not lie as it seems.
  if (![before, after].every((side) => side.rounds.every((r) => side.drawn(r)))) return;
  const kept = (s: Skin, others: Skin[]) => !!s.shape && others.some((o) => o.shape && sameShape(s.shape!, o.shape));
  const [old, now] = [before, after].map((side, i) => {
    const other = i ? before : after;
    return { side, changed: new Set(side.skins.filter((s) => s.shape ? !kept(s, other.skins) : !other.skins.some((o) => sameFree(s, o)))) };
  });
  // The faces that stayed have to hold the part in all three directions.
  if (!held(before.skins.filter((s) => kept(s, after.skins)))) return;
  // Whether more surfaces of the part went this way than stayed. A surface can have several faces.
  const surfaces = before.skins.filter((s, i) => s.shape && !before.skins.slice(0, i).some((o) => o.shape && sameShape(s.shape!, o.shape)));
  const wentAlong = (by: Point) => surfaces.reduce((sum, s) => sum + Number(kept({ ...s, shape: { ...s.shape!, at: plus(s.shape!.at, by) } }, after.skins)) - Number(kept(s, after.skins)), 0) > 0;
  const missing = (r: Round, others: Round[]) => !others.some((o) => o.outside === r.outside && Math.abs(o.radius - r.radius) <= SAME && sameAxis(r, o));
  let gone = before.rounds.filter((r) => missing(r, after.rounds)), come = after.rounds.filter((r) => missing(r, before.rounds));
  let others = false;
  const faces: RoundFaces[] = [], named: { r: Round; as: Round[] }[] = [];
  const add = (one: Omit<RoundFaces, "count">) => {
    const known = faces.find((f) => f.hollow === one.hollow && (["before", "after", "distance"] as const).every((key) =>
      f[key] === one[key] || Math.abs(f[key]! - one[key]!) <= SAME));
    if (known) known.count++;
    else faces.push({ ...one, count: 1 });
  };
  // The flat floors of each hole in words, so that two holes with the same words end in the same planes.
  const planes: Shape[] = [], floors = new Map([before, after].flatMap((side) => side.rounds.map((r) => [r, [...new Set(side.floors(r).map((s) => {
    const known = planes.findIndex((p) => sameShape(p, s));
    return known < 0 ? planes.push(s) - 1 : known;
  }))].sort().join()] as const)));
  // A step of the same radius that moved a little is not the one that got another radius.
  const near = (r: Round) => (o: Round) => o.outside === r.outside && sameAxis(r, o, 0.1 * Math.min(r.radius, o.radius));
  const shifted = (r: Round, list: Round[]) => list.some((o) => near(r)(o) && Math.abs(o.radius - r.radius) <= SAME);
  const [from, to] = [gone.filter((r) => !shifted(r, come)), come.filter((r) => !shifted(r, gone))];
  for (const r of from) {
    // Several radii on one axis have no pairs that are certain.
    const [found, more] = to.filter(near(r));
    if (!found || more || from.filter(near(r)).length > 1 || !overlap(r, found)) continue;
    named.push({ r, as: [found] }, { r: found, as: [r] });
    others ||= !sameAxis(r, found) || floors.get(r) !== floors.get(found);
    add({ hollow: !r.outside, before: 2 * r.radius, after: 2 * found.radius });
    gone = gone.filter((o) => o !== r);
    come = come.filter((o) => o !== found);
  }
  // A shaft that came, went or moved is no hole. Holes on one axis with other changed ones are left out.
  const alone = (r: Round, all: Round[]) => !r.outside && !all.some((o) => Math.abs(o.radius - r.radius) > SAME && sameAxis(r, o, 0.1 * r.radius));
  const changed = [...gone, ...come];
  [gone, come] = [gone, come].map((list) => list.filter((r) => alone(r, changed)));
  for (const left = new Set([...gone, ...come]); left.size; ) {
    const [first] = left, same = [...left].filter((r) => Math.abs(r.radius - first.radius) <= SAME);
    same.forEach((r) => left.delete(r));
    const [from, to] = [gone, come].map((list) => same.filter((r) => list.includes(r))), wide = 2 * first.radius;
    // When a row of holes moves by its own spacing, only its ends seem to come and go.
    const stayed = before.rounds.filter((r) => !gone.includes(r) && !r.outside && Math.abs(r.radius - wide / 2) <= SAME);
    const nearest = (r: Round, list: Round[]) => list.reduce((least, o) => Math.min(least, beside(r, o.at)), Infinity);
    // A hole without a floor and one with a floor are only the same one if they are close. Up to one diameter the new
    // one still touches the place of the old one. Further away it is as likely another hole.
    const flat = (r: Round) => floors.get(r) !== "", more = Math.abs(from.filter(flat).length - to.filter(flat).length);
    const close = !more || from.filter((r) => to.some((o) => flat(r) !== flat(o) && beside(r, o.at) <= wide)).length >= more;
    if (close && from.length === to.length && same.every((r) => parallel(r.axis, first.axis)) && from.every((r) => nearest(r, to) < nearest(r, stayed))) {
      const partner = (r: Round) => to.reduce((x, o) => (beside(r, o.at) < beside(r, x.at) ? o : x));
      // Then the part moved, and the rest of it is what changed.
      const across = (r: Round, o: Round) => { const d = sub(o.at, r.at); return plus(d, r.axis, -dot(d, r.axis)); };
      if (from.some((r) => wentAlong(across(r, partner(r))))) return;
      // Which hole went where is not known. Something else changed if the floors of all of them are not the same as before.
      const [a, b] = [from, to].map((list) => list.map((r) => floors.get(r)).sort().join(" ")), sure = distance(from, to);
      // Where the nearest one has another floor, they changed places or depths, and the distance is not certain.
      const crossed = a === b && sure !== undefined && !from.every((r) => floors.get(r) === floors.get(partner(r))), by = crossed ? undefined : sure;
      others ||= a !== b || crossed;
      named.push(...from.map((r) => ({ r, as: to })), ...to.map((r) => ({ r, as: from })));
      from.forEach(() => add({ hollow: true, before: wide, after: wide, ...(by && { distance: by }) }));
    } else {
      // Where the other part is not solid, the hole may only be written in another way there.
      if (!from.every((r) => after.has(true, r)) || !to.every((r) => before.has(true, r))) return;
      to.forEach(() => add({ hollow: true, after: wide }));
      from.forEach(() => add({ hollow: true, before: wide }));
      named.push(...[...from, ...to].map((r) => ({ r, as: [] })));
    }
  }
  if (!faces.length || !named.every(({ r }) => (before.rounds.includes(r) ? before : after).has(r.outside, r))) return;
  // The faces that hang on the wall of a named hole and lie about its axis, such as a chamfer, go with it.
  // They count as something else when they changed in another way than the hole.
  let free = 0;
  const gones = [old, now].map(({ side, changed }) => {
    const done = new Set<Skin>();
    for (const { r, as } of named) {
      if (!side.rounds.includes(r)) continue;
      const next = [...r.walls], opposite = as.flatMap((o) => (side === before ? after : before).skins.flatMap(({ shape }) => (shape ? [{ o, shape }] : [])));
      while (next.length) {
        const skin = next.pop()!;
        if (done.has(skin)) continue;
        done.add(skin);
        const { shape } = skin;
        // A thread that changed with its hole is a change of its own, unless the hole is new or gone.
        if (!shape && as.length) others = true;
        if (!r.walls.has(skin) && shape) {
          const about = shape.kind === "PLANE" ? parallel(shape.axis, r.axis) : beside(r, shape.at) <= SAME && (shape.kind.endsWith("SPHERICAL_SURFACE") || parallel(shape.axis, r.axis));
          others ||= !about || (as.length > 0 && !named.some((n) => n.r.walls.has(skin)) && !opposite.some((other) => follows(shape, r, other.shape, other.o)));
        }
        for (const s of changed) if (!done.has(s) && s.corners.every((p) => beside(r, p) <= 2.5 * r.radius) && s.corners.some((p) => skin.corners.some((q) => far(p, q) <= SAME))) next.push(s);
      }
    }
    for (const s of changed) if (!done.has(s)) s.shape ? (others = true) : free++;
    return done;
  });
  // Alone, a hole is a promise that nothing else changed. So each area of the part has to have the same outline in
  // both files, except where a named hole cut it or was closed. An endless plane can stay while a boss on it goes.
  if (!others && !free) {
    const [a, b] = [before.outlines(gones[0]), after.outlines(gones[1])];
    if (!a || !b) return;
    const [mine, theirs] = [before, after].map((side, i) => named.filter(({ r }) => side.rounds.includes(r)).map(({ r }) => reachOf(r, gones[i])));
    // What is in such a hole in one file only was cut away, closed or laid open by it.
    const within = (some: Reach[], none: Reach[], p: Point) => some.some((h) => h(p, 0.01)) && !none.some((h) => h(p, -0.01));
    const cut = (p: Point) => within(mine, theirs, p) || within(theirs, mine, p);
    others = a.some((line) => missingLine(line, b, cut)) || b.some((line) => missingLine(line, a, cut));
  }
  // A free-form face can be written in two ways, so alone it does not say that something changed.
  return free && !others ? undefined : { faces, others };
}

// Whether a point is in a hole with all that hangs on it, or at most this far from it.
type Reach = (p: Point, by: number) => boolean;
function reachOf(r: Round, done: Set<Skin>): Reach {
  const parts = [{ wide: r.radius, low: 0, high: r.high }];
  for (const { corners, shape } of done) {
    if (r.walls.size && !corners.length) continue;
    const wide = Math.max(...corners.map((p) => beside(r, p))), at = corners.map((p) => above(r, p));
    if (wide > 2.5 * r.radius) continue;
    const tip = shape && !shape.kind.endsWith("CYLINDRICAL_SURFACE") && shape.kind !== "PLANE" && wide <= r.radius + SAME ? r.radius : 0;
    parts.push({ wide, low: Math.min(...at) - tip, high: Math.max(...at) + tip });
  }
  return (p, by) => parts.some(({ wide, low, high }) => beside(r, p) <= wide + by && above(r, p) >= low - by && above(r, p) <= high + by);
}

// Whether some place of an outline is on none of the others of the same surface, with the face on the same side.
function missingLine({ skin, points }: Line, others: Line[], cut: (p: Point) => boolean) {
  const last = points.length - 1, same = (p: Point, q: Point) => far(p, q) <= SAME, theirs = others.filter((o) => sameSurface(skin, o.skin));
  const at = (all: Point[], part: number) => {
    const n = all.length - 1, i = Math.min(n - 1, Math.floor(part * n));
    return plus(all[i], sub(all[i + 1], all[i]), part * n - i);
  };
  if (theirs.some(({ points: q }) => same(points[0], q[0]) && same(points[last], q[q.length - 1]) && [0.25, 0.5].every((part) => far(at(points, part), at(q, part)) <= 0.01))) return false;
  return [0.02, 0.25, 0.5, 0.75, 0.98].some((part) => {
    const p = at(points, part), way = sub(at(points, Math.min(1, part + 0.01)), at(points, part - 0.01));
    return !cut(p) && !theirs.some(({ points: q, near }) => q.some((b, i) => {
      if (!i) return false;
      const a = q[i - 1], d = sub(b, a), t = Math.min(1, Math.max(0, dot(sub(p, a), d) / (dot(d, d) || 1)));
      return dot(d, way) > 0 && far(p, plus(a, d, t)) <= near;
    }));
  });
}

// Whether a cone or a rounding is the same on a hole of another radius or in another place: it meets the wall at
// the same height.
function follows(a: Shape, r: Round, b: Shape, o: Round) {
  if (a.kind !== b.kind || !parallel(a.axis, b.axis) || beside(o, b.at) > SAME) return false;
  const height = (s: Shape, wall: Round) => dot(s.at, r.axis) + (a.kind.endsWith("CONICAL_SURFACE") ? (dot(s.axis, r.axis) * wall.radius) / s.sizes[0] : 0);
  if (Math.abs(height(a, r) - height(b, o)) > 2 * SAME) return false;
  if (a.kind.endsWith("CONICAL_SURFACE")) return Math.abs(a.sizes[0] - b.sizes[0]) <= SAME && dot(a.axis, b.axis) > 0;
  return a.kind.endsWith("TOROIDAL_SURFACE") && Math.abs(a.sizes[1] - b.sizes[1]) <= SAME && Math.abs(a.sizes[0] - r.radius - b.sizes[0] + o.radius) <= SAME;
}

const overlap = (a: Round, b: Round) => {
  const ends = [above(a, b.at), above(a, plus(b.at, b.axis, b.high))];
  return Math.min(a.high, Math.max(...ends)) - Math.max(0, Math.min(...ends)) > 0.5 * Math.min(a.high, b.high);
};

// How far all of these holes went, if that is the same for each of them and only one new hole is that near.
function distance(from: Round[], to: Round[]) {
  const all = from.map((r) => to.map((o) => ({ o, by: beside(r, o.at) })).sort((a, b) => a.by - b.by));
  const by = all[0][0].by, sure = all.every(([first, second]) => Math.abs(first.by - by) <= 2 * SAME && (!second || second.by > 1.5 * by));
  return sure && new Set(all.map(([{ o }]) => o)).size === to.length ? by : undefined;
}
