// The yard's flat ground features: road, gravel drive, concrete drive and paths, patio. They are
// painted into the terrain albedo (Terrain.js, `terDecal`) from the same shapes as these distance
// functions, so the grass is cleared exactly where they lie.
//
// App coordinates: X east, Y north, doorway origin, metres. World (y up) coordinates are x = X, z = -Y.
const {hypot,abs,max,min}=Math
const box=(X,Y,x0,x1,y0,y1)=>max(x0-X,X-x1,y0-Y,Y-y1)
const ring=(X,Y,cx,cy,R,w)=>abs(hypot(X-cx,Y-cy)-R)-w

export const ROAD_Y=-43
export const concrete=(X,Y)=>min(
 max(ring(X,Y,3.7,-32.3,19.4,2.2),X-3.7,-39.5-Y,Y+12.2),
 max(ring(X,Y,14.5,-7,8.3,2.2),14.5-X,Y+7),
 box(X,Y,16.9,26.5,-7,9.3),
 box(X,Y,1.8,14.6,-16.9,-12.7),
 box(X,Y,-.75,1.75,-13.5,1))
export const patio=(X,Y)=>box(X,Y,17.15,30.7,7.72,18.6)
export const gravel=(X,Y)=>min(abs(Y-ROAD_Y)-4.2+(X>-332&&X<234.2?0:100),box(X,Y,26,32.5,-43,11))
// signed distance (negative inside) to the nearest flat feature, world coordinates
export function decalDistance(x,z){
 const X=x,Y=-z
 if(Y>14&&Y<35&&X<16)return 1e3
 return min(gravel(X,Y),concrete(X,Y),patio(X,Y))
}
