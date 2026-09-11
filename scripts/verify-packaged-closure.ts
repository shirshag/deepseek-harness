/**
 * Verify that every package an app's shipped code actually imports at runtime
 * travels with that app.
 *
 * Packagers (electron-builder among them) assemble an application's
 * `node_modules` by walking real `dependencies` edges. `peerDependencies` are
 * not edges — under pnpm's workspace linking they resolve during development
 * anyway, so a package that is value-imported but declared only as a peer
 * works locally and is silently pruned from the shipped archive. The failure
 * lands on a user, at launch, as `ERR_MODULE_NOT_FOUND`.
 *
 * This checks the invariant the packager enforces: for each app root, the
 * `dependencies`-only transitive closure must already contain every workspace
 * package that anything in that closure imports for its *value*. Type-only
 * imports are erased before runtime and are deliberately not counted, which
 * is what makes the service-interface peers legitimate.
 *
 * Complements `verify-runtime-closure`, which checks the stricter, separate
 * rule that a flat deploy manifest declares every required workspace peer.
 */
import { globSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'

interface PackageManifest {
  name?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

interface WorkspacePackage {
  path: string
  dir: string
  manifest: PackageManifest
}

/** Workspace package names an app ships under; everything else is out of scope. */
const SCOPE = '@gyaani/'

/** App roots whose shipped closure must be self-contained. */
const DEFAULT_ROOTS = ['@gyaani/dsh-desktop', '@gyaani/dsh']

const root = resolve(import.meta.dirname, '..')
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { root: { type: 'string', multiple: true } },
})
const roots = values.root ?? DEFAULT_ROOTS
const workspace = await loadWorkspacePackages()
const valueImports = new Map<string, Map<string, string>>()

let failed = false
for (const rootName of roots) {
  if (!workspace.has(rootName)) {
    console.error(`verify-packaged-closure: unknown workspace package ${rootName}`)
    process.exit(1)
  }
  failed = reportRoot(rootName) || failed
}

if (failed) process.exit(1)

/**
 * Check one app root and print its failures.
 * @param rootName - the app's package name.
 * @returns true when the root has at least one unshipped runtime import.
 */
function reportRoot(rootName: string): boolean {
  const closure = dependencyClosure(rootName)
  // Fixpoint: a package pulled in to satisfy an import brings its own
  // imports, which may reach further outside the closure again.
  const reachable = new Set(closure)
  const queue = [...closure]
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index]
    if (name === undefined) continue
    for (const target of importsOf(name).keys()) {
      if (reachable.has(target)) continue
      reachable.add(target)
      queue.push(target)
    }
  }

  const edits = new Map<string, Set<string>>()
  for (const name of reachable) {
    const current = workspace.get(name)
    if (current === undefined) continue
    const declared = new Set(Object.keys({ ...current.manifest.dependencies, ...current.manifest.optionalDependencies }))
    for (const [target, location] of importsOf(name)) {
      if (closure.has(target) || declared.has(target)) continue
      const manifestPath = relative(root, current.path).split(sep).join('/')
      const entry = edits.get(manifestPath) ?? new Set<string>()
      entry.add(`${target}  (${location})`)
      edits.set(manifestPath, entry)
    }
  }

  if (edits.size === 0) {
    console.log(`verify-packaged-closure: ${rootName} ships ${closure.size} workspace packages; every runtime import is covered.`)
    return false
  }

  console.error(`verify-packaged-closure: ${rootName} imports workspace packages its shipped dependency graph does not contain.`)
  console.error('  These resolve in development through pnpm peer linking and are pruned from the packaged app.')
  console.error('  Add each to the "dependencies" of the manifest that imports it (keep any existing peer entry):')
  for (const [manifestPath, targets] of [...edits].sort()) {
    console.error(`\n  ${manifestPath}`)
    for (const target of [...targets].sort()) console.error(`    + ${target}`)
  }
  return true
}

/**
 * The transitive closure a packager would assemble: real dependency edges only.
 * @param rootName - the app's package name.
 * @returns every workspace package name that ships, including the root.
 */
function dependencyClosure(rootName: string): Set<string> {
  const seen = new Set([rootName])
  const queue = [rootName]
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index]
    if (name === undefined) continue
    const current = workspace.get(name)
    if (current === undefined) continue
    const edges = { ...current.manifest.dependencies, ...current.manifest.optionalDependencies }
    for (const dependency of Object.keys(edges).sort()) {
      if (!workspace.has(dependency) || seen.has(dependency)) continue
      seen.add(dependency)
      queue.push(dependency)
    }
  }
  return seen
}

