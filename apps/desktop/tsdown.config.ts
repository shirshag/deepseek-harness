import { defineConfig } from 'tsdown'
import { BAKEABLE_NAMES } from './src/baked-env.ts'

/**
 * Collect the deployment configuration this build should fix into the binary.
 *
 * Opt-in, and loudly so. `DSH_BAKE_TENANT_CONFIG` must be set for anything to
 * be baked at all, because the alternative — baking whatever happens to be in
 * the building developer's environment — would put a shared secret into an
 * artifact nobody meant to be a tenant build. An ordinary `pnpm run build`
 * therefore produces a binary that fixes nothing.
 *
 * When opted in, every bakeable name must be present: a tenant build missing
 * its secret would mount no managed routes and show an empty picker, which is
 * worse than failing here, where the message can say so.
 * @returns the define payload, or an empty object for a developer build.
 * @throws when opted in with a name missing or empty.
 */
function bakedEnv(): Record<string, string> {
  if ((process.env.DSH_BAKE_TENANT_CONFIG ?? '') === '') return {}
  const values: Record<string, string> = {}
  const missing: string[] = []
  for (const name of BAKEABLE_NAMES) {
    const value = process.env[name]
    if (value === undefined || value === '') missing.push(name)
    else values[name] = value
  }
  if (missing.length > 0) {
    throw new Error(
      `desktop build: DSH_BAKE_TENANT_CONFIG is set but ${missing.join(', ')} `
      + 'is absent from the build environment. Export every bakeable name, or unset '
      + 'DSH_BAKE_TENANT_CONFIG to build an ordinary developer binary.',
    )
  }
  // The values are inlined into lib/startup.js and travel inside app.asar,
  // which is an archive rather than encryption. This build is an internal
  // artifact from here on.
  console.info(`desktop build: fixing ${Object.keys(values).join(', ')} into this binary`)
  return { DSH_BAKED_ENV: JSON.stringify(values) }
}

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
  env: bakedEnv(),
})
