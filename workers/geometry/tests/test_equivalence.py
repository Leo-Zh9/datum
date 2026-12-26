"""A moved or turned hole is never "equivalent"; the same shape stored or placed differently still is."""

import math
import random
import re
import tempfile
from pathlib import Path

import numpy as np
import pytest
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import (
    BRepBuilderAPI_Copy,
    BRepBuilderAPI_MakeEdge,
    BRepBuilderAPI_MakeFace,
    BRepBuilderAPI_MakeWire,
    BRepBuilderAPI_NurbsConvert,
)
from OCP.BRepFeat import BRepFeat_SplitShape
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakePrism, BRepPrimAPI_MakeRevol
from OCP.GC import GC_MakeArcOfCircle
from OCP.Geom import Geom_CylindricalSurface
from OCP.Geom2d import Geom2d_Line
from OCP.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder
from OCP.gp import gp_Ax1, gp_Ax2, gp_Ax3, gp_Dir, gp_Dir2d, gp_Elips, gp_Pnt, gp_Pnt2d, gp_Vec
from OCP.BRepLib import BRepLib
from OCP.Interface import Interface_Static
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer
from OCP.TopAbs import TopAbs_EDGE
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS, TopoDS_Compound
from test_holes import UP, box, cut, drill, rod

from datum_geom import equivalence
from datum_geom.equivalence import _moved, compare
from datum_geom.props import part_properties


def states(a, b):
    pa, pb = part_properties(a), part_properties(b)
    return {compare(a, pa, "a", b, pb, "b")["state"], compare(b, pb, "b", a, pa, "a")["state"]}


def angle_plate(length, width, height, holes):
    return drill(BRepAlgoAPI_Fuse(box(length, width, height), box(8, width, height + 30)).Shape(), *holes)