/**
 * Every in-scope workspace package this package imports for its value, with
 * one example source location each. Memoised: the fixpoint revisits packages.
 * @param name - the importing package's name.
 * @returns a map of imported package name to `path:line`.
 */
function importsOf(name: string): ReadonlyMap<string, string> {
  const cached = valueImports.get(name)
  if (cached !== undefined) return cached
  const found = new Map<string, string>()
  valueImports.set(name, found)
  const current = workspace.get(name)
  if (current === undefined) return found
  const sources = globSync(['src/**/*.ts', 'src/**/*.tsx', 'src/**/*.mts', 'src/**/*.cts'], { cwd: current.dir })
    .filter(source => !source.endsWith('.d.ts') && !/\.(?:test|spec)\./.test(source))
    .sort()
  for (const source of sources) {
    const path = resolve(current.dir, source)
    for (const [target, line] of scanValueImports(readFileSync(path, 'utf8'))) {
      if (target === name || !workspace.has(target) || found.has(target)) continue
      found.set(target, `${relative(root, path).split(sep).join('/')}:${line}`)
    }
  }
  return found
}

/**
 * Find the in-scope packages a source file imports for their value.
 *
 * Excluded, because the compiler erases them and no module is ever resolved:
 * `import type ...`, `export type ...`, a brace clause whose every binding is
 * `type`-prefixed, and the empty `import {} from '...'` used to pull a module's
 * ambient declarations into scope.
 * @param text - the file's source.
 * @returns pairs of package name and 1-based line number.
 */
function scanValueImports(text: string): [string, number][] {
  const found: [string, number][] = []
  const statement = /(?:^|\n)[ \t]*(?:import|export)([^;]{0,500}?)from[ \t]*['"]([^'"]+)['"]/g
  for (const match of text.matchAll(statement)) {
    const clause = (match[1] ?? '').replace(/^[ \t]*/, '')
    const specifier = match[2] ?? ''
    if (!specifier.startsWith(SCOPE)) continue
    if (/^type[ \t]/.test(clause)) continue
    if (clause.startsWith('{')) {
      const bindings = (/\{([^}]*)\}/.exec(clause)?.[1] ?? '').split(',').map(binding => binding.trim()).filter(Boolean)
      if (bindings.length === 0 || bindings.every(binding => /^type[ \t]/.test(binding))) continue
    }
    // The statement pattern consumes the newline before the keyword, so the
    // match starts one line early; step past it to report the import's line.
    found.push([packageOf(specifier), lineAt(text, text[match.index] === '\n' ? match.index + 1 : match.index)])
  }
  const dynamic = /(?:import|require)[ \t]*\([ \t]*['"]([^'"]+)['"]/g
  for (const match of text.matchAll(dynamic)) {
    const specifier = match[1] ?? ''
    if (!specifier.startsWith(SCOPE)) continue
    // The statement pattern consumes the newline before the keyword, so the
    // match starts one line early; step past it to report the import's line.
    found.push([packageOf(specifier), lineAt(text, text[match.index] === '\n' ? match.index + 1 : match.index)])
  }
  return found
}

/**
 * The package a specifier addresses, dropping any subpath export.
 * @param specifier - a scoped module specifier.
 * @returns the bare package name.
 */
function packageOf(specifier: string): string {
  return specifier.split('/').slice(0, 2).join('/')
}

/**
 * The 1-based line a match sits on.
 * @param text - the searched source.
 * @param index - the match's character offset.
 * @returns the line number.
 */
function lineAt(text: string, index: number): number {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) if (text[cursor] === '\n') line += 1
  return line
}

/**
 * Read every workspace manifest, keyed by package name.
 * @returns the workspace package map.
 */
async function loadWorkspacePackages(): Promise<Map<string, WorkspacePackage>> {
  const paths = globSync(
    ['packages/*/*/package.json', 'apps/*/package.json', 'vendor/*/package.json', 'native/*/package.json'],
    { cwd: root },
  ).sort().map(relativePath => resolve(root, relativePath))
  const result = new Map<string, WorkspacePackage>()
  for (const path of paths) {
    const manifest = JSON.parse(await readFile(path, 'utf8')) as PackageManifest
    if (manifest.name === undefined || !manifest.name.startsWith(SCOPE)) continue
    if (result.has(manifest.name)) continue
    result.set(manifest.name, { path, dir: dirname(path), manifest })
  }
  return result
}
