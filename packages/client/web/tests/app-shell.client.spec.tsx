// @vitest-environment jsdom
/**
 * App-shell assembly plugin on the real machinery: bare Context + production
 * SlotRegistry + the test-runtime session/workspace doubles. Deliberately NOT
 * mounted through SlotTestRuntime — its create() installs the capturing
 * renderer and install() is boot-once; app-shell IS the production installer,
 * so this bench hands it the uninstalled service exactly as boot does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { Context } from '@gyaani/cordis'
import { SlotRegistry } from '@gyaani/dsh-client-runtime/client'
import { TestSessions, TestWorkspaces } from '@gyaani/dsh-client-test-runtime'
import type { Stabilizer } from '@gyaani/dsh-client-test-runtime'
import * as AppShell from '@gyaani/dsh-client-web/src/app-shell.ts'
import { workbenchConfigProvider } from '@gyaani/dsh-client-web/src/workbench-config.ts'
import { WORKBENCH_POLICIES } from '@gyaani/dsh-client-access/client'

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
})

const stabilize: Stabilizer = async (fn) => { await act(async () => { await fn() }) }

async function bench(withAccess = true) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  ctx.provide('sessions', new TestSessions(stabilize, ctx))
  ctx.provide('workspaces', new TestWorkspaces(stabilize))
  ctx.provide('layout', { openDetails: vi.fn(), closeDetails: vi.fn() })
  // Mounted as its own fiber, exactly as boot does: a root-level provide would
  // let app-shell read the config without declaring it, hiding a missing inject.
  await ctx.plugin(workbenchConfigProvider, {
    apiRoot: 'https://workbench.test/api/gyaani',
    mainAppUrl: 'https://workbench.test/gyaaniV2/',
    appBasePath: '/',
    captchaSiteKey: 'test-site-key',
  }).await()
  if (withAccess) {
    const readyState = { status: 'ready', access: {} } as const
    ctx.provide('workbenchAccess', {
      policies: WORKBENCH_POLICIES,
      getSnapshot: () => readyState,
      subscribe: () => () => {},
    } as never)
  }
  const fiber = ctx.plugin({ inject: [...AppShell.inject], apply: AppShell.apply })
  await fiber.await()
  return { ctx, slots, fiber }
}

describe('app-shell assembly plugin', () => {
  it('installs the renderer and provides the assembled appShell face', async () => {
    const { ctx, slots } = await bench()
    slots.register({ name: 'root' }, () => <div data-testid="root-probe" />)
    const shell = ctx.get('appShell')
    expect(shell).toBeDefined()
    const view = render(<>{shell!.renderApp()}</>)
    expect(view.getByTestId('root-probe')).toBeTruthy()
  })

  it('assembles once: repeated renderApp calls reuse the built closure', async () => {
    const { ctx, slots } = await bench()
    slots.register({ name: 'root' }, () => <div data-testid="root-probe" />)
    const shell = ctx.get('appShell')!
    const first = render(<>{shell.renderApp()}</>)
    expect(first.getByTestId('root-probe')).toBeTruthy()
    first.unmount()
    // Second call rides the cached closure (renderApp ??=) and still renders.
    const second = render(<>{shell.renderApp()}</>)
    expect(second.getByTestId('root-probe')).toBeTruthy()
  })

  it('renders the login route instead of the access-gated application at the login path', async () => {
    history.replaceState(null, '', '/login')
    const { ctx, slots } = await bench(false)
    slots.register({ name: 'root' }, () => <div data-testid="root-probe" />)
    const view = render(<>{ctx.get('appShell')!.renderApp()}</>)
    expect(view.queryByTestId('root-probe')).toBeNull()
    expect(view.getByLabelText('Sub-tenant Code')).toBeTruthy()
  })

  it('fiber dispose retracts the service and uninstalls the renderer', async () => {
    const { ctx, slots, fiber } = await bench()
    await stabilize(() => fiber.dispose())
    expect(ctx.get('appShell')).toBeUndefined()
    expect(() => slots.renderSlot('root', {})).toThrow('not installed')
  })
})
