"""Free, deterministic Blender asset pipeline for the Command Nexus station collar.

Run: blender -b -t 2 --python scripts/dashboard/nexus-blender.py -- /tmp/nexus-assets
The exported browser mesh has metre-normalized positions, triangle indices and no data/credentials.
"""
from __future__ import annotations
import bpy
import json
import math
import sys
from pathlib import Path

def main():
    argv=sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else []
    out=Path(argv[0] if argv else "artifacts/nexus-assets").resolve()
    out.mkdir(parents=True,exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    # A compact precision-machined annular collar: top step, sloping metallic edge, recessed base.
    profile=[(.78,-.08),(.94,-.08),(1.02,-.035),(1.02,.015),(.96,.07),(.82,.07),(.78,.035)]
    segments=16
    verts=[(round(r*math.cos(2*math.pi*i/segments),6),round(r*math.sin(2*math.pi*i/segments),6),z)
           for r,z in profile for i in range(segments)]
    faces=[]
    for j in range(len(profile)):
        for i in range(segments):
            a=j*segments+i
            b=j*segments+(i+1)%segments
            c=((j+1)%len(profile))*segments+(i+1)%segments
            d=((j+1)%len(profile))*segments+i
            faces.append((a,d,c,b))
    mesh=bpy.data.meshes.new("Nexus station collar")
    mesh.from_pydata(verts,[],faces)
    mesh.update()
    obj=bpy.data.objects.new("Nexus station collar",mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active=obj
    obj.select_set(True)
    mat=bpy.data.materials.new("Nexus alloy")
    mat.diffuse_color=(.032,.041,.095,1)
    mat.use_nodes=True
    shader=mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value=(.032,.041,.095,1)
    shader.inputs["Metallic"].default_value=.78
    shader.inputs["Roughness"].default_value=.27
    obj.data.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth=True
    mesh.calc_loop_triangles()
    # Blender uses Z-up; Three.js uses Y-up. Preserve handedness on export.
    payload={"version":1,"source":"Blender "+bpy.app.version_string,"positions":[round(x,5) for v in mesh.vertices for x in (v.co.x,v.co.z,-v.co.y)],
             "indices":[int(i) for t in mesh.loop_triangles for i in t.vertices]}
    assert len(payload["positions"])==len(verts)*3
    assert all(0<=i<len(verts) for i in payload["indices"])
    (out/"nexus-station-collar.json").write_text(json.dumps(payload,separators=(",",":"))+"\n",encoding="utf-8")
    bpy.ops.wm.save_as_mainfile(filepath=str(out/"nexus-station-collar.blend"))
    bpy.ops.export_scene.gltf(filepath=str(out/"nexus-station-collar.glb"),export_format="GLB",use_selection=True)
    print("NEXUS_BLENDER_MESH",bpy.app.version_string,len(verts),len(payload["indices"])//3)
if __name__=="__main__":
    main()
