# Geometry

This guide describes the exact STEP CLI and geometry workers. The browser and non-STEP Action comparisons use a separate mesh or property engine described in the [format guide](formats.md).

Kernel: Open CASCADE 8.0 through OCP (`cadquery-ocp-novtk==8.0.1.1.0`). FreeCAD 26.3 generates the fixtures and runs the independent interference check.

## What a STEP file gives

Read with the XDE reader (`STEPCAFControl_Reader`), names, colours and product metadata on.

| Information | Extracted | Reliable across exports? |
|---|---|---|
| assembly hierarchy, part definitions vs placements | yes | yes for AP203/AP214/AP242 assemblies; a file flattened to one compound has no hierarchy to read |
| placement transforms | yes (4x4, mm) | values yes; the frame each exporter chooses is not (see re-framing in `revisions.md`) |
| product names and ids | yes (`ProductID`, `ProductName`) | no: exporters rename, renumber and use generic names |
| instance names | yes (NAUO names) | no: counters such as `:3` or `(3)` are renumbered freely |
| colours | yes (surface, generic, curve, per label or shape) | no: often reassigned on export |
| declared length unit | yes; geometry is normalised to mm | yes |
| B-rep geometry, volume, area, centroid, inertia, bounding box, topology counts | yes | geometry yes; exact B-rep bytes only within one exporter and version |
| native feature history, parametric constraints, materials, stable component ids | no | STEP does not carry them in the files I tested, and I do not assume them |

Native SolidWorks, CATIA, Inventor or Fusion files are not read. External references (assemblies split across files) are not followed.

Most damage to a file is found before the kernel reads it, and the file is then refused. The kernel leaves out what it cannot read, or crashes, and a part would then seem to be reshaped or removed. A file counts as damaged when its end is missing, when it holds zero bytes, when a shape or the assembly names an entity that is nowhere in the file, or when a part has lost the line that gives it a shape or a place. Damage that leaves a sound text, such as a changed digit or a whole part that is gone with everything about it, cannot be seen. The pull request comment then says which file it is, and the other files are still compared. When only other data is missing, such as a color, the files are compared and the report says that one is damaged. None of 6,784 sound STEP files was refused. The check takes about 1.5 s for 74 MB.

## Per-part properties

Computed in the definition's own frame: volume, area, centroid, principal moments and axes, axis-aligned box and sorted dimensions, solid/shell/face/edge/vertex counts, a surface-type histogram, and a D2 shape distribution (32 quantiles of distances between 4,096 area-weighted surface samples, fixed seed). Volume and area use the default Gauss rule for analytic faces and adaptive integration (relative accuracy 1e-6) when any face is free-form. I added the adaptive rule because the default one gave a 0.9% volume error on a B-spline cylinder.

## Meshes for the 3D view

Each part is drawn with triangles that aim to stay within 0.1 mm of its surfaces. In 7 real revision pairs, 6 of 24,181 faces were further off, at most 0.6 mm. The kernel does not keep to that for some whole cones, such as countersinks. It draws them not at all or only in part, because of a rounding error in the file, or it draws triangles that cut across. Such a cone is drawn as a line that turns about an axis, with the same edges, so the mesh stays closed. This was needed in 8 of 13 real revision pairs.

A face that still covers less than 85% of its exact area, with more than 0.01 mm² missing, is counted as not drawn. The report names the part, the JSON lists it under `undrawn`, and the 3D view says so under the part. It is never listed as a change: the exact comparison uses the surfaces, not the triangles. The browser comparison has only triangles, so when just one revision has such a gap and the shapes differ, the part is inconclusive.

## Three identities

- File bytes: SHA-256 of the uploaded file. Identical files are one artifact.
- Kernel data: SHA-256 of the binary B-rep without triangulation. Equal hashes mean identical geometry; different hashes mean nothing, because two exports of the same part usually differ.
- Geometric equivalence: decided by the layered check below.

## Equivalence check

Result is `equivalent`, `different` or `inconclusive`, with the evidence.

