// Bundles the server (and the src/shared code it imports from the repo root) into one file for production.
// `npm run build` → dist/index.js, started with `npm run start:prod`. The Dockerfile uses it.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

await build({
  entryPoints: [here('src/index.ts')],
  outfile: here('dist/index.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  // The server's tsconfig for every file, src/shared included (its `paths` point elkjs at server/node_modules).
  tsconfig: here('tsconfig.json'),
  // src/shared/ sits outside server/, so its bare imports (elkjs) fall back to the server's install.
  nodePaths: [here('node_modules')],
  // pg's optional native binding; never installed.
  // pdfjs-dist loads its worker and font data from its own folder at run time, so it can't be bundled:
  // the Dockerfile copies it next to the bundle instead.
  // @napi-rs/canvas (PDF page images, #186) is a native addon: loaded from node_modules, never bundled.
  external: ['pg-native', 'pdfjs-dist', '@napi-rs/canvas'],
  // Bundled CommonJS dependencies still call require() for Node built-ins.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
})
