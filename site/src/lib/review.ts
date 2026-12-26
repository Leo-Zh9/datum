import { noChanges, onlyRemarks } from "./remarks.ts";
import { fmt } from "./format.ts";
import type { ChangeRow } from "./rows.ts";
import { normaliseName } from "../approx/diff.ts";
import { LABEL, type Change, type Report, type Scene, type SampleInfo } from "../types.ts";

export const isUncertain = (row: ChangeRow) => row.cat === "unresolved_identity" || row.cat === "geometry_inconclusive";

// Display names only. Identity always comes from the report and occurrence index.
const names: Record<string, string> = {
  unnamed: "Unnamed part",
  v6_hotend_fan_with_shroud: "Hotend fan and shroud",
  "bondtech_direct_drive_extruder_base_tool_plate_tool plate": "Tool plate",
  m3_8mm_flathead_screw_92125A128_92125A128: "M3 flat head screws",
  m3_heat_set_insert_94180A331_94180A331: "M3 heat-set inserts",
  m3_40mm_socket_cap_screw_91292A024_91292A024: "M3 socket screws",
  "6mm belt cover (1)": "Belt cover",
  "6mm belt cover (1)(Mirror)": "Belt cover · mirrored",
};
export function displayName(part: string) {
  const name = names[part] ?? part.replace(/^(.+):(\d+) \(\1\)$/, "$1:$2").replaceAll("_", " ").trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "Unnamed part";
}

// What the list and the caption call the part of a change. A file name stays as it is written.
export const partName = (row: ChangeRow) => row.file ?? displayName(row.part);

const number = (n: number) => (n && Math.abs(n) < 0.001 ? n.toPrecision(2) : String(+n.toFixed(3)));
// Samples can miss the farthest point, so more digits would only look exact.
const sampled = (n: number) => +(n < 1 ? n.toPrecision(2) : n.toFixed(1)) + " mm";
export const SAMPLED = "Sampled, so the true distance can be larger";
const lower = (text: string) => text[0].toLowerCase() + text.slice(1);
export function delta(row: ChangeRow): string {
  if (row.body && row.cat !== "geometry_modified") return "Body " + lower(delta({ ...row, body: undefined }));
  // Kernel noise next to a real turn is not a distance.
  const movedMm = (row.movedDeg || row.turned) && (row.movedMm ?? 0) < 0.0005 ? 0 : row.movedMm;
  const move = [
    movedMm ? number(movedMm) + " mm" : "",
    row.movedDeg ? number(row.movedDeg) + "°" : row.turned ? "turned" : "",
  ].filter(Boolean);
  switch (row.cat) {
    case "position_modified":
      return !movedMm && (row.movedDeg || row.turned)
        ? (row.whole ? "Whole model turned" : "Turned") + (row.movedDeg ? " " + number(row.movedDeg) + "°" : "")
        : (row.whole ? "Whole model moved" : "Moved") + (move.length ? " " + move.join(" · ") : "");
    case "geometry_modified":
      return row.mirrored ? "Mirrored" : "Reshaped" + (row.round ? " · " + row.round : row.peak ? " · up to " + sampled(row.peak) : "");
    case "geometry_inconclusive":
      return "Shape inconclusive";
    case "unresolved_identity":
      return "Match inconclusive";
    case "hierarchy_changed":
      return "In another assembly";
    case "property_changed":
      return "Property changed";
    case "metadata_changed":
      if (row.numbers) return row.numbers.count + " changed";
      return row.recolored ? "Recolored" : "Renamed";
    case "quantity_changed":
      return row.detail.replace("quantity", "Quantity");
    default:
      return row.cat === "added" ? "Added" : "Removed";
  }
}

export const SAME_AFTER_TURN =
  "The shape is the same after this turn. It can also mean that a hole or other feature moved, for example to the mirrored place.";
export const NOT_COMPARED = "It moved, and its shape was not compared with the old one.";
export const POSITION_UNCLEAR = "The old and the new shape lie apart and fit nowhere on each other, so there is no distance for this change.";

