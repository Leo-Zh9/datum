# Controlled accuracy diagnostic

This is a repeatable, analytic benchmark of the production browser comparison entry point
(`site/src/formats/compare.ts`), run under Node, without the browser UI. It complements the
[assembly evaluation](browser-evaluation.md) and the [real revision reports](../results/real/README.md).
It does not test the native STEP CLI; its STEP results are specifically for the browser engine.

## Reproduce

Use Node 24. From the repository:

```sh
cd site
npm ci
npm run eval:accuracy -- --json /tmp/accuracy.json
# Run at the standard browser surface threshold, without changing the truth.
npm run eval:accuracy -- --tolerance 0.15 --json /tmp/accuracy-default.json
# Filter by format or exact case ID.
npm run eval:accuracy -- --format OBJ --format 3MF
npm run eval:accuracy -- --only OBJ/opening-0.5
# Explicit acceptance gate. Exits nonzero on any failed selected case.
npm run eval:accuracy -- --format OBJ --gate
# Test the harness/scorer (does not require all current engine defects to be fixed).
node --test scripts/accuracy.test.mjs
```

The default run is diagnostic, so it completes and records failing cases. The optional acceptance gate
fails on a wrong/missed/extra change, a false alarm, an inconclusive/error answer, an inaccurate or
missing numeric measurement, a partial or inconclusive review, or a missing or incorrect asserted
identity or before/after value. This is not a blanket release gate for all current formats.

The first integrated precision and bounded-surface milestone meets acceptance on all 43 controlled
cases at their prescribed thresholds. The normal site test command now runs these qualified
fixtures with `--gate` to retain that evidence in CI. The diagnostic command remains available
for alternate tolerances or new, not-yet-qualified cases. This gate does not certify every file,
source representation, or rendering path.

## Inputs and truth

`site/scripts/accuracy/cases.mjs` generates its own meshes, scene data, robot descriptions and drawing
entities, with neither the comparator nor its renderer used to calculate expected outcomes.

- A 10 mm cube grows along one face by a known amount: the maximum distance between its original
  and revised surfaces in the common source frame is the increase in side length. The same 0.02 mm
  edit is tested at several offsets up to 1,000 m.
- Translation of a whole cube by 0.5 mm leaves its shape unchanged and moves its center by 0.5 mm.
- A 200 × 200 mm open planar surface loses a square opening. Its closest distance to the remaining
  surface is maximized at the center of the opening: exactly half the opening width, not the width.
- Triangulation changes, equivalent unit conversion, identical file pairs and cross-encoding
  exports are negative controls; none has a physical modification.
- ASCII and binary STL are tested separately. The binary STL control shows the same encoded
  coordinates despite an attempted 0.02 mm edit at 1,000 m. That edit is **not** in the source
  and is correctly treated as a negative control. Binary vertex changes instead use the exact
  values representable in the input floats.
- glTF position accessors store 32-bit floats in meters, whereas the separate node translations
  use JSON numbers. Their truth accounts for the Float32 encoding of the vertices, and tests a
  small edit at a large node offset.
- DXF circle radii and URDF mass and joint limits use independently specified source properties.

The small included CAD fixtures in `fixtures/accuracy/` are the original 10 mm cube, a box grown to
10.02 × 10 × 10 mm, and a cube translated by 0.5 mm, exported as STEP, IGES and BREP.
The numeric truth is the analytic construction, not an Open CASCADE measurement.
They were generated with Python 3.12 and OCP 7.8.1.1, and are checked in so the benchmark itself
does not need Python or a CAD generator. To regenerate them with an OCP environment:

```sh
python site/scripts/accuracy/make-cad.py
```

Geometry is prescribed, but export timestamps and serialized identifiers can differ between generator versions.

## Scoring

There is one intentional modification (or none) per case. Detection requires the expected
category (and exact property field, if relevant). Extra or wrongly classified definitive changes
are counted separately. The scorer reports inconclusive categories, omitted geometry, and
uncertain remarks separately from false negatives; they are **not** credited as successful absence
or presence. Parser/engine failures are separate error outcomes. Rates use the full truth
positive/negative denominators, not just successfully completed comparisons.

