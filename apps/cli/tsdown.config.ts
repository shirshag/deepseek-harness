import { defineConfig } from 'tsdown'

/**
 * The dsh CLI ships the executable `bin` plus profile boot for the desktop
 * launcher. The root tsdown builds only `lib/types/index.js`, so this override
 * names both app-owned entrypoints explicitly.
 * Declarations come from `tsc -b` (dts: false), matching every package.
 */
export default defineConfig({
  entry: ['lib/types/bin.js', 'lib/types/profile-boot.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
