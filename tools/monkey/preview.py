# Workbench preview: Blender -b file.blend -P preview.py -- out_prefix [action frame ...]
import bpy
import sys
import mathutils

a = sys.argv[sys.argv.index("--") + 1 :]
prefix = a[0]
sc = bpy.context.scene
arm = bpy.data.objects.get("CapuchinRig")
views = [(0.9, -0.9, 0.35), (0, -1.2, 0.3), (1.2, 0.0, 0.3), (-0.3, -0.6, 0.3)]
cam = bpy.data.cameras.new("c")
co = bpy.data.objects.new("c", cam)
sc.collection.objects.link(co)
sc.camera = co
cam.lens = 60
ld = bpy.data.lights.new("s", "SUN")
lo = bpy.data.objects.new("s", ld)
sc.collection.objects.link(lo)
sc.world = bpy.data.worlds.new("w")
sc.world.color = (0.55, 0.55, 0.55)
sc.render.engine = "BLENDER_WORKBENCH"
sc.display.shading.light = "STUDIO"
sc.display.shading.color_type = "TEXTURE"
sc.render.resolution_x = 640
sc.render.resolution_y = 640
act = a[1] if len(a) > 1 else None
frames = [int(x) for x in a[2:]] if len(a) > 2 else [1]
if act and arm:
    arm.animation_data.action = bpy.data.actions[act]
tgt = mathutils.Vector((0, 0.15, 0.2))
for fi, f in enumerate(frames):
    sc.frame_set(f)
    for vi, vw in enumerate(views[:2] if act else views):
        co.location = tgt + mathutils.Vector(vw) * (1.0 if act else 0.8)
        co.rotation_euler = (tgt - co.location).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = "%s_%d_%d.png" % (prefix, fi, vi)
        bpy.ops.render.render(write_still=True)
