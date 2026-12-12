// Import and assembly module: parsers, generated rockets, the Falcon 9 kit. Prints "ok ..." / "FAIL ..." lines.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '../..' );
const I = await import( root + '/src/import/index.js' );
const P = await import( root + '/src/import/parse.js' );
const G = await import( root + '/test/import/gen.mjs' );
const M = await import( root + '/src/import/mass.js' );
const PR = await import( root + '/src/import/problems.js' );
const SIM = await import( root + '/src/physics/simulate.js' );
await I.importFiles( [], { inThread: true } ).catch( () => null ); // loads the motor data

let pass = 0, fail = 0;
const check = ( name, cond, detail = '' ) => { if ( cond ) { pass ++; console.log( 'ok ' + name + ( detail ? ' (' + detail + ')' : '' ) ); } else { fail ++; console.log( 'FAIL ' + name + ( detail ? ' (' + detail + ')' : '' ) ); } };
const near = ( a, b, rel ) => Math.abs( a - b ) <= rel * Math.abs( b );
const mm = v => ( v * 1000 ).toFixed( 2 );
const bytesOf = f => new Uint8Array( fs.readFileSync( f ) );

// ---------------------------------------------------------------------------------------------- parsers
const cubeTris = [ // a 100 mm cube as 12 triangles, corners (0..100)
	[ 0, 0, 0, 100, 0, 0, 100, 100, 0 ], [ 0, 0, 0, 100, 100, 0, 0, 100, 0 ], [ 0, 0, 100, 100, 100, 100, 100, 0, 100 ], [ 0, 0, 100, 0, 100, 100, 100, 100, 100 ],
	[ 0, 0, 0, 0, 0, 100, 100, 0, 100 ], [ 0, 0, 0, 100, 0, 100, 100, 0, 0 ], [ 100, 0, 0, 100, 0, 100, 100, 100, 100 ], [ 100, 0, 0, 100, 100, 100, 100, 100, 0 ],
	[ 100, 100, 0, 100, 100, 100, 0, 100, 100 ], [ 100, 100, 0, 0, 100, 100, 0, 100, 0 ], [ 0, 100, 0, 0, 100, 100, 0, 0, 100 ], [ 0, 100, 0, 0, 0, 100, 0, 0, 0 ]
];
const ext = s => { const mn = [ 1e9, 1e9, 1e9 ], mx = [ - 1e9, - 1e9, - 1e9 ]; for ( let i = 0; i < s.length; i += 3 ) for ( let k = 0; k < 3; k ++ ) { mn[ k ] = Math.min( mn[ k ], s[ i + k ] ); mx[ k ] = Math.max( mx[ k ], s[ i + k ] ); } return mx.map( ( v, k ) => v - mn[ k ] ); };

{
	const ascii = 'solid c\n' + cubeTris.map( t => 'facet normal 0 0 0\nouter loop\n' + [ 0, 3, 6 ].map( o => 'vertex ' + t[ o ] + ' ' + t[ o + 1 ] + ' ' + t[ o + 2 ] ).join( '\n' ) + '\nendloop\nendfacet' ).join( '\n' ) + '\nendsolid c\n';
	const r = await P.parseFile( { name: 'cube.stl', bytes: new TextEncoder().encode( ascii ) } );
	check( 'ascii stl: 12 triangles', r.soup.length === 108 );
	check( 'ascii stl: 100 unit cube detected as mm', r.unitScale === 1e-3 && near( ext( r.soup )[ 0 ], 0.1, 1e-6 ) );
	const bin = new Uint8Array( 84 + 50 * 12 ), dv = new DataView( bin.buffer );
	dv.setUint32( 80, 12, true );
	cubeTris.forEach( ( t, i ) => t.forEach( ( v, k ) => dv.setFloat32( 84 + i * 50 + 12 + k * 4, v, true ) ) );
	const b = await P.parseFile( { name: 'cube.stl', bytes: bin } );
	check( 'binary stl: 12 triangles, same size as ascii', b.soup.length === 108 && near( ext( b.soup )[ 2 ], 0.1, 1e-6 ) );
	const obj = 'v 0 0 0\nv 100 0 0\nv 100 100 0\nv 0 100 0\nv 0 0 100\nv 100 0 100\nv 100 100 100\nv 0 100 100\nf 1 2 3 4\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n';
	const o = await P.parseFile( { name: 'cube.obj', bytes: new TextEncoder().encode( obj ) } );
	check( 'obj: quads become 12 triangles', o.soup.length === 108 );
	const inch = new TextEncoder().encode( ascii.replace( /vertex (\S+) (\S+) (\S+)/g, ( _, a, b2, c ) => 'vertex ' + a / 100 + ' ' + b2 / 100 + ' ' + c / 100 ) );
	const ri = await P.parseFile( { name: 'small.stl', bytes: inch } );
	check( 'units: a 1 unit part is read as metres', ri.unitScale === 1 );
	const big = await P.parseFile( { name: 'big.stl', bytes: new TextEncoder().encode( ascii.replace( /vertex (\S+) (\S+) (\S+)/g, ( _, a, b2, c ) => 'vertex ' + a * 3 + ' ' + b2 * 3 + ' ' + c * 3 ) ) } );
	check( 'units: a 300 unit part defaults to mm', big.unitScale === 1e-3 );
	const mid = await P.parseFile( { name: 'mid.stl', bytes: new TextEncoder().encode( ascii.replace( /vertex (\S+) (\S+) (\S+)/g, ( _, a, b2, c ) => 'vertex ' + a * 0.2 + ' ' + b2 * 0.2 + ' ' + c * 0.2 ) ) } );
	check( 'units: a 20 unit part is read as inches', mid.unitScale === 0.0254 );
}

