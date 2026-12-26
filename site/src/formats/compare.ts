import { setCoverage } from "../lib/coverage.ts";
import { Box3, Vector3 } from "three";
import { numericNoise, type Coordinates } from "../approx/precision.ts";
import { maxParts, maxTriangles, sizeError } from "./limits.ts";
import { recolored } from "./colors.ts";
import { compareHelpers } from "./helpers.ts";
import { doubt, fittingUnit } from "./doubts.ts";
import { records } from "./records.ts";
import { belowThreshold, byName, comparePieces, count, notCompared, perPart, remark, type Gap } from "./remarks.ts";
import { matchJoints, matchShapes, robot } from "./robot.ts";
import { drawing, refuseBinary } from "./drawing.ts";
import { matchDrawings } from "./placements.ts";
import { tolerance } from "./entities.ts";
import { approximateDiff, type Parsed, type ParsedPart, type SecondLook } from "../approx/diff.ts";
import { defaults, ext, finest, kind, validate, type Settings } from "./settings.ts";
import { changedNumbers } from "./partNumbers.ts";
import { sameSplit } from "./sameSplit.ts";
import { model, type Input, type Reader } from "./model.ts";
import { compareLooks } from "./look.ts";
import { join } from "./parts.ts";
import { flatGap, remeshed, SLACK } from "./remeshed.ts";
import { areaOf } from "./spread.ts";
import { changedHoles } from "./holes.ts";
import { exactFaces, solidsOf } from "./solids.ts";
import { CLOSE, surfaces, type Closeness } from "./surface.ts";
import { drawingText, xmlText } from "./text.ts";
import { laidOut, tellSheet, type Sheet } from "./sheet.ts";
import { sameDecimals, type Fewer } from "./fewer.ts";
import { sameTriangles } from "./triangles.ts";
import { nameCounter } from "./unfold.ts";
import { Damaged, unreadable, Unsupported } from "./unsupported.ts";
import type { Change } from "../types.ts";

const reads = (name: string) => ext(name).replace("stp", "step").replace("igs", "iges");
const unitless = /\.(stl|obj|brep)$/i,
  printed = /\.(stl|3mf|obj)$/i;

function check(parsed: Parsed, name: string) {
  if (parsed.disabledItems && !parsed.parts.length) return;
  if (!parsed.parts.some((part) => part.index.length)) throw new Error(`No surface or solid was found in this ${ext(name).toUpperCase()} file. Export the part again.`);
  if (parsed.parts.length > maxParts) throw new Error("Choose an assembly with at most 5,000 parts.");
  let total = 0;
  const countName = nameCounter();
  for (const { index, positions, path } of parsed.parts) {
    countName(path);
    total += index.length;
    if (total > maxTriangles * 3) throw new Error("Choose a model with at most four million triangles.");
    if (
      !positions.length ||
      !index.length ||
      positions.length % 3 ||
      index.length % 3 ||
      !positions.every(Number.isFinite) ||
      index.some((i) => i >= positions.length / 3)
    )
      throw new Error("Invalid vertices or triangles.");
  }
}

// A file can hold vertices that no triangle uses. Nobody sees them, but they would stretch the
// bounding box and be measured.
function dropUnused(p: ParsedPart) {
  const { positions, index } = p, count = positions.length / 3;
  const place = new Uint32Array(count); // plain loops, a mesh can have millions of triangles
  for (let i = 0; i < index.length; i++) place[index[i]] = 1;
  let kept = 0;
  for (let i = 0; i < count; i++) if (place[i]) place[i] = kept++;
  if (kept === count) return;
  p.positions = positions instanceof Float64Array ? new Float64Array(3 * kept) : new Float32Array(3 * kept);
  p.index = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const from = 3 * index[i], to = 3 * place[index[i]];
    p.index[i] = place[index[i]];
    for (let k = 0; k < 3; k++) p.positions[to + k] = positions[from + k];
  }
}

