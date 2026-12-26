const uncertainCategories = new Set(["geometry_inconclusive", "unresolved_identity"]);
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const numeric = (v) => typeof v === "string" && v.trim() ? Number(v) : v;

function measurementOf(expected, matching) {
  if (!expected) return null;
  const { kind, value, errorLimit, unit } = expected;
  const base = { expected: value, unit, errorLimit };
  if (matching.length !== 1) return { ...base, status: "unmeasured" };
  const change = matching[0], evidence = change.evidence ?? {};
  let measured, source;
  if (kind === "surface") {
    const lower = evidence.surface_lower_mm, upper = evidence.surface_upper_mm;
    if (lower !== undefined || upper !== undefined) {
      const valid = finite(lower) && finite(upper) && lower >= 0 && lower <= upper;
      if (!valid) return { ...base, status: "invalid_bounds", lower, upper };
      measured = (lower + upper) / 2;
      const within = value >= lower - 1e-6 && value <= upper + 1e-6;
      return { ...base, status: !within ? "invalid_bounds" : upper - lower <= 2 * errorLimit ? "within_error" : "wide_bounds",
        source: "bounded_surface", lower, upper, actual: measured, absoluteError: Math.abs(measured - value) };
    }
    measured = evidence.max_sample_mm;
    source = "sampled_surface"; // A lower bound from witnesses, not a guarantee of complete coverage.
  } else if (kind === "movement") {
    measured = evidence.centroid_moved_mm;
    source = "centroid_distance";
  } else {
    const a = numeric(change.before), b = numeric(change.after);
    measured = finite(a) && finite(b) ? Math.abs(b - a) : undefined;
    source = "property_difference";
  }
  if (!finite(measured)) return { ...base, status: "unmeasured" };
  const absoluteError = Math.abs(measured - value);
  return { ...base, status: absoluteError <= errorLimit ? "within_error" : "outside_error", source, actual: measured, absoluteError };
}

// Coverage is a report-level property, not a reason to discard a valid
// measurement. Identity and direction are separately asserted by fixtures.
const dimension = (expected, matching, compare) => {
  if (expected === undefined) return { status: "not_asserted" };
  if (matching.length !== 1) return { status: "unmeasured", expected };
  const result = compare(expected, matching[0]);
  return { expected, ...result };
};

function matchValue(expected, actual, limit) {
  const values = Array.isArray(expected) ? expected : [expected];
  const observed = Array.isArray(expected) ? actual : [actual];
  if (!Array.isArray(observed) || observed.length !== values.length || !observed.every(finite))
    return { status: "unmeasured" };
  const error = Math.max(...values.map((value, i) => Math.abs(value - observed[i])));
  return { status: error <= limit ? "match" : "mismatch", actual, error };
}

export function judge(test, report) {
  const { category, measurement } = test.expected;
  const definitive = report.changes.filter((c) => !uncertainCategories.has(c.category));
  const unresolved = report.changes.filter((c) => uncertainCategories.has(c.category));
  const uncertain = unresolved.length > 0 || !!report.undrawn?.length || !!report.remarks?.some((r) => r.differs);
  const matching = definitive.filter((c) => c.category === category &&
    (measurement?.kind !== "property" || c.field === measurement.field));
  const unexpected = definitive.length - matching.length;
  let outcome;
  if (category === null) outcome = definitive.length ? "false_positive" : uncertain ? "inconclusive" : "true_negative";
  else if (unexpected || matching.length > 1) outcome = "wrong_change";
  else if (!matching.length) outcome = uncertain ? "inconclusive" : "false_negative";
  else outcome = uncertain ? "inconclusive" : "true_positive";
  const identity = dimension(test.expected.identity, matching, (expected, change) => ({
    actual: change.name, status: typeof change.name !== "string" ? "unmeasured" : change.name === expected ? "match" : "mismatch",
  }));
  const direction = dimension(test.expected.direction, matching, (expected, change) => {
    const { before, after } = change;
    const expectedValues = [expected.before, expected.after];
    const actualValues = typeof expected.before === "number" ? [numeric(before), numeric(after)]
      : Array.isArray(before) && Array.isArray(after) && before.length === expected.before.length && after.length === expected.after.length ? [...before, ...after] : [];
    return matchValue(expectedValues.flat(), actualValues, measurement?.errorLimit ?? 0);
  });
  const coverage = report.coverage ?? null;
  return {
    outcome, measurement: measurementOf(measurement, matching), identity, direction, coverage,
    changes: report.changes.map(({ category, name, field, before, after, evidence }) => ({ category, name, field, before, after, evidence })),
    remarks: report.remarks ?? [], undrawn: report.undrawn ?? [],
    registration: report.registration ?? null,
  };
}

export const outcomes = ["true_positive", "true_negative", "false_positive", "false_negative", "wrong_change", "inconclusive", "error"];
const ratio = (n, d) => d ? n / d : null;
export function summarize(rows) {
  const counts = Object.fromEntries(outcomes.map((o) => [o, rows.filter((r) => r.outcome === o).length]));
  const positive = rows.filter((r) => r.expected.category !== null).length, negative = rows.length - positive;
  const numeric = rows.filter((r) => r.expected.measurement !== null);
  const measurements = Object.fromEntries(["within_error", "outside_error", "wide_bounds", "invalid_bounds", "unmeasured"].map((s) =>
    [s, numeric.filter((r) => (r.measurement?.status ?? "unmeasured") === s).length]));
  return {
    total: rows.length, positive, negative, counts,
    // Use all expected positives/negatives as denominators, not just decisive results.
    falsePositiveRate: ratio(counts.false_positive, negative),
    falseNegativeRate: ratio(counts.false_negative, positive),
    decisiveCorrectRate: ratio(counts.true_positive + counts.true_negative, rows.length),
    inconclusiveRate: ratio(counts.inconclusive, rows.length), measurements,
    coverage: Object.fromEntries(["limited", "partial", "inconclusive", "unreported"].map((state) =>
      [state, rows.filter((r) => (r.coverage?.state ?? "unreported") === state).length])),
    ...Object.fromEntries(["identity", "direction"].map((key) => [key, Object.fromEntries(
      ["match", "mismatch", "unmeasured", "not_asserted"].map((state) =>
        [state, rows.filter((r) => (r[key]?.status ?? (r.expected[key] === undefined ? "not_asserted" : "unmeasured")) === state).length])
    )])),
    measurementErrorByUnit: Object.fromEntries([...new Set(numeric.map((r) => r.expected.measurement.unit))].map((unit) => {
      const errors = numeric.filter((r) => r.measurement?.unit === unit && finite(r.measurement.absoluteError)).map((r) => r.measurement.absoluteError);
      return [unit, { measured: errors.length, meanAbsoluteError: errors.length ? errors.reduce((a,b) => a+b, 0) / errors.length : null,
        maxAbsoluteError: errors.length ? Math.max(...errors) : null }];
    })),
  };
}

export const passes = (row) => (row.outcome === "true_positive" || row.outcome === "true_negative") &&
  (!row.expected.measurement || row.measurement?.status === "within_error") &&
  !["partial", "inconclusive"].includes(row.coverage?.state) &&
  ["identity", "direction"].every((key) => row.expected[key] === undefined || row[key]?.status === "match");
