# Original model + motions, CC0 1.0. Run in Blender 4.3 from the project root.
# X faces forward, Z up. Bake Blender pose matrices for the small WebGPU viewer.
import bpy, bmesh, json, os, gzip
from math import *
from mathutils import Vector, Matrix
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
rig=bpy.data.armatures.new('Cebus')
obj=bpy.data.objects.new('Capuchin',rig);sc.collection.objects.link(obj)
bpy.context.view_layer.objects.active=obj;obj.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
def bone(name,o,t,parent=None):
 b=rig.edit_bones.new(name);b.head=o;b.tail=t
 if parent:b.parent=rig.edit_bones[parent]
bone('back',(-.12,0,.203),(.105,0,.226))
bone('head',(.109,0,.233),(.2,0,.262),'back')
shapes=[]
brown='#584433';honey='#87664a';cap='#36291f';cream='#ecd19f';black='#211916';face='#c08e71';dark='#392d28'
def oval(name,c,r,color,rot=None):
 m=Matrix.Translation(Vector(c))@(rot or Matrix.Identity(4))@Matrix.Diagonal((*r,1))
 shapes.append((name,m,color))
def link(name,p,q,r,col):
 d=Vector(q)-Vector(p)
 oval(name,(Vector(p)+Vector(q))/2,(r,r,d.length*.57),col,d.to_track_quat('Z','Y').to_matrix().to_4x4())
oval('back',(-.036,0,.217),(.17,.072,.076),brown)
oval('back',(.058,0,.22),(.105,.068,.071),honey)
oval('back',(.105,0,.224),(.072,.066,.074),cream)
oval('back',(-.123,0,.211),(.081,.076,.08),brown)
oval('head',(.164,0,.275),(.078,.08,.079),cream)
oval('head',(.157,0,.31),(.072,.072,.052),cap)
oval('head',(.207,0,.282),(.052,.059,.055),cream)
oval('head',(.232,0,.281),(.031,.049,.043),face)
oval('head',(.246,0,.249),(.032,.036,.027),face)
oval('head',(.268,0,.242),(.011,.026,.004),dark)
oval('head',(.263,0,.262),(.016,.017,.009),'#725245')
for s in [-1,1]:
 oval('head',(.277,s*.007,.261),(.003,.004,.003),black)
 oval('head',(.259,s*.023,.287),(.009,.015,.013),'#865f4a')
 oval('head',(.264,s*.023,.287),(.01,.011,.011),'#27170b')
 oval('head',(.273,s*.022,.29),(.0018,.0027,.0025),'#fffdf5')
 oval('head',(.253,s*.021,.303),(.012,.024,.007),cream)
 oval('head',(.154,s*.076,.271),(.019,.011,.025),dark)
 oval('head',(.154,s*.084,.271),(.013,.005,.017),'#a47860')
 oval('head',(.19,s*.054,.259),(.041,.024,.047),cream)
 for front in [0,1]:
  key=('arm' if front else 'leg')+str(s);a=(.09 if front else -.118,s*.051,.221)
  b=(.067 if front else -.058,s*.067,.116)
  c=(.13 if front else -.142,s*.065,.023)
  bone(key,a,b,'back');bone(key+'End',b,c,key)
  link(key,a,b,.033 if front else .049,honey if front else brown)
  oval(key,b,(.027,.023,.025),brown)
  link(key+'End',b,c,.023,cap)
  oval(key+'End',(c[0]+.012,c[1],.017),(.036,.019,.013),dark)
  for j in range(4):oval(key+'End',(c[0]+.038,c[1]+(j-1.5)*.009,.01),(.021,.0045,.006),dark)
p=(-.166,0,.22)
for j in range(12):
 a=-.32+j*.108+(max(0,j-7))*.37
 q=(p[0]-.043*cos(a),0,p[2]+.043*sin(a))
 name='tail'+str(j);bone(name,p,q,'back' if j==0 else 'tail'+str(j-1))
 link(name,p,q,.021-j*.00075,cap if j>6 else brown)
 oval(name,q,(.018-j*.0006,)*3,cap if j>6 else brown);p=q
