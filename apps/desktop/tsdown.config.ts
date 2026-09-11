import { defineConfig } from 'tsdown'

/**
 * Desktop main-process code must retain Electron and native dependencies as
 * runtime imports. Electron Builder supplies those modules beside the app.
 */
export default defineConfig({
  entry: ['lib/types/startup.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  fixedExtension: false,
  dts: false,
  clean: false,
  deps: { neverBundle: ['electron', 'electron-updater'] },
})
