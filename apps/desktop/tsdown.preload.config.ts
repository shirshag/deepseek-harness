import { defineConfig } from 'tsdown'

/** Build Electron's CommonJS preload without replacing its runtime module. */
export default defineConfig({
  entry: ['src/preload.ts'],
  outDir: 'lib',
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  fixedExtension: false,
  dts: false,
  clean: false,
  deps: { neverBundle: ['electron'] },
})
