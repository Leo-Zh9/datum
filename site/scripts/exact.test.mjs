import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { compareFaces, skinsOf } from "../src/formats/exact.ts";
import { exactFaces, solidsOf, Step } from "../src/formats/solids.ts";

// The plate writer of the hole tests. A test file cannot be imported without running its tests again.
const plate = new Function(readFileSync(new URL("./holes.test.mjs", import.meta.url), "utf8").match(/\nfunction plate\(.*?\n}\n/s)[0] + "return plate;")();
// An outline elsewhere: its points and the centres of its arcs.
const at = (outline, to) => outline.map(([x, y, cx, cy, left]) => (cx === undefined ? to(x, y) : [...to(x, y), ...to(cx, cy), left]));
const around = [[0, 0], [60, 0], [60, 40], [0, 40]];
const hole = (x, y, d) => [[x + d / 2, y, x, y], [x - d / 2, y, x, y]];
const solids = (text) => new Step(strToU8(text)).solids;
const compare = (old, now) => compareFaces(skinsOf(solids(old)[0]), skinsOf(solids(now)[0]));
const edit = (text, from, to) => { const edited = text.replace(from, to); assert.notEqual(edited, text); return edited; };
const add = (text, entities) => edit(text, /ENDSEC;\s*END-ISO/, (end) => entities + end);
const point = (id, at) => `#${id}=CARTESIAN_POINT('',(${at.map((v) => v.toFixed(9))}));`;

