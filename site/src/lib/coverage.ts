import type { Coverage, Report } from "../types.ts";

// These states describe the limitations of the entire review, separately from
// the individual changes already identified. A matching parsed mesh is not
// proof that the source models, materials or assembly data are identical.
export function setCoverage(report: Report, method: Coverage["method"]) {
  const remarks = report.remarks ?? [];
  const inconclusive = report.changes.some(({ category }) => category === "geometry_inconclusive" || category === "unresolved_identity") ||
    remarks.some(({ kind }) => ["large_surface", "check_files", "fewer_decimals", "open_mesh"].includes(kind));
  const partial = !!report.undrawn?.length || remarks.some(({ kind }) => ["not_compared", "left_out", "printable_items", "loose_surfaces"].includes(kind));
  report.coverage = {
    method,
    state: inconclusive ? "inconclusive" : partial ? "partial" : "limited",
    ...(method === "mesh" && report.same_triangles ? { parsed_triangles_match: true as const } : {}),
  };
}

export function coverageText({ coverage }: Pick<Report, "coverage">): string {
  if (!coverage) return "";
  const scope = coverage.method === "mesh"
    ? coverage.parsed_triangles_match
      ? "Parsed triangles match. This does not establish equivalence of the original files."
      : "Mesh comparison uses surface samples and geometric checks, not proof of complete surface equivalence."
    : coverage.method === "drawing"
      ? "Comparison covers supported drawing entities and properties only."
      : "Comparison covers supported robot properties only, not the contents of external meshes.";
  const state = coverage.state === "inconclusive"
    ? "Some results are inconclusive. Review the evidence and limitations."
    : coverage.state === "partial"
      ? "Some input data was not fully compared. Review the limitations."
      : "";
  return [scope, state].filter(Boolean).join(" ");
}