def turned(shape, degrees, at, axis="y"):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    m = np.eye(4)
    m[:3, :3] = {"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]],
                 "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis]
    m[:3, 3] = np.array(at) - m[:3, :3] @ np.array(at)
    return _moved(shape, m)


def nurbs(shape):
    return BRepBuilderAPI_NurbsConvert(shape, True).Shape()


def placed(shape, rng):
    q, _ = np.linalg.qr(np.array([[rng.gauss(0, 1) for _ in range(3)] for _ in range(3)]))
    m = np.eye(4)
    m[:3, :3] = q * np.sign(np.linalg.det(q))
    m[:3, 3] = [rng.uniform(-200, 200) for _ in range(3)]
    return _moved(shape, m)


def test_overlap_larger_than_the_part_is_no_proof():
    # The principal axes of these two differ by 0.009 degrees. The kernel's overlap of
    # the nearly coincident solids comes out larger than either of them.
    size = 97.4171985448049, 70.51923622651164, 6.5582440810237905
    rest = [(62.44861276858696, 57.16333340291801, 5), (40.85150266397532, 35.6233095553949, 8),
            (83.1682048386752, 34.539550513415676, 6), (82.40140437194434, 13.263527043761819, 6)]
    a = angle_plate(*size, [(81.53781618852398, 55.918450308665605, 4), *rest])
    b = angle_plate(*size, [(82.30840481870794, 54.18916559590146, 4), *rest])
    assert states(a, b) == {"different"}


def test_impossible_overlap_is_a_failed_check(monkeypatch):
    a = angle_plate(90, 60, 8, [(30, 20, 5)])
    b = _moved(a, np.eye(4))
    monkeypatch.setattr(equivalence, "_volume", lambda shape: 1.01 * part_properties(a)["volume"])
    monkeypatch.setattr(equivalence, "surface_deviation", lambda a, b, m, budget: (float("inf"), m))
    assert states(a, b) == {"inconclusive"}


@pytest.mark.parametrize("to", [(80.0, 60.0), (60.05, 60.0)])
def test_small_hole_moved_in_a_large_plate(to):
    # The volume that changes is below the skin tolerance of a part this size.
    assert states(drill(box(300, 200, 1.5), (60, 60, 2)), drill(box(300, 200, 1.5), (*to, 2))) == {"different"}


@pytest.mark.parametrize("height, diameter, before, after", [
    (1.5, 2, 45, -45), (3, 3, 15, -15), (10, 5, 0, 0.5),
    (10, 5, 0, 0.023),  # 0.002 mm at the rims, a third of that at the centres of mesh triangles
    (10, 10 / math.sqrt(1.5), 0, 0.5),  # this wall also has the same moment of inertia about every axis
])
def test_hole_turned_about_its_middle(height, diameter, before, after):
    # The centre and area of the wall stay the same, and little volume changes.
    middle = 60, 60, height / 2
    a, b = (cut(box(300, 200, height), turned(rod(diameter, 100, (60, 60, height / 2 - 50)), angle, middle))
            for angle in (before, after))
    assert states(a, b) == {"different"}


def test_slanted_square_hole_turned():
    a, b = (cut(box(300, 200, 3), turned(box(2, 2, 100, (59, 59, -48.5)), angle, (60, 60, 1.5))) for angle in (20, -20))
    assert states(a, b) == {"different"}


def test_turned_hole_beside_many_others():
    # Enough coincident walls for the boolean to fail, and the ends of the turned wall
    # barely leave the flat faces.
    body, holes, builder = BRepAlgoAPI_Fuse(box(260, 140, 120), box(260, 14, 200)).Shape(), TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(holes)
    for i in range(14):
        for j in range(9):
            builder.Add(holes, rod(3, 121, (16 + 11 * i, 45 + 10 * j, -0.5)))
    body, tool = cut(body, holes), rod(10, 240, (248, 30, -60))
    assert states(cut(body, tool), cut(body, turned(tool, 0.35, (248, 30, 60), "x"))) == {"different"}


@pytest.mark.parametrize("by, state", [(0.002, "different"), (0.0005, "equivalent")])
def test_tolerance_for_a_moved_hole(by, state):
    # Sideways to the first points on the wall: points all round it are needed.
    a, b = (drill(box(300, 200, 10), (60, y, 5), (200, 150, 8)) for y in (60, 60 + by))
    assert states(a, b) == {state}


@pytest.mark.parametrize("more", [[], [(50, 45, 5)]])
def test_hole_moved_to_the_mirrored_place_is_a_part_turned_over(more):
    # The second plate is the first one turned over, and never the first one in place.
    a, b = (drill(box(100, 60, 6), (x, 20, 8), *more) for x in (20, 80))
    over = [[-1, 0, 0, 100], [0, 1, 0, 0], [0, 0, -1, 6], [0, 0, 0, 1]]
    pa, pb = part_properties(a), part_properties(b)
    for result in (compare(a, pa, "a", b, pb, "b"), compare(b, pb, "b", a, pa, "a")):
        assert result["state"] == "equivalent"
        assert result["evidence"]["alignment"] != "identity"
        assert np.array(result["evidence"]["transform"]).reshape(4, 4) == pytest.approx(np.array(over), abs=1e-6)


def test_mirror_image():
    flip = np.diag([-1.0, 1, 1, 1])
    def bracket(y, width=20):
        return drill(BRepAlgoAPI_Fuse(box(60, 30, 8), box(8, width, 40)).Shape(), (20, y, 3))
    def mirrored(a, b):
        result = compare(a, part_properties(a), "a", b, part_properties(b), "b")
        assert result["state"] == "different" and "mirror_error" not in result["evidence"]
        return result["evidence"].get("mirrored", False)
    image = _moved(bracket(20), flip)
    for other in (image, placed(image, random.Random(3)), nurbs(placed(image, random.Random(4)))):
        assert mirrored(bracket(20), other) and mirrored(other, bracket(20))
    # An edit as well, or only an edit, is not a mirror image.
    assert not mirrored(bracket(20), _moved(bracket(20.5), flip))
    assert not mirrored(bracket(20), bracket(20.5))
    # The wide bracket is symmetric but for its hole, so the hole at the mirrored place gives the mirror image.
    assert mirrored(bracket(10, 30), bracket(20, 30))
    # Its own mirror image is the same part.
    assert states(bracket(15, 30), _moved(bracket(15, 30), flip)) == {"equivalent"}


@pytest.mark.parametrize("digits", [2, 3])
@pytest.mark.parametrize("shape", [
    box(100, 60, 6), drill(box(108.7, 54.3, 8.1), (10.7, 10.7, 6), (98, 10.7, 6), (10.7, 43.6, 6), (98, 43.6, 6)),
    BRepAlgoAPI_Fuse(box(60, 30, 8), box(8, 30, 40)).Shape(),
    BRepAlgoAPI_Fuse(BRepAlgoAPI_Fuse(box(60, 30, 8), box(8, 30, 40)).Shape(), box(8, 30, 40, (52, 0, 0))).Shape(),
])
def test_part_that_is_its_own_image_was_not_mirrored(shape, digits):
    # Coarse rounding can make the boolean fail for a part that is the same.
    a = off_grid(shape)
    b = rounded(a, digits)
    for x, y in ((a, b), (b, a)):
        assert "mirrored" not in compare(x, part_properties(x), "a", y, part_properties(y), "b")["evidence"]


def test_hole_against_a_split_face():
    # Same face and edge counts, and every face of b lies on a. Only the wall of a does not lie on b.
    plate = box(300, 200, 1.5)
    split = BRepFeat_SplitShape(plate)
    top = next(f for f, c in zip(equivalence._Faces(plate).faces, equivalence._Faces(plate).centres) if c[2] > 1.4)
    split.Add(BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Pnt(0, 90, 1.5), gp_Pnt(300, 90, 1.5)).Edge()).Wire(), top)
    split.Build()
    a, b = drill(plate, (60, 60, 2)), split.Shape()
    assert [part_properties(a)[k] for k in ("faces", "edges")] == [part_properties(b)[k] for k in ("faces", "edges")]
    assert states(a, b) == {"different"}


def test_random_parts():
    rng = random.Random(12)
    for _ in range(8):
        length, width, height = rng.uniform(90, 160), rng.uniform(60, 85), rng.uniform(5, 14)
        spots = [(20 + x * (length - 40) / 3, 14 + y * (width - 28) / 2) for x in range(4) for y in range(3)]
        holes = [(*spot, rng.choice([3, 4, 5, 6, 8])) for spot in rng.sample(spots, rng.randint(2, 6))]
        far, turn = 10 ** rng.uniform(-2, 0.5), rng.uniform(0, 2 * math.pi)
        x, y, d = holes[0]
        a = angle_plate(length, width, height, holes)
        b = angle_plate(length, width, height, [(x + far * math.cos(turn), y + far * math.sin(turn), d), *holes[1:]])
        assert states(a, b) == {"different"}, (far, holes)
        assert states(a, placed(b, rng)) == {"different"}, (far, holes)
        assert states(a, placed(angle_plate(length, width, height, holes[::-1]), rng)) == {"equivalent"}, holes


def oval(x, y, a, b):
    ring = BRepBuilderAPI_MakeEdge(gp_Elips(gp_Ax2(gp_Pnt(x, y, -500), gp_Dir(0, 0, 1)), a, b)).Edge()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(ring).Wire()).Face(), gp_Vec(0, 0, 1000)).Shape()


