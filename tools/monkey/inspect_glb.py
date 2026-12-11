import bpy
import mathutils
import sys
import os

src = sys.argv[sys.argv.index("--") + 1]
out = sys.argv[sys.argv.index("--") + 2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
tris = 0
arms = []
for o in bpy.data.objects:
    if o.type == "MESH":
        o.data.calc_loop_triangles()
        tris += len(o.data.loop_triangles)
    if o.type == "ARMATURE":
        arms.append((o.name, len(o.data.bones)))
print(
    "INSPECT",
    os.path.basename(src),
    "tris",
    tris,
    "arm",
    arms,
    "actions",
    [(a.name, tuple(round(x) for x in a.frame_range)) for a in bpy.data.actions][:12],
    "nact",
    len(bpy.data.actions),
)
mn = [1e9] * 3
mx = [-1e9] * 3
for o in bpy.data.objects:
    if o.type == "MESH":
        for c in o.bound_box:
            w = o.matrix_world @ __import__("mathutils").Vector(c)
            for i in range(3):
                mn[i] = min(mn[i], w[i])
                mx[i] = max(mx[i], w[i])
print("BBOX", [round(x, 2) for x in mn], [round(x, 2) for x in mx])
cam = bpy.data.cameras.new("c")
co = bpy.data.objects.new("c", cam)
bpy.context.scene.collection.objects.link(co)
bpy.context.scene.camera = co

ctr = [(mn[i] + mx[i]) / 2 for i in range(3)]
sz = max(mx[i] - mn[i] for i in range(3))
co.location = (ctr[0] + sz * 1.6, ctr[1] - sz * 1.6, ctr[2] + sz * 0.4)
d = mathutils.Vector(ctr) - co.location
co.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
ld = bpy.data.lights.new("s", "SUN")
ld.energy = 3
lo = bpy.data.objects.new("s", ld)
bpy.context.scene.collection.objects.link(lo)
lo.rotation_euler = (0.8, 0.2, 0.6)
bpy.context.scene.world = bpy.data.worlds.new("w")
bpy.context.scene.world.color = (0.5, 0.5, 0.5)
bpy.context.scene.render.engine = "BLENDER_WORKBENCH"
bpy.context.scene.display.shading.light = "STUDIO"
bpy.context.scene.display.shading.color_type = "TEXTURE"
bpy.context.scene.render.resolution_x = 500
bpy.context.scene.render.resolution_y = 500
bpy.context.scene.render.filepath = out
bpy.ops.render.render(write_still=True)