// 3MF: two objects, one built from a component of the other with a transform, build items with transforms
function zip( entries ) {
	const locals = [], centrals = [];
	let off = 0;
	for ( const [ name, text ] of entries ) {
		const raw = Buffer.from( text ), def = zlib.deflateRawSync( raw ), nm = Buffer.from( name );
		const crc = zlib.crc32 ? zlib.crc32( raw ) : 0;
		const lh = Buffer.alloc( 30 ); lh.writeUInt32LE( 0x04034b50, 0 ); lh.writeUInt16LE( 20, 4 ); lh.writeUInt16LE( 8, 8 ); lh.writeUInt32LE( crc, 14 ); lh.writeUInt32LE( def.length, 18 ); lh.writeUInt32LE( raw.length, 22 ); lh.writeUInt16LE( nm.length, 26 );
		const ch = Buffer.alloc( 46 ); ch.writeUInt32LE( 0x02014b50, 0 ); ch.writeUInt16LE( 20, 4 ); ch.writeUInt16LE( 20, 6 ); ch.writeUInt16LE( 8, 10 ); ch.writeUInt32LE( crc, 16 ); ch.writeUInt32LE( def.length, 20 ); ch.writeUInt32LE( raw.length, 24 ); ch.writeUInt16LE( nm.length, 28 ); ch.writeUInt32LE( off, 42 );
		locals.push( lh, nm, def ); centrals.push( ch, nm );
		off += 30 + nm.length + def.length;
	}
	const cd = Buffer.concat( centrals ), end = Buffer.alloc( 22 );
	end.writeUInt32LE( 0x06054b50, 0 ); end.writeUInt16LE( entries.length, 8 ); end.writeUInt16LE( entries.length, 10 ); end.writeUInt32LE( cd.length, 12 ); end.writeUInt32LE( off, 16 );
	return new Uint8Array( Buffer.concat( [ ...locals, cd, end ] ) );
}
{
	const verts = '<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>';
	const tris = '<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="2" v2="0" v3="3"/></triangles>';
	const model = '<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>' +
		'<object id="1" type="model"><mesh>' + verts + tris + '</mesh></object>' +
		'<object id="2" type="model"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 100 0 0"/></components></object>' +
		'</resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 50 0"/></build></model>';
	const f = zip( [ [ '[Content_Types].xml', '<Types/>' ], [ '3D/3dmodel.model', model ] ] );
	let r = null, err = '';
	try { r = await P.parseFile( { name: 'two.3mf', bytes: f } ); } catch ( e ) { err = String( e ); }
	check( '3mf: two build items parse to 8 triangles', r && r.soup.length === 72, err );
	if ( r ) {
		const xs = []; for ( let i = 0; i < r.soup.length; i += 3 ) xs.push( r.soup[ i ] );
		check( '3mf: component and build transforms applied (offsets 100 mm and 50 mm)', Math.max( ...xs ) > 0.1 - 1e-6 && Math.max( ...xs ) < 0.111 );
		const ys = []; for ( let i = 1; i < r.soup.length; i += 3 ) ys.push( r.soup[ i ] );
		check( '3mf: build item y offset', Math.max( ...ys ) > 0.059 && Math.max( ...ys ) < 0.0601 );
	}
}
// ---------------------------------------------------------------------------------------------- generated rockets
G.generate();
const S = G.SPEC;
const gen = n => ( { name: 'rocket_' + n + '.stl', bytes: bytesOf( root + '/samples/generated/rocket_' + n + '.stl' ) } );

