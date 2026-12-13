import { Mesh, Vector2, Vector3 } from '../../engine/index.js';
import { ShaderModule } from '../../engine/gpu/Shader.js';
import { CDLOD } from '../core/CDLOD.js';
import { standard } from '../materials/Materials.js';
import { G } from '../../engine/render/Frame.js';
import { srgb, rot2, terrainShadingModule } from './terrain/TerrainShading.js';
import { aerialModule } from './terrain/Aerial.js';
import { imageryModule, startImagery } from './terrain/Imagery.js';

// = GrassField FADE_T0 (vegetation/GrassField.js): tier 0 blades drop out at random distances in
// this range. Kept as a literal so the terrain doesn't pull in the grass field's shaders.
const GRASS_FADE = [ 62, 87 ];

// The former TerrainLightingModel (multiplies the key directional light by the soft heightfield
// sun shadow: long hill shadows beyond the shadow map range and from terrain outside the view) is
// `terrainGPU.sunModulationModule` + the define MATERIAL_SUN_MODULATION (see TerrainGPU.js); the
// terrain's own version below also darkens the tall-grass meadow at low sun.

// Meadow terrain (reworked from Tidewater's island terrain): CDLOD mesh displaced by the heightmap
// (near grid blended into the far grid, so it reaches the 30 km horizon), with a procedural material
// that blends mown launch turf (faint mowing stripes), tall meadow ground, the farm track (gravel,
// grass creeping between the ruts), the shaded base of the hedgerows and, in the distance, a patchwork
// of fields (pasture, hay, stubble, ploughed earth, woodland, the hedges between them). Detail comes
// from one small tileable height texture sampled at several scales / rotations; normals use
// surface-gradient bump mapping; the baked cavity term feeds the surface ao. Rain darkens the ground
// (`params.wet`). The key light is multiplied by the baked heightfield sun shadow.
export class Terrain {

	// gridSize 40 / rangeFactor 2.0: 0.2 m vertices at the camera, ~80 quads per LOD range
	// (~9-25 % finer than 32 / 2.3 at every distance) for 0.1-0.2 M triangles.
	// sunShadow: apply the heightfield sun shadow here (pass false if it is applied to every scene
	// material through SceneLighting.directModulation). renderer: optional (unused: the sun shadow
	// map is baked from update() into the frame encoder).
	constructor( { scene, terrainData, terrainGPU, gridSize = 32, rangeFactor = 2.0, sunShadow = true, renderer = null } ) {

		this.data = terrainData;
		this.gpu = terrainGPU;

		this.lod = new CDLOD( {
			gridSize, leafSize: 8, levels: 14,
			heightBounds: ( x0, z0, x1, z1 ) => terrainData.boundsFor( x0, z0, x1, z1 ),
			center: { x: - terrainData.far.size / 2, z: - terrainData.far.size / 2, size: terrainData.far.size },
			rangeFactor,
			prefix: 'terrainLod',
		} );

		this.wetness = null; // unused (no shore); kept so finalizeMaterial's signature matches Tidewater's
		this.sunShadow = sunShadow;
		this.renderer = renderer;

		// Morph toward the view camera in every pass: the shadow passes render the same surface
		// (with the pass camera they would morph toward the light camera instead).
		this.uViewPos = { value: new Vector3() };
		// travelling gust field offset (the same integration as Vegetation's vegGustOffset)
		this.gustOffset = new Vector2();

		const mat = this.material = standard( {
			name: 'Terrain',
			roughness: 0.9, metalness: 0,
			uniforms: {
				viewPos: [ 'vec3f', this.uViewPos.value ],
				wetDarken: [ 'f32', 0.58 ],
				wet: [ 'f32', 0 ],
				gustOffset: [ 'vec2f', this.gustOffset ],
				imgNear: [ 'vec3f', new Vector3() ],
				imgFar: [ 'vec3f', new Vector3() ],
				imgReady: [ 'f32', 0 ],
			},
			attributes: { nodeData: 'vec4f' },
		} );
		this.params = { wetDarken: mat.uniforms.wetDarken, wet: mat.uniforms.wet };
		this.uViewPos = mat.uniforms.viewPos;

		mat.vertex = /* wgsl */`
	// CDLOD vertex (same lattice snapping and geomorph as the CDLOD module) morphing toward viewPos
	let snapped = terrainLodSnapped( v.nodeData, v.position.xz );
	let y0 = terrainHeightAt( snapped );
	let cv = terrainLodMorph( v.nodeData, v.position.xz, mat.viewPos, y0 );
	v.useWorld = true;
	v.worldPos = vec3f( cv.worldXZ.x, terrainHeightAt( cv.worldXZ ), cv.worldXZ.y );
	v.worldNormal = vec3f( 0.0, 1.0, 0.0 );
`;

		this.finalizeMaterial();

		this.mesh = new Mesh( this.lod.geometry, mat );
		this.mesh.frustumCulled = false;
		this.mesh.receiveShadow = true;
		this.mesh.castShadow = true;
		this.mesh.staticVelocity = true;
		this.mesh.name = 'Terrain';
		scene.add( this.mesh );

	}