// What is said about a change besides delta(). The list and the Markdown export both read these
// lines, so a new one belongs here. The list keeps the folded ones behind Details and puts a caveat
// below the decision, where a second line on a phone does not push it out of view.
export function facts(r: ChangeRow) {
  const list: { text: string; folded: boolean; caveat: boolean }[] = [];
  const add = (text: string, folded = false, caveat = false) => list.push({ text, folded, caveat });
  if (r.property) add(r.detail);
  if (r.round && r.peak) add(`Up to ${sampled(r.peak)} apart`); // else delta() says it
  if (r.peak !== undefined) add(SAMPLED, false, true);
  if (r.placements > 1) add(`${r.placements} placements`);
  const [before, after] = [r.volBefore, r.volAfter].map((v) => (v === undefined ? "" : fmt(v)));
  if (before && after && before !== after) add(`${before} → ${after} mm³`); // equal numbers do not say what changed
  if (r.sameAfterTurn) add(SAME_AFTER_TURN);
  if (r.sameWithin && r.sameWithin >= 0.001) add(`Same shape within ${sampled(r.sameWithin)}`);
  if (r.notCompared) add(NOT_COMPARED);
  if (r.positionUnclear) add(POSITION_UNCLEAR);
  if (isUncertain(r)) add(r.detail);
  const assembly = r.assembly.split(" / ").filter((name) => !/^NAUO\d+$/.test(name)).join(" / "); // numbers that an export gives to placements
  if (assembly && assembly !== r.name && !r.name.startsWith(assembly + " / ")) add(`Assembly · ${assembly}`, true);
  // Where nothing else says how much a shape changed, its area does. A mirror image is not the only explanation.
  const needed = r.cat === "geometry_modified" && (r.mirrored || (r.peak === undefined && before === after));
  if (r.detail && !r.property && !isUncertain(r) && r.cat !== "quantity_changed") add(r.detail, !needed, r.mirrored); // delta() has the quantity
  for (const line of r.numbers?.lines ?? []) add(line, true);
  if (r.facesBefore !== undefined && r.facesAfter !== undefined && r.facesBefore !== r.facesAfter) add(`Faces · ${r.facesBefore} → ${r.facesAfter}`, true);
  return list;
}

// Browser comparisons have one record per part. Exact ones have definitions and instances.
export const isPart = (r: ChangeRow, report: Report) => report.changes[r.i].level === "part";
const withoutCounter = (name: string) => name.replace(/\s*(:\d+|\(\d+\)|<\d+>)$/, "");

// The records that stand for a row: its definition, or else its placements. A quantity only counts them.
export function copies(group: ChangeRow[], report: Report) {
  const parts = group.filter((r) => r.cat !== "quantity_changed");
  const definition = parts.find((r) => report.changes[r.i].level === "definition");
  return definition ? [definition] : parts.length ? parts : group;
}

// What a closed row shows of the decisions inside it: a flag always, "Accepted" only for all copies.
export function decisionText(group: ChangeRow[], decisions: Decisions, report: Report) {
  if (group.some((r) => decisions[r.i] === "investigate")) return "Investigate";
  const all = copies(group, report), accepted = all.filter((r) => decisions[r.i] === "accepted").length;
  return accepted === all.length ? "Accepted" : accepted ? `${accepted} of ${all.length} accepted` : "";
}

// Whether these are bodies of one and the same part, apart from the row with its quantity.
export function ofOnePart(rows: ChangeRow[]) {
  const [first, ...others] = rows.filter((r) => r.cat !== "quantity_changed");
  return !!first?.body && others.every((r) => r.body?.of === first.body!.of);
}

// What a closed row says about all its placements.
export function groupText(group: ChangeRow[], report: Report) {
  const rows = copies(group, report), r = rows[0];
  const name = displayName(r.part);
  if (rows.length < 2) return { name, label: delta(r) };
  if (!isPart(r, report)) return { name, label: rows.length + " " + LABEL[r.cat] };
  if (r.body) {
    const parts = new Set(rows.map((other) => other.body!.of)).size, what = delta({ ...r, body: undefined });
    const whole = rows.length === parts * r.body.count, bodies = rows.length + (parts > 1 ? "" : " of " + r.body.count) + " bodies ";
    return { name, label: !whole ? bodies + lower(what) : parts > 1 ? parts + " " + lower(what) : what };
  }
  return {
    name: rows.every((other) => other.part === r.part) ? name : displayName(withoutCounter(r.part)),
    label: rows.length + " " + delta(r).toLowerCase(), // the same for every placement
  };
}

// An open row is about one of its placements. The bodies of one part stay together.
export const rowText = (group: ChangeRow[], open: boolean, report: Report) => (!open || ofOnePart(group) ? groupText(group, report) : undefined);

// Different parts can have the same name and change. Those rows also show the assembly, or a
// number when that does not tell them apart. The key is the first change of the row.
export function tellApart(groups: ChangeRow[][], report: Report) {
  const alike = new Map<string, ChangeRow[][]>();
  for (const group of groups) {
    if (!isPart(group[0], report)) continue;
    const text = JSON.stringify(groupText(group, report));
    if (!alike.get(text)?.push(group)) alike.set(text, [group]);
  }
  const result = new Map<number, string>();
  for (const same of alike.values()) {
    if (same.length < 2) continue;
    const places = same.map((group) => (group.every((r) => !r.in3d || r.assembly === group[0].assembly) ? group[0].assembly : ""));
    const distinct = places.every(Boolean) && new Set(places).size === places.length;
    same.forEach(([r], i) => result.set(r.i, distinct ? places[i] : "#" + (i + 1)));
  }
  return result;
}