// independent mass model over the generator's own triangles
function solid( tris ) { // volume, area, centroid of a closed triangle soup (mm)
	let V = 0, A = 0, cx = 0, cy = 0, cz = 0;
	for ( let i = 0; i < tris.length; i += 9 ) {
		const a = [ tris[ i ], tris[ i + 1 ], tris[ i + 2 ] ], b = [ tris[ i + 3 ], tris[ i + 4 ], tris[ i + 5 ] ], c = [ tris[ i + 6 ], tris[ i + 7 ], tris[ i + 8 ] ];
		const cr = [ b[ 1 ] * c[ 2 ] - b[ 2 ] * c[ 1 ], b[ 2 ] * c[ 0 ] - b[ 0 ] * c[ 2 ], b[ 0 ] * c[ 1 ] - b[ 1 ] * c[ 0 ] ];
		const v = ( a[ 0 ] * cr[ 0 ] + a[ 1 ] * cr[ 1 ] + a[ 2 ] * cr[ 2 ] ) / 6;
		V += v; cx += v * ( a[ 0 ] + b[ 0 ] + c[ 0 ] ) / 4; cy += v * ( a[ 1 ] + b[ 1 ] + c[ 1 ] ) / 4; cz += v * ( a[ 2 ] + b[ 2 ] + c[ 2 ] ) / 4;
		const u = [ b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] ], w = [ c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ], c[ 2 ] - a[ 2 ] ];
		A += 0.5 * Math.hypot( u[ 1 ] * w[ 2 ] - u[ 2 ] * w[ 1 ], u[ 2 ] * w[ 0 ] - u[ 0 ] * w[ 2 ], u[ 0 ] * w[ 1 ] - u[ 1 ] * w[ 0 ] );
	}
	return { V, A, c: [ cx / V, cy / V, cz / V ] };
}
{
	const pr = M.DEFAULT_PRINT, rho = 1240;
	let m = 0, ms = 0;
	for ( const p of G.assembledParts( S ) ) {
		const s = solid( p.tris ), V = s.V * 1e-9, A = s.A * 1e-6;
		const shell = Math.min( V, A * pr.walls * pr.lineWidth ), mass = rho * ( shell + ( V - shell ) * pr.infill );
		m += mass; ms += mass * ( ( S.canL + S.bodyL + S.noseL ) - s.c[ 1 ] ) * 1e-3;
	}
	globalThis.__analytic = { mass: m, cgFromTip: ms / m };
}

const models = {};
for ( const n of [ 'exploded', 'plated', 'fused', 'finless' ] ) models[ n ] = await I.importFiles( [ gen( n ) ], { inThread: true } );
const ex = models.exploded, pl = models.plated, fu = models.fused, fl = models.finless;

