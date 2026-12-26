"""Layered geometric equivalence between two part definitions.

Result is one of "equivalent", "different", "inconclusive", with the evidence used.
Equal volume, area or bounding box never proves equivalence on its own: the final
"equivalent" always comes from identical kernel data, or from sampled points of
every face lying on the other part plus a boolean symmetric difference or a finer
surface comparison.
"""

from __future__ import annotations

import itertools
import math
import time

import numpy as np
from OCP.BRep import BRep_Builder, BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
from OCP.Bnd import Bnd_OBB
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GeomAbs import GeomAbs_Cone, GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Sphere, GeomAbs_Torus
from OCP.GeomAPI import GeomAPI_ProjectPointOnSurf
from OCP.gp import gp_Pnt, gp_Pnt2d, gp_Trsf
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_VERTEX
from OCP.TopExp import TopExp, TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Compound, TopoDS_Shape
from OCP.collections import IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as MapOfShapes

from . import limits
from .holes import changed_holes

EQUIVALENT, DIFFERENT, INCONCLUSIVE = "equivalent", "different", "inconclusive"


def _rel(a: float, b: float) -> float:
    m = max(abs(a), abs(b))
    return 0.0 if m == 0 else abs(a - b) / m


def _volume(shape: TopoDS_Shape) -> float:
    p = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, p, limits.GPROP_EPS, False)
    return p.Mass()


def _trsf(m: np.ndarray) -> gp_Trsf:
    t = gp_Trsf()
    t.SetValues(*[float(m[r, c]) for r in range(3) for c in range(4)])
    return t


def _moved(shape: TopoDS_Shape, m: np.ndarray) -> TopoDS_Shape:
    return BRepBuilderAPI_Transform(shape, _trsf(m), True).Shape()


def _frame(props: dict) -> np.ndarray:
    """Principal-axis frame: columns are axes, origin at the centroid."""
    f = np.eye(4)
    f[:3, :3] = np.array(props["principal_axes"]).T
    if np.linalg.det(f[:3, :3]) < 0:
        f[:3, 2] *= -1
    f[:3, 3] = props["centroid"]
    return f


def _obb_frames(shape: TopoDS_Shape) -> list[np.ndarray]:
    """Oriented bounding box frames, axes sorted by half-size. When half-sizes tie,
    every ordering of the tied axes is returned so square or cubic parts still align."""
    box = Bnd_OBB()
    BRepBndLib.AddOBB_s(shape, box, False, True, False)
    if box.IsVoid():
        return []
    axes = [box.XDirection(), box.YDirection(), box.ZDirection()]
    halves = [box.XHSize(), box.YHSize(), box.ZHSize()]
    c = box.Center()
    order = sorted(range(3), key=lambda i: halves[i])
    scale = max(max(halves), 1e-12)
    perms = set()
    for p in itertools.permutations(order):
        if all(abs(halves[p[i]] - halves[order[i]]) <= 1e-6 * scale for i in range(3)):
            perms.add(p)
    frames = []
    for p in sorted(perms):
        f = np.eye(4)
        for col, ax in enumerate(p):
            d = axes[ax]
            f[:3, col] = (d.X(), d.Y(), d.Z())
        if np.linalg.det(f[:3, :3]) < 0:
            f[:3, 2] *= -1
        f[:3, 3] = (c.X(), c.Y(), c.Z())
        frames.append(f)
    return frames