	// (Re)build the fragment code. Called again once the shore system provides wetness.
	finalizeMaterial() {

		const mat = this.material;
		const modules = [ this.gpu.module, terrainShadingModule(), aerialModule(), imageryModule(), this.lod.module ];
		if ( this.wetness ) {

			modules.push( ...( this.wetness.modules || [] ) );
			modules.push( new ShaderModule( { name: 'terrainWetness', deps: [ this.gpu.module, ...( this.wetness.modules || [] ) ], code: this.wetness.code } ) );

		}

		modules.push( new ShaderModule( { name: 'terrainMaterial', deps: [ this.gpu.module, terrainShadingModule(), aerialModule(), imageryModule() ], code: TERRAIN_MATERIAL_WGSL } ) );
		mat.modules = modules;
		mat.defines.HAS_WETNESS = this.wetness ? 1 : 0;
		mat.defines.MATERIAL_SUN_MODULATION = this.sunShadow ? 1 : 0;
		mat.surface = TERRAIN_SURFACE;
		mat.needsUpdate = true;

	}

	// Stream the orthoimagery mosaics in the background ( baked static mosaics ). Never blocks a frame.
	startImagery() {

		const u = this.material.uniforms;
		return startImagery( { near: u.imgNear, far: u.imgFar, ready: u.imgReady } ).catch( () => null );

	}

	update( camera ) {

		camera.getWorldPosition( this.uViewPos.value );
		this.lod.update( camera );
		// travelling gust field offset (integrated so speed/direction changes never jump)
		const wd = G.windDir.value;
		const speed = 0.7 * G.windSpeed.value + 1.5;
		const dt = G.dt.value;
		this.gustOffset.x += wd.x * speed * dt;
		this.gustOffset.y += wd.y * speed * dt;
		this.gpu.updateSunShadow( this.renderer );

	}

}

const S = srgb;

// module part: meadow weight shared between the surface and the key-light modulation, the gust
// field and the field patchwork
const TERRAIN_MATERIAL_WGSL = /* wgsl */`
// meadow weight of the current fragment (written by the surface, read by the sun modulation)
var<private> terMeadowW: f32 = 0.0;

// tall grass shades itself when the sun is low (the meadow darkens and gains contrast)
fn materialSunModulation( P: vec3f, N: vec3f ) -> vec3f {
	let grass = mix( 1.0, smoothstep( -0.05, 0.45, frame.sunDir.y ) * 0.2 + 0.8, terMeadowW );
	return vec3f( terrainSunShadowAt( P ) * grass );
}

// Travelling gust field in [0, 1] (VegNodes gustAt): noise of (worldXZ - windDir * t * speed),
// where the time-integrated offset comes from mat.gustOffset. Two fetches of the detail texture's
// fbm channel (~35 m and ~15 m gust cells).
fn terGustAt( xz: vec2f, offset: vec2f ) -> f32 {
	let p = xz - offset;
	let n = textureSampleLevel( terrainDetailTex, smpLinearRepeat, p / 140.0, 0.0 ).w * 0.62
		+ textureSampleLevel( terrainDetailTex, smpLinearRepeat, p / 61.0 + 0.37, 0.0 ).w * 0.38;
	return smoothstep( 0.46, 0.6, n );
}

fn terDetail( uv: vec2f ) -> vec4f {
	return textureSample( terrainDetailTex, smpAniso4Repeat, uv );
}

`;