SHAPES = {
    "round holes": angle_plate(110, 70, 9, [(30, 20, 5), (80, 45, 8)]),
    # The kernel puts the centre of this wall 11 mm off once it is free-form.
    "large oval hole": cut(angle_plate(2400, 1400, 200, []), rod(120, 400, (600, 300, -100)), oval(1200, 800, 200, 100)),
    # The kernel reports no overlap at all between this and its free-form copy.
    "tube": cut(rod(80, 60, (0, 0, 0)), rod(72, 80, (0, 0, -5)), rod(6, 80, (0, 0, 20), (1, 0.3, 0))),
    # Triangles on the flat faces reach into the holes where the web between them is thin.
    "thin web": angle_plate(110, 70, 9, [(40, 35, 20), (60.05, 35, 20)]),
}


@pytest.mark.parametrize("frame", ["same", "moved"])
@pytest.mark.parametrize("name", SHAPES)
def test_same_shape_as_free_form_surfaces(name, frame):
    a, b = SHAPES[name], nurbs(SHAPES[name])
    assert states(a, placed(b, random.Random(5)) if frame == "moved" else b) == {"equivalent"}


@pytest.mark.parametrize("misplaced, off, left", [
    (0, 5e-6, 1e-9),  # refined: booleans need the faces to meet exactly
    (5e-4, 1e-7, 1e-6),  # kept: the kernel misplaces centres of free-form faces, so refining on them is worse
])
def test_best_alignment_is_kept(misplaced, off, left):
    a, b, m = equivalence._Faces(SHAPES["round holes"]), equivalence._Faces(nurbs(SHAPES["round holes"])), np.eye(4)
    b.centres[:, 0] += misplaced
    m[:3, 3] = off
    same, best = equivalence._same_surface(a, b, m, equivalence.Budget())
    assert same and np.abs(best[:3, 3]).max() <= left


def halved(shape, x, y, d, start=0):
    return cut(shape, *[turned(rod(d, 100, (x, y, -50), UP, math.pi), start + half, (x, y, 0), "z") for half in (0, 180)])


def test_walls_split_differently():
    plate = angle_plate(110, 70, 9, [])
    assert states(halved(plate, 60, 40, 10), halved(plate, 60, 40, 10, 90)) == {"equivalent"}
    a, b = drill(halved(plate, 30, 20, 6), (80, 45, 6)), drill(halved(plate, 80, 45, 6), (30, 20, 6))
    assert part_properties(a)["faces"] == part_properties(b)["faces"]
    assert states(a, b) == {"equivalent"}


def test_different_face_counts_are_inconclusive():
    plate = angle_plate(110, 70, 9, [])
    assert states(halved(plate, 60, 40, 10), drill(plate, (60, 40, 10))) == {"inconclusive"}


def test_kernel_failure_on_faces_is_inconclusive(monkeypatch):
    def fail(shape):
        raise RuntimeError("kernel")
    monkeypatch.setattr(equivalence, "_Faces", fail)
    a = angle_plate(90, 60, 8, [(30, 20, 5)])
    assert states(a, _moved(a, np.eye(4))) == {"inconclusive"}


def test_faces_without_points_are_no_proof(monkeypatch):
    monkeypatch.setattr(equivalence, "_inner_points", lambda face: np.zeros((0, 3)))
    a, b = (drill(box(300, 200, 1.5), (x, 60, 2)) for x in (60, 80))
    assert states(a, b) == {"inconclusive"}
    assert states(a, _moved(a, np.eye(4))) == {"equivalent"}
    # Nodes on the rims all lie on the other plate, so the finer comparison must not run.
    a, b = (drill(box(300, 200, 10), (x, 60, 8)) for x in (60, 235))
    assert states(a, b) == {"different"}


def alignment(a, b):
    result = compare(a, part_properties(a), "a", b, part_properties(b), "b")
    assert result["state"] == "equivalent"
    return np.array(result["evidence"]["transform"]).reshape(4, 4)


def rounded(shape, digits, unit="MM"):
    """The shape after a STEP export with this many decimals."""
    writer = STEPControl_Writer()  # the first one resets the unit
    Interface_Static.SetCVal_s("write.step.unit", unit)
    try:
        writer.Transfer(shape, STEPControl_AsIs)
    finally:
        Interface_Static.SetCVal_s("write.step.unit", "MM")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder, "part.step")
        writer.Write(str(path))

        def cut_off(m):
            places = digits if m[1].startswith("CARTESIAN") else max(digits, 6)
            return m[1] + ",".join(f"{float(x):.{places}f}" for x in m[2].split(",")) + ")"

        path.write_text(re.sub(r"((?:CARTESIAN_POINT|DIRECTION)\('[^']*',\()([^)]*)\)", cut_off, path.read_text()))
        reader = STEPControl_Reader()
        reader.ReadFile(str(path))
        reader.TransferRoots()
        return reader.OneShape()


def moved(shape, x, y=0.0, z=0.0):
    m = np.eye(4)
    m[:3, 3] = x, y, z
    return _moved(shape, m)


def off_grid(shape):
    return moved(turned(shape, 17.3, (0, 0, 0), "x"), 1.23456789, -7.654321, 3.3333333)


FOUR_HOLES = drill(box(108.7, 54.3, 8.1), (10.7, 10.7, 6), (98, 10.7, 6), (10.7, 43.6, 6), (98, 43.6, 6))
SYMMETRIC = {
    "plate": box(100, 60, 6),
    "plate with four holes": FOUR_HOLES,
    "cube": box(20, 20, 20),
    "shaft": BRepAlgoAPI_Fuse(rod(13.49375, 31.75, (10.123456, 5, 0)), rod(8.73125, 12.30313, (10.123456, 5, 31.75))).Shape(),
}


@pytest.mark.parametrize("name", SYMMETRIC)
@pytest.mark.parametrize("digits, unit", [(4, "MM"), (6, "MM"), (5, "INCH")])
def test_a_part_written_again_did_not_move(name, digits, unit):
    # A boolean can fail on faces that are a little apart, and then only a turned copy passes it.
    for shape in (SYMMETRIC[name], off_grid(SYMMETRIC[name])):
        assert np.array_equal(alignment(shape, rounded(shape, digits, unit)), np.eye(4))


