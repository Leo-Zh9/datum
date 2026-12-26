# Compare engineering files

Open [Compare files](https://compair-cad.vercel.app/compare/?files=1) and choose the old and new revisions. Check the units on each side. Select a change to frame it, then swipe between revisions. The browser reads files locally. Share a view link with teammates who have both files, or export the report as Markdown or JSON. The link holds no file names and no geometry, only a fingerprint of each file (SHA-256), the units, the view and an issue that you linked. Whoever has it can check whether a file they already own is the same one.

## Choose the comparison

| Input | What reviewers see | Boundaries |
| --- | --- | --- |
| STEP or STP | Assembly, placement, shape and quantity changes | The GitHub Action uses the exact STEP pipeline for STEP pairs. Browser comparisons use meshes. |
| IGES, IGS or Open CASCADE BREP | Tessellated parts and surfaces | Names and hierarchy depend on the exporter. BREP defaults to millimeters. A file that holds less than it announces is refused. |
| STL or OBJ | Surface changes across two revisions or different formats | Check units and coordinate axes. Comparing an assembly to one STL combines the surfaces and drops the parts list. An ASCII STL is read with all its bodies, or refused when it is cut off or a facet cannot be read. Both can be in UTF-8, or in UTF-16 with its mark at the start. Loose lines and points in an OBJ are ignored. OBJ free-form surfaces are refused. |
| 3MF | Build items, nested components, transforms and units | Projects from Bambu Studio, OrcaSlicer and PrusaSlicer open too. All plates are compared together, each part where it stands. Build items disabled for printing are counted separately and excluded from the view and printed quantities. In such projects, negative parts, modifiers and volumes for supports are no bodies. They are left out of the view and the list of changes, and the report says how many there are and how many differ. Slicer settings are not compared. A file that needs another extension than the one for models in several files is refused. |
| GLB, glTF or COLLADA DAE | Static meshes and node transforms | Each glTF node with a mesh is one part, whatever its materials. Embed buffers. A model with bones or animations is compared at rest, where its nodes stand in the file, and the report says so. More than four bones for one corner are refused. Textures and materials of a glTF are left out of the comparison of shapes, and the result says on how many parts they differ or could not be compared. An image in a separate file is not opened. Quantized and meshopt files are read, up to 100 MB when unpacked. Draco files and morph targets are refused. A glTF with an extension that can change the shape, place or visibility of parts is refused, also when the extension is optional, and so is one with an unknown extension. A DAE needs triangles or polylists. When it has textures, its colors and textures are not compared, and the report says so. Strips, fans and `polygons` elements with more than one polygon are refused. |
| URDF or expanded Xacro | Changes to links, joints, limits, axes, mass, inertia, visual and collision declarations | External mesh paths and scales are compared. Use a separate mesh comparison for their contents. Default values and the order of visual and collision elements do not count as changes. A joint with a new name between the same two links is listed as renamed. |
| ASCII DXF | Layer, coordinates and sizes for lines, circles, arcs, splines and lightweight polylines | Model space only. Texts, dimensions, leaders and filled areas are left out and counted. Blocks are compared by the geometry that they place. Other entities are refused. |

Compare two files from the same family. A STEP plate and an STL print can be compared directly. Drawings pair with drawings and robots pair with robots. Local 3D comparisons allow up to 5,000 parts and four million triangles per revision. The browser checks both limits after import. The nodes of a DAE or glTF, with all copies, and the groups of an OBJ are counted before that, and more than 50,000 are refused. Public GitHub previews and ordinary local files are limited to 100 MB each. A local binary STL can reach 200,000,084 bytes (four million 50-byte triangles plus the header). The models in a 3MF must also fit within 200 MB after decompression.

These are upper bounds. Browser memory, tessellation and model structure can limit a comparison first. For a large assembly, export the same affected subassembly from both revisions with the same origin and units. Keep full-resolution CAD for verification. The browser stops comparisons after two minutes, or later for STEP, IGES and BREP: 6 seconds more for each MB of both files. The CAD kernel can use 2 GB of memory in the browser.

A STEP file that is cut off, or in which something is missing that belongs to a shape or to the assembly, is refused when the text of the file shows it. The CAD kernel would leave out parts of it, and they would seem to be removed. When only other data is missing, such as a color, the files are compared and the report says that one is damaged. Parts of an assembly that are STEP files of their own are not opened, and the report says so. Export the assembly as one file to compare them.

A DAE, glTF or GLB file that holds less than it announces is refused too, and so is an OBJ file that ends within a line. Zero bytes in the text of a DAE, OBJ, 3MF or URDF file are damage as well. A STEP, IGES, BREP or OBJ file that is something else, such as the error page of a website, is refused as such. A STEP, IGES, BREP, OBJ, DAE or glTF file without a shape says so, and so does one that holds only lines or points. A STEP file in XML, a compressed IGES file and a binary BREP file are sound, but cannot be read. An OBJ file does not say how much it holds. When it ends with corners that no face uses, the report says that it may be cut off. A cut between two faces cannot be seen.

## Read the evidence

Orange patches mark sampled surface differences. Select the record to see the largest sampled distance in millimeters. Swipe to inspect the other side. The default threshold is 0.15 mm. Separate shape checks compare volume, area and moments. A part can therefore be flagged as reshaped without a localized patch. A small move beside an edit is not listed, and the distance is then measured from where the part was. A smaller difference is not listed, but the result says how large it is, also beside other changes. Very small ones are left out as rounding: up to a hundred-thousandth of the distance from the origin to the far end of the model, which is 0.001 mm at 100 mm, 0.01 mm at 1 m and 0.1 mm at 10 m. A threshold of 0.001 mm, the smallest one, shows where a difference of a flat face is. For a curved face the result says that it can also be another export. Use the threshold to screen for changes. Manufacturing tolerances require separate verification.

The distance of a part that moved is the distance of its centre of mass, not of the origin of its coordinate system. When the part also turned, some of its points moved further.

Sampling in both directions helps find moved holes and missing features. Triangles that both files have in the same place are not sampled. On all others, the points are about 1 mm apart. In our tests at the default threshold, every hole of 2.5 mm or more in a plate was found or came with the sentence below. A few holes of 2 mm in long, narrow sheets were missed without it (5 of 240). When the parts have more than about 0.7 m² of surface together, the points can be further apart. The report then says how large a hole could be missed, such as "On surfaces this large, a hole of up to 5 mm could be missed." Export only the parts that you changed to look closer. Sampling can miss tiny edits and confuse rotations with shape changes. A peak distance describes the surfaces at sampled points. It does not measure the exact displacement of a feature. A volume is only compared and shown when both meshes are closed.

Many programs write loose surfaces to an IGES file and no solids. The groups in the file then say which surfaces are one part. In a file without groups, surfaces that meet at their corners are one part, so two parts that touch corner to corner read as one. Surfaces that do not meet are not sorted, and the result says so. When the two files sort the same surfaces into other parts, those parts are compared as one.

A mesh cuts a curve into flat facets. An export with other settings has other facets, which changes the volume and area of a round part without an edit. When the surfaces stay within the threshold and the corners of both meshes fit one curve, the result says how far they differ, and that this can be a small edit or another export of the same shape. The two cannot be told apart there. The browser makes the triangles of STEP, IGES and BREP files itself, so this can also follow an export that writes the same surface in another way. When a corner does not fit, the part is listed with its distance, even below the threshold. Coarse facets can be further apart than the threshold. The part is then listed as "Shape inconclusive", because a small edit could hide between them. Export both revisions with the same settings to be sure. Flat sides that meet at the same angle in both files, such as a bevel, are no facets, and a change there is listed as reshaped.

A part with other colors is listed in STEP, IGES and DAE, with the colors by their share of the surface. When a face has the color that another one had, that is listed too, also for a part that moved. Of a part that turned, only the share of each color is compared, and of a reshaped part nothing more. The Report tab says on how many parts that is so, also when a model is too large to search all of its faces. A face that moved together with its color is no change of color. In 3MF and OBJ, colors are not compared. A report without changes says so when the two files write them in another way.

A hint says when two files are probably not two versions of one part. One file is 10, 25.4 or 1,000 times as large, or two units apart in another way: check the units. On the site, a link then compares again in the unit that fits. Two single parts share almost no surface: check that you chose the right files. The changes are listed all the same.

The browser makes the triangles of a STEP file itself, and across a thread they can be off by half a millimetre. When both files are STEP, it therefore looks up the exact faces of a part in both files before it lists the part as reshaped. The part is unchanged only when every face has the same kind and the same numbers, within 0.001 mm for points, and the same edges and corners. If a part cannot be found for certain, for example one that is only round, the triangles decide as in other formats.

From the same faces, the row of a reshaped STEP part names its round holes: `hole 7.25 → 7.55 mm`, `new 8 mm hole`, `3 holes of 3.3 mm moved 0.9 mm`. A hole is a round wall that goes at least 240° around its axis, with nothing on the axis, so a rounded edge or the end of a slot is none. The triangles have to show it too. It ends with `and other changes` unless every other face of the part has the same surface and the same outline in both files. When this is not certain, the row says how far the surfaces are apart, as for other formats.

## Drawings

Entities with equal geometry match first, whatever their handle, order, direction, start corner or angle notation. Coordinates that differ by 0.0001 mm or less count as equal. Handles then explain edits where the unchanged entities around them kept theirs. The rest match only when they share a type and layer, are clearly nearest to each other and moved by no more than their own size. Anything else is listed as removed and added, so keep handles stable to see a long move as one change.

When a drawing moved as a whole, was turned by a right angle or was mirrored, this is said once. Edits are then measured apart from it, and the old places in the list are those after that move. It is only said when it is certain: at least ten entities and half of the drawing are found again after the move, with everything at its edge, and nothing stayed where it was. Otherwise the changes are listed one by one. Holes that moved together in a plate, or with a plate that became longer, are such changes. Texts move with the drawing. When it was turned or mirrored, the places of texts and the shapes of filled areas are not compared, and the report says so.

An arc that joins two straight edges smoothly is read as a rounded corner. The corner is listed where the edges would meet, with its radius, so a new radius is one change. Any other arc in an outline is listed after the point where it starts, with its radius and angle. A positive angle runs counterclockwise. Line widths are not compared.

An outline with several edits is one change, such as "28 corners: 4 corners moved, up to 10 mm". Its corners are matched along the line, whatever its first corner or direction, and the details list each one with its radius or the arc after it. The numbers of the points are those of the old file. An outline of which nothing stayed in place is listed with its size, or with the number of its corners.

An old-style polyline (POLYLINE) is read as the outline that it draws. One in 3D, with a width or with a fitted curve is refused. Circles, arcs, outlines and blocks that a program mirrored to the back of the sheet are compared where one sees them. Any other direction, a height or a thickness is refused.

A spline is one change, however many control points it has. The report says how far it moved as a whole, or about how far the new curve lies from the old one, which can be up to 5% too little. A curve that is only written with other control points is listed as the same curve. Where a file has fit points and no control points, the preview and the distances are approximate.

An ellipse is listed with its center, its size, such as "10 × 6 → 12 × 6", the direction of its first axis and, when it is not closed, its arc. The first axis is the longer one in the old file, and it stays the first when only the other one grows. The angles of an arc are those of the DXF format, which counts them on the circle that the ellipse is a stretched copy of.

A block is replaced by the geometry that it places, moved, turned, mirrored, scaled and repeated, also when it is inside another block. A block that moved, turned, came or went is one change, such as "PORT 32, place 50, 30 → 60, 30", where 32 is the handle of the placed block. An edit of its definition is one change too, which says in how many places the block is used and names up to three entities of each kind of edit. The JSON report lists every entity under `evidence.entities`, and the drawing marks each one. A policy such as `fail-on: removed` looks at those too, so it sees a hole that was deleted from a block. A block that only shares its name with an old one is listed as removed and added. Entities on layer 0 of a block are on the layer that the block is placed on. A block that is stretched in one direction can hold lines, ellipses, splines and straight polylines, but no circles or arcs. Blocks from another file are refused.

Texts, dimensions, leaders, filled areas (hatches and solids), points and block attributes are left out of the preview and of the list of changes. They are compared as they are written, without handles and in any order, and a dimension or leader together with its style. The report says how many were left out and how many differ, such as "Left out: 1 dimension, 3 texts. 1 text differs." It does not say what is different. Some differences still read as the same: the text in the stored picture of a dimension (a block such as `*D1`), and the font of a text style. An exporter that writes the same text in another way makes it differ. A drawing with nothing else is refused. A polyline with a single corner draws nothing. It is left out and counted too.

Viewports, tables and the shapes of a paper layout, such as its frame, are not compared at all. The report counts them, such as "Not compared: 3 layout shapes, 1 viewport." Texts and block attributes of the layout are compared as they are written, so a new revision letter in the title block is noticed. This holds for every layout, also one that was not open when the file was saved. The first viewport with number 1 in a layout is the sheet itself and is not counted. 3D faces and other shapes that change what the drawing shows are refused, so that a report without changes never hides one.

Drawings can be in millimeters, centimeters, decimeters, meters, inches, mils, feet, yards or micrometers. The list is in millimeters, so a slot that moved by 10 micrometers moved by 0.01 mm. One in nanometers or another unit is refused with its name, because the smallest difference that is listed is 0.0001 mm.

Letters are read as UTF-8, or else in the code page that the drawing names. Heights of up to 0.001 mm count as flat.

A program that writes fewer decimals moves every corner by up to half of the last one. When rounding the longer numbers gives exactly the shorter ones, this is said in one sentence with the number of shapes and the largest distance, and these shapes are not listed. A rounded angle or bulge can take a long arc much further. So a shape with any point more than 0.005 mm away stays in the list. Every other number is an edit and is listed. This holds for three or more decimals of a millimeter, or four of an inch, and when at least eight different numbers were rounded. In a drawing in micrometers the limits are a thousandth, so there a rounding that moves a shape by more than 0.0001 mm is listed. When the new file has more decimals, at least half of the drawing has to differ in this way, and not as if it was moved, turned or stretched. Otherwise the shapes are listed one by one. Numbers that were cut off instead of rounded are listed too.

A drawing is shown from straight above. Drag or use the arrow keys to move it, and scroll to zoom to the pointer. Lines keep their width at every zoom.

A drawing can have up to 5,000 entities and 325,000 preview points. A circle takes 65 of them. Its blocks can hold 50,000 entities and 325,000 corners of old-style polylines, also those that it does not use. A drawing that defines a block twice, or after its use, is refused.

## Robotics

Choose **Try a robot arm comparison** in the empty file picker. Select the forearm mass or elbow limit to inspect its old and new values. The preview shows zero joint angles. It draws primitives, markers and connectors. External geometry appears schematically. Simulation plugins and materials are excluded.

Expand macros in a trusted ROS workspace before review. Xacro, includes and expressions from a pull request are never executed.

```sh
xacro robot.urdf.xacro > robot.urdf
```

For repositories that store both files, scope the Action to the generated URDF and the mesh paths. A file with raw macros is listed as not compared.

## Native CAD

For SolidWorks, Fusion or Onshape, export both revisions as STEP from the same configuration, origin and unit system. Keep the exported path stable in Git. Use the original CAD tool to review feature history, mates, parameters or design intent. Compair does not open proprietary source files or connect to vendor accounts.

## Command line

With Node 24 installed, run from the repository root.

```sh
cd site
npm ci
node scripts/review.mjs public/examples/arm-v1.urdf public/examples/arm-v2.urdf
DATUM_BASE_UNIT=in DATUM_HEAD_UNIT=mm DATUM_THRESHOLD=0.2 node scripts/review.mjs old.stl new.obj
```

This command uses the browser comparison engine. It exits with code 0 when it compared the files, 1 when `FAIL_ON` names a change that it found, 2 when it failed, 65 when a file is sound but outside the formats above, and 66 when a STEP, IGES or BREP file is damaged. Use `datum diff` for exact STEP checks. In GitHub, set the Action inputs `unit` and `surface-threshold` to change the defaults. Supported unit values are `mm`, `cm`, `m` and `in`. The Action reviews files that were modified, renamed or moved. It lists new and deleted files separately. Use `fail-on: property_changed` to require review for robot or drawing property edits. Run on a Linux runner with full history and Git LFS enabled.
