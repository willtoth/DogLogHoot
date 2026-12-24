/** Builds dist/ and the .doglogx package, or serves dist/ to Studio with --serve. */
import { readFile, writeFile } from 'node:fs/promises';
import { context, type BuildOptions } from 'esbuild';
import { zipSync } from 'fflate';

const manifest = JSON.parse(await readFile('manifest.json', 'utf8')) as { version: string };
const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
if (manifest.version !== version) throw new Error('Set the same version in manifest.json and package.json.');

const options: BuildOptions = {
	entryPoints: ['src/hoot.ts', 'manifest.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'],
	loader: { '.json': 'copy', '.md': 'copy', '': 'copy' },
	bundle: true,
	format: 'esm',
	target: 'es2024',
	outdir: 'dist',
	outbase: '.',
	entryNames: '[name]',
	logLevel: 'info',
};
const build = await context(options);

if (process.argv.includes('--serve')) {
	await build.watch();
	await build.serve({
		host: 'localhost',
		port: 5174,
		servedir: 'dist',
		cors: { origin: ['https://doglog.studio', 'null'] },
	});
	console.log('Connect Studio to http://localhost:5174/manifest.json');
} else {
	await build.rebuild();
	await build.dispose();
	const files = ['manifest.json', 'hoot.js', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
	const name = `hoot-${version}.doglogx`;
	const entries = await Promise.all(files.map(async (file) => [file, await readFile(`dist/${file}`)] as const));
	await writeFile(name, zipSync(Object.fromEntries(entries)));
	console.log(`Wrote ${name}`);
}