def _surface_points(shape: TopoDS_Shape, cap: int) -> list:
    """Points that lie exactly on the shape's faces (triangulation nodes). At most
    `cap` points: an even share per face, at least one per face while the face
    count allows; on parts with more faces than `cap`, every k-th face."""
    from OCP.TopLoc import TopLoc_Location

    BRepMesh_IncrementalMesh(shape, limits.MESH_LINEAR_DEFLECTION, False, limits.MESH_ANGULAR_DEFLECTION, True)
    faces = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        faces.append(TopoDS.Face(exp.Current()))
        exp.Next()
    if not faces:
        return []
    stride = max(1, -(-len(faces) // cap))
    per_face = max(1, cap // len(faces))
    pts = []
    for face in faces[::stride]:
        loc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is None or tri.NbNodes() == 0:
            continue
        n = tri.NbNodes()
        step = max(1, n // per_face)
        for i in range(1, n + 1, step):
            pts.append(tri.Node(i).Transformed(loc.Transformation()))
    return pts[: cap * 2]


class Budget:
    """Exact distance queries left for one part pair, plus a wall-clock safety net."""

    def __init__(self):
        self.queries = limits.EQUIVALENCE_MAX_QUERIES
        self.deadline = time.monotonic() + limits.EQUIVALENCE_BUDGET_S

    def spent(self) -> bool:
        return self.queries <= 0 or time.monotonic() > self.deadline


def _closest(points, shape, stop_above=None, budget=None):
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape

    pairs, worst = [], 0.0
    for p in points:
        if budget is not None:
            if budget.spent():
                return None, float("inf")
            budget.queries -= 1
        d = BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(p).Vertex(), shape)
        if not d.IsDone():
            return None, float("inf")
        q = d.PointOnShape2(1)
        pairs.append(((p.X(), p.Y(), p.Z()), (q.X(), q.Y(), q.Z())))
        worst = max(worst, d.Value())
        if stop_above is not None and worst > stop_above:
            return pairs, worst
    return pairs, worst


def _kabsch(pairs) -> np.ndarray:
    """Rigid transform that best maps the first points of each pair onto the second."""
    P = np.array([p for p, _ in pairs])
    Q = np.array([q for _, q in pairs])
    cp, cq = P.mean(axis=0), Q.mean(axis=0)
    U, _, Vt = np.linalg.svd((P - cp).T @ (Q - cq))
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    m = np.eye(4)
    m[:3, :3] = R
    m[:3, 3] = cq - R @ cp
    return m


class _Faces:
    """The faces of a shape, their centres, and all of them as one shape without an inside."""

    def __init__(self, shape: TopoDS_Shape):
        # The kernel skips a face when its box is further away than an edge, and without a mesh
        # the box of a small piece of a torus can lie beside it. Then the distance to that piece
        # would be the one to its edge.
        BRepMesh_IncrementalMesh(shape, limits.MESH_LINEAR_DEFLECTION, False, limits.MESH_ANGULAR_DEFLECTION, True)
        self.faces, centres = [], []
        self.skin, builder = TopoDS_Compound(), BRep_Builder()
        builder.MakeCompound(self.skin)
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face, p = TopoDS.Face(exp.Current()), GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, p, limits.GPROP_EPS, False)
            c = p.CentreOfMass()
            self.faces.append(face)
            centres.append([c.X(), c.Y(), c.Z()])
            builder.Add(self.skin, face)
            exp.Next()
        self.centres = np.array(centres)
        self._points: dict[int, np.ndarray] = {}

    def points(self, i: int) -> np.ndarray:
        if i not in self._points:
            self._points[i] = _inner_points(self.faces[i])
        return self._points[i]


def _inner_points(face) -> np.ndarray:
    """Points exactly on the face, inside its outline and never all on one line, taken from its mesh.
    Triangulation nodes will not do: those of a hole wall all sit on the rims, which
    also lie on the flat faces of a part whose hole is somewhere else. The kernel draws no mesh
    for some whole cones, such as countersinks. Their points are spread over the surface."""
    from OCP.IntTools import IntTools_FClass2d
    from OCP.TopLoc import TopLoc_Location

    surface, outline = BRepAdaptor_Surface(face), IntTools_FClass2d(face, limits.LIN_TOL)

    def inside(spots) -> np.ndarray:  # triangles reach into round holes a little
        on = [surface.Value(u, v) for u, v in spots if outline.Perform(gp_Pnt2d(u, v)) == TopAbs_IN]
        return np.array([[p.X(), p.Y(), p.Z()] for p in on]).reshape(-1, 3)

    tri, spots = BRep_Tool.Triangulation_s(face, TopLoc_Location()), []
    if tri is not None and tri.HasUVNodes():
        n = tri.NbTriangles()
        for i in range(1, n + 1, max(1, n // limits.FACE_TRIANGLES)):
            t = tri.Triangle(i)
            corners = np.array([[q.X(), q.Y()] for q in (tri.UVNode(t.Value(k)) for k in (1, 2, 3))])
            spots.extend(0.1 * corners.sum(axis=0) + 0.7 * corners)
    points = inside(spots)
    if len(points):
        return points
    ends = ((surface.FirstUParameter(), surface.LastUParameter()), (surface.FirstVParameter(), surface.LastVParameter()))
    steps = (np.arange(limits.FACE_GRID) + 0.5) / limits.FACE_GRID
    return inside((u, v) for u in np.interp(steps, (0, 1), ends[0]) for v in np.interp(steps, (0, 1), ends[1]))


def _apply(m: np.ndarray, points: np.ndarray) -> np.ndarray:
    return points @ m[:3, :3].T + m[:3, 3]


def _nearest(a: _Faces, b: _Faces, m: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For each face of a, the face of b, moved by m, with the closest centre, and how close."""
    centres = _apply(m, b.centres)
    d = [np.linalg.norm(centres - c, axis=1) for c in a.centres]
    index = np.array([np.argmin(row) for row in d])
    return index, np.array([row[i] for row, i in zip(d, index)])


def _past_the_outline(p: gp_Pnt, face, off: float) -> bool:
    """Whether a point that is off this far from the face lies on its surface, and past its outline
    by no more than the kernel allows there. STEP files often hold only the edges in space. The
    kernel works out the outline on the surface itself, and keeps how far that misses the edge."""
    allowed, exp = 0.0, TopExp_Explorer(face, TopAbs_EDGE)
    while exp.More():
        allowed = max(allowed, BRep_Tool.Tolerance_s(TopoDS.Edge(exp.Current())))
        exp.Next()
    if off > min(allowed, limits.OUTLINE_MAX):
        return False
    on = GeomAPI_ProjectPointOnSurf(p, BRep_Tool.Surface_s(face))
    return on.NbPoints() > 0 and on.LowerDistance() <= limits.FACE_TOL


def _farthest(a: _Faces, b: _Faces, m: np.ndarray, budget: Budget, tol: float = limits.FACE_TOL,
              outlines: bool = True) -> float | None:
    """Largest distance from the sampled points of a's faces, moved by m, to the surface
    of b. Stops at the first one above tol. None when it could not be measured.
    Without outlines, points just past the outline of a face do not count."""
    index, gap = _nearest(a, b, np.linalg.inv(m))
    worst = 0.0
    for i in np.argsort(-gap):  # a face that moved shows up first
        measured = False
        for own, p in zip(a.points(i), _apply(m, a.points(i))):
            p = [gp_Pnt(*map(float, p))]
            # The face with the closest centre is nearly always the right one, and quick to measure.
            pairs, off = _closest(p, b.faces[index[i]])
            if pairs is None or off > tol:
                pairs, off = _closest(p, b.skin, budget=budget)
            if pairs is None or time.monotonic() > budget.deadline:
                return None
            # On an outline that crosses itself, the kernel can place a point off the face that it
            # came from. Then the distance says nothing about the other part.
            if off > tol and _closest([gp_Pnt(*map(float, own))], a.faces[i])[1] > limits.FACE_TOL:
                continue
            measured = True
            if off > tol and not outlines and _past_the_outline(p[0], b.faces[index[i]], off):
                continue
            worst = max(worst, off)
            if worst > tol:
                return worst
        if not measured and gap[i] > tol:
            return None
    return worst


def _same_surface(a: _Faces, b: _Faces, m: np.ndarray, budget: Budget, turn: bool = True,
                  tol: float = limits.FACE_TOL) -> tuple[bool | None, np.ndarray]:
    """Whether b, moved by m, has the same surface as a, and the alignment that shows it
    best: m, or m refined on the face centres. The second refinement leaves out the worse
    half of the centres, since the kernel misplaces those of some free-form faces.
    Without turn the refinement only shifts."""
    result, least, best, fit = False, tol, m, m
    for closest in (1.0, 0.5, None):
        off = _farthest(b, a, fit, budget, tol)
        if off is not None and off <= least:
            back = _farthest(a, b, np.linalg.inv(fit), budget, tol)
            off = None if back is None else max(off, back)
        if off is None:
            result = result or None
        elif off <= least:
            result, least, best = True, off, fit
            if off <= limits.FACE_EXACT:
                break
        if closest:
            index, gap = _nearest(a, b, fit)
            use = gap <= np.quantile(gap, closest)
            if turn:
                fit = _kabsch(list(zip(b.centres[index[use]], a.centres[use])))
            else:
                fit = _shift((a.centres[use] - b.centres[index[use]]).mean(axis=0))
    return result, best


def _shift(by: np.ndarray) -> np.ndarray:
    m = np.eye(4)
    m[:3, 3] = by
    return m


def _angle(m: np.ndarray) -> float:
    axis = m[2, 1] - m[1, 2], m[0, 2] - m[2, 0], m[1, 0] - m[0, 1]
    return math.atan2(np.linalg.norm(axis), np.trace(m[:3, :3]) - 1)


def _agree(a: _Faces, b: _Faces, m: np.ndarray, budget: Budget, tol: float = limits.FACE_TOL,
           outlines: bool = True) -> bool:
    return all((off := _farthest(*pair, budget, tol, outlines)) is not None and off <= tol
               for pair in ((b, a, m), (a, b, np.linalg.inv(m))))


def _least_movement(a: _Faces, b: _Faces, shift: np.ndarray, cands: list, known: dict, name: str, m: np.ndarray,
                    budget: Budget, tol: float = limits.FACE_TOL) -> tuple[str, np.ndarray]:
    """The alignment to report for parts that name and m showed to be equal. Several fit a part
    with any symmetry, and a boolean can fail at the one where nothing moved. The faces decide:
    no movement, else a shift, else the smallest turn. No movement means that no face is off by
    more than tol and that the part as a whole is not either."""
    # The refinement turns a part by many degrees if that makes it fit, so look at identity itself.
    found, fit = known.get("identity", (False, m))
    still = bool(found) and (np.array_equal(fit, np.eye(4)) or _agree(a, b, np.eye(4), budget, tol))
    if still and np.linalg.norm(shift) <= tol:
        return "identity", np.eye(4)
    same, moved = _same_surface(a, b, _shift(shift), budget, turn=False, tol=tol)
    if same and not (still and np.linalg.norm(moved[:3, 3]) <= tol):
        return "shift", moved
    if still:
        return "identity", np.eye(4)
    fits = [(name, m), *((other, fit) for other, (same, fit) in known.items() if same)]
    name, m = min(fits, key=lambda c: _angle(c[1]))
    for other, fit in sorted(cands, key=lambda c: _angle(c[1])):
        if _angle(fit) >= _angle(m) - 1e-6:
            break
        if other not in known:
            same, fit = _same_surface(a, b, fit, budget, tol=tol)
            if same and _angle(fit) < _angle(m):
                return other, fit
    return name, m


def _fills(a: _Faces, b: _Faces, shape_a: TopoDS_Shape, shape_b: TopoDS_Shape, m: np.ndarray, volume: float) -> bool:
    """Whether b, moved by m, takes up the same space as a, although some face seems to be off.
    Then one of the two measurements is wrong."""
    if max(_nearest(a, b, m)[1].max(), _nearest(b, a, np.linalg.inv(m))[1].max()) > limits.FACE_TOL:
        return False  # some face is somewhere else
    op = BRepAlgoAPI_Common(shape_a, _moved(shape_b, m))
    return op.IsDone() and abs(_volume(op.Shape()) - volume) <= limits.SAME_VOLUME * volume


def surface_deviation(a: TopoDS_Shape, b: TopoDS_Shape, m: np.ndarray, budget: Budget, tol: float = limits.LIN_TOL):
    """Aligns b onto a with m, refines the alignment once with a closest-point rigid
    fit, then returns (largest distance from sampled surface points of either shape
    to the other, refined transform). Distances are exact point-to-shape distances;
    the points are samples (at most SURFACE_SAMPLES per side), so a difference that
    avoids every sample can be missed. Returns inf when the budget runs out."""
    moved = _moved(b, m)
    coarse = _surface_points(moved, 60)
    pairs, worst = _closest(coarse, a, stop_above=1.0, budget=budget)
    if pairs is None or worst > 1.0 or len(pairs) < 3:
        return worst, m  # wrong alignment, or out of time
    m = _kabsch(pairs) @ m
    moved = _moved(b, m)
    _, d1 = _closest(_surface_points(moved, limits.SURFACE_SAMPLES), a, stop_above=tol, budget=budget)
    if d1 > tol:
        return d1, m
    _, d2 = _closest(_surface_points(a, limits.SURFACE_SAMPLES), moved, stop_above=tol, budget=budget)
    return max(d1, d2), m


def _flat_faces(shape: TopoDS_Shape, centre: np.ndarray) -> np.ndarray | None:
    """The planes that the flat faces of a shape lie in: of each one the point nearest to centre,
    seen from there. However a file cuts a flat side into faces, these are the same. A plane
    through centre is left out. None when a face is free-form: it may be flat without a plane
    to read, and the kernel does not always find the distance to such a face, on which the
    comparison of the faces has to rely here. Cylinders, cones, spheres and tori are never flat."""
    planes, exp = np.empty((0, 3)), TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        surface = BRepAdaptor_Surface(TopoDS.Face(exp.Current()))
        exp.Next()
        if surface.GetType() == GeomAbs_Plane:
            normal, on = surface.Plane().Axis().Direction(), surface.Plane().Location()
            normal = np.array([normal.X(), normal.Y(), normal.Z()])
            foot = normal * ((np.array([on.X(), on.Y(), on.Z()]) - centre) @ normal)
            if min(np.linalg.norm(np.vstack([planes, np.zeros(3)]) - foot, axis=1)) > limits.PLANE_TOL:
                planes = np.vstack([planes, foot])
        elif surface.GetType() not in (GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Sphere, GeomAbs_Torus):
            return None
    return planes


def _axes(u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Right-handed axes as columns: the first along u, the third square to u and v."""
    x, z = u / np.linalg.norm(u), np.cross(u, v) / np.linalg.norm(np.cross(u, v))
    return np.column_stack([x, np.cross(z, x), z])


def _flat_turns(a: TopoDS_Shape, pa: dict, b: TopoDS_Shape, pb: dict) -> list[np.ndarray] | None:
    """Every rigid transform that takes the centre of mass of B to that of A and the planes of its
    flat faces onto planes of A. If B is A in another place, the transform between them is one of
    these, whatever the moments of inertia are. None when the list cannot be had: the numbers of
    a file are rounded, so that its planes are not where those of the part were, a face is
    free-form, no two flat faces lie across each other, as on round parts, or more than
    PLANE_TURNS transforms fit. An empty list says that B is another part."""
    ca, cb, tol = np.array(pa["centroid"]), np.array(pb["centroid"]), limits.PLANE_TOL
    if written_step(a) or written_step(b):
        return None
    fa, fb = _flat_faces(a, ca), _flat_faces(b, cb)
    if fa is None or fb is None or not len(fb):
        return None
    first = np.argmax(np.linalg.norm(fb, axis=1))  # the two that say most exactly how the part lies
    beside = np.linalg.norm(np.cross(fb, fb[first]), axis=1) / np.linalg.norm(fb[first])
    second = np.argmax(beside)
    if beside[second] <= 10 * tol:
        return None
    alike = np.abs(np.linalg.norm(fb[[first, second]], axis=1)[:, None] - np.linalg.norm(fa, axis=1)) <= tol
    turns, apart = [], np.linalg.norm(fb[first] - fb[second])
    for u in fa[alike[0]]:
        for v in fa[alike[1]]:
            if abs(np.linalg.norm(u - v) - apart) <= 2 * tol:
                m = np.eye(4)
                m[:3, :3] = _axes(u, v) @ _axes(fb[first], fb[second]).T
                m[:3, 3] = ca - m[:3, :3] @ cb
                turns.append(m)
    return turns if len(turns) <= limits.PLANE_TURNS else None


def _own_axes(props: dict) -> bool:
    """Whether the principal moments differ enough to say how the part lies."""
    m = np.array(props["principal_moments"])
    scale = max(abs(m).max(), 1e-12)
    return all(abs(m[i] - m[j]) / scale > 1e-3 for i, j in ((0, 1), (1, 2), (0, 2)))


def _alignments(pa: dict, pb: dict, a: TopoDS_Shape | None = None,
                b: TopoDS_Shape | None = None) -> tuple[list[tuple[str, np.ndarray]], bool]:
    """Candidate rigid transforms taking B onto A. The second value is False when
    the principal moments are nearly degenerate and the flat faces do not make up for
    them, so the candidate list cannot be complete (any rotation about the repeated
    axis would also fit)."""
    cands = [("identity", np.eye(4))]
    complete = _own_axes(pa)
    fa, fb = _frame(pa), _frame(pb)
    for sx, sy in itertools.product((1, -1), (1, -1)):
        flip = np.diag([sx, sy, sx * sy, 1.0])
        cands.append((f"principal_axes({sx:+d},{sy:+d})", fa @ flip @ np.linalg.inv(fb)))
    if not complete and a is not None and b is not None:
        try:
            turns = _flat_turns(a, pa, b, pb)
        except Exception:  # kernel exceptions; then the flat faces say nothing
            turns = None
        if turns is not None:
            return cands + [(f"flat_faces({i})", m) for i, m in enumerate(turns)], True
        oa, ob = _obb_frames(a), _obb_frames(b)
        if oa and ob:
            for j, g in enumerate(ob):
                for sx, sy in itertools.product((1, -1), (1, -1)):
                    flip = np.diag([sx, sy, sx * sy, 1.0])
                    cands.append((f"obb({j},{sx:+d},{sy:+d})", oa[0] @ flip @ np.linalg.inv(g)))
    return cands, complete


def _mirrored(faces: tuple[_Faces, _Faces], pa: dict, b: TopoDS_Shape, pb: dict, budget: Budget) -> bool:
    """Whether b is the mirror image of a, wherever it lies. That also holds for the same part
    again when it is its own mirror image, so the caller has to rule that out."""
    flip = np.diag([-1.0, 1.0, 1.0, 1.0])
    image = _Faces(_moved(b, flip))
    fa, fb = _frame(pa), _frame(pb)
    return any(_same_surface(faces[0], image, fa @ np.diag([sx, sy, -sx * sy, 1.0]) @ np.linalg.inv(fb) @ flip, budget)[0]
               for sx, sy in itertools.product((1.0, -1.0), repeat=2))


def compare(a: TopoDS_Shape, pa: dict, a_brep: str, b: TopoDS_Shape, pb: dict, b_brep: str) -> dict:
    result = decide(a, pa, a_brep, b, pb, b_brep)
    if result["state"] == DIFFERENT:
        explain(a, pa, b, pb, result["evidence"])
    return result


def explain(a: TopoDS_Shape, pa: dict, b: TopoDS_Shape, pb: dict, ev: dict) -> None:
    """Adds to the evidence what changed between two different parts, if that is certain. This
    never changes the verdict, and can take longer than finding it."""
    try:
        holes = changed_holes(a, b, pa["volume"] - pb["volume"])
        if holes:
            ev["holes"] = holes
    except Exception as e:  # kernel exceptions; the parts still differ, only the name is lost
        ev["holes_error"] = type(e).__name__
    # Where the faces agreed only the boolean failed, so the part may be the same. Such a part can also be its own image.
    same_topo = all(ev["topology"]["a"][k] == ev["topology"]["b"][k] for k in ("faces", "edges"))
    if "holes" not in ev and "candidates" in ev and same_topo and not any(t.get("same_surface") for t in ev["candidates"]):
        try:
            if _mirrored((_Faces(a), _Faces(b)), pa, b, pb, Budget()):
                ev["mirrored"] = True
        except Exception as e:  # kernel exceptions; the parts still differ, only the reason is lost
            ev["mirror_error"] = type(e).__name__


def written_step(shape: TopoDS_Shape) -> float:
    """The step (mm) between the coordinates that the exporter could write, or 0 when nothing shows
    that it rounded them. The kernel keeps the numbers of the file, so all corners of a rounded
    part lie on a grid of whole decimals, in mm or in inches. A part designed in round numbers
    does too, but then on a coarse grid, or with few numbers that need the last decimal. A last
    decimal of 5 says nothing: 1/16 inch is 0.0625."""
    corners = MapOfShapes()
    TopExp.MapShapes_s(shape, TopAbs_VERTEX, corners)
    points = [BRep_Tool.Pnt_s(TopoDS.Vertex(corners.FindKey(i))) for i in range(1, corners.Extent() + 1)]
    values = np.array([[p.X(), p.Y(), p.Z()] for p in points])
    for step in sorted((unit * 10.0 ** -d for unit in (1.0, 25.4) for d in range(6)), reverse=True):
        n = np.unique(np.round(np.abs(values) / step, 6))
        n = n[n > 0]
        if len(n) and np.abs(n - np.round(n)).max() <= 1e-5:
            uneven = np.count_nonzero(np.round(n) % 5)
            return step if step <= limits.ROUNDING_MAX and uneven >= 2 and 3 * uneven >= len(n) else 0.0
    return 0.0


def _within_rounding(a: TopoDS_Shape, pa: dict, b: TopoDS_Shape, pb: dict) -> dict | None:
    """Evidence that rounding in the files explains all that differs, or None. Such parts may
    be the same or differ by a tiny edit, and nobody can tell which."""
    steps = [written_step(a), written_step(b)]
    # Rounding moves a point by half a step along each axis at most.
    tol = limits.LIN_TOL + sum(steps) * math.sqrt(3) / 2
    if not any(steps):
        return None
    if abs(pa["volume"] - pb["volume"]) > tol * max(pa["area"], pb["area"]):
        return None
    faces, budget, known = (_Faces(a), _Faces(b)), Budget(), {}
    cands, _ = _alignments(pa, pb, a, b)
    if _agree(*faces, np.eye(4), budget, 4 * tol):
        # Rounded alike, the same part gets the same numbers, and a small shift or a half turn that
        # makes the parts fit would only hide an edit.
        if steps[0] == steps[1] or not _agree(*faces, np.eye(4), budget, tol):
            return None
    for name, m in cands:
        same, m = known[name] = _same_surface(*faces, m, budget, tol=tol)
        if same:
            shift = np.subtract(pa["centroid"], pb["centroid"])
            name, m = _least_movement(*faces, shift, cands, known, name, m, budget, tol)
            if surface_deviation(a, b, m, budget, tol)[0] <= tol:
                return {"rounding_mm": tol, "alignment": name, "transform": [float(x) for x in m.reshape(-1)],
                        "reason": "the shapes agree to within the rounding of the files"}
    return None


def decide(a: TopoDS_Shape, pa: dict, a_brep: str, b: TopoDS_Shape, pb: dict, b_brep: str) -> dict:
    result = _decide(a, pa, a_brep, b, pb, b_brep)
    # Rounding can also look like a small move of a part that is the same.
    if result["state"] != EQUIVALENT or result["evidence"].get("alignment", "identity") != "identity":
        try:
            rounding = _within_rounding(a, pa, b, pb)
        except Exception as e:  # kernel exceptions; the exact result stands
            result["evidence"]["rounding_error"] = type(e).__name__
            rounding = None
        if rounding and (result["state"] != EQUIVALENT or rounding["alignment"] == "identity"):
            result = {"state": INCONCLUSIVE, "evidence": {**result["evidence"], **rounding}}
    return result


def _decide(a: TopoDS_Shape, pa: dict, a_brep: str, b: TopoDS_Shape, pb: dict, b_brep: str) -> dict:
    ev: dict = {"tolerances": {"lin_tol_mm": limits.LIN_TOL, "prop_rel_tol": limits.PROP_REL_TOL},
                "algo": limits.ALGO_VERSIONS["equivalence"]}
    if a_brep == b_brep:
        ev["method"] = "identical_kernel_data"
        return {"state": EQUIVALENT, "evidence": ev}

    screens = {
        "volume": _rel(pa["volume"], pb["volume"]),
        "area": _rel(pa["area"], pb["area"]),
        **{f"moment_{i}": _rel(pa["principal_moments"][i], pb["principal_moments"][i]) for i in range(3)},
    }
    ev["property_rel_diff"] = {k: float(f"{v:.3g}") for k, v in screens.items()}
    ev["topology"] = {
        "a": {"faces": pa["faces"], "edges": pa["edges"], "solids": pa["solids"]},
        "b": {"faces": pb["faces"], "edges": pb["edges"], "solids": pb["solids"]},
    }
    failed = [k for k, v in screens.items() if v > limits.PROP_REL_TOL]
    if failed:
        ev["method"] = "mass_property_screen"
        ev["failed"] = failed
        return {"state": DIFFERENT, "evidence": ev}

    if pa["solids"] == 0 or pb["solids"] == 0 or pa["volume"] <= 0 or pb["volume"] <= 0:
        ev["method"] = "no_solid"
        ev["reason"] = "boolean check needs closed solids"
        return {"state": INCONCLUSIVE, "evidence": ev}

    cands, complete = _alignments(pa, pb, a, b)
    # Where only the flat faces say how the part can lie, it is different when a face is off at
    # every alignment. A boolean or a finer comparison that fails where the faces agree, or where
    # they were not compared, is no proof there.
    by_faces = complete and not _own_axes(pa)
    budget = Budget()
    va, vb = pa["volume"], pb["volume"]
    skin = limits.LIN_TOL * 0.5 * (pa["area"] + pb["area"])
    same_topo = pa["faces"] == pb["faces"] and pa["edges"] == pb["edges"]
    faces, tried, known = None, [], {}

    def equivalent(name: str, m: np.ndarray) -> dict:
        try:
            name, m = _least_movement(*faces, np.subtract(pa["centroid"], pb["centroid"]), cands, known, name, m, budget)
        except Exception as e:  # kernel exceptions; the parts are still equal, and m shows it
            ev["alignment_error"] = type(e).__name__
        ev["alignment"] = name
        ev["transform"] = [float(x) for x in m.reshape(-1)]
        ev["candidates"] = tried
        return {"state": EQUIVALENT, "evidence": ev}

    for name, m in cands:
        if budget.spent():
            tried.append({"alignment": name, "error": "work budget exceeded"})
            break
        entry = {"alignment": name}
        tried.append(entry)
        same_surface = None
        try:
            if same_topo:
                faces = faces or (_Faces(a), _Faces(b))
                same_surface, m = known[name] = _same_surface(*faces, m, budget)
                entry["same_surface"] = same_surface
                if same_surface is False:
                    continue
            moved = b if np.array_equal(m, np.eye(4)) else _moved(b, m)
            op = BRepAlgoAPI_Common(a, moved)
            if not op.IsDone():
                entry["error"] = "boolean failed"
                continue
            common = _volume(op.Shape())
        except Exception as e:  # kernel exceptions surface as RuntimeError
            entry["error"] = type(e).__name__
            continue
        # Nearly coincident faces can also make the kernel return an overlap larger
        # than the part itself. That is a failed boolean, not a difference of zero.
        impossible = common > min(va, vb) + skin
        symdiff = max(0.0, va + vb - 2 * common)
        entry["symdiff_mm3"] = None if impossible else symdiff
        if (impossible or symdiff > skin) and same_surface:
            # Booleans cannot resolve exactly coincident faces from two separate
            # topologies (they report no overlap). The faces already agree, so
            # check the surfaces directly.
            dev, refined = surface_deviation(a, b, m, budget)
            entry["surface_deviation_mm"] = dev if np.isfinite(dev) else None
            if budget.spent():
                entry["error"] = "work budget exceeded"
            if dev <= limits.LIN_TOL:
                ev["method"] = "sampled_surface_deviation"
                ev["surface_deviation_mm"] = dev
                ev["note"] = "boolean overlap failed on coincident faces; surfaces agree at every sampled point"
                return equivalent(name, refined)
        if impossible:
            entry["error"] = "overlap larger than the part"
            continue
        if symdiff <= skin:
            ev["method"] = "boolean_symmetric_difference"
            ev["symdiff_mm3"] = symdiff
            ev["skin_tolerance_mm3"] = skin
            if not same_surface:
                ev["alignment"], ev["transform"], ev["candidates"] = name, [float(x) for x in m.reshape(-1)], tried
                ev["reason"] = "shapes coincide within tolerance but their faces could not be matched"
                return {"state": INCONCLUSIVE, "evidence": ev}
            return equivalent(name, m)
        if by_faces:
            break  # no face is off here, so no other alignment can make the parts different

    ev["method"] = "boolean_symmetric_difference" if any("symdiff_mm3" in t for t in tried) else "face_comparison"
    ev["skin_tolerance_mm3"] = skin
    ev["candidates"] = tried
    errors = [t for t in tried if "error" in t]
    if errors or not complete:
        ev["reason"] = "boolean errors" if errors else "principal moments nearly equal; alignment not unique"
        return {"state": INCONCLUSIVE, "evidence": ev}
    if by_faces and not all(t.get("same_surface") is False for t in tried):
        ev["reason"] = "principal moments nearly equal; the faces show no difference at one alignment"
        return {"state": INCONCLUSIVE, "evidence": ev}
    # One measured distance is not enough when everything else says that nothing changed.
    for entry in tried:
        same, m = known.get(entry["alignment"], (None, None))
        if same is False and abs(va - vb) <= limits.SAME_VOLUME * va and _fills(*faces, a, b, m, va):
            ev["reason"] = "a face seems to be off, but the parts take up exactly the same space"
            return {"state": INCONCLUSIVE, "evidence": ev}
        if same is False and _agree(*faces, m, budget, outlines=False):
            ev["reason"] = "the surfaces agree, only the outline of a face is a little off"
            return {"state": INCONCLUSIVE, "evidence": ev}
        # The kernel keeps some edges a little off their faces, and the finer comparison looks at those too.
        if same and (entry.get("surface_deviation_mm") or math.inf) <= limits.FACE_TOL and _agree(*faces, m, budget, limits.LIN_TOL):
            ev["reason"] = "the faces agree, only an edge is a little off"
            return {"state": INCONCLUSIVE, "evidence": ev}
    return {"state": DIFFERENT, "evidence": ev}
