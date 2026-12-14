// Builds the page script (browser IIFE) and the service (Node ESM).
import { build } from 'esbuild';

await Promise.all([
  build({
    entryPoints: ['src/page/main.ts'],
    outfile: 'page/main.js',
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
  }),
  build({
    entryPoints: ['src/service/main.ts'],
    outfile: 'service/main.js',
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'bundle',
  }),
]);
console.log('built page/main.js and service/main.js');