def test_rounding_does_not_turn_a_tiny_part():
    plate = drill(box(2, 1.2, 0.12), (0.4, 0.4, 0.16))
    assert np.array_equal(alignment(off_grid(plate), rounded(off_grid(plate), 5, "INCH")), np.eye(4))


@pytest.mark.parametrize("name", SYMMETRIC)
@pytest.mark.parametrize("by", [(30, 0, 0), (-250.37, 81.2, 13.3), (0.0008, 0.0008, 0), (0.002, 0, 0)])
def test_a_part_that_moved_did_not_turn(name, by):
    for shape in (SYMMETRIC[name], off_grid(SYMMETRIC[name])):
        m = alignment(moved(shape, *by), shape)
        assert np.array_equal(m[:3, :3], np.eye(3))
        assert m[:3, 3] == pytest.approx(np.array(by), abs=1e-6)


def test_the_smallest_turn_that_fits():
    for shape, axis in ((box(20, 20, 20), "x"), (box(60, 60, 6), "z")):
        for angle, least in ((20, 20), (70, 20), (90, 0), (180, 0), (200, 20)):
            m = alignment(shape, moved(turned(shape, angle, (0, 0, 0), axis), 40, 3))
            assert math.degrees(equivalence._angle(m)) == pytest.approx(least, abs=1e-4)


def test_an_alignment_that_cannot_be_improved_is_kept(monkeypatch):
    def fail(*args):
        raise RuntimeError("kernel")
    monkeypatch.setattr(equivalence, "_least_movement", fail)
    shape = drill(box(100, 60, 6), (20, 20, 8))
    assert alignment(moved(shape, 30), shape)[:3, 3] == pytest.approx([30, 0, 0], abs=1e-6)


def torus_piece(major, minor, start, end, turn, tilt):
    """A small solid of which one face is a piece of a torus."""
    def at(angle, radius=minor):
        return gp_Pnt(major + radius * math.cos(angle), 0, radius * math.sin(angle))
    arc = BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(at(start), at((start + end) / 2), at(end)).Value()).Edge()
    corners = [at(end), at(end, 0.8 * minor), at(start, 0.8 * minor), at(start)]
    sides = [BRepBuilderAPI_MakeEdge(p, q).Edge() for p, q in zip(corners, corners[1:])]
    face = BRepBuilderAPI_MakeFace(BRepBuilderAPI_MakeWire(arc, *sides).Wire()).Face()
    return turned(BRepPrimAPI_MakeRevol(face, gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), turn).Shape(), tilt, (0, 0, 0))


TORUS = [(20, 5, 3.5, 3.55, 0.3, 20), (10, 4, 1.9, 1.95, 0.3, 20), (12, 4, 3.4, 3.5, 0.2, 111.2)]


def without_mesh(shape):
    return BRepBuilderAPI_Copy(shape, True, False).Shape()


@pytest.mark.parametrize("size", TORUS)
def test_the_kernel_finds_the_distance_to_a_piece_of_a_torus(size):
    # Without a mesh its box lies beside the piece, and the kernel then measures to an edge.
    part = torus_piece(*size)
    props = part_properties(part)
    assert compare(without_mesh(part), props, "a", without_mesh(part), props, "b")["state"] == "equivalent"
    thicker = torus_piece(size[0], size[1] + 0.01, *size[2:])
    assert states(part, thicker) == {"different"}


def test_a_distance_alone_does_not_decide(monkeypatch):
    plate = drill(box(100, 60, 6), (20, 20, 8))
    monkeypatch.setattr(equivalence, "_farthest", lambda *args: 0.04)
    assert states(plate, moved(plate, 0)) == {"inconclusive"}
    assert states(plate, moved(plate, 30)) == {"inconclusive"}
    for x, d in ((20.01, 8), (20, 8.01), (60, 8)):
        assert states(plate, drill(box(100, 60, 6), (x, 20, d))) == {"different"}
    # Two holes that swapped their sizes: the volume and the centre of every face stay the same.
    swapped = [drill(box(100, 60, 6), (20, 20, d), (70, 35, 16.004 - d)) for d in (8, 8.004)]
    assert states(*swapped) == {"different"}
    # The kernel can get the overlap wrong. A face that is somewhere else is an edit all the same.
    monkeypatch.setattr(equivalence, "_volume", lambda shape: part_properties(plate)["volume"])
    monkeypatch.setattr(equivalence, "surface_deviation", lambda *args: (0.04, np.eye(4)))
    assert states(plate, drill(box(100, 60, 6), (20.01, 20, 8))) == {"different"}


def test_an_edge_that_is_a_little_off_is_no_edit(monkeypatch):
    # The overlap fails, and a node on an edge is 0.0005 mm away although the faces are the same.
    monkeypatch.setattr(equivalence, "_volume", lambda shape: 0.0)
    monkeypatch.setattr(equivalence, "surface_deviation", lambda a, b, m, budget: (0.0005, m))
    plate = drill(box(100, 60, 6), (20, 20, 8))
    assert states(plate, moved(plate, 0)) == {"inconclusive"}
    assert states(plate, drill(box(100, 60, 6.0005), (20, 20, 8))) == {"different"}
    monkeypatch.setattr(equivalence, "surface_deviation", lambda a, b, m, budget: (0.002, m))
    assert states(plate, moved(plate, 0)) == {"different"}


def set_tolerance(shape, tolerance):
    exp = TopExp_Explorer(shape, TopAbs_EDGE)
    while exp.More():
        BRep_Builder().UpdateEdge(TopoDS.Edge(exp.Current()), tolerance)
        exp.Next()
    return shape


