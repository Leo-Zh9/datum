import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import occt from "occt-import-js";
import { OCCT_PARAMS } from "../src/approx/flatten.ts";
import { budget, counted, MB, stepCounts } from "../src/formats/budget.ts";
import { together } from "../src/formats/limits.ts";
import { freshWhenFull, model } from "../src/formats/model.ts";

const bytes = (text) => new Uint8Array(Buffer.from(text, "latin1"));
const laptop = { memory: 8, touch: false, touches: 0, apple: false }, phone = { memory: 4, touch: true, touches: 5, apple: false };
const iphone = { memory: undefined, touch: true, touches: 5, apple: true };
// A STEP file as the budget sees it: its size, its faces and its records.
const step = (mb, faces, records = 40 * faces, kernel = 30 + 0.1 * faces + 0.0004 * records) => ({ type: "step", mb, faces, kernel, low: Math.max(30, 0.75 * kernel) });
const sized = (type, mb) => ({ type, mb, kernel: 30 + (type === "brep" ? 120 : 30) * mb, low: 30 + 4 * mb });
const split = "Export the changed subassembly from both revisions";

// One sphere with a radius of 10 m, as a CAD program writes it. The kernel takes 2 GB for it.
const sphere = bytes(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Open CASCADE Model'),'2;1');
FILE_NAME('Open CASCADE Shape Model','2026-12-24T11:16:20',('Author'),('Open CASCADE'),'Open CASCADE STEP processor 8.0','Open CASCADE 8.0','Unknown');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#1 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);
#2 = APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#3 = SHAPE_DEFINITION_REPRESENTATION(#4,#10);
#4 = PRODUCT_DEFINITION_SHAPE('','',#5);
#5 = PRODUCT_DEFINITION('design','',#6,#9);
#6 = PRODUCT_DEFINITION_FORMATION('','',#7);
#7 = PRODUCT('Open CASCADE STEP translator 8.0 1','Open CASCADE STEP translator 8.0 1','',(#8));
#8 = PRODUCT_CONTEXT('',#2,'mechanical');
#9 = PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');
#10 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11,#15),#27);
#11 = AXIS2_PLACEMENT_3D('',#12,#13,#14);
#12 = CARTESIAN_POINT('',(0.,0.,0.));
#13 = DIRECTION('',(0.,0.,1.));
#14 = DIRECTION('',(1.,0.,-0.));
#15 = MANIFOLD_SOLID_BREP('',#16);
#16 = CLOSED_SHELL('',(#17));
#17 = ADVANCED_FACE('',(#18),#22,.T.);
#18 = FACE_BOUND('',#19,.T.);
#19 = VERTEX_LOOP('',#20);
#20 = VERTEX_POINT('',#21);
#21 = CARTESIAN_POINT('',(6.123233995737E-13,-1.499759782662E-28,-1.E+04));
#22 = SPHERICAL_SURFACE('',#23,1.E+04);
#23 = AXIS2_PLACEMENT_3D('',#24,#25,#26);
#24 = CARTESIAN_POINT('',(0.,0.,0.));
#25 = DIRECTION('',(0.,0.,1.));
#26 = DIRECTION('',(1.,0.,0.));
#27 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#31)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#28,#29,#30)) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY') );
#28 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#29 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#30 = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );
#31 = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#28,'distance_accuracy_value','confusion accuracy');
#32 = PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#7));
ENDSEC;
END-ISO-10303-21;
`);

test("the faces and the records of a STEP file are counted in its text", () => {
  assert.deepEqual(stepCounts(sphere), { records: 32, faces: 1 });
  const text = "DATA;\n#1=ADVANCED_FACE('',(#2),#3,.T.);#2 = FACE_SURFACE ('a=b',(#4,#1),#5,.F.);\r\n#3\n =\n ADVANCED_FACE('#9=ADVANCED_FACE(',(#2),#3,.T.);\n#4=FACE_BOUND('',#6,.T.);\n#5=(ADVANCED_FACE()PLANE());\n9=PLANE('');\n# =PLANE('');\n";
  assert.deepEqual(stepCounts(bytes(text)), { records: 6, faces: 4 }); // one of each is inside a name, which is rare
  assert.deepEqual(stepCounts(bytes("")), { records: 0, faces: 0 });
  assert.deepEqual(stepCounts(bytes("=")), { records: 0, faces: 0 });
  const file = counted({ name: "Ball.STEP", bytes: sphere });
  assert.deepEqual({ ...file, mb: +file.mb.toFixed(4), kernel: +file.kernel.toFixed(4) }, { type: "step", mb: 0.002, faces: 1, kernel: 30.1128, low: 30 });
  assert.deepEqual(counted({ name: "a.stp", bytes: bytes(text.repeat(2000)) }).low, 0.75 * (30 + 800 + 4.8));
  // IGES and BREP by their size, and nothing for files that the kernel does not read.
  for (const [name, mb] of [["part.igs", 2], ["part.IGES", 0.5], ["part.brep", 1]]) assert.deepEqual(counted({ name, bytes: new Uint8Array(mb * MB) }), sized(name.split(".")[1].toLowerCase(), mb));
  assert.deepEqual(counted({ name: "part.stl", bytes: new Uint8Array(MB) }), { type: "stl", mb: 1, kernel: 0, low: 0 });
});

test("the kernel takes what the estimate says for the STEP files of this repository", async () => {
  const folders = ["../../fixtures/controlled/", "../../fixtures/interference/", "../../examples/", "../public/samples/"].map((path) => new URL(path, import.meta.url));
  const files = folders.flatMap((folder) => readdirSync(folder, { recursive: true }).filter((name) => /\.ste?p$/i.test(name)).map((name) => new URL(name, folder)));
  assert.ok(files.length >= 40);
  const seen = new Set();
  for (const url of files) {
    const data = new Uint8Array(readFileSync(url)), { kernel } = counted({ name: "a.step", bytes: data }), key = data.length + ":" + kernel;
    if (seen.has(key)) continue; // the same part again
    seen.add(key);
    const api = await occt();
    assert.ok(api.ReadStepFile(data, OCCT_PARAMS).success, url.pathname);
    const ratio = api.HEAP8.length / MB / kernel;
    assert.ok(ratio >= 0.6 && ratio <= 1.15, `${url.pathname}: ${ratio.toFixed(2)} of ${kernel.toFixed(0)} MB`);
  }
  assert.ok(seen.size >= 20);
});

test("public STEP files up to 70 MB take what the estimate says, and stay inside their budget", () => {
  // The faces and the records of each file, its MB, and the MB of this kernel after reading it.
  const measured = {
    "KiCad, SMA connector": [137, 4520, 0.2, 29], "KiCad, USB Micro-B socket": [484, 19939, 0.9, 86], "Ploopy trackball, top": [470, 100460, 8.6, 103],
    "Framework mainboard, printable case": [1641, 53082, 2.3, 213], "DoomCube, frame": [2332, 143253, 11, 307], "Voron Clockwork 2": [2818, 102605, 6.1, 368],
    "Jubilee, groovemount extruder": [3674, 162807, 14.4, 442], "Voron Tap R8": [4417, 156239, 9.4, 530], "Voron Stealthburner CW2": [7645, 355143, 24.8, 867],
    "Jubilee": [9770, 464205, 45.4, 1097], "Voron Stealthburner CW2.5": [14781, 588966, 37.7, 1600], "Voron Afterburner": [18499, 917080, 70.2, 1960],
  };
  const refused = [];
  for (const [name, [faces, records, mb, took]] of Object.entries(measured)) {
    const file = step(mb, faces, records), ratio = took / file.kernel;
    assert.ok(ratio >= 0.6 && ratio <= 1.15, `${name}: ${ratio.toFixed(2)}`);
    // Two revisions of it on a computer: the kernel stays below 85 % of what it may take.
    assert.ok(took <= 0.85 * budget(file, file, laptop).kernel, name);
    assert.ok(took <= 0.85 * budget(file, file, { ...laptop, memory: undefined }).kernel, name);
    // One that reports 4 GB gives half of them to a comparison.
    const plan = budget(file, file, { ...laptop, memory: 4 });
    if (plan.refuse) refused.push(name);
    else assert.ok(took <= plan.kernel, name);
  }
  assert.deepEqual(refused, ["Voron Stealthburner CW2.5", "Voron Afterburner"]);
});

test("a budget is the smallest of what the files need, a share of the device and a maximum", () => {
  const total = (old, now, device) => { const { kernel } = budget(old, now, device); return Math.round(kernel + 300 + 6 * (old.mb + now.mb)); };
  const small = counted({ name: "ball.step", bytes: sphere });
  // A file of 2 KB: one and a half times the 330 MB that such a comparison takes, whatever the device has.
  for (const device of [laptop, phone, { ...laptop, memory: undefined }, { ...laptop, memory: 1 }]) assert.equal(total(small, small, device), 495);
  assert.ok(budget(small, small, laptop).kernel < 200);
  assert.equal(total(small, small, { ...laptop, memory: 0.25 }), 450); // never less
  // Larger pairs: the device decides, where it has less than one and a half times what they should need.
  const large = step(20, 9000);
  assert.equal(total(large, large, laptop), 2421); // 1.5 times 1,614
  assert.equal(total(large, large, { ...laptop, memory: 4 }), 2000);
  const larger = step(40, 15000);
  assert.equal(total(larger, larger, laptop), 3500);
  assert.equal(total(larger, larger, { ...laptop, memory: undefined }), 3500); // Safari and Firefox do not say
  assert.equal(total(larger, larger, { ...laptop, memory: 32 }), 3500);
  const middle = step(5, 4000);
  assert.equal(total(middle, middle, laptop), 1281);
  assert.equal(total(middle, middle, { ...laptop, touches: 10 }), 1281); // a laptop with a touch screen
  assert.equal(total(middle, middle, { ...laptop, memory: 2 }), 1000);
  assert.equal(total(middle, middle, phone), 800);
  assert.equal(total(middle, middle, { ...phone, memory: 8 }), 800);
  assert.equal(total(middle, middle, { memory: undefined, touch: false, touches: 5, apple: false }), 800); // a tablet that says it is a computer
  // The larger file of a pair decides, and files that the kernel does not read have no budget yet.
  assert.equal(budget(small, large, laptop).kernel, budget(large, small, laptop).kernel);
  assert.equal(budget(counted({ name: "a.stl", bytes: sphere }), counted({ name: "b.obj", bytes: sphere }), phone), undefined);
});

test("a pair that cannot fit is refused before anything is started, and the sentence says why", () => {
  // 26,000 faces: the kernel cannot hold them on any device.
  const most = step(63, 26202, 977007), less = step(47, 14000);
  assert.deepEqual(budget(less, most, laptop), { refuse: `The new file has about 26,000 faces and needs about 3 GB of memory. The reader in the browser handles 2 GB. ${split}, or try the GitHub Action.` });
  assert.match(budget(most, less, phone).refuse, /^The old file has about 26,000 faces/);
  // A file that came through with 18,500 faces still starts.
  assert.equal(budget(step(70, 18499, 917080), step(70.5, 18673, 922948), laptop).refuse, undefined);
  // 1.7 GB on a device that gives 800 MB.
  const pair = [step(25, 11000), step(25, 11000)];
  assert.deepEqual(budget(...pair, phone), { refuse: `These files need about 1.9 GB of memory to compare, and a comparison on this device may use 800 MB. Nothing was started. ${split}, or use a computer.` });
  assert.equal(budget(...pair, { ...laptop, memory: 2 }).refuse, `These files need about 1.9 GB of memory to compare, and a comparison on this device may use 1 GB. Nothing was started. ${split}, or try the GitHub Action.`);
  assert.equal(budget(...pair, laptop).refuse, undefined);
  // The estimate can be a quarter too high, so a pair just above the line starts, and is stopped if it does need more.
  const near = [step(5, 4400), step(5, 4400)];
  assert.equal(budget(...near, phone).refuse, undefined);
  assert.equal(budget(...near, phone).stopped("new"), `Stopped: with the new file this comparison needs more than the 800 MB of memory that it may use on this device. Nothing was compared. ${split}, or use a computer.`);
  assert.equal(budget(...pair, { ...laptop, memory: 4 }).stopped("old"), `Stopped: with the old file this comparison needs more than the 2 GB of memory that it may use on this device. Nothing was compared. ${split}, or try the GitHub Action.`);
  // The Action reads IGES with the same kernel, so it is no way out. Little is known of what such a file needs, so
  // only a pair that cannot fit at its least is refused.
  const iges = sized("igs", 60);
  assert.equal(budget(iges, iges, { ...laptop, memory: 2 }).refuse, `These files need about 2.9 GB of memory to compare, and a comparison on this device may use 1 GB. Nothing was started. ${split}.`);
  assert.match(budget(iges, iges, phone).refuse, /may use 800 MB\. Nothing was started\. Export the changed subassembly from both revisions, or use a computer\.$/);
  assert.equal(budget(iges, iges, { ...laptop, memory: 4 }).refuse, undefined);
  // A computer does not help where it has no room either.
  const most3d = step(100, 22800);
  assert.equal(budget(most3d, most3d, laptop).refuse, `These files need about 4.2 GB of memory to compare, and a comparison on this device may use 3.5 GB. Nothing was started. ${split}, or try the GitHub Action.`);
  assert.match(budget(most3d, most3d, phone).refuse, /may use 800 MB\. Nothing was started\. Export the changed subassembly from both revisions, or try the GitHub Action\.$/);
});

test("a phone with Apple's engine starts what that engine held in 800 MB, and nothing that it took more for", () => {
  // Real pairs in the Linux build of that engine: the faces, the records and the MB of the old and of the new file,
  // the MB that the page took, and the MB of the kernel.
  const pairs = [
    [[123, 5042, 0.42], [441, 19751, 2.05], 624, 71], [[479, 23586, 1.64], [479, 23586, 1.64], 687, 71], [[484, 19939, 0.94], [484, 42570, 2.38], 701, 86],
    [[470, 100460, 8.61], [499, 91461, 7.84], 1075, 103], [[1678, 58469, 3.41], [1539, 53422, 3.07], 1003, 213], [[1641, 53082, 2.32], [1641, 54341, 2.39], 1104, 213],
    [[2332, 143253, 10.95], [2495, 158664, 12.32], 1563, 307], [[2839, 103758, 6.15], [2818, 102605, 6.06], 1921, 368], [[3674, 162807, 14.44], [3674, 162807, 14.45], 2204, 442],
    [[4657, 164955, 10.08], [4417, 156239, 9.45], 2591, 530],
  ];
  for (const [[faces, records, mb], [faces2, records2, mb2], took, kernel] of pairs) {
    const plan = budget(step(mb, faces, records), step(mb2, faces2, records2), iphone);
    assert.equal(plan.refuse === undefined, took <= 800, `${faces} faces, ${took} MB`);
    if (!plan.refuse) assert.ok(kernel <= plan.kernel && plan.kernel < 110, `${faces} faces may take ${plan.kernel} MB`);
  }
  const plate = step(1, 800), board = step(2.4, 1641, 54341);
  assert.equal(budget(plate, plate, iphone).refuse, undefined);
  assert.match(budget(board, board, iphone).refuse, /^These files need about 1\.\d GB of memory to compare, and a comparison on this device may use 800 MB\./);
  assert.equal(budget(board, board, phone).refuse, undefined);
  // On a computer it is slow there, not closed.
  assert.equal(budget(board, board, { ...iphone, touch: false, touches: 0 }).refuse, undefined);
  assert.ok(budget(plate, plate, iphone).kernel < budget(plate, plate, phone).kernel);
});

test("two files are read at the same time only where that helps and the budget has room for both kernels", () => {
  const room = (file, device) => budget(file, file, device).both;
  assert.equal(room(step(2.4, 1641), laptop), true);
  assert.equal(room(step(10, 4500), laptop), true);
  assert.equal(room(step(25, 7700), laptop), false);
  assert.equal(room(step(10, 4500), { ...laptop, memory: 4 }), false);
  assert.equal(room(step(2.4, 1641), { ...laptop, memory: 4 }), true);
  assert.equal(room(step(2.4, 1641), phone), false);
  assert.equal(room(step(0.6, 100), phone), true);
  // Each kernel may take the whole of its budget, and both together stay inside the device's part.
  for (const [file, device] of [[step(2.4, 1641), laptop], [step(0.6, 100), phone], [step(10, 4500), laptop]])
    assert.ok(300 + 2 * budget(file, file, device).kernel + 12 * file.mb <= (device === phone ? 800 : 3500));
  assert.deepEqual([[1e6 - 1, 8, true], [1e6, 8, true], [9e7, 8, true], [5e6, 2, true], [5e6, 8, false]].map((given) => together(...given)), [false, true, true, false, false]);
});

test("a file that takes far more than it should is stopped, and what a refused kernel read is never a result", async () => {
  const box = { success: true, root: { name: "", meshes: [], children: [{ name: "box", meshes: [0], children: [] }] }, meshes: [{ name: "box",
    attributes: { position: { array: [0, 0, 0, 9, 0, 0, 0, 9, 0, 0, 0, 9] } }, index: { array: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3] } }] };
  const part = { name: "part.step", bytes: bytes("x") }, page = 65536;
  // A kernel that asks for memory as the real one does: again with less when it is refused, and then it goes on.
  const reads = (asks, { most, fails } = {}) => {
    const told = [], memory = new WebAssembly.Memory({ initial: 1, maximum: most });
    let refusals = 0;
    const reader = Object.assign(async () => ({ ReadStepFile: () => {
      for (const pages of asks) try { memory.grow(pages); } catch { refusals++; }
      if (fails) throw new WebAssembly.RuntimeError("memory access out of bounds");
      return box;
    } }), { limit: { bytes: 4 * page, over: (file) => (told.push(file), "over the budget") } });
    // What it gave or said, how many times the page was told, the pages of memory at the end and the refused steps.
    return model(part, "mm", reader).then(({ parts }) => parts.length, (error) => error.message).then((said) => [said, told.length, memory.buffer.byteLength / page, refusals]);
  };
  assert.deepEqual(await reads([1, 2]), [1, 0, 4, 0]);
  assert.deepEqual(await reads([1, 4]), ["over the budget", 1, 2, 1]);
  assert.deepEqual(await reads([4, 3, 2, 4, 3, 2]), ["over the budget", 1, 4, 5]); // told once, and the smaller step does not make it whole
  assert.deepEqual(await reads([5], { fails: true }), ["over the budget", 1, 1, 1]);
  // The browser can refuse too, below the budget.
  const none = "The browser had no more memory for this STEP file. Close other tabs and compare again, or export the changed subassembly from both revisions.";
  assert.deepEqual(await reads([1, 1], { most: 2 }), [none, 0, 2, 1]);
  assert.deepEqual(await reads([1], { most: 1, fails: true }), [none, 0, 1, 1]);
  assert.deepEqual(await reads([2, 1], { most: 2 }), [1, 0, 2, 1]); // it asked for less, and got it
  assert.deepEqual(await reads([], { fails: true }), ["memory access out of bounds", 0, 1, 0]); // another fault keeps its own words
  // Without a budget nothing is refused here.
  assert.equal((await model(part, "mm", async () => ({ ReadStepFile: () => box }))).parts.length, 1);

  // The real kernel and the sphere: 195 MB instead of 2 GB.
  const ball = { name: "ball.step", bytes: sphere }, plan = budget(counted(ball), counted(ball), laptop);
  assert.ok(plan.kernel > 190 && plan.kernel < 200);
  const said = "Stopped: reading the old file took more than 195 MB of memory, far more than a file with 1 face should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again, or try the GitHub Action.";
  assert.equal(plan.stopped("old"), said);
  let kernel, over = 0;
  const reader = Object.assign(freshWhenFull(async () => (kernel = await occt())), { limit: { bytes: plan.kernel * MB, over: () => (over++, plan.stopped("old")) } });
  await assert.rejects(model(ball, "mm", reader), { message: said });
  assert.equal(over, 1);
  assert.ok(kernel.HEAP8.length <= plan.kernel * MB && kernel.HEAP8.length > 100 * MB);
  // A small part is read under the same budget.
  const hole = { name: "base.step", bytes: new Uint8Array(readFileSync(new URL("../../fixtures/controlled/c16_hole_shift/base.step", import.meta.url))) };
  assert.equal((await model(hole, "mm", Object.assign(freshWhenFull(() => occt()), { limit: reader.limit }))).parts.length, 45);
  assert.equal(over, 1);
  assert.equal(budget(sized("brep", 2), sized("brep", 2.2), laptop).stopped("new"), "Stopped: reading the new file took more than 604 MB of memory, far more than a file of 2 MB should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again.");
  assert.match(budget(sized("igs", 0.06), sized("igs", 0.06), laptop).stopped("old"), /took more than 198 MB of memory, far more than a file of 62 KB should need\./);
  assert.match(budget(step(1, 66), step(1, 1200), laptop).stopped("old"), /far more than a file with 66 faces should need/);
});