const TERRAIN_SURFACE = /* wgsl */`
	let p = in.P;
	let xz = p.xz;
	let h = p.y;
	var outRough = 0.9;
	var outN = vec3f( 0.0, 1.0, 0.0 );
	var outAO = 1.0;
	var albedoOut = vec3f( 0.0 );

	// ---- data maps (normal xz + mown + cavity AO; track body, verge, hedge base)
	let nr = terrainNormalRock( xz );
	let N00 = normalize( vec3f( nr.x, sqrt( max( 1.0 - nr.x * nr.x - nr.y * nr.y, 0.0025 ) ), nr.y ) );
	// the yard lawn's ditch is dug analytically (terrain/Ditch.js): its slope tilts the baked normal
	let dtS = terDitchSlope( xz );
	let N0 = normalize( N00 + vec3f( dtS.x, 0.0, dtS.y ) );
	let sp = terrainSplat( xz );
	let slope = 1.0 - N0.y;
	let camDist = length( frame.cameraPos - p );
	let V = normalize( frame.cameraPos - p );
	let NdV = sat( dot( N0, V ) );
	let near = terrainInsideNear( xz );

	// ---- detail samples shared by every path (uniform control flow)
	let macroA = terDetail( ${ rot2( 'xz', 0.7 ) } / 173.0 ).w;
	let macroB = terDetail( ${ rot2( 'xz', 2.1 ) } / 47.0 ).w;
	let mcr = macroA * 0.6 + macroB * 0.4;
	let dN = terDetail( xz / 1.9 );
	let dM = terDetail( ${ rot2( 'xz', 1.3 ) } / 6.7 + 0.21 );
	let dF = terDetail( ${ rot2( 'xz', 2.4 ) } / 0.63 + 0.53 );
	let dG = terDetail( ${ rot2( 'xz', 0.3 ) } / 0.17 + 0.13 );
	let clump = dM.w * 0.6 + dN.y * 0.4;

	// ---- ground color: the real orthophoto is the albedo everywhere (macro tone, field boundaries, tracks,
	// pale dry knolls); photoscanned grass and soil supply the micro structure from a few meters in.
	let aer = terAerial( xz );
	let aerLum = dot( aer, vec3f( 0.2126, 0.7152, 0.0722 ) );
	let aerCoarse = terAerial( xz * 0.999 + vec2f( 3.0, 1.0 ) );
	let gA = terGrassTex( ${ rot2( 'xz', 0.4 ) } / 1.7 );
	let gB = terGrassTex( ${ rot2( 'xz', 2.0 ) } / 0.43 + 0.3 );
	let GMEAN = vec3f( 0.117, 0.15, 0.03 );
	let texK = 1.0 - smoothstep( 25.0, 220.0, camDist );
	// ratio of the scanned grass to its own mean: carries tuft contrast and chroma, not the overall tone
	let gRatio = pow( clamp( gA.rgb / GMEAN, vec3f( 0.2 ), vec3f( 3.0 ) ), vec3f( 1.25 ) ) * pow( clamp( gB.rgb / GMEAN, vec3f( 0.3 ), vec3f( 2.5 ) ), vec3f( 0.8 ) );
	let gRatioL = dot( gRatio, vec3f( 0.3, 0.59, 0.11 ) );
	var ground = aer * mix( vec3f( 1.0 ), mix( vec3f( gRatioL ), gRatio, 0.3 ), texK * 0.9 );
	// large-scale variation the photo cannot resolve (0.67 m texels): clumps and mower stripes
	let stripeP = sin( ( xz.x * 0.9 + xz.y * 0.43 ) * 1.5707963 );
	let mown = sat( nr.z );
	ground = ground * ( 0.66 + 0.7 * dN.w ) * ( 0.8 + 0.4 * dM.y ) * ( 1.0 + stripeP * 0.03 * mown * ( 1.0 - smoothstep( 8.0, 60.0, camDist ) ) );
	// soil: irregular soft-edged bare patches, where the photo is pale or the noise thins the sward
	let dryM = dN.w * 0.5 + macroB * 0.35 + ( dM.x - 0.5 ) * 0.3 + sat( ( aerLum - 0.16 ) * 4.0 ) * 0.35;
	let soilMask = smoothstep( 0.62, 0.88, dryM + ( terDetail( xz / 0.9 + 0.2 ).y - 0.5 ) * 0.25 ) * texK;
	let soil = terSoilTex( xz / 1.3 ) * ( 0.8 + 0.5 * aerLum / 0.2 );
	ground = mix( ground, soil, soilMask * 0.85 );
	// the orchard floor is bare dirt: soil albedo, a few dry weeds, no sward (the grass mask is empty there too)
	let orch = terOrchardFloor( xz );
	let dirt = terSoilTex( xz / 1.3 ) * ( 0.7 + 0.5 * dN.w ) * vec3f( 1.12, 1.0, 0.86 );
	let weedH = hash21( floor( xz / 0.45 ) + 17.3 );
	let weed = step( 0.93, weedH ) * ( 1.0 - smoothstep( 0.1, 0.2, length( fract( xz / 0.45 ) - 0.5 ) ) ) * ( 1.0 - smoothstep( 6.0, 30.0, camDist ) );
	let dryWeed = ${ S( 0.46, 0.4, 0.2 ) } * ( 0.7 + 0.6 * hash21( floor( xz / 0.45 ) + 3.3 ) );
	ground = mix( ground, mix( dirt, dryWeed, weed * 0.8 ), orch * 0.95 );
	let dryGrass = smoothstep( 0.52, 0.7, dN.w * 0.5 + macroB * 0.5 + ( dM.z - 0.5 ) * 0.2 ) * ( 1.0 - soilMask );
	ground = mix( ground, ground * vec3f( 1.3, 1.2, 0.8 ) + vec3f( 0.01, 0.008, 0.0 ), dryGrass * 0.45 * texK );
	// clover and flowers
	let clov = smoothstep( 0.6, 0.72, dM.x * 0.5 + dN.z * 0.5 );
	ground = mix( ground, ground * vec3f( 0.9, 1.15, 0.9 ), clov * 0.5 * texK );
	let gp = xz / 0.33;
	let gi = floor( gp );
	let gh = hash21( gi + 3.7 );
	let gj = hash22( gi + 8.1 );
	let gd = length( ( fract( gp ) - ( 0.25 + 0.5 * gj ) ) * 0.33 );
	let fl = ( 1.0 - smoothstep( 0.006, 0.009, gd ) ) * step( 0.965, gh ) * ( 1.0 - smoothstep( 25.0, 60.0, camDist ) );
	ground = mix( ground, select( ${ S( 0.95, 0.95, 0.9 ) }, ${ S( 0.95, 0.78, 0.1 ) }, gh > 0.985 ), fl );
	// beyond a few hundred meters the photo's own pixels carry the look
	ground = mix( ground, aer * ( 0.9 + 0.2 * dN.w ), smoothstep( 120.0, 420.0, camDist ) );

	// inside the grass field the ground between the blades is the shaded base of the sward
	let grassK = 1.0 - smoothstep( ${ GRASS_FADE[ 0 ].toFixed( 1 ) }, ${ GRASS_FADE[ 1 ].toFixed( 1 ) }, length( p - frame.cameraPos ) );
	// travelling gusts flatten the grass: the paler blade backs show as waves
	let windStrength = max( frame.windSpeed * 0.1, 0.03 );
	let gust = terGustAt( xz, mat.gustOffset ) * sat( windStrength * 0.5 );
	ground = mix( ground, ground * vec3f( 1.22, 1.2, 1.06 ) + 0.008, gust * 0.5 * ( 1.0 - mown * 0.8 ) );
	let dec = terDecal( xz, ground );
	ground = dec.rgb;
	let decK = dec.a;
	// shaded after the decal pass so the painted lawn turf is the sward's base too, not a bright floor between the blades
	let swardBase = ground * 0.62 * ( ( dF.y - 0.4 ) * 0.3 + 1.0 );
	ground = mix( ground, swardBase, grassK * near * 0.8 * ( 1.0 - soilMask ) * ( 1.0 - orch ) * ( 1.0 - decK ) );
	// streamed orthoimagery (USGS NAIP) replaces the procedural albedo beyond the hand-built yard; w = 0 until it has loaded
	let ip = terImagery( xz, mat.imgNear, mat.imgFar );
	let ipL = dot( ip.rgb, vec3f( 0.2126, 0.7152, 0.0722 ) );
	let ipC = mix( vec3f( ipL ), ip.rgb, 0.85 ) * 0.9;
	let ipW = smoothstep( 150.0, 320.0, length( xz ) ) * mat.imgReady * ip.a * ( 1.0 - orch );
	ground = mix( ground, ipC, ipW );
	let trackW = 0.0;
	let hedgeW = 0.0;
	let meadowK = 1.0 - mown;
	terMeadowW = meadowK * ( 1.0 - smoothstep( 90.0, 420.0, camDist ) ) * near;

	// ---- rain: the ground darkens and gains a sheen
	let wet = mat.wet * ( 0.75 + 0.25 * dN.y );
	ground = ground * mix( 1.0, mat.wetDarken, wet );
	var rough = mix( 0.95, 0.86, texK ) * mix( 1.0, 0.8 + 0.2 * gA.a, texK ) - 0.25 * pow( 1.0 - NdV, 3.0 ) * mix( 0.5, 1.0, mown ) * ( 1.0 - grassK * near * ( 1.0 - decK ) ); // the lawn's sheen is the blades' own inside the grass field, the floor between them stays matte
	rough = mix( rough, 0.8, max( soilMask, orch ) );
	rough = mix( rough, 0.3, wet );
	rough = mix( rough, 0.85, decK );
	outRough = rough;

	// ---- micro relief for the normal (m)
	let lawnH = dF.y * 0.004 + dM.y * 0.008 + dG.y * 0.002;
	let meadowH = dN.y * 0.05 + dF.y * 0.012 + dM.y * 0.045 + clump * 0.06;
	var hd = mix( meadowH, lawnH, mown );
	hd = hd * near + dM.y * 0.02 * ( 1.0 - near );
	hd = hd * ( 1.0 - decK * 0.9 );
	outAO = nr.w * mix( 1.0, smoothstep( 0.15, 0.6, clump ) * 0.35 + 0.65, meadowK ) ;
	albedoOut = ground;

	outN = terrainPerturbNormal( p, N0, hd, 1.0 );
	let tn = terGroundNormals( ${ rot2( 'xz', 0.4 ) } / 1.7, xz / 1.3 );
	let soilN = max( soilMask, orch );
	outN = normalize( outN + vec3f( mix( tn.x, tn.z, soilN ), 0.0, - mix( tn.y, tn.w, soilN ) ) * 0.55 * texK * near * ( 1.0 - decK ) );

	s.albedo = albedoOut;
	s.roughness = outRough;
	s.normal = outN;
	s.ao = sat( outAO );
`;