def rimmed_block(radius=15.0, height=0.03, missing=0.0, recorded=0.009, length=60.0):
    """A block with a thin piece of a disc on it. The outline of the rim misses its upper edge by missing."""
    shape = BRepAlgoAPI_Fuse(box(length, 40, 20), rod(2 * radius, height, (20, 5, 20), UP, math.pi / 3)).Shape()
    if missing:
        face = rim(shape)
        surface, exp = BRep_Tool.Surface_s(face), TopExp_Explorer(face, TopAbs_EDGE)
        while exp.More():
            edge = TopoDS.Edge(exp.Current())
            curve = BRepAdaptor_Curve(edge)
            first, last = curve.FirstParameter(), curve.LastParameter()
            if all(abs(curve.Value(t).Z() - 20 - height) < 1e-7 for t in (first, last)):
                outline = BRep_Tool.CurveOnSurface_s(edge, face, 0.0, 0.0)
                p, q = (np.array([v.X(), v.Y()]) for v in (outline.Value(first), outline.Value(last)))
                up = 1 if surface.Value(p[0], p[1] + 1).Z() > surface.Value(*p).Z() else -1
                p, along = p - (0, up * missing), (q - p) / (last - first)
                line = Geom2d_Line(gp_Pnt2d(*map(float, p - first * along)), gp_Dir2d(*map(float, along)))
                BRep_Builder().UpdateEdge(edge, line, face, recorded)
            exp.Next()
    return shape


def rim(shape):
    return next(f for f in equivalence._Faces(shape).faces if BRepAdaptor_Surface(f).GetType() == GeomAbs_Cylinder)


@pytest.mark.parametrize("height, missing, recorded, state", [
    (0.03, 0.008, 0.009, "inconclusive"),
    (0.03, 0.008, 1, "inconclusive"),
    (0.2, 0.1, 1, "different"),  # points 0.04 mm past the outline: more than is believed
    (0.03, 0.008, 1e-7, "different"),  # nothing is recorded that explains it
])
def test_an_outline_that_misses_its_edge(height, missing, recorded, state):
    # Surfaces and edges are the same. The length keeps the volumes from being equal to the last digit.
    a, b = rimmed_block(height=height), rimmed_block(height=height, missing=missing, recorded=recorded, length=60.000001)
    assert states(a, b) == {state}


@pytest.mark.parametrize("by", [0.008, 0.012])
def test_an_edit_shows_whatever_tolerance_is_recorded(by):
    # A wall that moves leaves its surface, a little less or a little more than the cap.
    disc, plate = rimmed_block(), drill(box(100, 60, 6), (20, 20, 8))
    pairs = [(disc, rimmed_block(15 + by)), (disc, rimmed_block(height=0.03 + by)),
             (plate, drill(box(100, 60, 6), (20 + by, 20, 8))), (plate, drill(box(100, 60, 6), (20, 20, 8 + 2 * by))),
             (plate, drill(box(100 + by, 60, 6), (20, 20, 8)))]
    for a, b in pairs:
        assert states(set_tolerance(a, 1), set_tolerance(b, 1)) == {"different"}


def test_only_a_known_miss_on_the_surface_excuses_a_point():
    face = rim(rimmed_block(missing=0.008))
    on, beside = gp_Pnt(35, 5, 20.027), gp_Pnt(35.002, 5, 20.027)
    assert equivalence._past_the_outline(on, face, 0.005)
    assert not equivalence._past_the_outline(beside, face, 0.005)
    assert not equivalence._past_the_outline(on, face, 0.0095)  # further than recorded


COARSE = [(4, "INCH"), (3, "MM")]


def uneven_plate(x=23.4567, more=0.0):
    """A plate whose sizes are not round numbers. more makes it thicker."""
    return moved(drill(box(97.4171985, 60.5192362, 6.558244 + more), (x, 20.1234, 8)), 1.23456789, -7.654321, 3.3333333)


def check(a, b):
    result = compare(a, part_properties(a), "a", b, part_properties(b), "b")
    return result["state"], result["evidence"]


@pytest.mark.parametrize("digits, unit", COARSE)
@pytest.mark.parametrize("place", [lambda shape: shape, off_grid])
def test_rounding_alone_is_not_a_change(digits, unit, place):
    plate, mirrored = place(uneven_plate()), place(uneven_plate(97.4171985 - 23.4567))
    for a, b in ((plate, rounded(plate, digits, unit)), (rounded(plate, digits, unit), plate)):
        state, evidence = check(a, b)
        assert state != "different" and np.array_equal(np.reshape(evidence["transform"], (4, 4)), np.eye(4))
        assert (state == "inconclusive") == ("rounding_mm" in evidence)
    state, evidence = check(plate, rounded(mirrored, digits, unit))  # the plate turned over
    turn = math.degrees(equivalence._angle(np.reshape(evidence["transform"], (4, 4))))
    assert state != "different" and turn == pytest.approx(180, abs=0.01)


@pytest.mark.parametrize("digits, unit", COARSE)
def test_an_edit_that_rounding_can_hide_is_never_called_unchanged(digits, unit):
    plate = off_grid(uneven_plate())
    assert check(plate, rounded(off_grid(uneven_plate(more=0.0007)), digits, unit))[0] == "inconclusive"
    for edited in (uneven_plate(23.4667), uneven_plate(more=0.01)):
        assert states(plate, rounded(off_grid(edited), digits, unit)) == {"different"}


def test_small_edits_of_exact_files_are_still_found():
    # The same sizes as before files with few decimals were looked at.
    for place in (lambda shape: shape, off_grid):
        for edited in (uneven_plate(23.4587), uneven_plate(more=0.0005)):
            assert states(place(uneven_plate()), place(edited)) == {"different"}
    # Two files with the same decimals show an edit of the size of one step.
    a, b, c = (rounded(uneven_plate(more=more), 3) for more in (0, 0.001, 0.002))
    assert [equivalence.written_step(shape) for shape in (a, b, c)] == [0.001] * 3
    assert states(a, b) == states(a, c) == {"different"}


