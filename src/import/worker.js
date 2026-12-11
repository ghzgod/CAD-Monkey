// Import worker: parse, weld, group, analyse and assemble off the main thread. Typed arrays are transferred back.
import { analyzeFiles } from './pipeline.js';

/** Collect every distinct ArrayBuffer reachable from a plain object tree. */
export function collectBuffers( root ) {

	const seen = new Set(), out = [];
	const walk = v => {

		if ( ! v || typeof v !== 'object' || seen.has( v ) ) return;
		seen.add( v );
		if ( ArrayBuffer.isView( v ) ) { if ( ! out.includes( v.buffer ) ) out.push( v.buffer ); return; }
		for ( const k of Object.keys( v ) ) walk( v[ k ] );

	};

	walk( root );
	return out;

}

if ( typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined' ) {

	self.onmessage = async e => {

		const msg = e.data;
		if ( msg.type !== 'import' ) return;
		try {

			const model = await analyzeFiles( msg.files, { onProgress: p => self.postMessage( { type: 'progress', ...p } ), print: msg.print } );
			self.postMessage( { type: 'done', model }, collectBuffers( model ) );

		} catch ( err ) {

			self.postMessage( { type: 'error', message: String( err && err.message || err ) } );

		}

	};

}