{
	const sp = ex.spec;
	check( 'generated: refRadius within 1%', near( sp.refRadius, S.bodyRo * 1e-3, 0.01 ), mm( sp.refRadius ) + ' mm vs ' + S.bodyRo );
	const total = ( S.canL + S.bodyL + S.noseL ) * 1e-3;
	check( 'generated: length within 1%', near( sp.length, total, 0.01 ), mm( sp.length ) + ' mm vs ' + total * 1000 );
	const f = sp.finSets[ 0 ];
	check( 'generated: one 3-fin set', sp.finSets.length === 1 && f.n === 3 );
	check( 'generated: fin root chord within 1%', near( f.rootChord, S.finRoot * 1e-3, 0.01 ), mm( f.rootChord ) );
	check( 'generated: fin tip chord within 1%', near( f.tipChord, S.finTip * 1e-3, 0.01 ), mm( f.tipChord ) );
	check( 'generated: fin span within 1%', near( f.span, S.finSpan * 1e-3, 0.01 ), mm( f.span ) );
	check( 'generated: fin sweep within 1%', near( f.sweep, S.finSweep * 1e-3, 0.01 ), mm( f.sweep ) );
	check( 'generated: fin thickness within 1%', near( f.thickness, S.finT * 1e-3, 0.01 ), mm( f.thickness ) );
	const roles = [ ...ex.parts ].filter( p => p.meta.stack ).sort( ( a, b ) => b.meta.stack.y0 - a.meta.stack.y0 ).map( p => p.role );
	check( 'generated: part order nose, body, fin can (top to bottom)', roles.join() === 'nose,body,fincan', roles.join() );
	const noseSeg = sp.body[ 0 ];
	check( 'generated: nose length within 1%', near( noseSeg.length, S.noseL * 1e-3, 0.01 ), mm( noseSeg.length ) + ' mm, shape ' + noseSeg.shape );
	check( 'generated: mount found, bore within 1%', sp.mount && near( sp.mount.innerDiameter, 2 * S.mountRi * 1e-3, 0.01 ), sp.mount ? mm( sp.mount.innerDiameter ) : 'none' );
	check( 'generated: mount rings placed', ex.parts.filter( p => p.meta.placeKind === 'mount-ring' ).length === 2 );
	const an = globalThis.__analytic;
	const tip = sp.dry.cg; // station from the nose tip
	check( 'generated: dry mass within 1% of analytic', near( sp.dry.mass, an.mass, 0.01 ), sp.dry.mass.toFixed( 5 ) + ' vs ' + an.mass.toFixed( 5 ) + ' kg' );
	check( 'generated: CG within 1 mm of analytic', Math.abs( tip - an.cgFromTip ) < 1e-3, mm( tip ) + ' vs ' + mm( an.cgFromTip ) + ' mm' );
}
{
	const a = pl.spec, b = ex.spec;
	check( 'plated gives the same spec as exploded', JSON.stringify( a.body.map( s => [ s.shape, s.s0, s.length, s.r0, s.r1 ] ) ) === JSON.stringify( b.body.map( s => [ s.shape, s.s0, s.length, s.r0, s.r1 ] ) ) && near( a.dry.mass, b.dry.mass, 1e-4 ) && Math.abs( a.dry.cg - b.dry.cg ) < 5e-4 && a.finSets.length === b.finSets.length && near( a.finSets[ 0 ].span, b.finSets[ 0 ].span, 1e-3 ), 'mass ' + a.dry.mass.toFixed( 5 ) + ' / ' + b.dry.mass.toFixed( 5 ) );
	const f = fu.spec, e = ex.spec;
	const same = e.body.length === f.body.length && Math.abs( e.length - f.length ) < 1e-3 && Math.abs( e.refRadius - f.refRadius ) < 1e-4 && f.finSets.length === 1 && [ 'n', 'rootChord', 'tipChord', 'span', 'sweep', 'thickness' ].every( k => near( f.finSets[ 0 ][ k ], e.finSets[ 0 ][ k ], 0.01 ) );
	check( 'fused single mesh: outline and fin set equal the separate-parts spec within 1%', same, 'fused fins n=' + ( f.finSets[ 0 ] && f.finSets[ 0 ].n ) + ' span ' + ( f.finSets[ 0 ] && mm( f.finSets[ 0 ].span ) ) );
	check( 'fused single mesh: one body part, no mount (cannot be seen inside)', fu.parts.length === 1 && ! f.mount );
}
{
	const u = fl.problems.find( p => p.code === 'unstable' );
	check( 'finless raises unstable', !! u );
	check( 'finless unstable has a fins Fix', u && u.fix && u.fix.kind === 'fins' );
	const lib = SIM.getMotorLibrary();
	const motor = PR.fittingMotors( lib.index, ex.spec.mount )[ 0 ];
	const mf = SIM.stability( ex.spec, motor.id ).margin, mu = SIM.stability( fl.spec, motor.id ).margin;
	check( 'finned rocket is above 1.0 cal with its motor, finless below', mf > 1.0 && mu < 1.0, motor.id + ': ' + mf.toFixed( 2 ) + ' vs ' + mu.toFixed( 2 ) );
	check( 'finned rocket raises no unstable problem', ! ex.problems.some( p => p.code === 'unstable' ) );
	check( 'a 24.6 mm bore with a 24 mm motor raises no loose-fit note (0.6 mm)', ! ex.problems.some( p => p.code === 'loose-fit' ) );
	// a problem the user answered by placing a part by hand leaves the list, survives a save and reload, and comes back when cleared
	{
		const pr = fl.problems.find( p => p.code === 'unstable' ), key = I.problemKey( pr ), n0 = fl.problems.length;
		fl.dismissed = [ key ];
		I.deriveSpec( fl );
		const gone = ! fl.problems.some( p => I.problemKey( p ) === key ) && fl.problems.length === n0 - 1;
		const saved = JSON.parse( JSON.stringify( I.configOf( fl ) ) );
		fl.dismissed = [];
		I.applyConfig( fl, saved );
		const kept = ! fl.problems.some( p => I.problemKey( p ) === key ) && fl.dismissed.includes( key );
		fl.dismissed = [];
		I.deriveSpec( fl );
		check( 'a problem confirmed by hand leaves the list, persists in the config, and returns when cleared', gone && kept && fl.problems.some( p => I.problemKey( p ) === key ), key );
	}
	// an unstable rocket that already has fins: nose weight first, bigger fins second
	const tail = { ...ex.spec, dry: { ...ex.spec.dry, cg: ex.spec.dry.cg + 0.12 } };
	const probs = PR.findProblems( ex, tail );
	const un = probs.find( p => p.code === 'unstable' );
	check( 'unstable with fins offers nose weight first and bigger fins second', un && un.fix && un.fix.kind === 'noseWeight' && un.alternatives && un.alternatives[ 0 ].kind === 'fins', un && ( un.fix && un.fix.kind ) + ' / ' + ( un.alternatives || [] ).map( a => a.kind ).join() );
	if ( un && un.fix ) {
		const w = un.fix.params, cg = ( tail.dry.mass * tail.dry.cg + w.mass * w.s ) / ( tail.dry.mass + w.mass );
		const r = SIM.stability( { ...tail, dry: { ...tail.dry, mass: tail.dry.mass + w.mass, cg } }, motor.id );
		check( 'nose weight fix brings the margin to about 1.5 cal', Math.abs( r.margin - 1.5 ) < 0.1, r.margin.toFixed( 2 ) + ' cal, ' + ( w.mass * 1000 ).toFixed( 1 ) + ' g' );
	}
}
{
	// nose shape: the generated ogive is an ogive in all three variants
	check( 'ogive classified as ogive in exploded, plated and fused', [ ex, pl, fu ].every( m => m.spec.body[ 0 ].shape === 'ogive' ), [ ex, pl, fu ].map( m => m.spec.body[ 0 ].shape ).join() );
}