1. Identical kernel data → equivalent.
2. Mass-property screen: if volume, area or any principal moment differs by more than 1e-3 relative → different. Equal mass properties are never treated as proof.
3. Alignment candidates: identity; the principal-axis frame with 4 proper sign flips. When two principal moments are nearly equal (square or round parts), those frames say nothing, and the flat faces say how the part can lie. The planes they lie in are the same however a file cuts them into faces, and a part that only moved takes its planes and its centre of mass along. The plane furthest from the centre of mass and the one furthest beside it are laid on every pair of planes of the other part that lies the same way, to within `plane_tol`. That gives every transform that can fit: 8 for a square plate, 24 for a cube. This list is used only when every face of both parts is a plane, cylinder, cone, sphere or torus, when neither file has rounded numbers (step 8), when two planes lie across each other, which round parts lack, and when at most `plane_turns` transforms fit. Otherwise oriented-bounding-box frames with every ordering of the tied axes are tried, and the list is not complete.
4. Surface comparison, for each candidate, when face and edge counts agree: up to about 24 points inside every face of each part, measured to the other part. They come from the triangles of the face, or from its surface when the kernel draws none, as on some whole cones. The alignment is refined on the face centres unless it is already exact, and the best one is kept, because booleans on faces that miss each other by a millionth of a millimetre can run for minutes. A point more than `face_tol` away means the parts differ at this alignment, and the boolean is skipped. A point whose distance to the face it came from is not zero does not count. That happens on a face whose outline crosses itself.
5. Boolean common for the alignments that are left: symmetric difference `V_a + V_b − 2·V_common`. Equivalent when it is below a skin tolerance (`lin_tol × mean area`) and step 4 passed. Inconclusive when step 4 could not run, for example because the counts differ.
6. Booleans on coincident or nearly coincident faces can fail without an error: no overlap at all, or an overlap larger than the part. If step 4 passed and the boolean finds a difference or an impossible overlap, a finer surface comparison decides: up to 400 triangulation nodes per side, one closest-point rigid refinement (Kabsch), then the largest exact point-to-shape distance in both directions. Equivalent if it is at most `lin_tol`. An impossible overlap that this does not settle makes the result inconclusive.
7. Otherwise: different, if the candidate list was complete and no kernel call failed; inconclusive if it was not. A list that came from the flat faces needs more: at every alignment a point of a face further than `face_tol` from the other part (step 4). If the faces agree at one alignment, or were not compared there because the counts differ, and neither the boolean nor step 6 confirms that the parts are the same, the result is inconclusive and the other alignments are not tried. A distance from step 4 does not decide alone: when the volumes are equal to 1e-9, every face has its counterpart in the same place and the overlap is the whole part, the result is inconclusive. The same goes for parts whose faces agree to `lin_tol` in step 4 and only miss it in step 6 by less than `face_tol`: the kernel keeps some edges that far off their faces. It also goes for points that lie on the surface of their face but just past its outline, by no more than the tolerance that the kernel recorded for its edges and never more than `outline_max`: most STEP files hold only the edges, and the kernel works out the outline itself.
8. If the result is not equivalent, look at the rounding of the files. The kernel keeps the numbers as they were written, so in a file with 3 decimals all corners of a part lie on a grid of 0.001 mm. A grid counts as rounding when its step is at most `rounding_max`, at least two of the different coordinates and at least a third of them need the last decimal for something else than a 5 (1/16 inch is 0.0625). When the shapes agree to within half a step in every direction, plus `lin_tol`, the result is inconclusive with `rounding_mm` in the evidence: they may be the same, or differ by an edit too small for the file. A part that stayed in its place has to agree there. Two files with the same step are not excused then, since the same part gives the same numbers. The tolerances of steps 1 to 7 do not change.

What it can miss or get wrong:

- Differences of about `face_tol` or less, such as a hole moved by 0.001 mm.
- A local change inside one face, such as a small dent in a free-form surface, when it falls between the sampled points and either changes less volume than the skin tolerance or makes the boolean fail.
- Rounding coarser than `rounding_max`, or on a part with fewer than two such coordinates, as on many plain pins: read as different.
- An edit so small that the rounded file has the old shape again, to within `lin_tol`: nothing in the file shows it.
- Parts with two nearly equal principal moments: a real difference is reported as inconclusive when the part is round, has a free-form face, comes from a file with rounded numbers, has other face or edge counts than before, or differs by `face_tol` or less. The kernel does not always find the distance to a free-form face: between a ball grid array of 6 x 6 balls and its free-form copy in the same place, no face agreed.
- Free-form copies of some curved holes: the kernel can misjudge their volume or moments by more than 1e-3, and step 2 then says different.

