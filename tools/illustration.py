# Blender -b --python tools/illustration.py
import bpy as b, bmesh, json, math, mathutils as m, os
from math import *
b.ops.wm.read_factory_settings(use_empty=True)
sc=b.context.scene
sc.render.engine="CYCLES"
sc.cycles.samples=32
sc.cycles.use_denoising=False
sc.cycles.max_bounces=3
sc.render.resolution_x=660;sc.render.resolution_y=2360
sc.render.film_transparent=True
sc.view_settings.view_transform='AgX';sc.view_settings.look='AgX - Medium High Contrast'
sc.world=b.data.worlds.new("Sky")
sc.world.use_nodes=True
sc.world.node_tree.nodes["Background"].inputs[0].default_value=(.48,.54,.67,1)
sc.world.node_tree.nodes["Background"].inputs[1].default_value=.55
S=.01
materials={}
def mat(c):
 if c not in materials:
  a=b.data.materials.new(c);a.use_nodes=True
  bs=a.node_tree.nodes.get("Principled BSDF")
  bs.inputs['Base Color'].default_value=tuple((int(c[i:i+2],16)/255)**2.2 for i in [1,3,5])+(1,)
  bs.inputs['Roughness'].default_value=.39
  bs.inputs['Metallic'].default_value=.58 if c in ['#41434a','#9ba2a9','#34363c','#898f95'] else .15
  materials[c]=a
 return materials[c]
def mesh(name,verts,faces,c,bevel=.16):
 me=b.data.meshes.new(name)
 me.from_pydata([tuple(y*S for y in x) for x in verts],[],faces)
 bm=bmesh.new();bm.from_mesh(me);bmesh.ops.remove_doubles(bm,verts=bm.verts[:],dist=.00001)
 for f in bm.faces: f.smooth=True
 for e in bm.edges:
  if e.calc_face_angle(0)>.55:e.smooth=False
 bm.to_mesh(me);bm.free()
 o=b.data.objects.new(name,me);sc.collection.objects.link(o);o.data.materials.append(mat(c))
 if bevel:
  mod=o.modifiers.new('Edges','BEVEL');mod.width=bevel*S;mod.segments=3;mod.limit_method='ANGLE';mod.angle_limit=.55;mod.harden_normals=True
 return o
offset=[0,24,55,86]
for part in json.load(open('work/ship.json')):
 p=part['p']
 o=mesh(part['name'],[p[i:i+3] for i in range(0,len(p),3)],[(i,i+1,i+2) for i in range(0,len(p)//3,3)],part['color'],.35 if part['role']=='Fin' else .17)
 o.location.z=(part['z']+offset[part['stage']])*S;o.rotation_euler.z=radians(part['a'])
b.ops.mesh.primitive_cube_add(size=1);cube=b.context.object.data;b.context.object.hide_render=True
def rect(x,y,z,w,h,d,c,a=0):
 o=b.data.objects.new('detail',cube.copy());sc.collection.objects.link(o);o.location=(S*(x*cos(a)-y*sin(a)),S*(x*sin(a)+y*cos(a)),S*z);o.rotation_euler.z=a
 o.scale=(S*w,S*h,S*d);o.data.materials.append(mat(c))
black='#1b2029';white='#eff1f0';red='#ef4010';metal='#9ba2a9'
theta=.53
for j in range(4):
 a=radians(8+90*j)
 rect(74,0,29,9,1.87,7,black,a);rect(74,0,55,9,1.87,45,red,a)
 rect(67.5,0,54,1.4,1.88,55,black,a)
for z in [36,164,203,381,420,435,484,496,516,577,593,627,674,681]:
 for i in range(48):rect(0,-26.1,z,.7,.32,.72,metal if z>400 and z<490 else black,tau*i/48)
for z in [40,644]:
 for i in range(24):rect(0,-26.08,z,3.3,.28,10,black,tau*i/24)
def text(label,z,x,size,c,angle=0,r=26.23):
 b.ops.object.text_add()
 o=b.context.object
 o.data.body=label;o.data.align_x="CENTER";o.data.align_y="CENTER";o.data.size=S*size
 o.data.font=b.data.fonts.load('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf')
 o.data.extrude=.0003
 o.rotation_euler=(m.Quaternion((0,0,1),theta+x/r)@m.Quaternion((1,0,0),pi/2)@m.Quaternion((0,0,1),angle)).to_euler()
 o.location=(S*r*sin(theta+x/r),-S*r*cos(theta+x/r),S*z)
 o.data.materials.append(mat(c))
for j,c in enumerate('FALCON'):text(c,340-j*15,0,23,black)
text('9',243,0,26,red)
text('C A D   M O N K E Y',294,-10.5,3.6,black,-pi/2)
text('CREW',548,0,6,black);text('DRAGON',542,0,5,black)
text('CM - 09',570,0,4,black)
for i in range(13):
 rect(0,-26.12,362+i*.86,16,.21,.87,white if i%2 else '#bd2d28',theta)
rect(-4.3,-26.34,370,7.6,.24,6.1,'#24365b',theta)
for i in range(5):
 for j in range(4):rect(i*1.35-7,-26.5,368+j*1.3,.45,.1,.45,white,theta)
for i in range(4):
 a=theta+i*pi/2
 rect(0,-26.13,218,10,.34,4,red,a);rect(0,-26.12,213,10,.33,1.6,black,a)
 for j in range(3):rect(0,-26.11,210-j*1,10,.32,.32,black,a)
 for j in range(8):rect(-3.6+j,-26.12,510,.6,.34,6,black,a)
 for j in range(2):rect(-6+j*12,-26.04,122,1,.4,50,metal,a)
for z in [172,393,598]:
 b.ops.mesh.primitive_cylinder_add(vertices=96,radius=.239,depth=.085,location=(0,0,(z+4)*S));b.context.object.data.materials.append(mat('#41434a'))
for a in [theta-.2,theta+.2]:
 b.ops.mesh.primitive_uv_sphere_add(segments=24,ring_count=12,location=(.23*sin(a),-.23*cos(a),7.04))
 o=b.context.object;o.rotation_euler=(radians(-25),.0,a);o.scale=(.032,.024,.036);o.data.materials.append(mat(black))
def point(obj,pos,target=(0,0,3.57)):
 obj.location=pos;obj.rotation_euler=(m.Vector(target)-obj.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add();sc.camera=b.context.object
cam=sc.camera
cam.data.type='ORTHO';cam.data.ortho_scale=7.58
point(cam,(10*sin(theta),-10*cos(theta),.25))
for loc,power,size in [((-3,-6,9),920,5),((6,5,5),1190,4),((1,-3,-1),115,4),((-2,2,6),520,3)]:
 b.ops.object.light_add(type='AREA');l=b.context.object;l.data.energy=power;l.data.shape='DISK';l.data.size=size;point(l,loc)
sc.render.filepath=os.path.abspath('public/falcon.png');b.ops.render.render(write_still=True)