// ---------------------------------------------------------------------------------------------- multi-file merge
{
	const parts = G.assembledParts( S );
	const files = [ 'rocket_exploded' ].map( () => null );
	void files;
	const m = await I.importFiles( [ gen( 'exploded' ), { name: 'extra.stl', bytes: gen( 'finless' ).bytes } ], { inThread: true } );
	check( 'several files become one model', m.parts.length > ex.parts.length && !! m.fileHash );
	void parts;
}

// ---------------------------------------------------------------------------------------------- config store
{
	const c = await I.saveConfig( ex ), l = await I.loadConfig( ex.fileHash );
	check( 'config store round trip by file hash', l && l.fileHash === ex.fileHash && l.parts.length === ex.parts.length && c.parts.length === l.parts.length );
	check( 'config store: unknown hash gives null', ( await I.loadConfig( 'ffff' ) ) === null );
}

// ---------------------------------------------------------------------------------------------- add and remove parts
{
	const stlOf = tris => { const n = tris.length / 9, b = new Uint8Array( 84 + n * 50 ), dv = new DataView( b.buffer ); dv.setUint32( 80, n, true ); for ( let i = 0; i < n; i ++ ) for ( let k = 0; k < 9; k ++ ) dv.setFloat32( 84 + i * 50 + 12 + k * 4, tris[ i * 9 + k ], true ); return b; };
	const spin = ( t, a ) => { const o = []; for ( let i = 0; i < t.length; i += 3 ) { const x = t[ i ], y = t[ i + 1 ], z = t[ i + 2 ]; o.push( x * Math.cos( a ) + z * Math.sin( a ), y, - x * Math.sin( a ) + z * Math.cos( a ) ); } return o; };
	const fin = G.partFin( S );
	const finFile = { name: 'fins.stl', bytes: stlOf( [ 0, 1, 2 ].flatMap( k => spin( fin, k * 2 * Math.PI / 3 ) ) ) };
	const m = await I.importFiles( [ gen( 'finless' ) ], { inThread: true, usePreset: false } );
	const n0 = m.parts.length;
	check( 'add parts: the finless rocket starts unstable', m.problems.some( p => p.code === 'unstable' ) && ! m.spec.finSets.length );
	await I.addFiles( m, [ finFile ], { inThread: true } );
	const fins = m.parts.filter( p => p.role === 'fin' );
	check( 'add parts: a fin STL adds three fins under fresh ids', m.parts.length === n0 + 3 && fins.length === 3 && new Set( m.parts.map( p => p.id ) ).size === m.parts.length && m.lastAdded.length === 3, m.lastAdded.join() );
	check( 'add parts: the fins are placed on the aft body as a 3-fin set', fins.every( p => p.meta.placed && p.meta.placeKind === 'fin' ) && m.spec.finSets.length === 1 && m.spec.finSets[ 0 ].n === 3 );
	check( 'add parts: adding fins clears unstable', ! m.problems.some( p => p.code === 'unstable' ), m.problems.map( p => p.code ).join() );
	for ( const f of fins ) I.removePart( m, f.id );
	check( 'remove part: the fins go to model.ignored, still in model.parts', fins.every( f => m.ignored.includes( f.id ) && m.parts.includes( f ) ) );
	check( 'remove part: removing the fins re-raises unstable', m.problems.some( p => p.code === 'unstable' ) && ! m.spec.finSets.length );
	for ( const f of fins ) I.restorePart( m, f.id );
	check( 'remove part: restoring the fins clears unstable again', ! m.problems.some( p => p.code === 'unstable' ) && m.ignored.length === 0 );
	let threw = false; try { I.removePart( m, 'nope' ); } catch ( e ) { threw = true; }
	check( 'remove part: an unknown id throws', threw );
}