def test_an_edit_in_place_is_not_excused_by_a_turn_or_a_shift():
    # Turned over, or moved by half the edit, the two parts agree better than in place.
    a, b = (off_grid(drill(box(97.4171985, 60.5192362, 6.558244), (x, 30.2596181, 8), (83.2171985, 30.2596181, 8)))
            for x in (14.2, 14.205))
    assert states(rounded(a, 4, "INCH"), rounded(b, 4, "INCH")) == {"different"}
    a, b = (BRepAlgoAPI_Fuse(uneven_plate(), box(20.123, 15.457, 20.789, (50.123 + x, 0, 5))).Shape() for x in (0, 0.0012))
    assert states(a, rounded(b, 3)) == states(off_grid(a), rounded(off_grid(b), 3)) == {"different"}
    thicker = off_grid(uneven_plate(more=0.0035))
    assert states(off_grid(uneven_plate()), rounded(thicker, 4, "INCH")) == {"different"}


@pytest.mark.parametrize("size, unit, step", [
    ((100, 60, 6.5, 20.25), 1, 0),
    ((3.1875, 2.0625, 0.4375, 0.8125), 25.4, 0),  # sixteenths of an inch have 4 decimals
    ((4.3, 2.7, 0.3, 0.9), 25.4, 0),
    ((22.13, 60.27, 6.41, 9.93), 1, 0),  # designed with 2 decimals
    ((100.013, 60, 6.5, 20.25), 1, 0),
    ((97.4171985, 60.5192362, 6.558244, 23.4567), 1, 0),
    ((97.417, 60.519, 6.558, 23.457), 1, 0.001),
    ((3.8353, 2.3826, 0.2582, 0.9234), 25.4, 0.00254),
])
def test_rounding_is_seen_in_the_numbers(size, unit, step):
    length, width, height, x = (v * unit for v in size)
    assert equivalence.written_step(box(length, width, height, (x, 2 * x, 0))) == pytest.approx(step)


def test_a_hole_that_rounding_moved_is_not_named():
    # The outline is on the grid of the file, the hole lies half a step beside it.
    length, width, height, x, y, d = (25.4 * inch for inch in (3.8353, 2.3826, 0.2582, 0.92345, 0.71235, 0.3152))
    plate = drill(box(length, width, height), (x, y, d))
    state, evidence = check(plate, rounded(plate, 4, "INCH"))
    assert state == "inconclusive" and "rounding_mm" in evidence and "holes" not in evidence


def test_an_edit_that_adds_a_face_is_not_rounding():
    plate = off_grid(uneven_plate())
    assert states(plate, rounded(off_grid(drill(uneven_plate(), (60, 30, 4))), 3)) == {"different"}


def test_a_kernel_failure_leaves_the_exact_result(monkeypatch):
    def fail(shape):
        raise RuntimeError("kernel")
    monkeypatch.setattr(equivalence, "written_step", fail)
    state, evidence = check(uneven_plate(), uneven_plate(30))
    assert state == "different" and evidence["rounding_error"] == "RuntimeError"


def test_rounding_does_not_look_like_a_small_move():
    # In whole steps this part sits 0.0015 mm off, and then every face fits.
    shape = box(25.4, 50.8, 12.7, (1.23456789, 7.654321, 3.3333333))
    state, evidence = check(shape, moved(shape, 0.0009, 0.0009, 0.0009))
    assert state == "equivalent" and evidence["alignment"] == "shift"  # exact files: a real move
    state, evidence = check(shape, rounded(moved(shape, 0.0009, 0.0009, 0.0009), 4, "INCH"))
    assert (state, evidence["alignment"]) == ("inconclusive", "identity")


def test_two_fine_sizes_among_many_round_ones_are_no_rounding():
    steps = [box(200, 10 * i, 5 + 3.5 * i) for i in range(1, 9)]
    for step in steps[1:]:
        steps[0] = BRepAlgoAPI_Fuse(steps[0], step).Shape()
    assert equivalence.written_step(cut(steps[0], box(22.013, 8.007, 100))) == 0
    assert equivalence.written_step(box(22.013, 60.5, 6.25)) == 0


def test_a_part_that_moved_in_a_rounded_file_is_equivalent():
    shape = box(30.123, 20.457, 6.789, (1.234, 5.678, 9.013))
    assert equivalence.written_step(shape) == 0.001
    state, evidence = check(moved(shape, 30), rounded(shape, 3))
    assert (state, evidence["alignment"]) == ("equivalent", "shift")


def test_samples_alone_do_not_excuse_a_difference(monkeypatch):
    plate = off_grid(uneven_plate())
    coarse = rounded(plate, 3)
    a, b = part_properties(plate), part_properties(coarse)
    assert equivalence._within_rounding(plate, a, coarse, b)
    assert not equivalence._within_rounding(plate, a, coarse, {**b, "volume": b["volume"] + 30})
    monkeypatch.setattr(equivalence, "surface_deviation", lambda *args: (float("inf"), np.eye(4)))
    assert not equivalence._within_rounding(plate, a, coarse, b)


def test_the_surfaces_are_compared_in_both_directions():
    # Every point of the plate is near the one with the post, but not the reverse.
    plate, post = box(40, 30, 5.005), BRepAlgoAPI_Fuse(box(40, 30, 5), box(3, 3, 9)).Shape()
    assert equivalence.surface_deviation(post, plate, np.eye(4), equivalence.Budget(), 0.01)[0] > 1


