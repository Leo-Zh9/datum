"""Generate curved analytic CAD pairs with independent geometric ground truth.

Requires OCP 7.8.1.1. The radial edit is prescribed by construction, not
measured with the producing kernel. Export timestamps may vary on regeneration.
"""
from pathlib import Path

from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.IGESControl import IGESControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

out = Path(__file__).resolve().parents[3] / "fixtures" / "accuracy-extended"
out.mkdir(parents=True, exist_ok=True)

# Changing a sphere's parametrization (its pole axis) does not change its surface.
axis = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0), gp_Dir(0, 1, 0))
shapes = {
    "sphere": BRepPrimAPI_MakeSphere(5.0).Shape(),
    "sphere-grown": BRepPrimAPI_MakeSphere(5.02).Shape(),
    "sphere-reoriented": BRepPrimAPI_MakeSphere(axis, 5.0).Shape(),
    "cylinder": BRepPrimAPI_MakeCylinder(5.0, 8.0).Shape(),
    "cylinder-grown": BRepPrimAPI_MakeCylinder(5.02, 8.0).Shape(),
}
for name, shape in shapes.items():
    step = STEPControl_Writer()
    step.Transfer(shape, STEPControl_AsIs)
    step.Write(str(out / (name + ".step")))
    iges = IGESControl_Writer("MM", 1)
    iges.AddShape(shape)
    iges.Write(str(out / (name + ".iges")))
    BRepTools.Write_s(shape, str(out / (name + ".brep")))