Each part pair gets 4,000 exact distance queries to a whole part; past that the result is inconclusive. Queries are counted instead of seconds so the result does not depend on machine load. Checking a point against the one face expected to hold it is not counted.

The transform that aligned the parts is kept in the evidence; position comparison uses it. A plate with a symmetric hole pattern fits in several ways, so the one with the least movement is kept: none, else a plain shift, else the smallest turn. For this the faces decide (step 4), even if the boolean only succeeded at another alignment. "None" means that no face is more than `face_tol` off and that the centre of mass is not either, so the 3 decimals of a coarse export do not count as a move, and neither does a turn so small that no face leaves its place by more than that.

## Mirror images

When two parts are different although their mass properties and their face and edge counts agree, no changed hole explains it, and the faces agreed at none of the alignments, one part is mirrored and compared again as in step 4, at the four alignments of the principal axes. If the faces agree, the evidence says `mirrored`, and the report says that the part was replaced by its mirror image, or a feature moved to the mirrored place: in a part that is symmetric but for one feature, both give the same shape.

## Naming changed holes

When two parts are different, `holes.py` looks for the holes that explain it and records them in the evidence as added, removed, moved or resized. A hole is a full turn of concave cylindrical faces around an empty axis; coaxial faces of equal radius are one hole. Positions are compared in the part's own frame, after removing any plain translation between the two outlines.

A name needs all of these. Otherwise the evidence has no `holes` entry and the report keeps the measurements:

- At most 16 holes gained or lost, where a moved or resized hole counts as both.
- One reading: at most one move, not mixed with other edits. No changed hole shares its axis with another radius (counterbores), and no two holes trade sizes.
- Equal outline boxes, and equal ends along the axis for a hole that moved or changed size.
- In each hole's place, the two parts differ by exactly the volume of that hole and its drill point: to 0.01% between flat faces, 2% where the hole meets a curved face. A moved hole leaves the part's volume unchanged.
- With the changed holes cut out of both parts, every remaining face has a partner with the same centre and area.
- Nothing but a round bottom lies inside a changed hole (another wall beyond a gap does not count), nothing stands in its place in the part that lacks it, and a hole that moved or changed size keeps the same kind of bottom.
- A moved hole is not also what mirroring the part, or shifting a row of equal holes by its own spacing, would give.

A resized blind hole is named by its diameter, even when the angle of its drill point changed too.

Not named: parts with more than 1,000 faces, holes at the top of a dome, holes stored as free-form surfaces, holes that change depth, several moves at once, parts whose frame was also rotated, and most resized holes in curved walls.

## Tolerance policy

| Name | Value | Used for |
|---|---|---|
| `lin_tol` | 1e-4 mm | contact distance, surface deviation, skin tolerance |
| `prop_rel_tol` | 1e-3 | mass-property screen for "different" |
| `vol_abs_tol` | 1e-3 mm³ | a boolean common below this is contact, not interference |
| `gprop_eps` | 1e-6 | adaptive integration accuracy |
| `face_tol` | 1e-3 mm | a point of one part that lies on the other |
| `outline_max` | 0.01 mm | the largest miss between a face and its own edges that is believed |
| `rounding_max` | 0.003 mm | the coarsest step taken for rounding: 3 decimals of a mm, 4 of an inch |
| `plane_tol` | 0.01 mm | planes of two square or round parts that lie the same way; two faces of one part in the same plane |
| `plane_turns` | 48 | more transforms that fit the flat faces are not tried |
| surface samples | 400 per side | finer surface comparison |
| equivalence budget | 4,000 distance queries per part pair (300 s wall-clock safety net) | longer checks become inconclusive |
| `hole_tol` | 1e-3 mm | same axis, end, radius or face centre when naming holes |
| hole face area, volume | 1e-6 relative, 0.01% of each hole (2% at curved faces) | nothing but the named holes changed |
| placement equality | 1e-3 mm, 1e-6 rad | same placement in a parent frame |
| world-space equality | 1e-3 mm, 1e-5 rad | moves after alignment and registration |

Every algorithm has a version in `workers/geometry/datum_geom/limits.py`; versions and tolerances are part of every cache key.

