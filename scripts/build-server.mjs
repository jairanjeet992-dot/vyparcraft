import { build } from 'esbuild';

// Bundle the TypeScript API server into one CommonJS file the packaged
// Electron app can run with its own Node runtime — the user's PC needs
// no Node.js and no npm. tesseract.js / unpdf stay external because they
// load worker/wasm files from their own package folders at runtime.
await build({
  entryPoints: ['server/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'dist-server/index.cjs',
  external: ['tesseract.js', 'unpdf'],
  logLevel: 'info',
});