// ---------------------------------------------------------------------------------------------- problem focus
{
	const fixtures = {};
	for ( const n of [ 'finless', 'nomount', 'nonose', 'plated', 'fused', 'exploded' ] ) fixtures[ n ] = await I.importFiles( [ gen( n ) ], { inThread: true, usePreset: false } );
	let total = 0;
	const bad = [], codes = new Set();
	for ( const [ n, mdl ] of Object.entries( fixtures ) ) for ( const pr of mdl.problems ) {
		total ++; codes.add( pr.code );
		const f = pr.focus, L = mdl.spec.length;
		const ok = f && isFinite( f.s0 ) && isFinite( f.s1 ) && f.s0 >= 0 && f.s1 <= L + 1e-9 && f.s0 < f.s1 && Array.isArray( f.partIds ) && ( f.joint === null || Number.isInteger( f.joint ) );
		if ( ! ok ) bad.push( n + ':' + pr.code );
	}
	check( 'focus: every problem from the fixtures has a finite station span inside the rocket', total >= 10 && ! bad.length, total + ' problems, bad: ' + bad.join() );
	check( 'focus: the fixtures cover unstable, no-nose, no-mount, no-launch-guide, no-recovery-bay and thin-wall', [ 'unstable', 'no-nose', 'no-mount', 'no-launch-guide', 'no-recovery-bay', 'thin-wall' ].every( c => codes.has( c ) ), [ ...codes ].join() );
	const un = fixtures.finless.problems.find( p => p.code === 'unstable' ).focus, FL = fixtures.finless.spec.length;
	check( 'focus: unstable covers the aft fin region and has no joint', un.s1 > FL - 0.02 && un.joint === null, un.s0.toFixed( 3 ) + '..' + un.s1.toFixed( 3 ) );
	const nb = fixtures.nonose.problems.find( p => p.code === 'no-recovery-bay' ).focus;
	check( 'focus: a recovery bay problem names the stack joint inside its span', Number.isInteger( nb.joint ) && nb.jointS >= nb.s0 && nb.jointS <= nb.s1, 'joint ' + nb.joint + ' at ' + nb.jointS );
	const nn = fixtures.nonose.problems.find( p => p.code === 'no-nose' ).focus;
	check( 'focus: no-nose is the top of the stack', nn.s0 === 0 && nn.s1 > 0 && nn.s1 < 0.1 );
	const tw = fixtures.finless.problems.find( p => p.code === 'thin-wall' ).focus;
	check( 'focus: a problem with parts carries their ids', tw.partIds.length > 0 && tw.partIds.every( id => fixtures.finless.parts.some( p => p.id === id ) ) );
}

