/**
 * Nav slot contract: the registrant-side props composition for the
 * layout-owned `nav` slot. The panel owns its whole column (brand header,
 * profile card, menu, collapse control) and declares no child seats; the
 * layout hands it the live column state and the injected toggle routes
 * through the layout service.
 */
import type { PropsRuntime } from '@gyaani/dsh-client-ui-slots'
// Type-only: pulls ui-layout's SlotMap merge (the 'nav' entry) into every
// program that sees this contract, so PropsRuntime<'nav'> resolves.
import type {} from '@gyaani/dsh-client-ui-layout/client'
import type { WorkbenchAccessService } from '@gyaani/dsh-client-access/client'

/**
 * Registrant-private injected share (arrives via the register inject
 * factory). The panel keeps only its own controls: toggling the column
 * through the layout service.
 */
export type NavPanelInjected = {
  /** Toggle the nav column through the layout service. */
  toggleNav: () => void
  /** Ready effective-access service used for centralized menu policy checks. */
  access: WorkbenchAccessService
}

/**
 * Full component props: layout owner state plus this package's injected
 * callback. No store is registered — the active menu item is component-local
 * placeholder state.
 */
export type NavPanelComponentProps =
  PropsRuntime<'nav'>
  & NavPanelInjected
