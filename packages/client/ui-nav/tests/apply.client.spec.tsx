/** Primary-nav slot registration and its plain layout-service callback. */
import { Context } from '@gyaani/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@gyaani/dsh-client-runtime/client'
import { apply, inject } from '@gyaani/dsh-client-ui-nav/client'
import type { NavPanelInjected } from '@gyaani/dsh-client-ui-nav/client'
import { WORKBENCH_POLICIES } from '@gyaani/dsh-client-access/client'

async function bench(declare = true) {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const layout = { toggleNav: vi.fn() }
  ctx.provide('layout', layout)
  const access = { policies: WORKBENCH_POLICIES, can: vi.fn(() => true) } as never
  ctx.provide('workbenchAccess', access)
  const slots = ctx.get('slots') as SlotRegistry
  if (declare) {
    slots.register(
      { name: 'root', children: { 'nav': { kind: 'single', scope: 'root' } } } as never,
      () => null,
    )
  }
  return { ctx, slots, layout, access }
}

describe('ui-nav apply', () => {
  it('declares only the services it uses', () => {
    expect(inject).toEqual(['slots', 'layout', 'workbenchAccess'])
  })

  it('registers the panel into the layout-owned nav slot', async () => {
    const b = await bench()
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.slots.entries('nav')).toHaveLength(1)
    const injected = (b.slots.entries('nav')[0]!.inject as () => NavPanelInjected)()
    expect(Object.keys(injected)).toEqual(['toggleNav', 'access'])
    expect(injected.access).toBe(b.access)
    injected.toggleNav()
    expect(b.layout.toggleNav).toHaveBeenCalledOnce()
  })

  it('fails when no live owner declared the nav slot', async () => {
    const b = await bench(false)
    await expect(b.ctx.plugin({ inject: [...inject], apply })).rejects.toThrow(/not declared/)
  })

  it('removes the entry on teardown', async () => {
    const b = await bench()
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await fiber.dispose()
    expect(b.slots.entries('nav')).toHaveLength(0)
  })
})
