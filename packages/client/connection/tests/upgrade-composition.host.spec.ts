/**
 * WebSocket downlink registration over a real Loader tree.
 *
 * The flat `ctx.provide(...)` harness in node-half.host.spec.ts cannot see this
 * class of failure: reading a service as a context property is
 * topology-sensitive, so a plugin that resolves `webServer` off its injected
 * sub-context works when everything sits on one context and reads undefined
 * once the Loader puts each row in its own fiber. The symptom is silent — the
 * `/api` HTTP prefix keeps answering while every upgrade socket is destroyed
 * as an unknown route, and the browser reports only a failed connection.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Loader from '@gyaani/cordis-plugin-loader'
import Include from '@gyaani/cordis-plugin-include'
import type { WebServer, WebRoute, WebUpgradeRoute } from '@gyaani/dsh-host-webserver'
import { apply, HOST_EVENTS_PATH, inject, MUX_EVENTS_PATH } from '../src/index.ts'

const disposers: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
})

/** Structural webServer recording both route registries. */
function fakeHttpServer(routes: WebRoute[], upgrades: WebUpgradeRoute[]): WebServer {
  return {
    port: 0,
    register(route: WebRoute) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    registerUpgrade(route: WebUpgradeRoute) {
      upgrades.push(route)
      return () => { upgrades.splice(upgrades.indexOf(route), 1) }
    },
    tapIndex: () => () => {},
  } as unknown as WebServer
}

describe('connection WebSocket downlinks over a Loader tree', () => {
  it('registers both downlinks when the gateway mounts as its own row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-connection-upgrade-'))
    const routes: WebRoute[] = []
    const upgrades: WebUpgradeRoute[] = []
    const globals = globalThis as unknown as {
      __connectionUpgrade: { apply: typeof apply; webServer: WebServer }
    }
    globals.__connectionUpgrade = { apply, webServer: fakeHttpServer(routes, upgrades) }

    // Delegates to the source plugin: the Loader imports through Node's
    // resolver, which would otherwise pull this package's built lib/.
    writeFileSync(join(dir, 'connection.mjs'), `
export const name = 'client-connection'
export const inject = ${JSON.stringify([...inject])}
export const apply = (ctx, config) => globalThis.__connectionUpgrade.apply(ctx, config)
`)
    // The API gateway is a separate row, which is what puts the injected
    // callback in a fiber that never declared webServer.
    writeFileSync(join(dir, 'gateway.mjs'), `
export const name = 'api-gateway'
export function apply(ctx) {
  ctx.provide('apiProxy', {})
}
`)
    // The web server is its own row too, so nothing the connection plugin
    // reads sits on the root context.
    writeFileSync(join(dir, 'webserver.mjs'), `
export const name = 'webserver'
export function apply(ctx) {
  ctx.provide('webServer', globalThis.__connectionUpgrade.webServer)
}
`)
    // The bundle's connection row injects `webRuntime`, never `webServer`, so
    // the fiber the plugin applies in does not declare the web server at all.
    writeFileSync(join(dir, 'web-runtime.mjs'), `
export const name = 'web-runtime'
export const inject = ['webServer']
export function apply(ctx) {
  ctx.provide('webRuntime', { trustedHosts: [] })
}
`)
    writeFileSync(join(dir, 'cordis.yml'), [
      '- id: webserver',
      `  name: ${pathToFileURL(join(dir, 'webserver.mjs')).href}`,
      '- id: web-runtime',
      `  name: ${pathToFileURL(join(dir, 'web-runtime.mjs')).href}`,
      '- id: connection',
      `  name: ${pathToFileURL(join(dir, 'connection.mjs')).href}`,
      '  inject: [webRuntime]',
      '- id: api-gateway',
      `  name: ${pathToFileURL(join(dir, 'gateway.mjs')).href}`,
      '',
    ].join('\n'))

    const ctx = new Context()
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(dir, 'cordis.yml')).href } })
    await ctx.loader.await()
    disposers.push(async () => { await ctx.fiber.dispose() })

    expect(routes.map(route => route.path)).toContain('/api')
    expect(upgrades.map(route => route.path).sort())
      .toEqual([HOST_EVENTS_PATH, MUX_EVENTS_PATH].sort())
  })
})
