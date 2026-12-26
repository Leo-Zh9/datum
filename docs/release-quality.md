# Release quality

Accuracy comes first, resilience second, and speed third. These are release criteria, not claims that the current product meets them. Every advertised format and comparison mode must qualify independently. A strong aggregate or a clean STEP benchmark does not establish the quality of another format.

## Accuracy

The comparison has three jobs: read everything in the supported representation, render it faithfully, and identify the actual changes with the right quantities, dimensions, units and locations. A change in export encoding, triangulation, order, names or coordinate frame must not be confused with a shape edit. A real edit must not disappear behind those differences.

- On an independently labelled, frozen release corpus, every in-scope pair must receive the correct verdict, categories, counts, affected components, and measurements within the stated error bound. Target zero false unchanged or false changed verdicts and zero wrong confirmed measurements. A result marked inconclusive is honest, but does not count as a correct completed comparison.
- An unchanged verdict is permitted only for the checked properties, with the applicable tolerance and coverage visible. Distinguish exact equality, sampled agreement, a measured difference below threshold, an unresolved match, an unsupported property, and a comparison that did not finish. Never silently discard geometry or label missing parts as removals.
- Use known-answer fixtures generated from parameters independent of the comparator, plus labelled real revisions from multiple exporters. Check analytical measurements against ground truth, and imported geometry against an independent reader or kernel where possible. Validate both report records and the rendered view; a correct JSON report with an incorrect highlight is a failure.
- Test same-file and re-export equality, additions/removals, scale and units, rigid movement/rotation, mirroring, small edits, combined movement and edits, repeated components, nested assemblies, very small/large geometry and precision far from the origin. Check different tessellations, file encodings, metadata, unsupported features and damaged data. Include matching and non-matching mixed-format pairs wherever advertised.
- Separate exact values from estimates. A sampled surface distance is not an exact dimension, hole diameter, displacement or manufacturing tolerance. Measurements must retain enough precision for the declared unit and the scale of the model. Use an explicit error bound from the algorithm or label the result approximate; never invent precision from the number of displayed decimal places.

The 100% target applies to the verified in-scope release corpus, not to all designs in the world. Some exports omit feature history, materials, external resources or topology, and no algorithm can recover information not present in its inputs. Format acceptance requires evidence about what is actually read and compared.

## Coverage by representation

| Representation | What needs independent verification |
| --- | --- |
| STEP/STP | Solids, surfaces, geometry, dimensions, topology, occurrence transforms, assembly hierarchy and quantities; chip packages, mechanical parts and large assemblies; mm, inches and other units. |
| IGES/IGS and BREP | Analytic and free-form surfaces, trim boundaries, loose surfaces, solids, units and exporter differences. Keep each representation's results separate. |
| STL and OBJ | Binary/text mesh ingestion where applicable, units, winding, connectivity, surfaces, remeshing, holes, mirrored parts, rotation and scale; volume only for a closed solid. Print verification must measure surfaces, not just area and volume. |
| 3MF | Model units, build-item transforms, nested components, disabled prints, multiple plates and supported project features. Report exclusions rather than comparing unsupported print settings as if understood. |
| GLB and glTF | Embedded geometry, scenes, node transforms, instancing, supported compression, static pose and material/texture handling within the documented subset. Measure static shape separately from appearance; refuse unsupported shape-changing extensions. |
| DAE | Coordinate system, units, transforms, mesh primitives and supported scene attributes. Test common exporters separately. |
| URDF and expanded Xacro | Link/joint declarations, frame and axis, mass, inertia, limits, primitive and collision geometry; referenced mesh changes require their own mesh comparison. |
| DXF | Model-space entity geometry, units, relative and far-origin coordinates, blocks, splines, arcs, circles, supported layers and precision; distinguish ignored annotations from compared entities. |

Semiconductor package models, board-level enclosures, robotics assemblies, industrial tooling, scanned meshes, manufacturing parts and general 3D assets are use cases, not format names. Include real examples at different length scales and complexity levels. Native CAD, semiconductor layout databases such as GDSII/OASIS, and other representations not currently supported need their own reader, documented semantics and corpus before being advertised. A file extension alone is not evidence of support.

## Resilience

For each format, on desktop and mobile hardware within the documented limits:

- A valid supported input is read completely or produces an explicit, actionable outcome. Unsupported, corrupt, truncated and adversarial inputs must be rejected safely or described with exactly what was omitted.
- No crashed tabs, frozen interface, unchecked silent resource exhaustion, silently incomplete reports, or unhandled worker errors in the release corpus. Preserve the prior result on failure; permit cancellation and another comparison without a reload.
- Acknowledge the user's action promptly. Distinguish reading, processing, matching, comparison and rendering when those stages are observable. Keep the interface responsive, show meaningful progress or an indeterminate status while work continues, and never invent a percentage.
- Bound memory, parser/geometry work and decompression. Refusal and cancellation are separate from successful results. Test resource limits, long-running work, repeated comparisons, failures, worker termination and recovery. The report describes any uncompleted work.
- Browser and GitHub reports must clearly state which files or parts were compared, why any were skipped, and whether the result is exact, approximate or inconclusive. Test interrupted runs, newer revisions, public and private repositories, and Git LFS.

## Speed

Only optimize after the same accuracy and resilience gates pass. Do not lower sampling density, geometry precision, matching coverage, or time limits to make a benchmark look faster.

Measure wall time (including input read and first useful result), time to first feedback, time in each stage, cancellation latency and peak memory. Record hardware, browser/runner, file bytes, component/entity counts, triangle/face count, format, units and algorithm settings. Report median, p95 and maximum separately by representation and workload size; publish timeouts and missing results separately instead of dropping them from the distribution. Compare before and after on the same inputs and settings.

Provisional user experience target: immediate acknowledgment of file selection, continuous visible status during work, and a responsive cancel control. Establish numerical processing budgets from measured small, medium and large workloads on representative desktops and phones before promising them publicly. A slower correct result beats a fast wrong result.

## Release evidence

Use the existing browser scorecard (public real revision pairs, generated pairs, public same-file corpus and damaged inputs) and exact STEP evaluation. The scorecard reports per-format coverage, incorrect verdicts, inconclusive results, manual-review cases, visual/script faults, refusals, timeouts, missing results and timing. Zero cases in a format is a coverage gap, not a pass. Automated scores cannot establish measurements or semantic correctness where the corpus has no independent truth; label and review those cases separately. Keep counts, known limitations and release decisions alongside the commit tested.

Before promotion, run the full matrix on the candidate commit and on the deployed build, check browser and Action agreement for shared supported behavior, and publish the results by format. Any known silent false verdict, wrong confirmed dimension, crash or undetected incomplete import blocks the claimed support. When a feature cannot qualify, limit the claim rather than weakening the criteria.
