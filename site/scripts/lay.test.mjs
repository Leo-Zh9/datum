import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, CylinderGeometry, Euler, ExtrudeGeometry, Matrix4, Path, Shape } from "three";
import { layer, sameMesh } from "../src/approx/lay.ts";
import { approximateDiff, DEFAULT_TOL } from "../src/approx/diff.ts";
import { compare } from "../src/formats/compare.ts";
import { model } from "../src/formats/model.ts";
import { surfaces } from "../src/formats/surface.ts";
import { delta, facts, modelShift, POSITION_UNCLEAR } from "../src/lib/review.ts";
import { changeRows } from "../src/lib/rows.ts";

// A prism of this outline with round holes [x, y, radius].
function prism(outline, depth, holes = [], segments = 24) {
  const shape = new Shape();
  outline.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  shape.closePath();
  for (const [x, y, r] of holes) shape.holes.push(new Path().absarc(x, y, r, 0, 2 * Math.PI, true));
  return new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: segments });
}
const plate = (w, h, d, holes, segments) => prism([[0, 0], [w, 0], [w, h], [0, h]], d, holes, segments);
const block = (w, d, h, x = 0, y = 0, z = 0) => new BoxGeometry(w, d, h).translate(x + w / 2, y + d / 2, z + h / 2);
const angle = (w) => prism([[0, 0], [w, 0], [w, 40], [40, 40], [40, 200], [0, 200]], 150);
const disc = (r, n) => new CylinderGeometry(r, r, 10, n);
const ring = (r, n) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * i * Math.PI) / n), r * Math.sin((2 * i * Math.PI) / n)]);
const flange = (r, segments = 24) => prism(ring(30, 64), 6,
  [[0, 0, 8], [20, 0, r], [-20, 0, 1.7], [0, 20, 1.7], [0, -20, 1.7]], segments);

const D = Math.PI / 180;
const at = (x = 0, y = 0, z = 0, a = 0, b = 0, c = 0) =>
  new Matrix4().makeTranslation(x, y, z).multiply(new Matrix4().makeRotationFromEuler(new Euler(a * D, b * D, c * D)));

