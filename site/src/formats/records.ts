import type { ParsedPart } from "../approx/diff.ts";
import type { Change, EntityChange, Report, Scene, Side } from "../types.ts";

export type RecordItem = { name: string; level: string; fields: Map<string, string>; parts: ParsedPart[] };
// One change that stands for those of several items, which its evidence keeps.
export type Joined = EntityChange & { ids: string[]; entities?: EntityChange[] };
export type Document = { items: Map<string, RecordItem>; notes: string[]; joined?: Joined[] };

export function records(base: Document, head: Document) {
  const scene: Scene = { meshes: [], pairs: [], registration: null, base: [], head: [] };
  const report: Report = {
    mode: "approximate",
    registration: null,
    reframed_placements: 0,
    symmetric_spins: 0,
    counts: {},
    changes: [],
    bom: [],
    geometry_bom: null,
    impacted_assemblies: [],
    notes: [...new Set([...base.notes, ...head.notes])],
  };
  function attach(item: RecordItem | undefined, side: Side) {
    return (item?.parts ?? []).map((p) => {
      // Drawings and semantic records keep their existing world-space preview contract.
      const positions = p.positions instanceof Float32Array ? p.positions : new Float32Array(p.positions);
      const g = scene.meshes.push({ positions, index: p.index }) - 1;
      return (
        scene[side].push({
          g,
          name: p.name,
          id: String(g),
          path: p.path.join(" / "),
          m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
        }) - 1
      );
    });
  }
  const add = ({ name, occ, ...change }: Omit<Change, "level">, level: string) => {
    report.changes.push({ name, level, occ, ...change });
    report.counts[change.category] = (report.counts[change.category] ?? 0) + 1;
  };
  const found = new Map<string, { level: string; occ: Change["occ"]; changes: EntityChange[] }>();
  for (const id of new Set([...base.items.keys(), ...head.items.keys()])) {
    const a = base.items.get(id),
      b = head.items.get(id);
    const { name, level } = b ?? a!;
    const occ = { base: attach(a, "base"), head: attach(b, "head") };
    for (let i = 0; i < Math.min(occ.base.length, occ.head.length); i++) scene.pairs.push([occ.base[i], occ.head[i]]);
    const changes: EntityChange[] = [];
    if (!a || !b) changes.push({ name, category: a ? "removed" : "added" });
    else
      for (const field of new Set([...a.fields.keys(), ...b.fields.keys()])) {
        const before = a.fields.get(field),
          after = b.fields.get(field);
        if (before !== after) changes.push({ name, category: field === "name" ? "metadata_changed" : "property_changed", field, before, after });
      }
    for (const { category } of changes)
      for (const side of ["base", "head"] as const) for (const i of occ[side]) scene[side][i].s = category;
    found.set(id, { level, occ, changes });
  }
  // A joined change stands where the first of its items would be. An item without a change of its own is not
  // part of it: a turned block can hold a circle that looks the same.
  const rows = new Map<string, Joined[]>();
  for (const one of head.joined ?? []) for (const id of one.ids) rows.set(id, [...(rows.get(id) ?? []), one]);
  const shown = new Set<Joined>();
  for (const [id, { level, occ, changes }] of found) {
    if (!changes.length) continue;
    for (const one of rows.get(id) ?? []) {
      if (shown.has(one)) continue;
      shown.add(one);
      const { ids, entities, ...change } = one;
      const all = ids.map((i) => found.get(i)!).filter((f) => f.changes.length);
      add({
        ...change,
        occ: { base: all.flatMap((f) => f.occ.base), head: all.flatMap((f) => f.occ.head) },
        evidence: { entities: entities ?? all.flatMap((f) => f.changes) },
      }, "block");
    }
    if (!rows.has(id)) for (const change of changes) add({ ...change, occ }, level);
  }
  return { scene, report };
}