// The same file in inches, and with its angles in degrees.
function inches(text, degrees = false) {
  const less = (v) => (v / 25.4).toFixed(12);
  const length = edit(text, "LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)", "CONVERSION_BASED_UNIT('INCH',#1)LENGTH_UNIT()NAMED_UNIT(#1)")
    .replace(/(CARTESIAN_POINT\('',\()([^)]*)/g, (_, head, p) => head + p.split(",").map(less))
    .replace(/((?:CIRCLE|\w+_SURFACE)\('',#\d+,)([\d.]+)(,[\d.]+)?/g, (_, head, r, more = "") => head + less(r) + (!more ? "" : head.startsWith("TOROIDAL") ? "," + less(more.slice(1)) : more));
  if (!degrees) return length;
  return edit(length, "NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)", "CONVERSION_BASED_UNIT('DEGREE',#1)NAMED_UNIT(#1)PLANE_ANGLE_UNIT()")
    .replace(/(CONICAL_SURFACE\('',#\d+,[\d.]+,)([\d.]+)/g, (_, head, angle) => head + ((angle * 180) / Math.PI).toFixed(12));
}

// A turned part as a STEP file. The profile is a list of [radius, height], from the axis outwards along the bottom,
// up and back to the axis. [radius, height, r] ends a rounding of that radius.
function turnedPart(profile) {
  let n = 0;
  const lines = [], faces = [], put = (text) => (lines.push(`#${++n}=${text};`), "#" + n), num = (v) => v.toFixed(9);
  const way = (d) => put(`DIRECTION('',(${d.map(num)}))`), place = (p, z, x) => put(`AXIS2_PLACEMENT_3D('',${put(`CARTESIAN_POINT('',(${p.map(num)}))`)},${way(z)},${way(x)})`);
  const use = (edge, same) => put(`ORIENTED_EDGE('',*,*,${edge},.${same ? "T" : "F"}.)`), up = [0, 0, 1], across = [1, 0, 0];
  const rings = profile.map(([r, z]) => {
    const corner = r && put(`VERTEX_POINT('',${put(`CARTESIAN_POINT('',(${[r, 0, z].map(num)}))`)})`);
    return r && { corner, edge: put(`EDGE_CURVE('',${corner},${corner},${put(`CIRCLE('',${place([0, 0, z], up, across)},${num(r)})`)},.T.)`) };
  });
  profile.slice(1).forEach(([r, z, round], i) => {
    const [a, b] = [rings[i], rings[i + 1]], [r0, z0] = profile[i], long = Math.hypot(r - r0, z - z0), out = z > z0 || (z === z0 && r > r0), middle = round && [Math.min(r, r0), Math.min(z, z0)];
    const curve = round ? put(`CIRCLE('',${place([middle[0], 0, middle[1]], [0, -1, 0], across)},${num(round)})`) : put(`LINE('',${put(`CARTESIAN_POINT('',(${[r0, 0, z0].map(num)}))`)},${put(`VECTOR('',${way([(r - r0) / long, 0, (z - z0) / long])},1.)`)})`);
    const seam = a && b && put(`EDGE_CURVE('',${a.corner},${b.corner},${curve},.T.)`), wider = r > r0 === z > z0;
    const surface = z === z0 ? put(`PLANE('',${place([0, 0, z], [0, 0, r > r0 ? -1 : 1], across)})`)
      : round ? put(`TOROIDAL_SURFACE('',${place([0, 0, middle[1]], up, across)},${num(middle[0])},${num(round)})`)
      : r === r0 ? put(`CYLINDRICAL_SURFACE('',${place([0, 0, 0], up, across)},${num(r)})`)
      : put(`CONICAL_SURFACE('',${place([0, 0, wider ? z0 : z], [0, 0, wider === z > z0 ? 1 : -1], across)},${num(Math.min(r, r0))},${num(Math.atan(Math.abs(r - r0) / Math.abs(z - z0)))})`);
    const edges = [a && use(a.edge, true), seam && use(seam, true), b && use(b.edge, false), seam && use(seam, false)].filter(Boolean);
    faces.push(put(`ADVANCED_FACE('',(${put(`FACE_BOUND('',${put(`EDGE_LOOP('',(${edges}))`)},.T.)`)}),${surface},.${z === z0 || out ? "T" : "F"}.)`));
  });
  put(`MANIFOLD_SOLID_BREP('',${put(`CLOSED_SHELL('',(${faces}))`)})`);
  const units = ["LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.)", "NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.)"].map((u) => put(`(${u})`));
  put(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${units}))REPRESENTATION_CONTEXT('',''))`);
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

// The flat top of a plate as a free-form face between four poles at this height, which reach this far over its edge.
// With a weight for the last pole it is written as programs write a face with weights.
function freeTop(text, height = 5, over = 0, weight) {
  const [surface, id] = [...text.matchAll(/#(\d+)=PLANE\('',#\d+\);/g)].at(-1), corners = [[-over, -over], [-over, 40 + over], [60 + over, -over], [60 + over, 40 + over]];
  const poles = "((#900001,#900002),(#900003,#900004)),.PLANE_SURF.,.F.,.F.,.F.", knots = "(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.";
  const written = weight === undefined ? `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,${poles},${knots})`
    : `(BOUNDED_SURFACE()B_SPLINE_SURFACE(1,1,${poles})B_SPLINE_SURFACE_WITH_KNOTS(${knots})GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE(((1.,1.),(1.,${weight})))REPRESENTATION_ITEM('')SURFACE())`;
  return add(edit(text, surface, `#${id}=${written};`), corners.map((at, i) => point(900001 + i, [...at, height])).join(""));
}

// The circles of a file about the opposite axis, with their edges the other way along them. These are the same edges.
const otherWay = (text) => [...text.matchAll(/#(\d+)=CIRCLE\('',#(\d+),/g)].reduce((all, [, circle, placement]) => {
  const [, axis] = all.match(new RegExp(`#${placement}=AXIS2_PLACEMENT_3D\\('',#\\d+,#(\\d+),`));
  const about = edit(all, new RegExp(`(#${axis}=DIRECTION\\('',\\()([^)]*)`), (_, start, d) => start + d.split(",").map((v) => (-v).toFixed(9)));
  return edit(about, new RegExp(`(EDGE_CURVE\\('',#\\d+,#\\d+,#${circle},\\.)T`), "$1F");
}, text);
// The last plane of a plate is its top. This writes it from another point, with these directions.
const top = (text) => [...text.matchAll(/#(\d+)=PLANE\('',#\d+\);/g)].at(-1);
const otherTop = (text, z, x) => add(edit(text, top(text)[0], `#${top(text)[1]}=PLANE('',#900001);`),
  `#900001=AXIS2_PLACEMENT_3D('',#900002,#900003,#900004);${point(900002, [7, -3, 5])}#900003=DIRECTION('',(${z}));#900004=DIRECTION('',(${x}));`);

const plain = plate([around, hole(20, 20, 3.4)]), walls = [0, 1, 2, 3], round = [4, 5], low = 6, high = 7;

test("a solid that a program wrote or split in another way is the same", () => {
  assert.equal(compare(plain, plain), "same");
  // A wall cut in two, with a corner in the middle of the edges above and below it.
  assert.equal(compare(plain, plate([[[0, 0], [25, 0], [60, 0], [60, 40], [0, 40]], hole(20, 20, 3.4)])), "same");
  // The wall of a hole as one face that meets itself, as two halves and as four quarters.
  const whole = plate([around, [[21.7, 20, 20, 20]]]), quarters = plate([around, [[21.7, 20, 20, 20], [20, 18.3, 20, 20], [18.3, 20, 20, 20], [20, 21.7, 20, 20]]]);
  for (const [old, now] of [[plain, whole], [whole, plain], [plain, quarters], [quarters, whole]]) assert.equal(compare(old, now), "same");
  // A plane that starts elsewhere with another x direction, and one that looks into the plate from a face the other way round.
  assert.equal(compare(plain, otherTop(plain, "0.,0.,1.", "0.6,0.8,0.")), "same");
  const inward = otherTop(plain, "0.,0.,-1.", "0.,1.,0.");
  assert.equal(compare(plain, edit(inward, new RegExp(`(,#${top(plain)[1]}),\\.T\\.\\)`), "$1,.F.)")), "same");
  assert.equal(compare(plain, otherWay(plain)), "same");
  // A wall in three pieces that do not look quite the same way, as one program writes them: each is like the middle
  // one, and the outer two are not like each other. In whatever order, they are one surface.
  const pieces = (...tilts) => {
    let n = 0;
    return edit(plate([[[0, 0], [20, 0], [40, 0], [60, 0], [60, 40], [0, 40]], hole(20, 20, 3.4)]), /DIRECTION\('',\(0\.000000000,-1\.000000000,0\.000000000\)\)/g,
      (direction) => (++n > 2 && n < 6 ? `DIRECTION('',(${tilts[n - 3].toFixed(9)},-1.,0.))` : direction));
  };
  for (const tilts of [[-7e-6, 0, 7e-6], [7e-6, 0, -7e-6], [0, 7e-6, -7e-6], [7e-6, -7e-6, 0]]) {
    assert.equal(compare(pieces(...tilts), pieces(...tilts)), "same");
    assert.equal(compare(pieces(...tilts), plain), "same");
    assert.equal(compare(plain, pieces(...tilts.reverse())), "same");
  }
  // Other application protocols, inches and degrees.
  for (const schema of ["CONFIG_CONTROL_DESIGN", "AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }"]) assert.equal(compare(plain, edit(plain, "AUTOMOTIVE_DESIGN", schema)), "same");
  assert.equal(compare(plain, inches(plain)), "same");
  assert.equal(compare(inches(plain, true), plain), "same");
  // Two exports of one assembly by the kernel, as AP214 and as AP242.
  const [old, now] = ["base", "head"].map((side) => solids(readFileSync(new URL(`../../fixtures/controlled/c02_reexport_ap242/${side}.step`, import.meta.url), "utf8")));
  assert.equal(old.length, 10);
  assert.deepEqual(old.map((solid, i) => compareFaces(skinsOf(solid), skinsOf(now[i]))), old.map(() => "same"));
});

test("a small edit is a change, with the faces that differ", () => {
  const changed = (now, old, mine = old) => assert.deepEqual(compare(plain, now), { changed: [old, mine] });
  // A hole of 3.4 mm that moved by 0.01 mm: its wall, and the faces that it ends in.
  changed(plate([around, hole(20.01, 20, 3.4)]), [...round, low, high]);
  changed(plate([around, hole(20, 20, 3.42)]), [...round, low, high]);
  // A plate that is 0.005 mm thicker: all but its bottom.
  changed(plate([around, hole(20, 20, 3.4)], 5.005), [...walls, ...round, high]);
  changed(inches(plate([around, hole(20, 20, 3.4)], 5.005)), [...walls, ...round, high]);
  // A hole that is gone: the plate without it has no edge that the old one has not.
  changed(plate([around]), [...round, low, high], []);
  assert.deepEqual(compare(plate([around]), plain), { changed: [[], [...round, low, high]] });
  // The top the other way round is another solid.
  changed(otherTop(plain, "0.,0.,-1.", "0.,1.,0."), [high]);
  // Half a thousandth of a millimetre is what two exports of one part can differ by.
  assert.equal(compare(plain, plate([around, hole(20.0005, 20, 3.4)])), "same");
});

test("an edit that moves no surface shows in the outlines", () => {
  // Three openings whose walls lie in the same planes. One of them gets longer: no plane is new and none is gone.
  const box = (x, y, wide, long) => [[x, y], [x, y + long], [x + wide, y + long], [x + wide, y]];
  const others = [box(30, 10, 10, 20), box(45, 5, 10, 15)], old = plate([around, box(10, 10, 10, 10), ...others]), now = plate([around, box(10, 10, 10, 20), ...others]);
  // Its two long walls, the wall at its end, which lies in another plane now, and the bottom and the top.
  assert.deepEqual(compare(old, now), { changed: [[5, 6, 7, 16, 17], [5, 6, 7, 16, 17]] });
});

// One flat face with these edges, and two more that hold it in place. An edge is [from, to] on a line, or
// [centre, radius, from, to] in degrees against the clock about z, or with the clock when "back" follows.
let edges = 0;
const flat = (...outline) => [[0, 0, 1], [0, 1, 0], [1, 0, 0]].map((axis, i) => ({
  shape: { kind: "PLANE", at: [0, 0, 0], axis, sizes: [] }, corners: [],
  face: { surface: [], inner: false, edges: i ? [] : outline.map(([a, b, from, to, back]) => {
    const at = (angle) => [a[0] + b * Math.cos((angle * Math.PI) / 180), a[1] + b * Math.sin((angle * Math.PI) / 180), 0];
    return from === undefined ? { id: ++edges, ends: [a, b], along: () => [], on: "line" } : { id: ++edges, ends: [at(from), at(to)], along: () => [], on: { at: a, axis: [0, 0, back ? -1 : 1], radius: b } };
  }) },
}));
// Which of the two has a stretch of edge that the other has not.
const mine = [[0], []], theirs = [[], [0]], both = [[0], [0]];
const differs = (old, now, sides) => assert.deepEqual(compareFaces(flat(...old), flat(...now)), { changed: sides });
const same = (old, now) => assert.equal(compareFaces(flat(...old), flat(...now)), "same");

test("a line of an outline is the same however it is cut, and not when a stretch is missing", () => {
  const whole = [[0, 0, 0], [10, 0, 0]], cut = [[[0, 0, 0], [4, 0, 0]], [[4, 0, 0], [10, 0, 0]]];
  same([whole], cut);
  same(cut, [whole]);
  // Two faces of the surface meet in an edge that is no outline.
  same([whole], [whole, [[3, 5, 0], [3, 9, 0]], [[3, 9, 0], [3, 5, 0]]]);
  differs([whole], [[[0, 0, 0], [9.99, 0, 0]]], mine);
  differs([whole], [cut[0], [[4.01, 0, 0], [10, 0, 0]]], mine);
  differs([[[0, 0, 0], [9.99, 0, 0]]], cut, theirs);
  differs([whole], [[[0, 0.01, 0], [10, 0.01, 0]]], both);
  differs([whole], [whole, [[3, 5, 0], [3, 9, 0]]], theirs);
  // A corner that two files write less than 0.001 mm apart is one corner, also beside the line, where a short edge
  // points elsewhere. Further apart it is a stretch that one of them has not.
  same([whole], [[[0, 0, 0], [3.9992, 0, 0]], cut[1]]);
  differs([whole], [[[0, 0, 0], [3.9985, 0, 0]], cut[1]], mine);
  same([[[0, 0, 0], [0.004, 0.0015, 0]], [[0.004, 0.0015, 0], [10, 0, 0]]], [whole]);
  // The face on the other side of the line is not written like that by any program that writes the rest alike.
  assert.deepEqual(compareFaces(flat(whole), flat([whole[1], whole[0]])), { unknown: "edges that run the other way" });
});

test("a solid of which no face stayed may lie elsewhere as a whole", () => {
  // Three flat faces that hold each other, each with one edge. The edges get shorter on one face, on two and on all.
  const edge = (to, i) => ({ id: ++edges, ends: [[0, 0, 0], i < 2 ? [to, 0, 0] : [0, to, 0]], along: () => [], on: "line" });
  const three = (...ends) => flat().map((skin, i) => ({ ...skin, face: { ...skin.face, edges: [edge(ends[i], i)] } }));
  assert.equal(compareFaces(three(10, 10, 10), three(10, 10, 10)), "same");
  assert.deepEqual(compareFaces(three(10, 10, 10), three(10, 9, 10)), { changed: [[1], []] });
  assert.deepEqual(compareFaces(three(9, 9, 10), three(10, 10, 10)), { changed: [[], [0, 1]] });
  assert.deepEqual(compareFaces(three(10, 10, 10), three(9, 9, 9)), { unknown: "no faces that stayed where they were" });
  assert.deepEqual(compareFaces(three(9, 9, 9), three(10, 10, 10)), { unknown: "no faces that stayed where they were" });
});

test("a curve of an outline that is no line and no circle is the same as it is written", () => {
  const bent = (id, height, a = [0, 0, 0], b = [10, 0, 0]) => ({ id, ends: [a, b], along: () => [[2.5, 0.75 * height, 0], [5, height, 0]] });
  const side = (...outline) => flat().map((skin, i) => (i ? skin : { ...skin, face: { ...skin.face, edges: outline } }));
  const other = { unknown: "curved edges that the files write in another way" };
  assert.equal(compareFaces(side(bent(1, 2)), side(bent(2, 2))), "same");
  assert.equal(compareFaces(side(bent(1, 2)), side(bent(2, 2.001))), "same");
  assert.deepEqual(compareFaces(side(bent(1, 2)), side(bent(2, 2.2))), other);
  assert.deepEqual(compareFaces(side(bent(1, 2)), side(bent(2, 2, [10, 0, 0], [0, 0, 0]))), other);
  assert.deepEqual(compareFaces(side(bent(1, 2)), side()), other);
  // Between two faces of the surface the edge is there twice, and is no outline.
  assert.equal(compareFaces(side(bent(1, 2), bent(1, 2, [10, 0, 0], [0, 0, 0])), side()), "same");
  assert.deepEqual(compareFaces(side(bent(1, 2), bent(2, 2, [10, 0, 0], [0, 0, 0])), side()), other);
  // A corner where such a curve ends can lie a little elsewhere in each file, as where a flat face touches a round
  // one. The line that ends there is then another line, and that is no change. A line far from it still is one.
  const hook = (id, from) => ({ id, ends: [from, [12, 3, 0]], along: () => [[11, 1, 0], [11.5, 2, 0]] }), line = (id, a, b) => ({ id, ends: [a, b], along: () => [], on: "line" });
  const touching = (corner, far) => side(line(1, [0, 0, 0], corner), hook(2, corner), line(3, [0, 5, 0], [far, 5, 0]));
  assert.equal(compareFaces(touching([10, 0, 0], 3), touching([10, 0, 0], 3)), "same");
  assert.deepEqual(compareFaces(touching([10, 0, 0], 3), touching([10.004, 0.003, 0], 3)), other);
  assert.deepEqual(compareFaces(touching([10, 0, 0], 3), touching([10.004, 0.003, 0], 2.9)), { changed: [[0], []] });
  // A circle that does not go through the ends of its edge says nothing about the way between them.
  const off = (id, from, to) => ({ id, ends: [from, to].map((angle) => [5 + 3 * Math.cos(angle), 5 + 3 * Math.sin(angle), 0]), along: () => [], on: { at: [5, 5, 1], axis: [0, 0, 1], radius: Math.hypot(3, 1) } });
  assert.equal(compareFaces(side(off(1, 0, 1)), side(off(2, 0, 1))), "same");
  assert.deepEqual(compareFaces(side(off(1, 0, 1)), side(off(2, 0, 0.5), off(3, 0.5, 1))), other);
  // A curve that cannot be read is never the same.
  const unread = (id) => ({ ...bent(id, 2), along: () => undefined });
  assert.deepEqual(compareFaces(side(unread(1)), side(unread(2))), { unknown: "curved edges that could not be read" });
});

test("an arc of an outline is the same however it is cut, and not when a stretch is missing", () => {
  const c = [5, 5, 0];
  // Wherever the angles of a circle are counted from, some of these arcs go across that place.
  for (let from = 0; from < 360; from += 30) {
    const whole = [c, 3, from, from + 80], cut = [[c, 3, from, from + 30], [c, 3, from + 30, from + 80]];
    same([whole], cut);
    same(cut, [whole]);
    same([whole], [[c, 3.001, from, from + 80]]);
    differs([whole], [[c, 3, from, from + 79]], mine);
    differs([[c, 3, from + 1, from + 80]], cut, theirs);
    differs([whole], [[c, 3.01, from, from + 80]], both);
    differs([whole], [[[5.01, 5, 0], 3, from, from + 80]], both);
    // The rest of the circle has the same ends.
    differs([whole], [[c, 3, from + 80, from + 360]], both);
    assert.deepEqual(compareFaces(flat(whole), flat([c, 3, from + 80, from, true])), { unknown: "edges that run the other way" });
  }
});

test("a full circle is the same as its parts, wherever they start", () => {
  const c = [5, 5, 0], whole = [c, 3, 0, 360];
  for (let from = 0; from < 360; from += 45) {
    same([whole], [[c, 3, from, from + 360]]);
    same([whole], [[c, 3, from, from + 180], [c, 3, from + 180, from + 360]]);
    same([[c, 3, from, from + 360, true]], [[c, 3, 90, 450, true]]);
    differs([whole], [[c, 3, from, from + 359]], mine);
    differs([[c, 3, from, from + 180]], [whole], theirs);
    differs([whole], [[[5, 5.01, 0], 3, from, from + 360]], both);
  }
});

const cone = (top) => turnedPart([[0, 0], [10, 0], [top, 8], [0, 8]]), rounded = (r) => turnedPart([[0, 0], [10, 0], [10, 8 - r], [10 - r, 8, r], [0, 8]]);

test("a cone and a torus in inches are the same, and not after an edit", () => {
  // A turned part has no flat faces that keep it from lying elsewhere, so its edit is not known for certain.
  const loose = { unknown: "no faces that stayed where they were" };
  assert.equal(solids(cone(6))[0].faces.length, 3);
  for (const degrees of [false, true]) {
    assert.equal(compare(cone(6), inches(cone(6), degrees)), "same");
    assert.equal(compare(inches(cone(6), degrees), cone(6)), "same");
    assert.deepEqual(compare(inches(cone(6), degrees), cone(6.01)), loose);
    assert.deepEqual(compare(cone(6), inches(cone(6.01), degrees)), loose);
  }
  // The same cone written from its wide end, and then with another angle.
  const [, placement] = cone(6).match(/CONICAL_SURFACE\('',#(\d+),/), [, start] = cone(6).match(new RegExp(`#${placement}=AXIS2_PLACEMENT_3D\\('',#(\\d+),`));
  const below = edit(edit(cone(6), new RegExp(`(#${start}=CARTESIAN_POINT\\('',\\()[^)]*`), (_, head) => head + "0.,0.,0."), /(CONICAL_SURFACE\('',#\d+,)[\d.]+/, (_, head) => head + "10.");
  assert.equal(compare(cone(6), below), "same");
  assert.equal(compare(inches(below, true), cone(6)), "same");
  assert.deepEqual(compare(cone(6), edit(below, /(CONICAL_SURFACE\('',#\d+,10\.,)[\d.]+/, (_, head) => head + "0.47")), loose);
  assert.equal(solids(rounded(2))[0].faces.length, 4);
  assert.equal(compare(rounded(2), inches(rounded(2))), "same");
  assert.equal(compare(inches(rounded(2)), inches(rounded(2), true)), "same");
  assert.deepEqual(compare(rounded(2), inches(rounded(2.01))), loose);
  // A cone without a slope lies nowhere. It is the same as it is written, and never a change.
  const flatCone = (text) => edit(text, /(CONICAL_SURFACE\('',#\d+,[\d.]+,)[\d.]+/, (_, head) => head + "0.");
  assert.equal(compare(flatCone(cone(6)), flatCone(cone(6))), "same");
  assert.deepEqual(compare(flatCone(cone(6)), flatCone(cone(6.01))), { unknown: "free-form faces that the files write in another way" });
  // On a plate that holds them, the faces are known: a cone and a rounding in place of the wall of a hole.
  const sunk = (text, surface) => edit(text, /CYLINDRICAL_SURFACE\('',(#\d+),[\d.]+\)/, (_, at) => surface(at));
  const [taper, wider, ring, thicker] = [["CONICAL", "1.7,0.3"], ["CONICAL", "1.7,0.301"], ["TOROIDAL", "1.7,0.5"], ["TOROIDAL", "1.7,0.503"]].map(([kind, sizes]) => sunk(plain, (at) => `${kind}_SURFACE('',${at},${sizes})`));
  for (const [old, now] of [[taper, wider], [ring, thicker]]) {
    assert.equal(compare(old, inches(old)), "same");
    assert.deepEqual(compare(old, inches(now)), { changed: [[4], [4]] });
  }
});

test("where a free-form face is written in another way, nothing next to it is known", () => {
  const free = { unknown: "free-form faces that the files write in another way" };
  assert.equal(compare(freeTop(plain), freeTop(plain)), "same");
  // The same flat top between poles that lie further out, and one that is 0.005 mm higher with the walls that reach it.
  assert.deepEqual(compare(freeTop(plain), freeTop(plain, 5, 10)), free);
  assert.deepEqual(compare(freeTop(plain), freeTop(plate([around, hole(20, 20, 3.4)], 5.005), 5.005)), free);
  assert.deepEqual(compare(plain, freeTop(plain)), free);
  // A hole that moved ends in that top, but also in the bottom, which is far from it: a change, without the top.
  assert.deepEqual(compare(freeTop(plain), freeTop(plate([around, hole(20.01, 20, 3.4)]), 5, 10)), { changed: [[...round, low], [...round, low]] });
  // With weights too, unless one of them is negative: then the face does not lie between its poles.
  const edited = plate([around, hole(20.01, 20, 3.4)]);
  assert.deepEqual(compare(freeTop(plain, 5, 0, 2), freeTop(edited, 5, 10, 2)), { changed: [[...round, low], [...round, low]] });
  assert.deepEqual(compare(freeTop(plain, 5, 0, -2), freeTop(edited, 5, 10, -2)), free);
  // A surface that is written with other things than poles lies anywhere.
  const offset = (text) => add(edit(text, top(text)[0], `#${top(text)[1]}=OFFSET_SURFACE('',#900001,1.,.F.);`), `#900001=PLANE('',#900002);#900002=AXIS2_PLACEMENT_3D('',#900003,#900004,#900005);${point(900003, [0, 0, 4])}#900004=DIRECTION('',(0.,0.,1.));#900005=DIRECTION('',(1.,0.,0.));`);
  assert.equal(compare(offset(plain), offset(plain)), "same");
  assert.deepEqual(compare(offset(plain), edit(offset(plate([around, hole(20.01, 20, 3.4)])), "#900001,1.,", "#900001,1.5,")), free);
  // Its numbers are in the unit of the file: one inch above the plane is not one millimetre above it.
  assert.deepEqual(compare(offset(plain), edit(inches(offset(plain)), /(OFFSET_SURFACE\('',#\d+,)[\d.]+/, (_, head) => head + "1.")), free);
  // And a file that does not say its unit has no solid to compare.
  assert.deepEqual(solids(edit(plain, "SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT(.DECA.,.METRE.)")), []);
});

test("a free-form face with another outline may have its rest written in another way", () => {
  // A free-form face between four poles, a flat face far above it, and one that lies in the box of the poles.
  const patch = (...outline) => ({ ...flat(...outline)[0], shape: undefined, face: { ...flat(...outline)[0].face, surface: [".T.", "B_SPLINE_SURFACE_WITH_KNOTS", 1, 1, [0, 0, 0], [0, 10, 0], [10, 0, 0], [10, 10, 0], 2, 2, 2, 2, 0, 1, 0, 1] } });
  const level = (z, ...outline) => ({ ...flat(...outline)[0], shape: { kind: "PLANE", at: [0, 0, z], axis: [0, 0, 1], sizes: [] } });
  const whole = [[0, 0, 0], [10, 0, 0]], less = [[0, 0, 0], [9, 0, 0]], above = (z, to) => [[0, 0, z], [to, 0, z]];
  const solid = (...skins) => [...flat(), ...skins], other = { unknown: "free-form faces with another outline" };
  assert.equal(compareFaces(solid(patch(whole)), solid(patch(whole))), "same");
  assert.deepEqual(compareFaces(solid(patch(whole)), solid(patch(less))), other);
  assert.deepEqual(compareFaces(solid(patch(whole), level(0.01, above(0.01, 10))), solid(patch(less), level(0.01, above(0.01, 9)))), other);
  assert.deepEqual(compareFaces(solid(patch(whole), level(50, above(50, 10))), solid(patch(less), level(50, above(50, 9)))), { changed: [[4], []] });
});

test("an edge on another curve than a line or a circle is only the same as it is written", () => {
  // The edge at one corner of the plate as a curve with poles that lies on its line, in two ways, and one that leaves it.
  const [edge, id, ends] = plain.match(/#(\d+)=EDGE_CURVE\('',(#\d+,#\d+),#\d+,\.T\.\);/);
  const corner = (ref) => plain.match(new RegExp(`${plain.match(new RegExp(`${ref}=VERTEX_POINT\\('',(#\\d+)`))[1]}=CARTESIAN_POINT\\('',\\(([^)]*)`))[1].split(",").map(Number);
  const [a, b] = ends.split(",").map(corner), between = (part, aside = 0) => a.map((v, i) => v + part * (b[i] - v) + (i === 1 ? aside : 0));
  const curved = (...poles) => add(edit(plain, edge, `#${id}=EDGE_CURVE('',${ends},#900010,.T.);`),
    `#900010=B_SPLINE_CURVE_WITH_KNOTS('',${poles.length - 1},(${poles.map((_, i) => `#${900011 + i}`)}),.UNSPECIFIED.,.F.,.F.,(${poles.length},${poles.length}),(0.,1.),.UNSPECIFIED.);` + poles.map((at, i) => point(900011 + i, at)).join(""));
  const straight = curved(a, between(0.5), b), other = { unknown: "curved edges that the files write in another way" };
  assert.equal(compare(straight, curved(a, between(1 / 3), between(2 / 3), b)), "same");
  assert.deepEqual(compare(plain, straight), other);
  assert.deepEqual(compare(straight, curved(a, between(0.5, 4), b)), other);
  // A hole that moved far from that edge is still a change.
  const moved = (text) => text.replaceAll("20.000000000,20.000000000", "20.010000000,20.000000000").replaceAll("21.700000000,20.000000000", "21.710000000,20.000000000").replaceAll("18.300000000,20.000000000", "18.310000000,20.000000000");
  assert.deepEqual(compare(straight, moved(curved(a, between(0.5, 4), b))), { changed: [[...round, low, high], [...round, low, high]] });
});

test("a solid that lies elsewhere in its file is laid on the other one first", () => {
  // The same plate a quarter of a turn further and moved. Its first wall is a line that was drawn out upwards.
  const far = (outline) => at(outline, (x, y) => [3 - y, 5 + x]), pose = { x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1], at: [3, 5, 0] };
  const swept = (text, from, along) => add(edit(text, /PLANE\('',#\d+\)/, "SURFACE_OF_LINEAR_EXTRUSION('',#900001,#900005)"),
    `#900001=LINE('',#900002,#900003);${point(900002, from)}#900003=VECTOR('',#900004,1.);#900004=DIRECTION('',(${along}));#900005=VECTOR('',#900006,1.);#900006=DIRECTION('',(0.,0.,1.));`);
  const there = (x) => swept(plate([far(around), far(hole(x, 20, 3.4))]), [3, 5, 0], "-1.,0.,0.");
  const [old, now, edited] = [swept(plain, [0, 0, 0], "0.,1.,0."), there(20), there(20.01)].map((text) => solids(text)[0]);
  assert.equal(compareFaces(skinsOf(old, pose), skinsOf(now)), "same");
  assert.deepEqual(compareFaces(skinsOf(old), skinsOf(now)), { unknown: "free-form faces that the files write in another way" });
  assert.deepEqual(compareFaces(skinsOf(old, pose), skinsOf(edited)), { changed: [[...round, low, high], [...round, low, high]] });
});

// A part as the kernel would draw it: every corner of the solid is a node of three faces.
const drawn = (solid) => ({ positions: new Float32Array(solid.corners.flatMap((p) => [...p, ...p, ...p])), index: new Uint32Array(0), faces: solid.faces.length });
const look = (old, now, a = drawn(solids(old)[0]), b = drawn(solids(now)[0])) => exactFaces(solidsOf(strToU8(old), strToU8(now)))(a, b, [0, 0, 0]);
// A plate away from the planes through the origin, with these outlines, and the same plate written from another
// point, a quarter of a turn further.
const raised = (...outlines) => plate(outlines.map((outline) => at(outline, (x, y) => [x + 1, y + 2])), 6, 1);
const elsewhere = (first, ...outlines) => plate(outlines.map((outline) => at(outline, (x, y) => [7 - y, 5 + x])), 6, 1, first);

test("the second look takes a part that was written or split in another way for the same", () => {
  const old = raised(around, hole(20, 20, 3.4)), cut = raised([[0, 0], [25, 0], [60, 0], [60, 40], [0, 40]], [[21.7, 20, 20, 20]]);
  for (const now of [old, cut, otherWay(old), inches(old), inches(cut, true)]) assert.equal(look(old, now), "here");
  assert.equal(look(cut, old), "here");
  assert.equal(look(inches(old), cut), "here");
  // Written from another point, the plate is compared where the old one lies.
  const there = (x) => elsewhere(0, around, hole(x, 20, 3.4)), edited = raised(around, hole(20.01, 20, 3.4));
  assert.equal(look(old, there(20), drawn(solids(old)[0]), drawn(solids(old)[0])), "here");
  assert.equal(look(there(20), old, drawn(solids(old)[0]), drawn(solids(old)[0])), "here");
  assert.equal(look(old, there(20.01), drawn(solids(old)[0]), drawn(solids(edited)[0])), undefined);
  // An edit keeps the corners of the plate, and one in the height does not.
  for (const now of [raised(around, hole(20.01, 20, 3.4)), raised(around, hole(20, 20, 3.42)), raised(around), plate([at(around, (x, y) => [x + 1, y + 2])], 6.005, 1)]) assert.equal(look(old, now), undefined);
});

test("two solids that share all corners are not told apart by them", () => {
  // A slot with round ends, and one with ends that bend into it: the same corners, and as many faces.
  const slot = (left) => [[20, 15], [20, 25, 20, 20, left], [40, 25], [40, 15, 40, 20, left]], one = raised(around, slot(false));
  const with2 = (text, second) => edit(text, /ENDSEC;\s*END-ISO/, (end) => second.match(/DATA;\n([^]*?)ENDSEC/)[1] + end);
  const both = with2(one, plate([at(around, (x, y) => [x + 1, y + 2]), at(slot(true), (x, y) => [x + 1, y + 2])], 6, 1, 100000)), [out, into] = solids(both);
  assert.deepEqual(out.corners, into.corners);
  assert.equal(out.faces.length, into.faces.length);
  assert.equal(look(one, one), "here");
  assert.equal(look(both, both, drawn(out), drawn(out)), undefined);
  assert.equal(look(one, both), undefined);
  assert.equal(look(both, one), undefined);
  // The same solid twice in a file is one shape: with a wall cut in two, and written from another point, as a
  // file has each screw of one kind. The other slot from another point is not.
  const cut = plate([[[1, 2], [25, 2], [61, 2], [61, 42], [1, 42]], at(slot(false), (x, y) => [x + 1, y + 2])], 6, 1, 100000);
  for (const twice of [with2(one, cut), with2(one, elsewhere(100000, around, slot(false)))]) {
    assert.equal(solids(twice).length, 2);
    assert.equal(look(twice, twice), "here");
    assert.equal(look(one, twice), "here");
  }
  const mixed = with2(one, elsewhere(100000, around, slot(true)));
  assert.equal(look(mixed, mixed), undefined);
  assert.equal(look(mixed, one), undefined);
});