function combine(parsed: Parsed) {
  parsed.parts = [{ ...join(parsed.parts), name: "Model", node: "Model", unnamed: true, path: ["Model"] }];
}

const boundsOf = (parts: ParsedPart[]) => {
  const box = new Box3();
  for (const p of parts) box.union(new Box3().setFromArray(p.positions));
  return box;
};
const across = (parts: ParsedPart[]) => boundsOf(parts).getSize(new Vector3()).length();

const isShape = (c: Change) => !["metadata_changed", "hierarchy_changed", "quantity_changed"].includes(c.category);

// What the threshold hides in the parts that are not listed: a file without a unit may be drawn in
// metres, and a real edit is then a few thousandths of a millimetre.
function hidden(
  { parts: old, shift }: ReturnType<typeof approximateDiff>["compared"], b: Parsed, { report, scene }: Pick<ReturnType<typeof approximateDiff>, "report" | "scene">,
  tolerance: number, gaps: Map<Coordinates, number>, explained: Set<Coordinates>,
  sureOf: (a: ParsedPart, b: ParsedPart, shift: number[], mm: number) => number,
) {
  const changed = report.changes.filter(isShape), listed = new Set(changed.flatMap((c) => c.occ.base));
  const partsOf = (side: "base" | "head") => new Set(changed.flatMap((c) => c.occ[side].map((i) => scene[side][i].partOf)));
  const [before, after] = [partsOf("base"), partsOf("head")];
  const equal = (p: ArrayLike<number>, q: ArrayLike<number>) => p.length === q.length && Array.prototype.every.call(p, (n, i) => n === q[i]);
  const box = boundsOf(b.parts);
  // Rounding in the source files is no difference. In particular, do not treat
  // a fraction of a distant world coordinate as allowable error for double buffers.
  const found: Gap[] = [], known = new Map<string, number>();
  for (const [i, j] of scene.pairs) {
    const one = old[i], two = b.parts[j];
    if (listed.has(i) || (!shift.some(Boolean) && equal(one.positions, two.positions) && equal(one.index, two.index))) continue;
    const precise = one.positions instanceof Float64Array || two.positions instanceof Float64Array;
    const rounding = Math.max(tolerance / 1000, precise ? numericNoise(one.positions, two.positions) : 1e-5 * Math.max(box.min.length(), box.max.length()));
    const measure = surfaces(rounding, scene.pairs.length, undefined, undefined, 1);
    const mm = gaps.get(one.positions) ?? measure({ ...one }, { ...two }, shift)?.max_sample_mm ?? 0;
    // Another volume or area is a difference at any size.
    if (mm <= rounding && !explained.has(one.positions)) continue;
    // Whether facets explain it is slow to find out. Copies with the same edit have the same answer.
    const copy = [one.index.length, two.index.length, mm.toPrecision(4)].join();
    const sure = explained.has(one.positions) ? 0 : (known.get(copy) ?? sureOf(one, two, shift, mm));
    if (!explained.has(one.positions)) known.set(copy, sure);
    // Another body of its part is listed.
    const beside = (one.partOf !== undefined && before.has(one.partOf)) || (two.partOf !== undefined && after.has(two.partOf)) ? 1 : 0;
    found.push({ name: two.unnamed ? "" : scene.head[j].name, partOf: two.partOf, beside, mm, sure });
  }
  return found;
}

// The parts with faces that could not be drawn. A pair counts as one part, and so do its copies.
function notDrawn({ base, head, pairs }: ReturnType<typeof approximateDiff>["scene"]) {
  const old = new Map(pairs.map(([i, j]) => [j, i])), kept = new Set(old.values());
  const found = new Map<string, { name: string; base: number; head: number }>();
  for (const [b, h] of [...head.map((h, j) => [base[old.get(j)!], h]), ...base.filter((_, i) => !kept.has(i)).map((b) => [b])])
    if (b?.undrawn || h?.undrawn) found.set([b?.def, h?.def].join(), { name: (h ?? b).name, base: b?.undrawn ?? 0, head: h?.undrawn ?? 0 });
  return [...found.values()];
}