The benchmark's mesh detection threshold is 0.001 mm by default (currently the minimum browser
setting). This setting does not alter ground truth when changed on the command line. The error
limit for physical distances is 0.001 mm; for scalar DXF/URDF values it is 1e-9 in the property's
declared unit. These are test criteria for known synthetic pairs, not product-wide accuracy promises.

- Measurement fidelity is evaluated separately from change detection. Surface estimates use
  report evidence `max_sample_mm` (maximum *observed sample*, not proof of maximum separation),
  movement uses `centroid_moved_mm`, and scalar properties use the absolute before/after difference.
- If a future engine supplies both `surface_lower_mm` and `surface_upper_mm`, the scorer checks
  enclosure of the independent truth (1e-6 mm comparison allowance) and that the interval width
  is no larger than twice the error limit. Missing, invalid or wide bounds do not meet the gate.
- Sample-only estimates may match known truth in these cases; that does not certify unsampled
  regions. The gate checks these particular classifications and measurements, not a universal
  mathematical proof.
- For fixtures with independently specified entity names, match the reported identity. For scalar
  properties and moves with independently specified before and after values, compare both endpoints
  using the measurement error limit. A correct magnitude alone is insufficient. Fixtures without
  such ground truth explicitly record the dimension as not asserted.
- Retain report coverage (limited, partial, inconclusive, or unreported) separately from detection and
  measurement. A valid measurement in a partial review stays valid, but the combined gate does not
  accept that review as complete. Limited coverage is still not proof of source-file equivalence.
  The recorded historical baseline files use the original scorer and must not be reinterpreted as
  results from the expanded gate.
- Results retain evidence, uncertainty, measured vs. expected values, per-unit measurement error,
  per-format classification counts and elapsed time. Error averages exclude absent measurements,
  whose counts are shown separately. Timing is diagnostic: no latency target is set.

## Baseline: browser engine at `2beb83edfb3c393806f65876b70b7bbc86aec145`

Run with Node 24.24.0 at the 0.001 mm mesh threshold.
[Machine-readable baseline](../results/accuracy/browser-2beb83e-0.001mm.json).

| Format | Cases | Detected correctly | Correct unchanged | Missed | Other outcomes | Numeric checks within limit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| OBJ | 14 | 7 | 3 | 4 | 0 | 5/11 |
| STL (ASCII) | 3 | 1 | 1 | 1 | 0 | 1/2 |
| STL (binary) | 2 | 1 | 1 | 0 | 0 | 1/1 |
| 3MF | 3 | 1 | 1 | 1 | 0 | 1/2 |
| glTF | 3 | 2 | 0 | 1 | 0 | 2/3 |
| GLB | 1 | 1 | 0 | 0 | 0 | 1/1 |
| glTF/GLB | 1 | 0 | 1 | 0 | 0 | — |
| OBJ/STL | 1 | 0 | 1 | 0 | 0 | — |
| STEP | 3 | 2 | 1 | 0 | 0 | 2/2 |
| IGES | 3 | 2 | 1 | 0 | 0 | 2/2 |
| BREP | 3 | 2 | 1 | 0 | 0 | 2/2 |
| DXF | 3 | 2 | 1 | 0 | 0 | 2/2 |
| URDF | 3 | 2 | 1 | 0 | 0 | 2/2 |
| Total | 43 | 23 | 13 | 7 | 0 | 21/30 |

Of 30 known modifications, 7 were unreported (23.3% in this synthetic set). All 13 negative
controls were correctly unchanged. The combined gate would accept 34 of the 43 cases.
There were 2 numeric errors outside the test limit, 7 missing measurements, and no false
positives, wrong categories, inconclusive outcomes or execution errors in this run.

| Case | Truth | Reported |
| --- | --- | --- |
| OBJ grows 0.02 mm at 100 m | 0.02 mm | 0.0234375 mm |
| OBJ grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| STL ASCII grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| 3MF grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| glTF grows 0.02 mm at 1,000 m node offset | ~0.02 mm (encoded) | No change |
| OBJ opening 0.02/0.1/0.5 mm wide | 0.01/0.05/0.25 mm deviation | No change |
| OBJ opening 2 mm wide | 1 mm deviation | 0.4296826 mm sampled |

