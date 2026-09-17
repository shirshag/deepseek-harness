/**
 * Primary-nav panel: the GYAANI product navigation column. Static placeholder
 * surface — the menu items highlight on click but navigate nowhere, and the
 * profile card is fixed copy. Collapse is a slide plus crossfade (the sidebar
 * shell's pattern, simplified): wide content freezes at its expanded width and
 * fades out in place while the sliding column (AppFrame grid tracks) clips it,
 * then unmounts at settle and the icon rail renders in its place. A cold
 * collapsed render skips the fade.
 */
import { useEffect, useRef, useState } from 'react'
import type { ComponentType } from 'react'
import clsx from 'clsx'
import {
  BrandWordmark, FishLogo,
  IconChevronLeftOutline14, IconChevronRightOutline14,
  IconDashboardOutline16,
  IconFolderOpenOutline16,
  IconUserOutline16,
} from '@gyaani/dsh-client-ui-primitives'
import type { NavPanelComponentProps } from './contract/slots.ts'
import css from './NavPanel.module.css'

/** Wide-content unmount delay; matches the 150ms wide-content fade-out. */
const COLLAPSE_SETTLE_MS = 150

/** Placeholder menu ids (no routes exist yet — selection is highlight-only). */
type NavItemId = 'dashboard' | 'knowledge'

/** Placeholder menu entries: id, label, and icon (plain data, render order fixed). */
const NAV_ITEMS: ReadonlyArray<{
  id: NavItemId
  label: string
  icon: ComponentType<{ size?: number; className?: string }>
  policy: 'dashboard' | 'knowledgeBase'
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: IconDashboardOutline16, policy: 'dashboard' },
  { id: 'knowledge', label: 'Knowledge Base', icon: IconFolderOpenOutline16, policy: 'knowledgeBase' },
]

/**
 * Render the primary-nav panel.
 * @param props - composed slot props (layout owner share + injected toggle).
 * @returns the nav element tree.
 */
export function NavPanel({
  collapsed,
  width,
  toggleNav,
  access,
}: NavPanelComponentProps) {
  /* jscpd:ignore-start -- the collapse state machine is the sidebar shell's
     settle pattern (ui-sidebar SidebarRoot): same freeze/fade contract, same
     timing; extracting a shared hook would couple two independent columns. */
  // Wide content stays mounted while the collapse animates (fading via
  // .fading), unmounts at settle, and remounts right away on expand.
  const [settled, setSettled] = useState(collapsed)
  useEffect(() => {
    if (!collapsed) { setSettled(false); return }
    const timer = window.setTimeout(() => { setSettled(true) }, COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [collapsed])
  const wide = !collapsed || !settled

  // Freeze the content at its expanded width while it fades out (collapsed
  // && wide): the sliding column then clips it instead of reflowing it.
  const lastWideWidth = useRef(width)
  if (!collapsed) lastWideWidth.current = width
  /* jscpd:ignore-end */

  const [active, setActive] = useState<NavItemId>('dashboard')

  return (
    <div
      className={clsx(css.root, !wide && css.collapsed, collapsed && wide && css.fading)}
      style={wide ? { width: collapsed ? lastWideWidth.current : width } : undefined}
    >
      <div className={css.header}>
        <FishLogo className={css.brandMark} size={28} />
        {wide && <BrandWordmark className={css.wordmark} size={20} />}
      </div>

      <div className={css.profile}>
        <span className={css.profileAvatar}>
          <IconUserOutline16 size={16} />
        </span>
        {wide && (
          <span className={css.profileText}>
            <span className={css.profileRole}>Business User</span>
            <span className={css.profileProduct}>Solution GPT</span>
          </span>
        )}
      </div>

      {/* Placeholder navigation: selection is a local highlight; no routes
          exist yet, so clicks never leave the panel. */}
      <nav className={css.items} aria-label="Primary navigation">
        {NAV_ITEMS.filter(item => access.can(access.policies[item.policy])).map((item) => {
          const Icon = item.icon
          const isActive = active === item.id
          return (
            <button
              key={item.id}
              type="button"
              className={clsx(css.item, isActive && css.itemActive)}
              aria-current={isActive ? 'page' : undefined}
              title={wide ? undefined : item.label}
              onClick={() => { setActive(item.id) }}
            >
              <Icon size={16} />
              {wide && <span className={css.itemLabel}>{item.label}</span>}
            </button>
          )
        })}
      </nav>

      <div className={css.foot}>
        {/* Signing out discards the tokens and leaves for the login route, so
            the panel unmounts underneath this click; there is no post-click
            state to render and nothing to await. */}
        <button
          type="button"
          className={css.signOut}
          aria-label="Sign out"
          title={wide ? undefined : 'Sign out'}
          onClick={() => { access.signOut() }}
        >
          <IconUserOutline16 size={16} />
          {wide && <span className={css.collapseLabel}>Sign out</span>}
        </button>
        <button
          type="button"
          className={css.collapse}
          aria-label={collapsed ? 'Expand navigation' : 'Collapse'}
          onClick={() => { toggleNav() }}
        >
          {wide
            ? <><IconChevronLeftOutline14 size={14} /><span className={css.collapseLabel}>Collapse</span></>
            : <IconChevronRightOutline14 size={14} />}
        </button>
      </div>
    </div>
  )
}
