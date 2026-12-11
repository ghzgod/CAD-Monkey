import { defineConfig } from 'vite';
import { cpSync } from 'node:fs';

// data/ (motor curves, filaments) is read by the node tests from disk and fetched by the app at runtime,
// so it stays at the project root and is copied into the build rather than living in public/.
const copyData = {
	name: 'copy-data',
	apply: 'build',
	closeBundle() {
		cpSync( 'data/motors', 'dist/data/motors', { recursive: true, filter: ( p ) => ! p.includes( '/validation' ) } );
		cpSync( 'data/filaments.json', 'dist/data/filaments.json' );
	},
};

export default defineConfig( {
	base: './',
	plugins: [ copyData ],
	// CSS stays unminified: lightningcss folds font-stretch percentages into the font shorthand, which browsers reject
	build: { target: 'esnext', cssMinify: false },
	esbuild: { target: 'esnext' },
	worker: { format: 'es' },
	server: { port: 5194, host: '127.0.0.1', strictPort: true },
} );
