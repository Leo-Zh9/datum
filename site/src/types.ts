// Shared report and scene types for samples, browser review and CI comparisons.

export type Side = "base" | "head";

export type Category =
  | "added"
  | "removed"
  | "geometry_modified"
  | "geometry_inconclusive"
  | "position_modified"
  | "hierarchy_changed"
  | "quantity_changed"
  | "property_changed"
  | "metadata_changed"
  | "unresolved_identity";

export type Marks = Pick<MeshData, "changedFaces" | "changedCuts">;

export interface MeshData {
  positions: Float32Array;
  changedFaces?: Uint8Array; // 1 for each triangle with a change on it
  changedCuts?: Float32Array; // the pieces of triangles that changed only in part, see formats/cuts.ts
  outline?: () => Marks; // finds those two exactly: only worth its time where somebody looks at the part
  index: Uint16Array | Uint32Array;
}

export interface Occurrence {
  def?: string;
  id: string;
  name: string;
  unnamed?: boolean; // the name is not from the file
  partOf?: number; // the same for all bodies of a part that has several
  path: string;
  // row-major 3x4 world transform; mesh vertices are in the part frame
  m: number[];
  g: number; // mesh index, -1 if none
  s?: Category; // highest-priority change touching this occurrence
  undrawn?: number; // faces that could not be drawn, so the part has holes that it does not have
}

export interface Change {
  category: Category;
  level: string;
  base?: string;
  head?: string;
  name: string;
  field?: string;
  before?: unknown;
  after?: unknown;
  evidence?: Record<string, unknown> | null;
  occ: { base: number[]; head: number[] };
  numbers?: { name: string; count: number; before: string; after: string }[]; // the part numbers that changed, by the name of the part
}

// What changed in one entity of a drawing, or one part of a robot.
export type EntityChange = Pick<Change, "name" | "category" | "field" | "before" | "after">;

export interface BOMLine {
  name: string;
  kind: string;
  base_qty: number;
  head_qty: number;
  delta: number;
}

export interface Impact {
  head: string;
  name: string;
  because: string[];
}

export interface Registration {
  translation_mm: number[];
  rotation_deg: number;
  agreeing_occurrences: number;
  next_largest_group: number;
  of_occurrences: number;
  drawing?: true; // the old values of the changes are those on the moved sheet
}

// Something to say that is not in the list of changes.
export interface Remark {
  kind: "below_threshold" | "printable_items" | "left_out" | "not_compared" | "open_mesh" | "large_surface" | "loose_surfaces" | "fewer_decimals" | "check_files"; // the last one points to a mistake in the choice of files
  text: string;
  differs: boolean; // a difference was found or cannot be ruled out, so no text may say "no changes"
  parts?: { name: string; count: number; mm: number }[]; // the parts it counts, by name, with the largest difference first
}

// Coverage describes the scope of an analysis, not whether it found changes.
export interface Coverage {
  method: "mesh" | "drawing" | "robot";
  state: "limited" | "partial" | "inconclusive";
  parsed_triangles_match?: true;
}

export interface Report {
  mode: "exact" | "approximate";
  coverage?: Coverage; // absent in older reports and reports from the native STEP engine
  registration: Registration | null;
  reframed_placements: number;
  symmetric_spins: number;
  counts: Record<string, number>;
  changes: Change[];
  bom: BOMLine[];
  geometry_bom: BOMLine[] | null;
  impacted_assemblies: Impact[];
  notes?: string[];
  remarks?: Remark[];
  threshold_mm?: number; // shapes that differ by less are not listed. Exact and robot comparisons have none
  same_triangles?: true; // both print files have the same bodies with the same triangles, compared one by one
  undrawn?: { name: string; base: number; head: number }[]; // parts with faces that could not be drawn
}

export interface Scene {
  flat?: boolean; // a drawing, which lies in one plane
  pairs: [number, number][]; // matched base and head occurrence indices
  registration: number[] | null; // head = G * base, row-major 3x4
  meshes: MeshData[];
  base: Occurrence[];
  head: Occurrence[];
}

export interface SampleInfo {
  source?: "demo";
  name: string;
  project: string;
  title: string;
  summary: string;
  hook?: string;
  label?: string;
  focus?: string;
  notes?: Record<string, string>; // by part, shown in the row of its change
  repo: string;
  license: string;
  license_url: string;
  upstream_label: string;
  base: { commit: string; path: string };
  head: { commit: string; path: string };
  counts: Record<string, number>;
  bytes: number;
}

// Change colours: the only colour on the site. Tuned for the near-black page; each is
// at least 4.5:1 against it, so a swatch or a label in that colour stays readable.
export const COLOR: Partial<Record<Category, string>> = {
  added: "#51c6a0",
  removed: "#f47e78",
  geometry_modified: "#eeb36c",
  position_modified: "#74aff6",
  quantity_changed: "#e0e0e0",
  property_changed: "#eeb36c",
  metadata_changed: "#c0c0c0",
  hierarchy_changed: "#c0c0c0",
  geometry_inconclusive: "#b59aeb",
  unresolved_identity: "#b59aeb",
};

export const NEUTRAL = "#a3a8af";
export const SELECTED = "#ffffff";

export const PRIORITY: Category[] = [
  "removed",
  "added",
  "geometry_modified",
  "geometry_inconclusive",
  "unresolved_identity",
  "position_modified",
  "hierarchy_changed",
  "quantity_changed",
  "property_changed",
  "metadata_changed",
];

export const LABEL: Record<Category, string> = {
  added: "added",
  removed: "removed",
  geometry_modified: "reshaped",
  geometry_inconclusive: "shape inconclusive",
  position_modified: "moved",
  quantity_changed: "quantity changed",
  property_changed: "property changed",
  metadata_changed: "renamed, renumbered or recolored",
  hierarchy_changed: "in another assembly",
  unresolved_identity: "match inconclusive",
};