// A shift that the parts of the model share.
export function modelShift({ registration: shift, changes, remarks, threshold_mm, coverage }: Report) {
  if (!shift) return "";
  const { agreeing_occurrences: together, of_occurrences: total } = shift;
  const moved = delta({
    cat: "position_modified", movedMm: Math.hypot(...shift.translation_mm), movedDeg: shift.rotation_deg,
  } as ChangeRow).toLowerCase();
  return [
    together === total ? `Whole ${shift.drawing ? "drawing" : "model"} ${moved}.` : `${together} of ${total} ${shift.drawing ? "entities" : "parts"} ${moved} together.`,
    !changes.length && !onlyRemarks({ remarks }) && noChanges({ threshold_mm, coverage }, "other changes") + ".",
    changes.some((c) => c.category === "position_modified") && "Moves below are relative to that.",
    shift.drawing && changes.some((c) => c.before !== undefined) && "Old places below are given after that move.",
  ].filter(Boolean).join(" ");
}

function sameTurn({ evidence: a }: Change, { evidence: b }: Change) {
  if (!a?.turned && !b?.turned) return true;
  const along = (key: string, limit: number) => {
    const [p, q] = [a?.[key], b?.[key]] as (number[] | undefined)[];
    return !!p && !!q && Math.abs(p.reduce((sum, v, i) => sum + v * q[i], 0)) > limit;
  };
  return along("turn", 0.99999) || along("own_axis", 0.9999); // half a degree
}

// The same for the bodies of one part that have the same change.
const bodyKey = (r: ChangeRow) => (r.body ? [r.body.of, r.cat, delta(r)].join() : "row" + r.i);

export function groupsFor(rows: ChangeRow[], scene: Scene, report: Report, focus?: string) {
  const groups = new Map<string, ChangeRow[]>();
  const definitions = new Map<string, string>();
  for (const c of report.changes) {
    if (c.level !== "definition" || (c.category !== "added" && c.category !== "removed")) continue;
    const side = c.category === "added" ? "head" : "base";
    if (c[side]) definitions.set(side + c[side], c.category);
  }
  // Copies of one part have the same definition in each file. Those with one edit get the key of the first.
  const defsOf = ({ occ }: Change) =>
    (["base", "head"] as const).map((side) => (occ[side].length ? (scene[side][occ[side][0]].def ?? null) : ""));
  // Copies move together in one direction, seen from where the model went. If they turned, it has to be
  // by the same turn or about their own axes.
  const g = scene.registration;
  const went = ({ before, after }: Change, k: number) => {
    const from = before as number[];
    return (after as number[])[k] - (g ? g[4 * k] * from[0] + g[4 * k + 1] * from[1] + g[4 * k + 2] * from[2] + g[4 * k + 3] : from[k]);
  };
  const together = (a: Change, b: Change) => a.category !== "position_modified" || (
    sameTurn(a, b) &&
    [0, 1, 2].every((k) => Math.abs(went(a, k) - went(b, k)) <= 0.02)); // less does not count as a move
  const bodiesOf = new Map<string, ChangeRow[]>();
  for (const r of rows) if (r.body) bodiesOf.set(bodyKey(r), [...(bodiesOf.get(bodyKey(r)) ?? []), r]);
  const parts = new Map<string, ChangeRow[]>();
  const keys = new Map<ChangeRow, string>();
  // A quantity has a name and no placement. It joins the part that came or went if only one has that name.
  const counted = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!isPart(r, report)) continue;
    const c = report.changes[r.i], defs = defsOf(c);
    // The bodies of a part with the same change are one row, and so are equal parts.
    const bodies = bodiesOf.get(bodyKey(r)) ?? [], several = bodies.length > 1;
    const what = several ? bodies.map((body) => defsOf(report.changes[body.i]).join()).sort() : defs;
    const text = JSON.stringify([what, normaliseName(r.part), r.cat, delta(r), r.cat === "geometry_modified" ? "" : r.detail]);
    const firsts = parts.get(text) ?? [];
    const first = firsts.find((o) => (defs.includes(null) ? several && o.body!.of === r.body!.of : true) && together(report.changes[o.i], c));
    if (!first) firsts.push(r);
    parts.set(text, firsts);
    keys.set(r, "part" + (first ?? r).i);
    const name = r.cat + normaliseName(r.part);
    counted.set(name, (counted.get(name) ?? new Set()).add(keys.get(r)!));
  }
  const quantityKey = (r: ChangeRow) => {
    const { before, after } = report.changes[r.i];
    const name = normaliseName(r.name.replace(/ \(and \d+ other names?\)$/, ""));
    const found = [...(counted.get((Number(after) > Number(before) ? "added" : "removed") + name) ?? [])];
    return found.length === 1 ? found[0] : "row" + r.i;
  };
  for (const r of rows) {
    const c = report.changes[r.i];
    const side = c.occ.head.length ? "head" : "base";
    const occ = scene[side][c.occ[side][0]];
    // Only group repeated placements of the same part definition within one assembly.
    const def = c.level === "definition" ? c[side] : occ?.def;
    const related = def && definitions.get(side + def);
    const key = keys.get(r) ?? (c.level === "name" ? quantityKey(r) :
      related &&
      (r.cat === related || r.cat === "quantity_changed") &&
      (c.level === "definition" || c.occ[side].length === 1)
        ? "part:" + side + def
        : !isUncertain(r) && occ?.def && c.occ[side].length === 1
          ? JSON.stringify([side, occ.def, r.cat, r.assembly])
          : "row" + r.i);
    const group = groups.get(key) ?? [];
    // Use the definition and its change colour even if the count arrived first.
    if (related && r.cat === related && c.level === "definition") group.unshift(r);
    else group.push(r);
    groups.set(key, group);
  }
  const rank = (r: ChangeRow) =>
    r.property?.field.includes("visual size") ? 0 :
    r.property?.field.includes("origin XYZ") ? 4 :
    r.property?.field.includes("collision size") ? 3 :
    focus && (r.part === focus || r.name === focus)
      ? -2
      : focus === "6mm belt cover (1)" && r.part === focus + "(Mirror)"
        ? -1
        : r.cat === "geometry_modified"
          ? 0
          : r.cat === "position_modified"
            ? 1
            : isUncertain(r)
              ? 3
              : r.cat === "metadata_changed"
                ? 4
                : 2;
  return [...groups.values()].sort((a, b) => rank(a[0]) - rank(b[0]));
}