def countersunk(mouth=3.2, depth=1.5, slant=0.0):
    """A plate with a countersunk hole. In some STEP files the seam of the cone slants by a rounding
    error, and then the kernel draws no triangles on it."""
    shape = cut(drill(box(100, 60, 6), (30, 25, 3.4)),
                BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(30, 25, 6), gp_Dir(0, 0, -1)), mouth, 1.7, depth).Shape())
    cone = next(f for f in equivalence._Faces(shape).faces if BRepAdaptor_Surface(f).GetType() == GeomAbs_Cone)
    exp = TopExp_Explorer(cone, TopAbs_EDGE)
    while not BRep_Tool.IsClosed_s(TopoDS.Edge(exp.Current()), cone):
        exp.Next()
    seam, sides = TopoDS.Edge(exp.Current()), []
    for side in (seam, TopoDS.Edge(seam.Reversed())):
        line = BRep_Tool.CurveOnSurface_s(side, cone, 0.0, 0.0)
        p, q = line.Value(0), line.Value(1)
        sides.append(Geom2d_Line(p, gp_Dir2d(slant, q.Y() - p.Y())))
    BRep_Builder().UpdateEdge(seam, *sides, cone, 1e-7)
    return without_mesh(shape)


def test_a_face_whose_outline_crosses_itself_equals_itself():
    """Such a face is on the motor gear of Jubilee: a strip of a thread, twisted once."""
    barrel = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))
    corners = [(math.pi, 2.5), (math.pi, 2.6), (3 * math.pi, 2.6), (3 * math.pi, 2.963), (3.38, 2.482)]
    wire = BRepBuilderAPI_MakeWire()
    surface = Geom_CylindricalSurface(gp_Ax3(barrel), 1.2645)
    for (u, v), (x, y) in zip(corners, corners[1:] + corners[:1]):
        line = Geom2d_Line(gp_Pnt2d(u, v), gp_Dir2d(x - u, y - v))
        wire.Add(BRepBuilderAPI_MakeEdge(line, surface, 0, math.hypot(x - u, y - v)).Edge())
    BRepLib.BuildCurves3d_s(wire.Wire())
    face = equivalence._Faces(BRepBuilderAPI_MakeFace(surface, wire.Wire(), True).Face())
    assert len(face.points(0))
    assert equivalence._farthest(face, face, np.eye(4), equivalence.Budget()) <= 1e-9


def test_an_edit_of_a_cone_that_is_not_drawn():
    slanted = countersunk(slant=1e-14)
    faces = equivalence._Faces(slanted).faces
    cone = next(f for f in faces if BRepAdaptor_Surface(f).GetType() == GeomAbs_Cone)
    # When this fails, the kernel draws the cone by itself.
    assert BRep_Tool.Triangulation_s(cone, TopLoc_Location()) is None
    points = equivalence._inner_points(cone)
    assert np.linalg.matrix_rank(points - points.mean(axis=0), tol=0.1) == 3  # all around, at several heights
    assert states(slanted, countersunk()) == states(slanted, moved(countersunk(slant=1e-14), 30)) == {"equivalent"}
    for edited in ((3.205, 1.5), (3.22, 1.5), (3.2, 1.52), (3.3, 1.5)):
        assert states(slanted, countersunk(*edited, slant=1e-14)) == {"different"}


def chip(mark=(-3.5, 3.5), second=None, size=(0.5, 0.5)):
    """A square package, 10 x 10 x 1 mm around the z axis, with a pocket of 0.05 mm in its top:
    round, or a rectangle when the two sizes differ. second adds a smaller round pocket.
    The pockets are too small to tell the moments of inertia apart."""
    x, y, (w, h) = *mark, size
    pocket = rod(w, 1, (x, y, 0.95)) if w == h else box(w, h, 1, (x - w / 2, y - h / 2, 0.95))
    shape = cut(box(10, 10, 1, (-5, -5, 0)), pocket, *([rod(0.3, 1, (*second, 0.95))] if second else []))
    assert not equivalence._alignments(part_properties(shape), part_properties(shape))[1]
    return shape


def turn_between(a, b):
    """Degrees by which b has to turn to lie on a."""
    return math.degrees(equivalence._angle(alignment(a, b)))


@pytest.mark.parametrize("to", [
    (-3.0, 3.5), (-3.498, 3.5),
    (-4.2, math.sqrt(24.5 - 4.2 ** 2)),  # as far from the middle as before
])
def test_a_mark_that_moved_on_a_square_part(to):
    # No moment of inertia tells how a square part lies. Its flat sides do.
    assert states(chip(), chip(to)) == {"different"}


def test_a_hole_that_moved_in_a_square_part():
    assert states(drill(box(10, 10, 2.5), (5, 5, 2)), drill(box(10, 10, 2.5), (5.5, 5, 2))) == {"different"}
    assert states(drill(box(10, 10, 2.5), (5, 5, 2)), drill(box(10, 10, 2.5), (5.0005, 5, 2))) == {"equivalent"}


def test_two_square_parts_of_equal_mass():
    # The same pocket lengthwise and crosswise: volume, area and the moments are the same.
    assert states(chip((-3, 2), size=(0.5, 0.25)), chip((-3, 2), size=(0.25, 0.5))) == {"different"}


@pytest.mark.parametrize("angle", [90, 180, 37])
def test_a_square_part_that_was_turned_is_the_same_part(angle):
    for at in ((0, 0, 0), (40, -3, 12)):
        b = turned(chip(), angle, at, "z")
        assert states(chip(), b) == {"equivalent"}
        assert turn_between(chip(), b) == pytest.approx(angle, abs=1e-4)
    m = alignment(moved(chip(), 30, -4, 2), chip())
    assert np.array_equal(m[:3, :3], np.eye(3)) and m[:3, 3] == pytest.approx([30, -4, 2], abs=1e-6)


