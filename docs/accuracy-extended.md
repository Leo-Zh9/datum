# Extended controlled accuracy diagnostic

This is an additional browser-engine cohort for #323. It complements the [qualified accuracy benchmark](accuracy-benchmark.md), which stays at 43 cases. The extended suite is diagnostic: real failures are preserved rather than absorbed into the existing CI gate. Neither cohort establishes general accuracy on arbitrary inputs.

## Reproduce

From `site/` with Node 24 and installed pinned dependencies:

```sh
npm run eval:accuracy -- --suite extended --json /tmp/extended.json
npm run eval:accuracy -- --suite extended --tolerance 0.15 --json /tmp/extended-default.json
npm run eval:accuracy -- --suite extended --format DAE
node --test scripts/accuracy-extended.test.mjs
```

The default `npm run eval:accuracy -- --gate` still runs the 43 qualified cases. Adding `--suite extended --gate` deliberately fails while any additional case is unaccepted. The runner stores the source revision, Node version, platform/arch, per-input byte lengths and SHA-256 hashes for reproduction. Runtime is diagnostic; it is not a performance claim. Results use the existing schema-2 scorer, with the same independent identity, direction, coverage and measurement checks. A `limited` review is not full source-file equivalence.

## Source-grounded fixtures

The fixtures are generated expressly for this project, not taken from customer models or third-party CAD designs. All truth is prescribed before comparison:

| Cohort | Cases | Geometry and expected evidence |
| --- | ---: | --- |
| Large planar OBJ | 6 | 200 mm square, 288 base triangles, 1,152 after opening. Square openings of 0.02, 0.1, 0.5, 2 mm, and a reverse comparison. The maximum symmetric distance is half the opening width. An identical-area differently tessellated surface is the negative control. All exceed small-mesh verification bounds. |
| DAE | 6 | 0.02 mm face growth at origin, at a million-mm decimal vertex offset, and at a million-mm parent-node offset. Nested 0.5 mm translation with identity and signed before/after centroids, unit-equivalent and retriangulated controls. File coordinates are decimal, not quantized binary inputs. |
| glTF | 3 | Two named occurrences share one encoded mesh; move only the nested target 0.5 mm, both near and far from origin. Explicitly check target identity and before/after world centers, accounting for encoded float vertices. Reorder roots without physical changes. |
| STEP, IGES, BREP | 9 | Concentric spheres of radii 5/5.02 mm, coaxial cylinders of radii 5/5.02 mm and equal height 8 mm, and an equal sphere reparametrized with a different pole axis. Exact analytic radial difference is 0.02 mm. Reparametrization changes no physical surface or occurrence transform. Browser tessellation is not the oracle. |
| Static Xacro and URDF/Xacro | 3 | Already-expanded XML only; mass and limit changes with independently specified names and values, and the same robot in two accepted extensions. No macros/includes/expressions execute. |

The CAD files in `fixtures/accuracy-extended/` can be regenerated with `python site/scripts/accuracy/make-extended-cad.py` (Python 3.12, OCP 7.8.1.1). Export timestamps may change bytes; checked-in files and per-input hashes are the authoritative corpus. The mathematical geometry is independent of the writer. The grid generator, scene writers and robot XML are deterministic. The extended runner records both missed changes and false alarms; no production geometry logic or tolerance is changed.

## Initial measurement

Browser engine and corpus tree at `78a108e08b477b8da3d43267efa2be1f26a7dcce`, Node v24.24.0 (Linux x64). Results were generated from that exact checked-out revision:

- [0.001 mm diagnostic](../results/accuracy/extended-78a108e-0.001mm.json): 18/27 combined accepted; 14 true positive, 5 true negative, 5 false negative, 3 false positive. 13/19 numeric assertions meet the error limit; one outside, five absent. All 27 reviews are `limited`.
- [0.15 mm diagnostic](../results/accuracy/extended-78a108e-0.15mm.json): 18/27 combined accepted; 14 true positive, 5 true negative, 5 false negative and 3 inconclusive. The same one quantitative error and five missing measurements remain. All 27 reviews are `limited`.

| Reproduction | Expected | Observed at 0.001 mm | Tracking |
| --- | --- | --- | --- |
| OBJ: grid openings 0.02, 0.1, 0.5 mm and reverse 0.5 mm | 0.01, 0.05, 0.25, 0.25 mm separation | No change rows | #319 |
| OBJ: grid opening 2 mm | 1 mm separation | 0.467056558 mm sampled witness | #319 |
| DAE: growth at decimal vertex offset 1,000,000 mm | 0.02 mm geometry change | No change rows; equivalent parent offset case is detected | #318 |
| STEP/IGES/BREP: new sphere parametrization | No physical or placement change | 120-degree rotation reported, although shape gap is zero | #322, #324 |

The passing controls and positive cases remain in the published results. No result was discarded to improve a score. This diagnostic demonstrates that the original 43/43 targeted gate is useful but does not establish general accuracy on large or curved geometry. It is a deliberately adversarial synthetic cohort, not an empirical failure rate for production usage.
