// @vitest-environment jsdom
/**
 * NavPanel behavior spec: placeholder menu selection, the collapse crossfade
 * (frozen wide content → settle → rail), the cold collapsed render, and the
 * toggle routing through the injected callback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NavPanel } from '../src/client/NavPanel.tsx'
import { WORKBENCH_POLICIES, type AccessPolicy } from '@gyaani/dsh-client-access/client'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const MENU_LABELS = ['Dashboard', 'Knowledge Base']

function mountPanel({
  collapsed = false,
  width = 280,
  allowed = ['dashboard', 'knowledgeBase'],
}: { collapsed?: boolean; width?: number; allowed?: Array<'dashboard' | 'knowledgeBase'> } = {}) {
  const toggleNav = vi.fn()
  const signOut = vi.fn()
  let current = { collapsed, width }
  // The panel never reads the global hooks itself, but they ride the
  // standard props share; stub them as never-called functions.
  const neverHook = (() => { throw new Error('panel must not read global hooks') }) as never
  const root = () => (
    <NavPanel
      collapsed={current.collapsed} width={current.width}
      toggleNav={toggleNav} useSessions={neverHook} useWorkspaces={neverHook}
      access={{
        policies: WORKBENCH_POLICIES,
        can: (policy: AccessPolicy) => allowed.some(key => WORKBENCH_POLICIES[key] === policy),
        signOut,
      } as never}
    />
  )
  const view = render(root())
  return {
    toggleNav,
    signOut,
    rerender(next: Partial<typeof current>) {
      current = { ...current, ...next }
      view.rerender(root())
    },
  }
}

describe('NavPanel', () => {
  it('renders the brand header, the static profile card, and both authorized menu items', () => {
    mountPanel()
    for (const label of MENU_LABELS) expect(screen.getByRole('button', { name: label })).toBeTruthy()
    expect(screen.getByText('Business User')).toBeTruthy()
    expect(screen.getByText('Solution GPT')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy()
  })

  it('dashboard starts active; clicking a menu item moves the highlight without navigating', () => {
    mountPanel()
    expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(screen.getByRole('button', { name: 'Knowledge Base' }))
    expect(screen.getByRole('button', { name: 'Knowledge Base' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull()
  })

  it('hides menu entries whose centralized policy is not granted', () => {
    mountPanel({ allowed: ['knowledgeBase'] })
    expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Knowledge Base' })).toBeTruthy()
  })

  it('the sign-out control ends the session through the access service', () => {
    const b = mountPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(b.signOut).toHaveBeenCalledOnce()
  })

  it('keeps sign-out reachable from the collapsed rail, where the label is gone', () => {
    const b = mountPanel({ collapsed: true })
    const button = screen.getByRole('button', { name: 'Sign out' })
    // The rail drops every label, so the accessible name comes from aria-label
    // and the hover affordance from title; without both the control is a bare
    // icon nobody can identify.
    expect(button.getAttribute('title')).toBe('Sign out')
    expect(screen.queryByText('Sign out')).toBeNull()
    fireEvent.click(button)
    expect(b.signOut).toHaveBeenCalledOnce()
  })

  it('the collapse control routes through the injected toggle', () => {
    const b = mountPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(b.toggleNav).toHaveBeenCalledOnce()
  })

  it('collapse fades the frozen wide content, then settles into the icon rail', () => {
    vi.useFakeTimers()
    const b = mountPanel()
    b.rerender({ collapsed: true })
    // Wide content survives the crossfade window (frozen at its expanded width).
    expect(screen.getByRole('button', { name: 'Dashboard' }).textContent).not.toBe('')
    vi.advanceTimersByTime(200)
    b.rerender({})
    // Rail: labels are gone, only icon buttons with accessible names remain.
    for (const label of MENU_LABELS) {
      expect(screen.getByRole('button', { name: label }).textContent).toBe('')
    }
    expect(screen.getByRole('button', { name: 'Expand navigation' })).toBeTruthy()
  })

  it('renders statically collapsed on a cold start (no crossfade window)', () => {
    mountPanel({ collapsed: true })
    for (const label of MENU_LABELS) {
      expect(screen.getByRole('button', { name: label }).textContent).toBe('')
    }
    fireEvent.click(screen.getByRole('button', { name: 'Expand navigation' }))
  })

  it('expanding remounts the wide content immediately', () => {
    vi.useFakeTimers()
    const b = mountPanel({ collapsed: true })
    b.rerender({ collapsed: false })
    expect(screen.getByRole('button', { name: 'Dashboard' }).textContent).not.toBe('')
  })
})
