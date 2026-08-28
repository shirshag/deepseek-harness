import { defineConfig } from 'tsdown'

/** Build every published MCP client entrypoint independently. */
export default defineConfig([
  {
    entry: ['lib/types/index.js', 'lib/types/invariant.js', 'lib/types/manager.js', 'lib/types/catalog.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
])