bpy.ops.object.mode_set(mode='OBJECT')
# Bind the segmented skin to a single armature. One normalized influence per vertex.
data={}
for key,m,col in shapes:
 bm=bmesh.new()
 bmesh.ops.create_uvsphere(bm,u_segments=12,v_segments=9,radius=1,matrix=m)
 bmesh.ops.triangulate(bm,faces=list(bm.faces))
 v=data.setdefault((key,col),[])
 for f in bm.faces:
  for a in f.verts:v.extend([round(k,6) for k in a.co])
 bm.free()
mesh=bpy.data.meshes.new('Skin');skin=bpy.data.objects.new('Skin',mesh);sc.collection.objects.link(skin)
vertices=[];bindings=[];faces=[]
for (name,col),v in data.items():
 start=len(vertices)
 vertices.extend([v[i:i+3] for i in range(0,len(v),3)])
 bindings.append((name,col,start,len(vertices)))
 faces.extend([(j,j+1,j+2) for j in range(start,len(vertices),3)])
mesh.from_pydata(vertices,[],faces)
for name,col,a,b in bindings:
 group=skin.vertex_groups.get(name) or skin.vertex_groups.new(name=name)
 group.add(list(range(a,b)),1,'REPLACE')
 mat=bpy.data.materials.new(col);mat.diffuse_color=tuple((int(col[k:k+2],16)/255)**2.2 for k in (1,3,5))+(1,)
 mesh.materials.append(mat)
 for i in range(a//3,b//3):mesh.polygons[i].material_index=len(mesh.materials)-1
skin.modifiers.new(name='Armature',type='ARMATURE').object=obj
obj.animation_data_create()
clips={}
for action in ['idle','look','hop','flinch','walk','amble','gallop','press','climb','grip','jump','hang','steer','land','celebrate']:
 obj.animation_data.action=bpy.data.actions.new(action)
 clip=[]
 for j in range(17):
  t=j*pi/8;f=j+1;sc.frame_set(f);pulse=(1-cos(t))*.5
  def rotate(key,pitch=0,yaw=0):
   ob=obj.pose.bones[key];ob.rotation_mode='QUATERNION'
   base=ob.bone.matrix_local.to_3x3()
   ob.rotation_quaternion=(base.inverted()@Matrix.Rotation(yaw,3,'Z')@Matrix.Rotation(pitch,3,'Y')@base).to_quaternion()
   ob.keyframe_insert(data_path='rotation_quaternion',frame=f)
  ride=action in ('climb','grip','hang','steer','celebrate')
  run=action in ('walk','amble','gallop','climb')
  rotate('back',-.95 if ride else (-pulse*.43 if action in ('hop','jump') else (.36*pulse if action in ('flinch','land') else .035*sin(t))))
  rotate('head',.63 if ride else -1.02 if action in ('look','hop') else .26*cos(t) if action=='idle' else -.16,.22*sin(t))
  for s in [-1,1]:
   for arm in [0,1]:
    name=('arm' if arm else 'leg')+str(s)
    phase=sin(t+(s*pi*.1+arm*pi if action=='gallop' else (s+1)*pi/2+arm*pi))
    swing=phase*(.46 if action=='walk' else .67) if run else 0
    rot=-1.85 if arm and ride else -.39 if ride else -.83*pulse if arm and action in ('press','jump','hop') else 0
    rotate(name,rot+swing, .32*s if ride and arm else 0)
    rotate(name+'End',swing*-.42+(.52 if arm else -.58)*max(0,cos(t)*s) if run else -.41 if arm and ride else .03*sin(t))
  for k in range(12):rotate('tail'+str(k),.035*sin(t-k*.24),.036*cos(t-k*.22))
  bpy.context.view_layer.update()
  clip.append({ob.name:[round(x,6) for row in (ob.matrix@ob.bone.matrix_local.inverted()).transposed() for x in row] for ob in obj.pose.bones})
 clips[action]=clip[:-1]
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('work/Capuchin.blend'))
with gzip.open('public/cebus.cm','wt') as f:json.dump(dict(skin=[[k,c,p] for (k,c),p in data.items()],clips=clips),f,separators=(',',':'))
