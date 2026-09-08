/**
 * App-shell assembly plugin. Its pseudo package id exists only in the host
 * graph and shell registry; there is no npm package behind it.
 */
import { createElement, type ReactNode } from 'react'
import type { Context } from '@gyaani/cordis'
import { createSlotRenderer } from '@gyaani/dsh-client-web-react'
import { buildRenderApp } from './app.tsx'
import { AccessGate } from './AccessGate.tsx'
import { LoginRoute } from './LoginRoute.tsx'
import { workbenchLoginPath } from './workbench-config.ts'

/** Shell-owned pseudo entry id under which the host graph mounts this plugin. */
export const APP_SHELL_ID = '@gyaani/dsh-client-app-shell'

/** The assembled-UI face AppRoot renders once the boot settles. */
export interface AppShellService {
  /** Build (once) and render the real UI tree. */
  renderApp: () => ReactNode
}

declare module '@gyaani/cordis' {
  interface Context {
    /** The shell assembly face, provided by the app-shell entry once its inject set is active. */
    appShell: AppShellService
  }
}

/** Cordis plugin name. */
export const name = 'app-shell'

/** Services required before shell assembly. */
export const inject = ['slots', 'sessions', 'layout', 'workbenchConfig']

/** Installs the React renderer and exposes the assembled application.
 * @param ctx - Plugin context.
 */
export function apply(ctx: Context): void {
  // The renderer install is shell territory (web-react is shell-bundled),
  // but ctx.slots exists only once the runtime entry is active — so it lands
  // here, on the entry whose inject set guarantees that ordering.
  ctx.slots.install(createSlotRenderer())

  // Assemble once on first render: the closure must be identity-stable
  // across AppRoot re-renders.
  let renderApp: (() => ReactNode) | undefined
  ctx.reflect.provide('appShell', {
    renderApp: (): ReactNode => {
      if (location.pathname === workbenchLoginPath(ctx.workbenchConfig.appBasePath)) {
        return createElement(LoginRoute, { config: ctx.workbenchConfig })
      }
      const access = ctx.get('workbenchAccess')
      if (access === undefined) throw new Error('app shell: workbench access service is unavailable')
      renderApp ??= buildRenderApp({ ctx })
      return createElement(AccessGate, { access, children: renderApp() })
    },
  })
}
