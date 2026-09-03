/** Registers the primary-nav panel into the layout-owned slot. */
import type { ClientContext } from '@gyaani/dsh-client-runtime/client'
import type { NavPanelInjected } from './contract/slots.ts'
import { NavPanel } from './NavPanel.tsx'

export type { NavPanelComponentProps, NavPanelInjected } from './contract/slots.ts'

/** Services required by the nav plugin. */
export const inject = ['slots', 'layout', 'workbenchAccess']

/** Registers the primary-nav panel and its service callbacks.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.slots.register({
      name: 'nav',
      // The panel owns its whole column (brand header, profile card, menu,
      // collapse control) and declares no child seats.
      inject: (): NavPanelInjected => ({
        toggleNav: () => { ctx.layout.toggleNav() },
        access: ctx.workbenchAccess,
      }),
    }, NavPanel),
    'ui-nav: slot registration',
  )
}
