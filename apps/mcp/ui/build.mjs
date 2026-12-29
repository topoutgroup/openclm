import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const bundle = await build({ entryPoints: [here('./app.ts')], bundle: true, format: 'iife', minify: true, write: false, target: 'es2022' });
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await readFile(here('./app.css'), 'utf8');
const template = await readFile(here('./index.html'), 'utf8');
await mkdir(here('../dist'), { recursive: true });
// Function replacements keep "$" sequences in the bundle literal.
await writeFile(here('../dist/app.html'), template.replace('/*CSS*/', () => css).replace('/*JS*/', () => script));