function mesh(shape, place = new Matrix4()) {
  const positions = Float32Array.from([shape].flat().flatMap((g) => [...(g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(place).attributes.position.array]));
  return { positions, index: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
}
function obj(parts) {
  let next = 1;
  const text = parts.map(([shape, place, name], n) => {
    const { positions: p } = mesh(shape, place), lines = ["o " + (name ?? "part " + n)];
    for (let i = 0; i < p.length; i += 3) lines.push("v " + [...p.slice(i, i + 3)].join(" "));
    for (let i = 0; i < p.length; i += 9, next += 3) lines.push(`f ${next} ${next + 1} ${next + 2}`);
    return lines.join("\n");
  }).join("\n");
  return { name: "parts.obj", bytes: new TextEncoder().encode(text) };
}
const noCad = () => { throw new Error("No CAD file here."); };
const changes = async (base, head) => (await compare(obj(base), obj(head), noCad)).report.changes;

// "edited 0.5, moved 50 turned". Every move also says what is left between the shapes, or that nobody looked.
async function run(old, now, place) {
  return (await changes([[old]], [[now, place]])).map(({ category, evidence: e }) => {
    if (category === "geometry_modified") return "edited " + (e.max_sample_mm?.toFixed(1) ?? "");
    assert.equal((typeof e.shape_gap_mm === "number") + (e.shape_compared === false), 1);
    return ["moved", e.centroid_moved_mm >= 0.2 && e.centroid_moved_mm.toFixed(0), e.turned && "turned"].filter(Boolean).join(" ");
  }).join(", ");
}

test("an edit is found in a part that moved or turned, and measured where the part is now", async () => {
  const one = plate(60, 40, 5, [[45, 28, 1.7]]), wide = plate(60, 40, 5, [[45, 28, 2.1]]);
  assert.equal(await run(flange(1.7), flange(2.5), at(50)), "edited 0.8, moved 50");
  // After alignment, the added through-hole wall lies 2.5 mm from the
  // nearest original top/bottom face at mid-depth; the old sampling undercounted it.
  assert.equal(await run(plate(200, 200, 5), plate(200, 200, 5, [[60, 40, 1.5]]), at(10)), "edited 2.5, moved 10");
  for (const degrees of [35, 90]) assert.match(await run(one, wide, at(0, 0, 0, 0, 0, degrees)), /^edited 0\.4, moved \d+ turned$/);
  assert.match(await run(one, wide, at(31, -12, 7, 63, -40, 132)), /^edited 0\.4, moved \d+ turned$/);
});

test("a part that only moved or turned is not called edited", async () => {
  const square = plate(40, 40, 5, [[32, 20, 1.7]]);
  assert.equal(await run(square, square, at(30)), "moved 30");
  assert.match(await run(square, square, at(0, 0, 0, 0, 0, 30)), /^moved \d+ turned$/);
  // Another export has its corners elsewhere, and a round part shows no turn in its inertia.
  assert.equal(await run(flange(1.7), flange(1.7, 30), at(0, 0, 0, 0, 0, 45)), "moved turned");
  assert.equal(await run(disc(20, 64), disc(20, 90), at(50)), "moved 50");
  // The holes are a small part of a round flange, and its volume and area changed with the facets.
  const six = (n, segments) => prism(ring(40, n), 8, [[0, 0, 10], ...ring(28.8, 6).map((spot) => [...spot, 3.3])], segments);
  assert.equal(await run(six(96, 32), six(48, 20), at(0, 0, 0, 0, 0, 17)), "moved turned");
  // Two moments are so close here that inertia does not show a small turn.
  const nearly = plate(40, 41, 4, [[10, 30.75, 2], [30, 30.75, 2], [12, 10.25, 1.5]]);
  for (const degrees of [1, 3, 9]) assert.match(await run(nearly, nearly, at(50, 0, 0, 0, 0, degrees)), /^moved \d+ turned$/);
  assert.equal(await run(block(30, 30, 30), block(30, 30, 30), at(50)), "moved 50");
});

test("a round part with other facets is not called edited because it moved", async () => {
  // Fewer facets take almost 1 % of the volume. They stay within 0.1 mm of the others.
  const rod = (n) => new CylinderGeometry(8, 8, 30, n);
  // A shaft with a keyway, which is a small part of it.
  const shaft = (n, length = 60) => {
    const x = Math.sqrt(100 - 9), arc = ring(10, n).filter(([a, b]) => a < x - 0.01 || Math.abs(b) > 3), first = arc.findIndex(([, b]) => b > 3);
    return prism([[7, -3], [7, 3], [x, 3], ...arc.slice(first), ...arc.slice(0, first), [x, -3]], length);
  };
  for (const place of [at(0.5), at(50, -20, 3), at(-60, 33, 121, 23, 71, -140)]) {
    assert.match(await run(rod(96), rod(25), place), /^moved/);
    assert.match(await run(rod(25), rod(96), place), /^moved/);
    assert.match(await run(shaft(96), shaft(28), place), /^moved/);
  }
  assert.match(await run(shaft(96), shaft(28), at(70, 5, -9, 0, 0, 90)), /^moved \d+ turned$/);
  // The turn is also found if the shaft got longer, and then that is the edit.
  assert.match(await run(shaft(96), shaft(96, 60.6), at(70, 5, -9, 0, 0, 90)), /^edited 0\.6, moved \d+ turned$/);
  // An edit of the same size as the facets still is one. Middle on middle, the first one seems to fit.
  assert.equal(await run(rod(96), new CylinderGeometry(8.1, 8.1, 30, 96), at(50, -20, 3)), "edited 0.2, moved 54");
  assert.match(await run(rod(96), new CylinderGeometry(8.2, 8.2, 30, 25), at(50, -20, 3)), /^edited 0\.\d/);
  assert.match(await run(rod(96), new CylinderGeometry(8, 8, 30.6, 25), at(50, -20, 3)), /^edited 0\.6/);
});

test("a part that stayed and was edited does not read as moved", async () => {
  // The hole and the boss went to where a turn of the part would have taken them.
  assert.equal(await run(plate(40, 40, 5, [[32, 20, 1.7]]), plate(40, 40, 5, [[28.5, 28.5, 1.7]])), "edited 2.5");
  const cube = (x, y) => [block(30, 30, 30), block(5, 5, 6, x, y, 30)];
  assert.equal(await run(cube(22.5, 12.5), cube(19.5, 19.5)), "edited 6.0");
});

test("growth is an edit, however the part lies", async () => {
  const tilted = at(50, 20, 9, 57, 29, 115);
  for (const by of [0.16, 0.2, 0.29]) {
    const edited = "edited " + by.toFixed(1);
    assert.equal(await run(angle(300), angle(300 + by)), edited);
    assert.equal(await run(angle(300), angle(300 + by), at(-by / 2)), edited); // half of it on each side
    assert.equal(await run(angle(300), angle(300 + by), at(5)), edited + ", moved 5");
    assert.match(await run(angle(300), angle(300 + by), tilted), new RegExp(`^${edited}, moved \\d+ turned$`));
  }
  // The main axes of this one lean after the edit, and along them it seems to fit.
  const long = (w) => prism([[0, 0], [w, 0], [w, 40], [40, 40], [40, 400], [0, 400]], 60);
  assert.equal(await run(long(150), long(150.24), at(5)), "edited 0.2, moved 5");
  // Below the threshold it is no edit, but no move of half as much either.
  for (const place of [at(), at(-0.07)]) {
    const { changes, notes } = (await compare(obj([[angle(300)]]), obj([[angle(300.14), place]]), noCad)).report;
    assert.deepEqual(changes, []);
    assert.ok(notes.some((text) => text.includes("too little to be listed as a change")));
  }
  // Other facets make a round part wider too.
  assert.equal(await run(disc(100, 64), disc(100, 90), at(50)), "moved 50");
});

test("a part that was exported from another place in the assembly is measured where it fits", async () => {
  // A joint with a corner cut off and a hole filled. It turned in a box of the same size.
  const joint = (cut, ...holes) => prism([[0, 0], [60, 0], [60, 25], [60 - cut, 40], [30, 40], [30, 18], [0, 18]], 12, holes);
  const old = joint(10, [10, 9, 4], [50, 12, 2]), now = joint(16, [10, 9, 4]);
  assert.match(await run(old, now), /^edited 6\.0$/);
  assert.match(await run(old, now, at(141, -11)), /^edited 6\.0, moved 141$/);
  assert.match(await run(old, now, at(141, -11, 0, 0, 0, 180)), /^edited (5\.9|6\.0), moved \d+ turned$/);
  // Where it also grew a little, two places are nearly the same. They do not rule each other out.
  assert.equal(await run(block(60, 40, 20), block(60.3, 40, 20), at(35)), "edited 0.3, moved 35");
  // Most of a large sheet says nothing about a move in its plane.
  const holes = [[350, 150, 4], [780, 300, 4], [1200, 600, 4]];
  assert.equal(await run(plate(1750, 747, 1.5, holes), plate(1753.9, 747, 1.5, holes), at(12, -7.9)), "edited 3.9, moved 14");
  assert.equal(await run(plate(1661, 732, 0.8, holes), plate(1662.3, 732, 0.8, holes), at(3)), "edited 1.3, moved 3");
  // Two shapes with nothing in common but their box.
  const found = await changes([[angle(300)]], [[[block(300, 60, 150, 0, 70), block(40, 200, 150, 260)], at(500)]]);
  assert.deepEqual(found.map((c) => c.evidence), [{ position_unclear: true }]);
});

test("a row says what is known about the shape of a part that moved", async () => {
  const said = async (old, now, place) => {
    const { report, scene } = await compare(obj([[old]]), obj([[now, place]]), noCad);
    return changeRows(report, scene).map((row) => [row.cat, ...facts(row).map((f) => f.text).filter((text) => /shape/.test(text))]);
  };
  assert.deepEqual(await said(angle(300), angle(300.14), at(50)), [["position_modified", "Same shape within 0.081 mm"]]);
  assert.deepEqual(await said(angle(300), angle(300), at(50)), [["position_modified"]]);
  assert.deepEqual(await said(angle(300), angle(300.2), at(50)), [["geometry_modified"], ["position_modified"]]);
  assert.deepEqual(await said(angle(300), [block(300, 60, 150, 0, 70), block(40, 200, 150, 260)], at(500)), [["geometry_modified", POSITION_UNCLEAR]]);
});

test("the same triangles give the turn from three corners", () => {
  const place = at(31, -12, 7, 63, -40, 132), one = mesh(angle(300));
  const { gap, pose } = sameMesh(one, mesh(angle(300), place));
  assert.ok(gap < 1e-3);
  assert.ok(pose.r.flat().every((v, i) => Math.abs(v - place.elements[4 * (i % 3) + Math.floor(i / 3)]) < 1e-5));
  assert.equal(sameMesh(one, mesh(disc(20, 64))), null);
});

test("the search ends at its limit, and what was not compared says so", async () => {
  const body = { ...mesh(angle(300)), c: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], moments: [1, 2, 3] };
  assert.equal(layer({ points: 100 })(body, { ...mesh(flange(2)), c: body.c, axes: body.axes, moments: body.moments }), null);
  // Three plates that went apart, turned and got a wider hole. The points are enough for the first one.
  const side = (radius, far = 0, degrees = 0) => model(obj([0, 1, 2].map((i) => [plate(40 + i / 50, 40, 5, [[30, 24, radius]]), at(far * i * i, 60 * i, 0, 0, 0, degrees)])), "mm", noCad);
  const { report } = approximateDiff(await side(1.7), await side(2.1, 70, 35), { ...DEFAULT_TOL, turnPoints: 40000 }, surfaces(0.15, 3));
  const moves = report.changes.filter((c) => c.category === "position_modified"), unknown = moves.filter((c) => c.evidence.shape_compared === false);
  assert.equal(moves.length, 3);
  assert.equal(report.changes.length - moves.length + unknown.length, 3); // each is edited, or nobody looked
  assert.ok(unknown.length === 1 || unknown.length === 2, `${unknown.length} not compared`);
  // The main axes still tell where an edited part went.
  const long = (x) => [plate(60, 40, 5, [[x, 28, 1.7], [12, 9, 3]])];
  const one = async (...parts) => model(obj([parts]), "mm", noCad);
  const { changes: rest } = approximateDiff(await one(...long(45)), await one(...long(46.5), at(70, 0, 0, 0, 0, 35)), { ...DEFAULT_TOL, turnPoints: 0 }, surfaces(0.15, 1)).report;
  assert.deepEqual(rest.map((c) => [c.category, c.evidence.shape_compared]), [["geometry_modified", undefined], ["position_modified", undefined]]);
});

test("a model that turned as a whole is one line, and other changes are told apart from it", async () => {
  const kinds = [angle(300), plate(80, 50, 6, [[60, 35, 4]]), block(40, 25, 60), prism([[0, 0], [50, 0], [0, 30]], 20), block(35, 12, 9), prism([[0, 0], [22, 0], [22, 9], [9, 9], [9, 31], [0, 31]], 7)];
  const spots = [at(), at(20, 60, 160), at(200, 5, 150), at(60, 90, 0, 0, 0, 25), at(120, 80), at(120, 120)];
  const standing = kinds.map((shape, i) => [shape, spots[i]]);
  const by = (move, parts = standing) => parts.map(([shape, place]) => [shape, move.clone().multiply(place)]);
  const go = async (old, now) => {
    const { report, scene } = await compare(obj(old), obj(now), noCad);
    return { said: modelShift(report), rows: report.changes.map((c) => `${c.name} ${c.category.split("_")[0]}`), report, scene };
  };
  const turn = at(700, 40, 0, 0, 0, 90), tilt = at(-90, 300, 20, 30, 50, 170);
  for (const move of [turn, tilt]) {
    const { said, rows, scene } = await go(standing, by(move));
    assert.match(said, /^Whole model moved [\d.]+ mm · [\d.]+°\. No other changes detected above 0\.15 mm in compared data\.$/);
    assert.deepEqual(rows, []);
    // The viewer lays the new model over the old one with this. The old one stays as it is in the file.
    const e = move.elements, want = [0, 1, 2].flatMap((r) => [0, 1, 2, 3].map((c) => e[4 * c + r]));
    assert.ok(scene.registration.every((v, i) => Math.abs(v - want[i]) < 0.02), scene.registration.join());
    assert.deepEqual([...scene.meshes[0].positions.slice(0, 9)], [...mesh(kinds[0]).positions.slice(0, 9)]);
  }
  // One part was edited and another one moved in the turned model.
  const edited = standing.with(1, [plate(80, 50, 6, [[60, 35, 5]]), spots[1]]).with(2, [kinds[2], at(212, 5, 150)]);
  const both = await go(standing, by(turn, edited));
  assert.match(both.said, /^5 of 6 parts moved [\d.]+ mm · 90° together\. Moves below are relative to that\.$/);
  assert.deepEqual(both.rows, ["part 1 geometry", "part 2 position"]);
  assert.ok(Math.abs(both.report.changes[1].evidence.centroid_moved_mm - 12) < 0.01);
  // One part stayed behind.
  const behind = await go(standing, by(turn).with(3, standing[3]));
  assert.match(behind.said, /^5 of 6 parts .* together\./);
  assert.deepEqual(behind.rows, ["part 3 position"]);
});

test("parts that turned on their own are no turn of the model", async () => {
  const turn = at(700, 40, 0, 0, 0, 90), spots = [0, 1, 2, 3].map((i) => at(0, 90 * i));
  const said = async (old, now) => {
    const { report } = await compare(obj(old), obj(now), noCad);
    return [modelShift(report), report.counts.position_modified];
  };
  const moved = (list, n) => list.map(([shape, place], i) => [shape, i < n ? turn.clone().multiply(place) : place]);
  const parts = [plate(80, 50, 6, [[60, 35, 4]]), block(40, 25, 60), prism([[0, 0], [50, 0], [0, 30]], 20), block(30, 10, 5)].map((shape, i) => [shape, spots[i]]);
  assert.deepEqual(await said(parts.slice(0, 2), moved(parts.slice(0, 2), 2)), ["", 2]); // two parts are no model
  assert.deepEqual(await said(parts, moved(parts, 2)), ["", 2]); // as many stayed
  // Each one turned where it stands.
  assert.deepEqual(await said(parts, parts.map(([shape], i) => [shape, at(0, 90 * i, 0, 0, 0, 90)])), ["", 4]);
});

test("a turn that explains more parts than a shift is preferred", async () => {
  const turn = at(300, 40, 0, 0, 0, 90), posts = [[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([x, y]) => [block(10, 10, 60, x - 5, y - 5), at(), "post"]);
  const go = async (old, now) => {
    const { report } = await compare(obj(old), obj(now), noCad);
    return modelShift(report);
  };
  const by = (move, parts) => parts.map(([shape, place, name]) => [shape, move.clone().multiply(place), name]);
  // The posts alone would also fit after a shift.
  const frame = [...posts, [plate(100, 100, 5), at(-50, -50, 60)], [block(20, 30, 8), at(-30, -20, 65)], [angle(60).scale(0.2, 0.2, 0.2), at(10, 5, 65)]];
  assert.match(await go(frame, by(turn, frame)), /^Whole model moved [\d.]+ mm · 90°\. No other changes detected above 0\.15 mm in compared data\.$/);
  assert.match(await go(frame, by(at(300, 40), frame)), /^Whole model moved 302\.655 mm\. No/);
});

test("a part that moved by a little more than the threshold is listed", async () => {
  // The first moves are shorter than what a new export can shift a centre, the last is far below 0.02 % of the size.
  for (const [size, by, tolerance] of [[10, 0.01, 0.001], [10, 0.019, 0.01], [1200, 0.2, 0.15]]) {
    const go = async (place) => (await compare(obj([[block(size, size, size), at(), "post"], [block(100, 100, 10), at(2000), "foot"]]),
      obj([[block(size, size, size), place, "post"], [block(100, 100, 10), at(2000), "foot"]]), noCad, { base: "mm", head: "mm", tolerance })).report;
    const { changes, remarks } = await go(at(by));
    assert.deepEqual([changes.map((c) => [c.name, c.category]), remarks], [[["post", "position_modified"]], undefined], `${size} ${by}`);
    assert.ok(Math.abs(changes[0].evidence.centroid_moved_mm - by) < 0.0002, String(changes[0].evidence.centroid_moved_mm));
    assert.equal(changes[0].evidence.turned, false);
  }
});

test("a long part that turned a little in its place did not move", async () => {
  const bar = (degrees) => obj([[block(1200, 20, 20, -600, -10), at(0, 0, 0, 0, 0, degrees), "bar"], [block(100, 100, 10), at(2000), "foot"]]);
  const said = async (degrees) => {
    const { report, scene } = await compare(bar(0), bar(degrees), noCad);
    return changeRows(report, scene).map(delta);
  };
  assert.deepEqual(await said(0.02), ["Turned"]); // 0.21 mm at the ends
  assert.deepEqual(await said(0.01), []); // 0.1 mm
});

test("a step that is a little deeper is an edit, not a move", async () => {
  // Half of the way each face is off by less than the threshold.
  const part = (deeper, wide) => [prism([[0, 0], [100, 0], [100, 40], [wide, 40], [wide, 20 - deeper], [0, 20 - deeper]], 60)];
  for (const wide of [20, 50, 80]) for (const deeper of [0.155, 0.17, 0.2, 0.25, 0.29]) {
    const { changes } = (await compare(obj([[part(0, wide)[0], at(), "part"]]), obj([[part(deeper, wide)[0], at(), "part"]]), noCad)).report;
    assert.deepEqual(changes.map((c) => c.category), ["geometry_modified"], `${wide} ${deeper}`);
    assert.ok(Math.abs(changes[0].evidence.max_sample_mm - deeper) < 0.01, `${wide} ${deeper}: ${changes[0].evidence.max_sample_mm}`);
  }
  // On a long part a very slight turn brings the step within the threshold.
  const long = (length, deeper) => prism([[0, 0], [length, 0], [length, 99 - deeper], [length / 2, 99 - deeper], [length / 2, 100], [0, 100]], 60);
  for (const [length, deeper] of [[600, 0.155], [1200, 0.17], [3000, 0.24]]) {
    const { changes } = (await compare(obj([[long(length, 0), at(), "part"]]), obj([[long(length, deeper), at(), "part"]]), noCad)).report;
    assert.deepEqual(changes.map((c) => c.category), ["geometry_modified"], `${length} ${deeper}`);
    assert.ok(Math.abs(changes[0].evidence.max_sample_mm - deeper) < 0.01, `${length} ${deeper}: ${changes[0].evidence.max_sample_mm}`);
  }
  // The shoulder of a shaft. It is round, so many turns fit it as well.
  const shaft = (longer) => [new CylinderGeometry(20, 20, 60 + longer, 96).translate(0, longer / 2, 0), new CylinderGeometry(15, 15, 40 - longer, 96).translate(0, 50 + longer / 2, 0)];
  for (const longer of [0.155, 0.17, 0.2]) {
    const { changes } = (await compare(obj([[shaft(0), at(), "part"]]), obj([[shaft(longer), at(), "part"]]), noCad)).report;
    assert.deepEqual(changes.map((c) => c.category), ["geometry_modified"], `shaft ${longer}`);
  }
});

test("one of several bodies in an STL that moved is an edit, not a move of the whole model", async () => {
  // Two spacers far apart. A turn by 0.2° leaves the near one where it is and takes the far one along.
  const spacer = (n, x, y) => prism(ring(9, n), 40, [[0, 0, 5]], n / 4).translate(x, y, 0);
  const small = (x) => new CylinderGeometry(4, 4, 30, 48).translate(x, 0, 15);
  const stl = (bodies) => {
    const { positions } = mesh(bodies), view = new DataView(new ArrayBuffer(84 + (50 * positions.length) / 9));
    view.setUint32(80, positions.length / 9, true);
    positions.forEach((v, i) => view.setFloat32(96 + 50 * Math.floor(i / 9) + 4 * (i % 9), v, true));
    return { name: "spacers.stl", bytes: new Uint8Array(view.buffer) };
  };
  const said = async (old, now) => (await compare(stl(old), stl(now), noCad)).report.changes.map((c) => c.category).join();
  for (const by of [0.16, 0.3, 0.8, 2]) {
    assert.equal(await said([spacer(48, 0, 0), spacer(48, 140, 0)], [spacer(48, 0, 0), spacer(48, 140, by)]), "geometry_modified", `spacer ${by}`);
    assert.equal(await said([small(0), small(80), small(160)], [small(0), small(80), small(160).translate(0, by, 0)]), "geometry_modified", `pin ${by}`);
  }
  assert.equal(await said([small(0), small(80)], [small(0), small(82)]), "geometry_modified", "two equal pins");
  assert.equal(await said([spacer(48, 0, 0), spacer(48, 140, 0)], [spacer(64, 0, 0), spacer(64, 140, 0.3)]), "geometry_modified", "exported again");
  // The pair that the scorecard missed: the second body moved by 0.3 mm.
  const pair = (by) => [new CylinderGeometry(4.1, 4.1, 126.6, 96).rotateX(Math.PI / 2).translate(0, 17, 63.8), prism(ring(14.9, 72), 45.3, [[0, 0, 7]]).translate(150, 15.5 + by, 1.9)];
  assert.equal(await said(pair(0), pair(0.3)), "geometry_modified", "e-stl-010");
  // All of them went along.
  for (const place of [at(0, 0.3), at(0, 0, 0, 0, 0, 0.2), at(3, 1, 0, 0, 0, 0.4), at(0, 0, 0, 0, 0, 30)])
    assert.equal(await said([spacer(48, 0, 0), spacer(48, 140, 0)], [spacer(48, 0, 0), spacer(48, 140, 0)].map((body) => body.applyMatrix4(place))), "position_modified");
  // A half turn brings four equal feet back to where feet were.
  const table = [plate(100, 60, 5, [[80, 20, 4]]).translate(-50, -30, 40), ...[[-40, -20], [40, -20], [-40, 20], [40, 20]].map(([x, y]) => block(6, 6, 40, x - 3, y - 3))];
  assert.equal(await said(table, table.map((body) => body.clone().applyMatrix4(at(0, 0, 0, 0, 0, 180)))), "position_modified", "table");
});

test("several bodies in an STL that turned a little as a whole keep that beside an edit of one", async () => {
  const stl = (bodies) => {
    const { positions } = mesh(bodies), view = new DataView(new ArrayBuffer(84 + (50 * positions.length) / 9));
    view.setUint32(80, positions.length / 9, true);
    positions.forEach((v, i) => view.setFloat32(96 + 50 * Math.floor(i / 9) + 4 * (i % 9), v, true));
    return { name: "bodies.stl", bytes: new Uint8Array(view.buffer) };
  };
  const bodies = (higher = 0, n = 48) => [block(30, 20, 12, -15, -10), prism(ring(9, n), 25 + higher, [[0, 0, 5]], n / 4).translate(70, 20, 0),
    new CylinderGeometry(6, 6, 30, n).rotateX(Math.PI / 2).translate(130, 0, 15), block(16, 24, 20, 170, 30)];
  const go = async (now, place) => {
    const { changes } = (await compare(stl(bodies()), stl(now.map((body) => body.applyMatrix4(place))), noCad)).report;
    return [changes.map((c) => c.category), changes[0]?.evidence.max_sample_mm];
  };
  for (const n of [48, 64]) for (const place of [at(0, 0, 0, 0, 0, 3), at(4, 9, 0, 0, 0, 1), at(0, 0, 0, 5)]) {
    const [rows, peak] = await go(bodies(1, n), place);
    assert.deepEqual(rows, ["geometry_modified", "position_modified"], String(n));
    assert.ok(Math.abs(peak - 1) < 0.1, `${n} ${peak}`); // and not how far the bodies went
    assert.deepEqual((await go(bodies(0, n), place))[0], ["position_modified"], String(n));
  }
});

test("a small edit does not read as a move of the whole model, and a small move does", async () => {
  // 0.05 mm shift the centre by 0.025 mm, which is enough for a move, and half of the edit then fits better.
  const rows = async (old, now) => (await compare(obj([[old, at(), "part"]]), obj([[now, at(), "part"]]), noCad)).report;
  const bodies = (by = [0, 0, 0], all = by, n = 48) => [block(24, 16, 20), new CylinderGeometry(7, 7, 30, n).rotateX(Math.PI / 2).translate(60, 8, 15), block(12, 20, 25, 100)]
    .map((body, i) => body.translate(...(i ? all : by)));
  const none = [0, 0, 0];
  for (const e of [0.05, 0.1, 0.14]) {
    for (const [name, old, now] of [["higher", block(20, 14, 60), block(20, 14, 60 + e)], ["one of three", bodies(), bodies([0, e, 0], none)], ["one, up", bodies(), bodies([0, 0, e], none)]]) {
      const { changes, remarks } = await rows(old, now);
      // It is said, or listed as reshaped when the volume or the moments tell.
      assert.ok(changes.every((c) => c.category === "geometry_modified"), `${name} ${e}`);
      const size = changes[0]?.evidence.max_sample_mm ?? +/up to ([\d.]+) mm/.exec(remarks[0].text)[1];
      assert.ok(Math.abs(size - e) < 0.002, `${name} ${e} ${size}`);
    }
    for (const n of [48, 64]) for (const way of [[e, 0, 0], [0.6 * e, 0.8 * e, 0]]) {
      const { changes } = await rows(bodies(), bodies(way, way, n));
      assert.deepEqual(changes.map((c) => c.category), ["position_modified"], `all ${e} ${n}`);
      assert.ok(Math.abs(changes[0].evidence.centroid_moved_mm - e) < 0.003, String(changes[0].evidence.centroid_moved_mm));
    }
  }
});