// The words of a library or of the browser say nothing to the person who chose the file.
async function readable<T>(file: Input, read: () => T) {
  try {
    return await read();
  } catch (error) {
    const { message, constructor } = error as Error,
      place = /^(\d+):(\d+): /.exec(message); // from the XML reader
    if ((error instanceof Unsupported || error instanceof Damaged || constructor === Error) && !place && !message.startsWith("THREE.")) throw error;
    const where = place ? ` The fault is at line ${place[1]}, character ${place[2]}.` : "";
    throw new Error(unreadable(ext(file.name), where), { cause: error });
  }
}

export async function compare(
  base: Input,
  head: Input,
  reader: Reader,
  settings: Settings = defaults,
  progress = (message: string) => {},
  second?: (spent: number) => Promise<Parsed>, // the new file, if another reader has it. How long the old one took, in ms
) {
  const start = performance.now();
  validate(settings);
  const family = kind(base.name);
  if (family !== kind(head.name)) throw new Error("Select two models, two robot descriptions or two drawings.");
  for (const file of [base, head]) {
    if (!file.bytes.length) throw new Error("Choose non-empty files.");
    const error = sizeError({ name: file.name, size: file.bytes.length });
    if (error) throw new Error(error);
    if (new TextDecoder().decode(file.bytes.subarray(0, 50)).startsWith("version https://git-lfs.github.com/"))
      throw new Error("Resolve the Git LFS pointer before comparing.");
  }
  if (family !== "model") {
    const run = async <T>(read: (bytes: Uint8Array, side: "base" | "head") => T, diff: (a: T, b: T) => ReturnType<typeof records>) => {
      const a = await readable(base, () => read(base.bytes, "base")),
        b = await readable(head, () => read(head.bytes, "head"));
      const parsed = performance.now();
      const result = diff(a, b);
      setCoverage(result.report, family);
      return { ...result, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
    };
    if (family === "robot") return run((bytes) => robot(xmlText(bytes)), (a, b) => records(a, matchShapes(a, matchJoints(a, b))));
    return run(
      (bytes, side) => {
        refuseBinary(bytes);
        const text = drawingText(bytes);
        const again = (sheet?: Sheet, placeless?: boolean, fewer?: Fewer) => drawing(text, settings[side], sheet, placeless, fewer);
        return { drawing: again(), text, again };
      },
      (old, now) => {
        const rounded = sameDecimals(old, now), { a, b, found } = rounded ? { ...rounded, found: undefined } : laidOut(old, now);
        const result = records(rounded ? old.drawing : a, matchDrawings(a, b)),
          left = comparePieces(a.left, b.left, !found?.turn && !found?.mirrored);
        result.report.threshold_mm = tolerance;
        if (found) tellSheet(result, found);
        if (rounded) {
          const { side, count: n, most } = rounded;
          const text = `The ${side} file has fewer decimals. ${count(n, "shape")} ${n === 1 ? "differs" : "differ"} only by that, up to ${+most.toPrecision(2)} mm, and ${n === 1 ? "is" : "are"} not listed. An edit as small as this would not show.`;
          remark(result.report, { kind: "fewer_decimals", text, differs: true });
        }
        if (left) remark(result.report, left);
        const skipped = notCompared(old.drawing.skipped, now.drawing.skipped);
        if (skipped) remark(result.report, skipped);
        result.scene.flat = true;
        return result;
      },
    );
  }
  const reading = (side: string, file: Input) =>
    progress(`Reading the ${side} revision…` + (file.bytes.length > 8e6 && /\.(ste?p|ige?s|brep)$/i.test(file.name) ? " A file of this size can take some minutes." : ""));
  // Two readers at the same time can run out of memory where one does not. What they could not read is read here
  // when they are done.
  const beside = async (read: () => Promise<Parsed>) => {
    const parsed = await read().catch((error) => void console.warn(error));
    return parsed && (parsed.parts.length || parsed.disabledItems) && !parsed.short ? parsed : undefined;
  };
  reading("old", base);
  const readOld = () => model(base, settings.base, reader);
  const old = second && (await beside(readOld)), spent = performance.now() - start;
  if (second) reading("new", head);
  const now = second && (await beside(() => second(spent)));
  const a = old ?? (await readable(base, readOld));
  check(a, base.name);
  a.parts.forEach(dropUnused);
  if (!second) reading("new", head);
  const b = now ?? (await readable(head, () => model(head, settings.head, reader)));
  check(b, head.name);
  b.parts.forEach(dropUnused);
  const unchanged = [base, head].every((f) => printed.test(f.name)) && sameTriangles(a, b);
  const merged = (ext(base.name) === "stl" && b.parts.length > 1) || (ext(head.name) === "stl" && a.parts.length > 1);
  if (merged) {
    if (a.parts.length > 1) combine(a);
    if (b.parts.length > 1) combine(b);
  }
  const heaps = [a, b].filter((file) => file.loose === "apart");
  if ([a, b].every((file) => file.loose)) {
    // Where all surfaces of one file are one part, those of the other one are no parts either.
    if (heaps.some((file) => file.parts.length === 1)) [a, b].forEach(combine);
    [a.parts, b.parts] = sameSplit([a.parts, b.parts]);
  }
  // Format conversion can replace a part name with an exporter default.
  if (
    a.parts.length === 1 &&
    b.parts.length === 1 &&
    ext(base.name) !== ext(head.name) &&
    !(["step", "stp"].includes(ext(base.name)) && ["step", "stp"].includes(ext(head.name)))
  ) {
    for (const part of [a.parts[0], b.parts[0]]) {
      part.name = part.node = "Model";
      part.path = ["Model"];
      part.unnamed = true;
    }
  }
  const parsed = performance.now();
  progress("Comparing revisions…");
  const hint = doubt(a, b);
  const look: Closeness = { apart: 0, gaps: new Map() };
  const pairs = Math.min(a.parts.length, b.parts.length), area = b.parts.reduce((sum, p) => sum + areaOf(p), 0);
  // Whether facets explain a difference takes long to find out, so there is a limit for the whole model.
  const points = Math.max(2000, Math.min(20000, Math.floor(500000 / pairs))), explained = new Set<Coordinates>();
  let left = 1000000; // triangles
  const facets = (one: ParsedPart, two: ParsedPart, shift: number[], distance: boolean, slack = 0) => {
    left -= (one.index.length + two.index.length) / 3;
    return left < 0 ? undefined : remeshed(one, two, shift, points, distance, slack);
  };
  const lookAtFacets = (...[one, two, shift, sampled, meanGap, moved]: Parameters<SecondLook>) => {
    // A deviation witnessed between two coplanar polygon meshes is a change
    // in the uploaded surfaces, even if area sampling missed it. Do not
    // reinterpret a planar polygon opening as a curved tessellation artifact.
    if (sampled?.surface_planar === 1 && Number(sampled.surface_lower_mm) > settings.tolerance &&
      [base, head].every((f) => /\.(obj|stl|3mf)$/i.test(f.name))) return sampled as Record<string, number>;
    const found = facets(one, two, shift, !sampled, moved ? SLACK : 0);
    if (!found || found.gap < meanGap || (sampled && !found.explained)) return;
    if (!found.explained) return { max_sample_mm: found.gap, threshold_mm: settings.tolerance, samples: found.samples };
    // The threshold says nothing about a part that is hardly larger than it.
    if (sampled || found.gap > Math.min(settings.tolerance, across([one]) / 20)) return "unclear";
    explained.add(one.positions);
    return "same";
  };
  // The triangles of a STEP file are made here. Before they call a part changed, the exact faces in both files count.
  const solids = [base, head].every((f) => /\.ste?p$/i.test(f.name)) ? solidsOf(base.bytes, head.bytes) : undefined;
  const faces = solids && exactFaces(solids), edited = new Map<Coordinates, [ParsedPart, ParsedPart, number[]]>();
  const lookAgain: SecondLook = (one, two, shift, ...rest) => {
    const seen = lookAtFacets(one, two, shift, ...rest), exact = seen === "same" ? undefined : faces?.(one, two, shift);
    if (exact === undefined) {
      edited.set(two.positions, [one, two, shift]);
      return seen;
    }
    look.gaps.set(one.positions, 0);
    return { exact };
  };
  const { opened, compared, ...result } = approximateDiff(a, b, undefined, surfaces(settings.tolerance, pairs, area, look), lookAgain);
  for (const change of solids ? result.report.changes : []) {
    const pair = change.category === "geometry_modified" && !change.evidence?.mirrored && edited.get(b.parts[change.occ.head[0]]?.positions);
    const said = pair && changedHoles(solids!)(...pair);
    if (said) change.evidence = { ...change.evidence, round_faces: said.faces, ...(said.others && { other_changes: true }) };
  }
  result.report.threshold_mm = settings.tolerance;
  result.report.notes = [
    "Approximate mesh comparison. Surface threshold " +
      settings.tolerance +
      " mm. Shape and placement use separate tolerances.",
  ];
  if ([base, head].some((f) => unitless.test(f.name)))
    result.report.notes.push("Units for unitless geometry · old " + settings.base + " · new " + settings.head + ".");
  if (hint) remark(result.report, { kind: "check_files", text: hint.text, differs: false });
  const fits = hint?.larger && fittingUnit(hint.larger, hint.times!, settings, { base: unitless.test(base.name), head: unitless.test(head.name) });
  const others = result.report.changes.some(isShape);
  // The triangles of STEP, IGES and BREP files are made here. They follow flat faces exactly. At a curve, most
  // of all a free-form one, they can be off by any small amount, so they leave a doubt there.
  const ours = [base, head].filter((f) => /\.(ste?p|ige?s|brep)$/i.test(f.name)).length, exact = ours > 0;
  const sureOf = (one: ParsedPart, two: ParsedPart, shift: number[], mm: number) => {
    if (!exact) return facets(one, two, shift, false)?.explained === false ? mm : 0;
    const flat = ours === 2 ? flatGap(one, two, shift) : 0;
    return flat >= 2 * finest ? flat : 0;
  };
  const gaps = perPart(hidden(compared, b, result, settings.tolerance, look.gaps, explained, sureOf));
  if (gaps.length) {
    const model = unitless.test(head.name) && !others ? { size: across(b.parts), unit: settings.head } : undefined;
    const text = belowThreshold(gaps, settings.tolerance, others, exact || look.apart <= CLOSE, model);
    const parts = pairs > 1 && gaps.some((gap) => gap.name) && { parts: byName(gaps) };
    remark(result.report, { kind: "below_threshold", text, differs: true, ...parts });
  }
  // An edit does this, but so can other rounding in an export, so it is not a change of shape.
  if (opened && !exact) {
    const text = `${count(opened, "part")} ${opened === 1 ? "is no longer a closed mesh" : "are no longer closed meshes"}: faces are missing, turned inside out or do not meet.`;
    remark(result.report, { kind: "open_mesh", text, differs: true });
  }
  const alike = reads(base.name) === reads(head.name); // another format often has other colors for the same model
  const numbers = alike && reads(head.name) === "step" && changedNumbers(base.bytes, head.bytes);
  const colors = alike ? recolored(a, b, result.scene, result.report.changes, compared.laid, settings.tolerance) : { found: [], open: 0 };
  const details = [
    ...colors.found.map((change) => ({ level: "part", ...change })),
    ...(numbers ? [{ level: "file", ...numbers }] : []),
  ];
  if (details.length) {
    result.report.changes.push(...details);
    result.report.counts.metadata_changed = (result.report.counts.metadata_changed ?? 0) + details.length;
  }
  if (colors.open) {
    const text = `Whether the same colors are on other faces of ${count(colors.open, "part")} was not compared.`;
    // Most of these parts are listed as reshaped or turned. Beside a list this is a detail for the Report tab.
    if (result.report.changes.length) result.report.notes.push(text);
    else remark(result.report, { kind: "left_out", text, differs: false });
  }
  const heap = a.parts.length === 1 && b.parts.length === 1;
  if (heaps.some(({ parts }) => heap || parts.some((p) => p.painted?.length === 1))) {
    const which = heaps.length === 2 ? "Both files hold" : `The ${heaps[0] === a ? "old" : "new"} file holds`;
    const text = `${which} loose surfaces that do not meet, so ${heap ? "all parts read as one" : "some surfaces read as parts of their own"}.`;
    remark(result.report, { kind: "loose_surfaces", text, differs: false });
  }
  const undrawn = notDrawn(result.scene);
  if (undrawn.length) {
    result.report.undrawn = undrawn;
    const faces = undrawn.reduce((sum, { base, head }) => sum + Math.max(base, head), 0);
    const text = `The 3D view leaves out ${count(faces, "face")} of ${count(undrawn.length, "part")} that could not be drawn.`;
    remark(result.report, { kind: "left_out", text, differs: false });
  }
  const disabledBefore = a.disabledItems ?? 0, disabledAfter = b.disabledItems ?? 0;
  if (disabledBefore || disabledAfter) {
    remark(result.report, { kind: "printable_items", differs: disabledBefore !== disabledAfter,
      text: `Build items disabled for printing: ${disabledBefore} before, ${disabledAfter} after.` });
  }
  const helpers = compareHelpers(a.helpers, b.helpers);
  if (helpers) remark(result.report, helpers);
  for (const text of new Set([a.warning, b.warning])) if (text) remark(result.report, { kind: "left_out", text, differs: false });
  // Bounded refinement can hit its work limit before proving that a candidate
  // surface fit is within the threshold. Never present that as no difference.
  if (look.unverified?.size) {
    const text = "Some triangle regions could not be verified at the selected surface threshold within the comparison work limit.";
    remark(result.report, { kind: "large_surface", text, differs: true });
  }
  // Points this far apart can all lie outside a hole. The threshold hides a rim of it on both sides.
  if (look.apart > CLOSE) {
    const text = `On surfaces this large, a hole of up to ${Math.ceil(1.7 * look.apart + 2 * settings.tolerance)} mm could be missed.`;
    remark(result.report, { kind: "large_surface", text, differs: true });
  }
  const looks = compareLooks(a, b, result);
  if (looks) remark(result.report, looks);
  // Where colors are not read, nobody may think that they are the same.
  const colored = !alike && [a, b].every(({ parts }) => parts.some((p) => p.painted?.some(({ color }) => color)));
  const unread = a.unread ?? b.unread, equal = unread && unread.text !== null && a.unread?.text === b.unread?.text;
  if (!result.report.changes.length && !result.report.remarks?.some((r) => r.differs) && (colored || (unread && !equal)))
    remark(result.report, { kind: "left_out", text: (unread?.what ?? "Colors") + " were not compared.", differs: false });
  if (unchanged) result.report.same_triangles = true;
  if (merged) {
    result.report.notes.unshift("Combined surfaces. STL has no assembly hierarchy, so part counts are unavailable.");
    result.report.bom = [];
    result.report.geometry_bom = null;
  }
  setCoverage(result.report, "mesh");
  return { ...result, fits, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
}