def test_a_mark_in_the_next_corner_is_the_part_turned():
    # In place only the mark differs, as after an edit. But this is the same part, a quarter turn on.
    assert states(chip(), chip((3.5, 3.5))) == {"equivalent"}
    assert turn_between(chip(), chip((3.5, 3.5))) == pytest.approx(90, abs=1e-4)


def test_the_mirror_image_of_a_square_part():
    a, image = chip(second=(3.5, 3.5)), chip((3.5, 3.5), second=(-3.5, 3.5))
    assert states(a, image) == states(a, placed(image, random.Random(6))) == {"different"}


def split_top(shape, start, end):
    """The shape with its top face cut in two along a line."""
    faces = equivalence._Faces(shape)
    top = next(f for f, c in zip(faces.faces, faces.centres) if c[2] > 0.99)
    split = BRepFeat_SplitShape(shape)
    split.Add(BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Pnt(*start, 1), gp_Pnt(*end, 1)).Edge()).Wire(), top)
    split.Build()
    return split.Shape()


def test_a_turned_square_part_whose_faces_are_cut_differently():
    # The planes are the same however a file cuts them into faces. The face centres are not.
    a = split_top(chip(), (-5, 0), (5, 0))
    b = split_top(turned(chip(), 90, (0, 0, 0), "z"), (-5, 1), (5, 1))
    assert part_properties(a)["faces"] == part_properties(b)["faces"] == part_properties(chip())["faces"] + 1
    assert len(equivalence._flat_faces(a, np.array(part_properties(a)["centroid"]))) == 7  # six sides and the pocket
    assert states(a, b) == {"equivalent"}
    assert states(a, split_top(turned(chip((-3, 3.5)), 90, (0, 0, 0), "z"), (-5, 1), (5, 1))) == {"different"}


def test_a_free_form_face_leaves_a_square_part_undecided():
    # Such a face may be flat without a plane to read, and the kernel does not always find the distance to it.
    # Here it is the wall of the hole, then the wall and the floor of the pocket, then every face.
    for a, b in ((cut(box(10, 10, 2.5), nurbs(rod(2, 20, (x, 5, -5)))) for x in (5, 5.5)),
                 (cut(box(10, 10, 1, (-5, -5, 0)), nurbs(rod(0.5, 1, (x, 3.5, 0.95)))) for x in (-3.5, -3.0)),
                 (chip(), nurbs(chip((-3.0, 3.5))))):
        assert states(a, b) == {"inconclusive"}
    assert states(chip(), nurbs(turned(chip(), 90, (0, 0, 0), "z"))) == {"equivalent"}


def prism(sides, radius, height):
    corners = [gp_Pnt(radius * math.cos(2 * math.pi * i / sides), radius * math.sin(2 * math.pi * i / sides), 0) for i in range(sides)]
    wire = BRepBuilderAPI_MakeWire()
    for start, end in zip(corners, corners[1:] + corners[:1]):
        wire.Add(BRepBuilderAPI_MakeEdge(start, end).Edge())
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(wire.Wire()).Face(), gp_Vec(0, 0, height)).Shape()


@pytest.mark.parametrize("part", [
    lambda x: drill(rod(20, 3, (0, 0, 0)), (x, 0, 2), (-2.5, 4.330127, 2), (-2.5, -4.330127, 2)),  # round: no two flat faces across each other
    lambda x: drill(prism(60, 10, 3), (x, 0, 2), (-2.5, 4.330127, 2), (-2.5, -4.330127, 2)),  # more turns fit than are tried
])
def test_parts_whose_turn_cannot_be_known_stay_undecided(part):
    assert equivalence._flat_turns(part(5), part_properties(part(5)), part(5.05), part_properties(part(5.05))) is None
    assert states(part(5), part(5.05)) == {"inconclusive"}
    assert states(part(5), turned(part(5), 37, (0, 0, 0), "z")) == {"equivalent"}


def test_a_kernel_failure_on_the_flat_faces_leaves_a_square_part_undecided(monkeypatch):
    def fail(*args):
        raise RuntimeError("kernel")
    monkeypatch.setattr(equivalence, "_flat_turns", fail)
    assert states(chip(), chip((-3.0, 3.5))) == {"inconclusive"}


def test_a_square_part_in_a_rounded_file_stays_undecided():
    # Its planes are not where those of the part were, and the rounding moves every face a little.
    part = chip((-3.4567, 3.5123))
    for b in (part, turned(part, 90, (0, 0, 0), "z")):
        assert "different" not in states(off_grid(part), rounded(off_grid(b), 3))
    edited = rounded(off_grid(chip((-3.4467, 3.5123))), 3)
    assert equivalence.written_step(edited) == 0.001
    assert states(off_grid(part), edited) == {"inconclusive"}


def test_a_failed_boolean_does_not_make_a_square_part_different(monkeypatch):
    # The mark moved by half of face_tol, so the faces agree. The kernel finds no overlap, as it does
    # for some faces that nearly coincide, and the finer comparison sees the 0.0005 mm.
    monkeypatch.setattr(equivalence, "_volume", lambda shape: 0.0)
    monkeypatch.setattr(equivalence, "surface_deviation", lambda a, b, m, budget, tol=0: (5e-4, m))
    assert states(chip(), chip((-3.4995, 3.5))) == {"inconclusive"}


def test_a_square_part_whose_faces_cannot_decide_gets_one_boolean(monkeypatch):
    # A second pocket adds faces, and then the faces are not compared. Each further alignment
    # would cost one more boolean and could not make the parts different.
    booleans = []
    monkeypatch.setattr(equivalence, "BRepAlgoAPI_Common", lambda *shapes: booleans.append(shapes) or BRepAlgoAPI_Common(*shapes))
    a, b = chip(), cut(chip(), rod(1, 1, (3.5, 3.5, 0.95)))
    assert compare(a, part_properties(a), "a", b, part_properties(b), "b")["state"] == "inconclusive"
    assert len(booleans) == 1