// ---------------------------------------------------------------------------------------------- Falcon 9 kit
const falcon = root + '/samples/falcon9_crew_dragon.stl';
if ( fs.existsSync( falcon ) ) {
	const bytes = bytesOf( falcon );
	const t0 = performance.now(), c0 = process.cpuUsage();
	const fm = await I.importFiles( [ { name: 'falcon9_crew_dragon.stl', bytes } ], { inThread: true, usePreset: false } );
	const wall = ( performance.now() - t0 ) / 1000, cpu0 = process.cpuUsage( c0 ), cpu = ( cpu0.user + cpu0.system ) / 1e6;
	const rss = process.memoryUsage().rss / 1e6;
	console.log( 'falcon9: wall ' + wall.toFixed( 2 ) + ' s, cpu ' + cpu.toFixed( 2 ) + ' s, rss ' + rss.toFixed( 0 ) + ' MB, ' + ( bytes.length / 1e6 ).toFixed( 0 ) + ' MB file' );
	check( 'falcon: parse + analysis + assembly under 10 s (cpu time, machine may be loaded)', cpu < 10, 'wall ' + wall.toFixed( 1 ) + ' s, cpu ' + cpu.toFixed( 1 ) + ' s' );
	check( 'falcon: two 12 m shells ignored', fm.ignored.length === 2 && fm.ignored.every( id => fm.parts.find( p => p.id === id ).meta.extents.some( e => e > 5 ) ) );
	const stack = fm.parts.filter( p => p.meta.stack && p.meta.placed ).sort( ( a, b ) => b.meta.stack.y0 + b.meta.L - ( a.meta.stack.y0 + a.meta.L ) );
	check( 'falcon: stack order is p24, p1, p22, p23, p16, p0, p2', stack.map( p => p.id ).join() === 'p24,p1,p22,p23,p16,p0,p2', stack.map( p => p.id + ':' + p.role + ':' + mm( p.meta.L ) + ':' + p.confidence.toFixed( 2 ) ).join( ' ' ) );
	check( 'falcon: Dragon on top, engine section at the bottom', stack[ 0 ].role === 'nose' && stack[ stack.length - 1 ].role === 'engine' );
	check( 'falcon: p1 (second stage, 135 mm) sits on the interstage p22 (65 mm)', Math.abs( stack[ 1 ].meta.L - 0.135 ) < 0.001 && Math.abs( stack[ 2 ].meta.L - 0.0653 ) < 0.001 );
	check( 'falcon: every joint of the stack is at or above 0.6', stack.every( p => p.confidence >= 0.6 ) );
	const eng = fm.parts.find( p => p.role === 'engine' );
	check( 'falcon: engine section marked removed', eng && eng.flight.removed === true, eng && eng.meta.flightWhy && eng.meta.flightWhy.removed );
	const legs = fm.parts.filter( p => p.role === 'leg' );
	check( 'falcon: four legs placed with hinges, deployed', legs.length === 4 && legs.every( l => l.meta.placed && l.flight.hinge && l.flight.hinge.deployed > l.flight.hinge.stowed ), legs.map( l => l.flight.hinge && ( l.flight.hinge.deployed * 180 / Math.PI ).toFixed( 0 ) + 'deg' ).join( ' ' ) );
	const mount = fm.parts.find( p => p.role === 'mount' && p.meta.placed );
	const bore = mount ? 2 * mount.meta.feat.bore * 1000 : 0;
	const pr = mount.meta.prof;
	let steps = 0; for ( let b = 1; b < pr.nb - 1; b ++ ) if ( Math.abs( pr.rIn[ b ] - pr.rIn[ b - 1 ] ) > 0.05e-3 && pr.rMed[ b ] > 0 ) steps ++;
	console.log( 'falcon: mount tube OD ' + ( 2 * mount.meta.feat.rMax * 1000 ).toFixed( 2 ) + ' mm, bore ' + bore.toFixed( 2 ) + ' mm, length ' + ( mount.meta.L * 1000 ).toFixed( 1 ) + ' mm, bore steps along the length: ' + steps );
	check( 'falcon: mount bore is 21.1 mm (+/- 0.3) with no step or thrust stop along its whole length', Math.abs( bore - 21.1 ) < 0.3 && steps === 0, bore.toFixed( 2 ) + ' mm, ' + steps + ' steps' );
	const fitted = PR.fittingMotors( SIM.getMotorLibrary().index, fm.spec.mount );
	const estes18 = fitted.filter( m => m.manufacturer === 'Estes' && Math.abs( m.diameter - 0.018 ) < 1e-6 ).map( m => m.designation );
	console.log( 'falcon: motors for the 21.1 mm bore: ' + fitted.length + ' total, Estes 18 mm: ' + estes18.join( ' ' ) );
	check( 'falcon: the 18 mm Estes motors (A8, B4, B6, C6) are offered', [ 'A8', 'B4', 'B6', 'C6' ].every( d => estes18.includes( d ) ) );
	const physicsList = SIM.motorsFor( fm.spec.mount );
	check( 'falcon: physics motorsFor offers the same motors as the import', physicsList.length === fitted.length && physicsList.some( m => m.id === 'Estes_C6_18' ), physicsList.length + ' motors' );
	const loose = fm.problems.find( p => p.code === 'loose-fit' );
	check( 'falcon: no no-mount block; one info note about masking tape', loose && loose.severity === 'info' && /masking tape/.test( loose.message ) && ! fm.problems.some( p => p.code === 'no-mount' && p.severity !== 'info' ), loose && loose.message );
	const lugs = fm.parts.filter( p => p.role === 'lug' );
	check( 'falcon: p12 and p17 are lugs, placed 180 degrees apart on the aft body', lugs.length === 2 && lugs.every( l => l.meta.placed ) && Math.abs( lugs[ 0 ].assembled[ 12 ] + lugs[ 1 ].assembled[ 12 ] ) < 2e-3 || ( () => { const c = l => { const b = l.positions; let x = 0, z = 0; const n = b.length / 3; for ( let i = 0; i < b.length; i += 3 ) { const q = [ b[ i ], b[ i + 1 ], b[ i + 2 ] ], M = l.assembled; x += M[ 0 ] * q[ 0 ] + M[ 4 ] * q[ 1 ] + M[ 8 ] * q[ 2 ] + M[ 12 ]; z += M[ 2 ] * q[ 0 ] + M[ 6 ] * q[ 1 ] + M[ 10 ] * q[ 2 ] + M[ 14 ]; } return [ x / n, z / n ]; }; const a = c( lugs[ 0 ] ), b = c( lugs[ 1 ] ); return Math.hypot( a[ 0 ] + b[ 0 ], a[ 1 ] + b[ 1 ] ) < 2e-3; } )(), lugs.map( l => l.id + ' bore ' + ( 2 * l.meta.feat.bore * 1000 ).toFixed( 1 ) + ' mm' ).join( ', ' ) );
	check( 'falcon: the launch guide check passes', ! fm.problems.some( p => p.code === 'no-launch-guide' ) );
	const gf = fm.parts.filter( p => p.role === 'gridfin' );
	check( 'falcon: four grid fins placed, 4-fold, just under the interstage', gf.length === 4 && gf.every( g => g.meta.placed && g.meta.placeInfo.host === 'p23' ) );
	check( 'falcon: grid fins and lugs are protuberances in the spec', gf.every( g => fm.spec.protuberances.some( q => q.partId === g.id && q.frontalArea > 0 ) ) && lugs.every( g => fm.spec.protuberances.some( q => q.partId === g.id ) ) );
	const decor = fm.parts.filter( p => p.role === 'decor' );
	console.log( 'falcon: decor ' + decor.map( d => d.id + ' ' + d.meta.extents.map( e => ( e * 1000 ).toFixed( 1 ) ).join( 'x' ) + ' mm ' + ( d.meta.placed ? 'on ' + d.meta.placeInfo.host : 'tray' ) ).join( '; ' ) );
	check( 'falcon: decor placed on the host they touch (or left in the tray)', decor.every( d => d.meta.placed ? !! d.meta.placeInfo.host : true ) && decor.some( d => d.meta.placed ) );
	const fs4 = fm.spec.finSets.find( f => f.n === 4 && fm.parts.find( p => p.id === f.partId ).role === 'fin' );
	check( 'falcon: 4-fold fin set on the aft body', !! fs4, fs4 && 'root ' + mm( fs4.rootChord ) + ' tip ' + mm( fs4.tipChord ) + ' span ' + mm( fs4.span ) + ' mm' );
	const legSet = fm.spec.finSets.find( f => f.leg );
	check( 'falcon: deployed legs add a 4-fold fin set (plane holds the axis and the radial direction)', legSet && legSet.n === 4 && legSet.span > 0 && legSet.thickness > 0, legSet && 'root ' + mm( legSet.rootChord ) + ' tip ' + mm( legSet.tipChord ) + ' span ' + mm( legSet.span ) + ' th ' + mm( legSet.thickness ) + ' mm, frontal ' + ( legSet.leg.frontalArea * 1e6 ).toFixed( 0 ) + ' mm2' );
	let feetY = Infinity;
	for ( const l of legs ) { const M = ( await import( root + '/src/import/flight.js' ) ).flightMatrix( l ); for ( let i = 0; i < l.positions.length; i += 30 ) { const q = l.positions; feetY = Math.min( feetY, M[ 1 ] * q[ i ] + M[ 5 ] * q[ i + 1 ] + M[ 9 ] * q[ i + 2 ] + M[ 13 ] ); } }
	const aftY = mount.assembled[ 13 ];
	console.log( 'falcon: leg feet at y ' + mm( feetY ) + ' mm, aft end of the mount at y ' + mm( aftY ) + ' mm: ' + mm( aftY - feetY ) + ' mm below (15 mm wanted)' );
	check( 'falcon: the leg feet sit below the aft end of the mount', feetY < aftY - 1e-3, mm( aftY - feetY ) + ' mm below' );
	const dryFlight = fm.spec.dry;
	const c6 = SIM.getMotorLibrary().index.find( m => m.id === 'Estes_C6_18' );
	const st = SIM.stability( fm.spec, c6.id );
	console.log( 'falcon: flight configuration static margin with a C6-5: ' + st.margin.toFixed( 2 ) + ' cal (cp ' + mm( st.cp ) + ' mm, cg ' + mm( st.cg ) + ' mm from the tip, delay 5 s in the .eng list: ' + c6.delays.includes( 5 ) + ')' );
	check( 'falcon: static margin with a C6-5 is printed and finite', isFinite( st.margin ) && c6.delays.includes( 5 ) );
	I.setFlightState( fm, eng.id, { removed: false } );
	const dryDisplay = fm.spec.dry;
	console.log( 'falcon: flight config dry mass ' + ( dryFlight.mass * 1000 ).toFixed( 1 ) + ' g cg ' + mm( dryFlight.cg ) + ' mm from tip; engine kept: ' + ( dryDisplay.mass * 1000 ).toFixed( 1 ) + ' g cg ' + mm( dryDisplay.cg ) + ' mm' );
	check( 'falcon: engine removed lowers mass and moves CG toward the nose', dryFlight.mass < dryDisplay.mass && dryFlight.cg < dryDisplay.cg );
	console.log( 'falcon: parts table (id role triangles confidence state)' );
	for ( const p of fm.parts ) console.log( '  ' + p.id.padEnd( 4 ) + p.role.padEnd( 8 ) + String( p.triCount ).padStart( 8 ) + '  ' + p.confidence.toFixed( 2 ) + '  ' + ( fm.ignored.includes( p.id ) ? 'ignored' : p.meta.placed ? 'placed ' + ( p.meta.placeKind || 'stack' ) : 'unplaced' ) );
	// the shipped preset opens the Falcon assembled
	const pm = await I.importFiles( [ { name: 'falcon9_crew_dragon.stl', bytes } ], { inThread: true } );
	const pstack = pm.parts.filter( p => p.meta.stack && p.meta.placed ).sort( ( a, b ) => b.meta.stack.y0 + b.meta.L - ( a.meta.stack.y0 + a.meta.L ) ).map( p => p.id ).join();
	check( 'falcon preset: opens assembled with the engine on, legs folded and the same stack', pstack === 'p24,p1,p22,p23,p16,p0,p2' && ! pm.parts.find( p => p.id === 'p2' ).flight.removed && pm.parts.filter( p => p.role === 'leg' && p.flight.hinge && p.flight.hinge.deployed === p.flight.hinge.stowed && p.meta.placed ).length === 4 && pm.spec.finSets.length === 1 && pm.spec.finSets[ 0 ].n === 4 );
	const pfins = pm.parts.filter( p => p.role === 'fin' );
	check( 'falcon preset: the four fins carry the video\'s light-blue paint', pfins.length === 4 && pfins.every( p => p.meta.paint === '#a9c4e0' ), pfins.map( p => p.id + ' ' + p.role + ' ' + p.meta.paint ).join( ', ' ) );
} else console.log( 'falcon: sample file missing, skipped' );

console.log( 'RESULT ' + pass + ' ' + fail );
process.exit( fail ? 1 : 0 );
