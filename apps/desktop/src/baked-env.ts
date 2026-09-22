/**
 * Deployment configuration fixed into a packaged build.
 *
 * A tenant build has to carry its own policy. Shipping that policy in a file
 * beside the installer hands the recipient the off switch — `$DSH_HOME/.env`
 * is theirs to edit, and the install directory is not much better — so the
 * values are compiled into the main process instead and applied before the
 * environment layers are assembled.
 *
 * `loadLayeredEnv` ranks inherited process environment above both `.env`
 * layers, so a value written here outranks anything the recipient can put in
 * a file. That is the property the web-app README asks a packaged tenant
 * deployment for, and the reason this exists at all.
 *
 * The payload arrives through a build-time define (`tsdown --env.…`), so an
 * ordinary developer build has no payload and behaves exactly as before.
 * Baking is opt-in at the build, never a default — see `tsdown.config.ts`.
 *
 * **A baked secret is readable by anyone holding the installer.** `asar` is
 * an archive, not encryption, and `npx asar extract` recovers this file's
 * contents in one command. A build carrying `MODEL_CONNECTION_SHARED_SECRET`
 * is therefore an internal artifact: whoever receives it can decrypt sealed
 * connection envelopes, which carry upstream provider tokens. Distribute
 * such a build only where that is acceptable, and rotate the secret on the
 * same cadence you would rotate anything else that has been handed around.
 * @module
 */

/**
 * Names a build may fix.
 *
 * An allowlist rather than "whatever the payload holds": a build-time define
 * is invisible at runtime, so the set of things a binary can silently decide
 * about its own environment should be small, enumerated, and reviewable in
 * one place. Adding a name here is the deliberate act.
 */
export const BAKEABLE_NAMES: readonly string[] = [
  'MANAGED_MODELS_ONLY',
  'MODEL_CONNECTION_SHARED_SECRET',
  'MODEL_CONNECTION_KEY_DERIVATION',
]

/**
 * The build-time payload. `tsdown --env.DSH_BAKED_ENV=<json>` replaces this
 * read with a string literal; without it the read stays live and resolves to
 * `undefined` in a developer build.
 *
 * The `DSH_` prefix is load-bearing: `app-boot` refuses `DSH_`-prefixed names
 * in a `.env` file, so this one can only ever come from the build or from the
 * launching environment, never from a file the recipient edits.
 */
const PAYLOAD: string | undefined = process.env.DSH_BAKED_ENV

/**
 * Decode the payload into the values a build fixed.
 *
 * A malformed or out-of-allowlist payload throws rather than being skipped: it
 * can only come from this repository's own build, so it is a broken build, and
 * a tenant build that silently loses its policy is the failure this module
 * exists to prevent.
 * @param payload - JSON object of name/value pairs; absent in a normal build.
 * @returns the fixed values, empty when nothing was baked.
 */
export function readBakedEnv(payload: string | undefined = PAYLOAD): Record<string, string> {
  if (payload === undefined || payload === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new Error('desktop: the baked environment payload is not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('desktop: the baked environment payload is not a JSON object')
  }
  const values: Record<string, string> = {}
  for (const [name, value] of Object.entries(parsed)) {
    if (!BAKEABLE_NAMES.includes(name)) {
      throw new Error(`desktop: "${name}" is not a bakeable configuration name`)
    }
    if (typeof value !== 'string') {
      throw new Error(`desktop: baked configuration "${name}" is not a string`)
    }
    values[name] = value
  }
  return values
}

/**
 * Write the fixed values into the environment the host will compose from.
 *
 * Called before `loadLayeredEnv`, so the values land in the inherited layer
 * and outrank both `.env` files. They also overwrite an inherited value of
 * the same name: a build that fixes its policy fixes it, and a recipient who
 * can set an environment variable must not be able to undo the decision the
 * build made. Changing a baked value means producing another build.
 * @param env - the environment to write into; the real one by default.
 * @param payload - the build-time payload; the compiled one by default.
 * @returns the names that were fixed, for logging. Never the values.
 */
export function applyBakedEnv(
  env: NodeJS.ProcessEnv = process.env,
  payload: string | undefined = PAYLOAD,
): string[] {
  const values = readBakedEnv(payload)
  for (const [name, value] of Object.entries(values)) env[name] = value
  return Object.keys(values)
}
