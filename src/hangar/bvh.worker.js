// BVH build worker: one message per part, result transferred back.
import { buildBVH } from './bvh.build.js';

self.onmessage = ( e ) => {

	const { id, positions, normals, indices } = e.data;
	try {

		const r = buildBVH( positions, normals, indices );
		self.postMessage( { id, result: r }, [ r.nodes.buffer, r.tris.buffer ] );

	} catch ( err ) {

		self.postMessage( { id, error: String( err && err.message || err ) } );

	}

};
