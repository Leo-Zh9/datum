"""Build analytic CAD fixtures for the accuracy diagnostic.

Requires Python and OCP (the geometry worker environment also provides OCP). The truth is the prescribed
box dimensions and placement, not an Open CASCADE measurement. Export timestamps
and serialized topology identifiers can vary between runs.
"""
from pathlib import Path

from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Pnt
from OCP.IGESControl import IGESControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

out = Path(__file__).resolve().parents[3] / "fixtures" / "accuracy"
out.mkdir(parents=True, exist_ok=True)

for name, width, offset in (
    ("box", 10, 0),
    ("box-grown", 10.02, 0),
    ("box-moved", 10, 0.5),
):
    shape = BRepPrimAPI_MakeBox(gp_Pnt(offset, 0, 0), width, 10, 10).Shape()
    step = STEPControl_Writer()
    step.Transfer(shape, STEPControl_AsIs)
    step.Write(str(out / (name + ".step")))
    iges = IGESControl_Writer("MM", 1)
    iges.AddShape(shape)
    iges.Write(str(out / (name + ".iges")))
    BRepTools.Write_s(shape, str(out / (name + ".brep")))