With a time limit (`-time-limit`, always set in the GitHub Action) a pair check that hangs is stopped from outside, because a kernel call cannot be interrupted. While others wait, a pair gets a quarter of the time left. Stopped pairs share what is left at the end, if that is more than they had. Pairs that still do not finish are inconclusive with `timed_out` in the evidence. This result is never cached. What changed, such as a new hole or a mirrored part, is looked for after every pair was tried once. Stopped pairs keep half of the time that is left then. Pairs that get their result later are looked at after that. A part without that says only that its shape changed.

## Interference

- Broad phase: each part occurrence gets a conservative world AABB (its local box's 8 corners transformed); sweep-and-prune on x, then y and z overlap, with `lin_tol` margin.
- Narrow phase, in A's frame with B moved by A⁻¹B: minimum distance (`BRepExtrema_DistShapeShape`); above `lin_tol` → clear. Otherwise the boolean common volume: above `vol_abs_tol` → interference, else contact. Any kernel failure → inconclusive.
- States: clear, contact, interference, inconclusive. Contact is normal and is not reported as interference. An interference result is a geometric fact only: modelled threads and press fits overlap on purpose, and nothing here is a safety or manufacturability check.

Checks against independent answers (Benchmark C):
- 13 designed cases with analytic volumes (face, edge and point contact, sub-tolerance gaps and overlaps, exact and press fits, containment, coincident solids): 13 correct.
- The c14 gantry against FreeCAD's own `common` and `distToShape` on shapes built straight from the generator spec: 60 of 60 non-clear pairs agree on state and volume, no extra pairs either side. FreeCAD uses the same kernel, so this checks import, placement and classification, not Open CASCADE.

## Limitations seen so far

- The first version rounded volumes to 6 significant figures in the worker's output, which failed the 1e-6 comparison it was checked against. Fixed; results now carry full precision.
- Coincident-face booleans fail silently (see step 6). The same weakness could under-report the overlap of two parts that also share a coincident face.
- A part turned about its axis of mass symmetry is reported as a spin, not a move. Whether its shape is symmetric about that axis (a hex head is not) is not checked. If it also moved, the turn about that axis is left out of the angle.
- The smallest turn is searched for among the alignments of step 3. A part with a six-fold or similar symmetry that really turned can show a larger turn that fits as well.
- Meshes are display artifacts (0.1 mm linear, 0.5 rad angular deflection). No analysis uses them except the D2 descriptor for match scoring.
- Parsing limits: 200 MB per file, 20,000 definitions, 200,000 placements, 600 s CPU per parse, 4 GB address space on Linux (macOS does not enforce `RLIMIT_AS`).

### Bounded verification of small mesh pairs

The final (non-quick) browser mesh comparison follows its sampled surface check with bounded
continuous verification when both corresponding parts have at most 256 triangles and the product
of their triangle counts is at most 8,192. The pass projects near-coplanar target triangles onto
the source triangle plane, conservatively subtracts their coverage, and subdivides remaining
regions until a continuous distance bound settles the selected threshold. A point-to-surface
distance is a lower witness; the distance function is 1-Lipschitz, and distance to one convex
target triangle is bounded by its distances at the vertices of a source subtriangle. Verification
runs in both directions. For a witnessed change the refinement goal is a bound interval no wider
than one quarter of the selected tolerance, with an additional floating-point roundoff guard.

The work cap is 60,000 refinement/coverage operations per part comparison and 240,000 per model
comparison. Reaching a cap retains a conservative (possibly broad) upper bound, rather than claiming
that a sampled fit is conclusive. Changes can include `surface_lower_mm`, `surface_upper_mm`,
and `surface_refinement_complete` (0 or 1); `max_sample_mm` remains the measured witness,
not a certified maximum. A bounded verification with an interval crossing the comparison
threshold is reported as unverified. Larger pairs still rely on the existing sampled mesh
comparison; the new bounds are not a universal guarantee. All such bounds concern the imported
polygonal geometry and working numerical coordinates—not the accuracy of source tessellation or
unit assumptions. The tests in `site/scripts/surface-coverage.test.mjs` cover both directions of square
openings of 0.02, 0.1, 0.5 and 2 mm on a 200 mm sheet at a 0.001 mm threshold, equivalent
retessellations and an exhausted work allowance.
