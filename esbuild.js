const esbuild = require("esbuild");

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

// Several bundles build at once, but F5 waits for a single "build finished" line
let pending = 0;
function begin() {
	if (pending++ === 0) {
		console.log('[watch] build started');
	}
}
function end() {
	if (--pending === 0) {
		console.log('[watch] build finished');
	}
}

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
	name: 'esbuild-problem-matcher',

	setup(build) {
		build.onStart(begin);
		build.onEnd((result) => {
			result.errors.forEach(({ text, location }) => {
				console.error(`✘ [ERROR] ${text}`);
				if (location) {
					console.error(`    ${location.file}:${location.line}:${location.column}:`);
				}
			});
			end();
		});
	},
};

/** @type {import('esbuild').BuildOptions} */
const common = {
	bundle: true,
	minify: production,
	sourcemap: !production,
	sourcesContent: false,
	logLevel: 'silent',
	plugins: [
		/* add to the end of plugins array */
		esbuildProblemMatcherPlugin,
	],
};

async function main() {
	const contexts = await Promise.all([
		esbuild.context({
			...common,
			entryPoints: ['src/extension.ts'],
			format: 'cjs',
			platform: 'node',
			outfile: 'dist/extension.js',
			external: ['vscode'],
		}),
		esbuild.context({
			...common,
			entryPoints: { webview: 'src/webview/main.ts', style: 'src/webview/style.css' },
			format: 'iife',
			platform: 'browser',
			outdir: 'dist',
			loader: { '.ttf': 'file' },
			assetNames: '[name]',
		}),
	]);
	if (watch) {
		begin();
		await Promise.all(contexts.map(ctx => ctx.watch()));
		end();
	} else {
		await Promise.all(contexts.map(ctx => ctx.rebuild()));
		await Promise.all(contexts.map(ctx => ctx.dispose()));
	}
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