// A part addition can also have placement and quantity records. Count the group once.
export const sections = ["Needs verification", "Shape & properties", "Placement", "Parts & quantities", "File details"] as const;
export type Section = typeof sections[number];

export function sectionFor(r: ChangeRow): Section {
  if (isUncertain(r)) return "Needs verification";
  if (r.cat === "metadata_changed" || r.cat === "hierarchy_changed") return "File details";
  if (r.cat === "position_modified") return "Placement";
  if (r.cat === "geometry_modified" || r.cat === "property_changed") return "Shape & properties";
  return "Parts & quantities";
}

// The change to open a comparison with. Of the first kind in the list that can be seen in 3D, it is the
// one with the largest difference, because a list often starts with a standard screw. More than 12
// groups open with a reshaped part or with nothing: the whole model in color says more than one move.
export function firstChange(rows: ChangeRow[], scene: Scene, report: Report) {
  const groups = groupsFor(rows, scene, report);
  const visible = groups.map((group) => ({ section: sectionFor(group[0]), row: group.find((r) => r.in3d) }))
    .flatMap(({ section, row }) => (row ? { section, row } : []));
  const first = groups.length > 12
    ? visible.map(({ row }) => row).filter((r) => r.cat === "geometry_modified")
    : sections.map((name) => visible.filter(({ section }) => section === name).map(({ row }) => row)).find((list) => list.length);
  return largest(first ?? []);
}

// Of rows of one kind, the one with the largest difference. Almost equal: the first.
export function largest(rows: ChangeRow[]) {
  const size = (r: ChangeRow) => r.peak ?? r.movedMm ?? 0;
  return rows.length ? rows.reduce((most, r) => (size(r) > size(most) * 1.01 ? r : most)).i : undefined;
}

export function revision(sample: SampleInfo) {
  return sample.base.commit.slice(0, 12) + "-" + sample.head.commit.slice(0, 12);
}

export type Decision = "accepted" | "investigate";
export type Decisions = Record<number, Decision>;
export function savedDecisions(value: string | null, rows: ChangeRow[]): Decisions {
  const result: Decisions = {};
  try {
    for (const [key, decision] of Object.entries(JSON.parse(value ?? "{}"))) {
      const row = rows[Number(key)];
      if (row && (decision === "investigate" || (decision === "accepted" && !isUncertain(row))))
        result[row.i] = decision;
    }
  } catch {
    /* invalid or unavailable storage */
  }
  return result;
}

export function githubLink(input: string) {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/[1-9]\d*(?:#[\w-]+)?$/.test(input) ? input : "";
}