Repeating at the standard 0.15 mm threshold accepted 33/43 cases (22 correct changed cases,
13 correct unchanged, 7 missed and 1 inconclusive); the 0.005 mm OBJ edit was then reported
only in a below-threshold remark and not localized. The seven completely missed changes were
unchanged by lowering the threshold. See the
[0.15 mm threshold run](../results/accuracy/browser-2beb83e-0.15mm.json).
This confirms that threshold reduction alone is not sufficient.

These results identify reproducible precision and coverage defects; they must not be
extrapolated to real-world files or used as a single product accuracy percentage.
Current coverage does not include DAE, general Xacro, curved BREP/STEP geometry, topology
changes in solid models, multi-part identity ambiguity, animations, damaged input or end-to-end browser
rendering. Expand those independently; the existing assembly and browser scorecards cover other aspects.

## Integrated schema-2 run: browser engine at `1b6ac22cf90cf9af441f5b518b8fe2807f45a55f`

Run with Node v24.24.0 using result schema 2 (independent identity, direction and review-coverage
scoring). Historical `2beb83e` baseline artifacts above remain untouched and reflect the original
scorer.

- [0.001 mm threshold (`--gate`)](../results/accuracy/browser-1b6ac22-0.001mm.json): accepted **43/43** cases
  (30 true positives, 13 true negatives, 0 false positives, 0 false negatives, 0 wrong changes,
  0 inconclusive, 0 errors). Measurements: 30/30 `within_error`, 0 `outside_error`, 0 `wide_bounds`,
  0 `invalid_bounds`, 0 `unmeasured`. Asserted identity: 6/6 `match` (37 `not_asserted`). Asserted
  direction: 9/9 `match` (34 `not_asserted`). Coverage: 43 `limited`, 0 `partial`, 0 `inconclusive`,
  0 `unreported`. Mean/max absolute error: `mm` (n=28) 0.000011965 mm / 0.000102053 mm;
  `kg` (n=1) 6.551e-17 kg / 6.551e-17 kg; `rad` (n=1) 1.102e-16 rad / 1.102e-16 rad.
- [0.15 mm default threshold](../results/accuracy/browser-1b6ac22-0.15mm.json): accepted **38/43** cases
  (27 true positives, 13 true negatives, 0 false positives, 0 false negatives, 0 wrong changes,
  3 inconclusive, 0 errors). Measurements: 25 `within_error`, 0 `outside_error`, 2 `wide_bounds`,
  0 `invalid_bounds`, 3 `unmeasured`. Asserted identity: 6/6 `match`. Asserted direction: 9/9 `match`.
  Coverage: 43 `limited`, 0 `partial`, 0 `inconclusive`, 0 `unreported`. Mean/max absolute error on
  measured cases: `mm` (n=25) 0.000833503 mm / 0.010416667 mm; `kg` (n=1) 6.551e-17 kg / 6.551e-17 kg;
  `rad` (n=1) 1.102e-16 rad / 1.102e-16 rad.
  - The 3 `inconclusive` outcomes (`OBJ/grow-0.005`, `OBJ/opening-0.02`, `OBJ/opening-0.1`) are below
    the 0.15 mm threshold and surface `below_threshold` remarks rather than missed detections.
  - The 2 `wide_bounds` cases (`OBJ/opening-0.5`: `[0.22917, 0.25000]` mm; `OBJ/opening-2`:
    `[0.97917, 1.00000]` mm) detect the change and enclose truth, but exceed the strict `2 * 0.001 mm`
    bound width criterion at the 0.15 mm threshold.

What these runs establish: on these 43 synthetic controlled pairs under Node v24.24.0, the integrated
browser comparison engine detects and measures the prescribed edits within error limits at 0.001 mm
without false alarms or partial/inconclusive gaps, and surfaces `below_threshold` remarks that the
scorer classifies as `inconclusive` at 0.15 mm. What they do not establish: complete equivalence of
source files (`limited` coverage is not proof of equivalence), real-world or curved CAD accuracy,
native Go/OCP STEP engine accuracy, or formats and assertions marked `not_asserted`.

For larger meshes, curved CAD, COLLADA, nested scene instances and static Xacro, see the separate [extended diagnostic](accuracy-extended.md). It is not part of the qualified 43-case gate.
