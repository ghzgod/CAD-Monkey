// The yard's flat ground features: road, gravel drive, concrete drive and paths, patio. They are
// painted into the terrain albedo (Terrain.js, `terDecal`) from the same shapes as these distance
// functions, so the grass is cleared exactly where they lie.
//
// App coordinates: X east, Y north, doorway origin, meters. World (y up) coordinates are x = X, z = -Y.
import {walkDist} from '../yard_geo.js'
const {hypot,abs,max,min}=Math
const box=(X,Y,x0,x1,y0,y1)=>max(x0-X,X-x1,y0-Y,Y-y1)
const ring=(X,Y,cx,cy,R,w)=>abs(hypot(X-cx,Y-cy)-R)-w

export const ROAD_Y=-43
// drive refit to the z19 satellite (2026): the west arm leaves the road and sweeps up round the spruce island to the
// front walk, runs east past it, then turns north into the garage apron; the front walk meets it from the door
export const concrete=(X,Y)=>min(
 max(ring(X,Y,6,-36,20.7,2),X-6,-39.5-Y,Y+12.5),
 // flush with both curves' inner and outer edges (radius 18.7 and 22.7 round 6, -36; 6.3 and 10.3 round 14.5, -7), so its seams run straight across (p28)
 box(X,Y,6,14.5,-17.3,-13.3),
 max(ring(X,Y,14.5,-7,8.3,2),14.5-X,Y+7),
 box(X,Y,16.9,26.5,-7,9.3),
 box(X,Y,-.75,1.75,-14.6,1),
 // back walk along the house, its corner slab, and the curved walk to the shed: laid flush, same concrete as the drive
 box(X,Y,-12.25,16.25,19.6,21.8),
 // and between the raised walk's east end and the corner pillar, up to the bed's closing block wall (real58)
 box(X,Y,13.7,16.25,19.17,19.6),
 box(X,Y,15.5,17.2,16.8,19.6),
 box(X,Y,16.2,19.9,18.4,21.8),
 X>17&&X<26.5&&Y>18&&Y<34?walkDist(X,Y):1e3)
// Black asphalt starts north of the garage apron: the pale concrete in front of both doors runs east to the dirt edge and the
// seam lines up with the north face of the wide brick return, y 7.64 (p26 marks 1 to 3); the walk round the bed stays concrete.
// The front loop is pale jointed concrete (2000 photos p34 to p36, the owner's top-down satellite image). Same shape as Aerial.js decDriveAsphalt.
export const driveAsphalt=(X,Y)=>max(box(X,Y,16.9,26.5,7.64,9.3),17.55-.014*(Y-10.7)**2+1.49-X)
export const patio=(X,Y)=>box(X,Y,17.15,30.7,7.72,18.6)
// dark asphalt apron under the solar carport (photo 04: pale concrete along the garage, then black asphalt out under the panels); the
// patio's dark half runs to x 30.7, this box carries it to the carport's far edge. Same shape as Aerial.js decAsphalt.
export const carportAsphalt=(X,Y)=>box(X,Y,30,34.4,8.4,18)
export const gravel=(X,Y)=>min(abs(Y-ROAD_Y)-4.2+(X>-332&&X<234.2?0:100),box(X,Y,26,37,-43,11))
// signed distance (negative inside) to the nearest flat feature, world coordinates
export function decalDistance(x,z){
 const X=x,Y=-z
 if(Y>14&&Y<35&&X<16)return 1e3
 return min(gravel(X,Y),concrete(X,Y),patio(X,Y),carportAsphalt(X,Y))
}
