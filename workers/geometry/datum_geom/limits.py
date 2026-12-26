"""Resource limits and the numerical tolerance policy. See docs/geometry.md."""

import os

MAX_STEP_BYTES = int(os.environ.get("DATUM_MAX_STEP_BYTES", 200 * 1024 * 1024))
MAX_DEFINITIONS = int(os.environ.get("DATUM_MAX_DEFINITIONS", 20000))
MAX_INSTANCES = int(os.environ.get("DATUM_MAX_INSTANCES", 200000))
PARSE_TIMEOUT_S = int(os.environ.get("DATUM_PARSE_TIMEOUT_S", 600))
PARSE_MEMORY_BYTES = int(os.environ.get("DATUM_PARSE_MEMORY_BYTES", 4 * 1024 * 1024 * 1024))

# Linear tolerance in mm. Distances at or below it count as touching.
LIN_TOL = 1e-4
# Mass-property screen: relative differences above this mean "different". Below it
# the boolean check decides. Adaptive integration error is about 1e-5 relative.
PROP_REL_TOL = 1e-3
# Relative accuracy for adaptive volume and area integration of free-form faces.
GPROP_EPS = 1e-6
# Absolute volume (mm^3) below which a boolean common counts as empty.
VOL_ABS_TOL = 1e-3
# Mesh deflection for visualisation and sampled descriptors.
MESH_LINEAR_DEFLECTION = 0.1
MESH_ANGULAR_DEFLECTION = 0.5
# A face is not drawn in full when its triangles cover less than this share of it and more (mm^2) is missing.
# Real faces that are drawn reach 0.88. Smaller gaps cannot be seen at this deflection.
MESH_MIN_AREA_REL = 0.85
MESH_MIN_GAP = 0.01
D2_SAMPLES = 4096
# Sampled surface comparison: points per side, and the time allowed per part pair.
SURFACE_SAMPLES = 400
# Work budget per part pair, counted in exact distance queries so the result does
# not depend on machine load. The wall-clock limit is only a safety net.
EQUIVALENCE_MAX_QUERIES = 4000
EQUIVALENCE_BUDGET_S = float(os.environ.get("DATUM_EQUIVALENCE_BUDGET_S", 300))
D2_QUANTILES = 32
# Face comparison: a point of one part's face that is further (mm) than this from the
# other part is a difference. The same distance counts as the same placement elsewhere.
FACE_TOL = 1e-3
# The largest miss (mm) between a face and its own edges that is believed. A file can lead to
# any tolerance, even 1 mm. This is the accuracy that many STEP files declare.
OUTLINE_MAX = 0.01
# Volumes that differ by less than this fraction are the same number, give or take rounding.
SAME_VOLUME = 1e-9
# The coarsest rounding (mm) that is taken for one: 3 decimals of a millimetre, 4 of an inch.
# A file on a coarser grid is more likely a part designed in round numbers.
ROUNDING_MAX = 0.003
# An alignment is refined until the faces meet this closely (mm), if they do at all.
# Booleans on free-form faces 2e-6 mm apart can run for minutes; on exact ones they do not.
FACE_EXACT = 1e-9
# Triangles per face that give three points each (up to twice as many on some meshes).
FACE_TRIANGLES = 4
# Points in each direction on a face that has no usable triangles.
FACE_GRID = 4
# Square and round parts: planes of two parts lie alike when they are this close (mm), and two
# faces of one part lie in the same plane.
PLANE_TOL = 0.01
# More ways than this to lay one such part on the other are not tried. A cube has 24.
PLANE_TURNS = 48
# Naming changed holes. Axes, ends, radii and face centres closer than this (mm) are the same.
HOLE_TOL = 1e-3
# Remaining faces must agree in area to this fraction.
HOLE_AREA_REL_TOL = 1e-6
# In a hole's place the parts may differ by the hole's volume, to this fraction of it:
# between flat faces, and where the hole meets a curved one.
HOLE_FLAT_VOLUME_TOL = 1e-4
HOLE_VOLUME_TOL = 0.02
# Each changed hole costs a few booleans. Larger edits and parts keep the plain measurements.
HOLE_MAX_CHANGES = 16
HOLE_MAX_FACES = 1000

# Bumped whenever an algorithm's output can change; part of every cache key.
ALGO_VERSIONS = {
    "extract": "4",
    "part_props": "4",
    "mesh": "3",
    "equivalence": "17",
    "interference": "2",
}
