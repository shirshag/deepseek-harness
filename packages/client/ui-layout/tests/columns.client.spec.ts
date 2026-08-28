import { describe, expect, it } from 'vitest'
import {
  CENTER_MIN, clampWidth, computeColumns,
  DETAILS_DEFAULT, DETAILS_MIN, NAV_COLLAPSED, NAV_DEFAULT,
  SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_MIN,
} from '@gyaani/dsh-client-ui-layout/src/client/columns.ts'

// Numeric preference form (0 = closed); helpers keep the scenario names readable.
const open = (width: number) => width
const closed = (_width: number) => 0

describe('clampWidth', () => {
  it('clamps into the range and rounds', () => {
    expect(clampWidth(250.4, 240, 420)).toBe(250)
    expect(clampWidth(100, 240, 420)).toBe(240)
    expect(clampWidth(9999, 240, 420)).toBe(420)
  })
})

describe('computeColumns', () => {
  it('step 1: everything fits at preferred widths', () => {
    const cols = computeColumns(1920, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(cols).toEqual({ nav: 280, sidebar: 280, center: 1920 - 560 - 360, details: 360 })
  })

  it('closed sidebar keeps its compact rail while closed details contribute zero width', () => {
    expect(computeColumns(1920, NAV_DEFAULT, closed(300), closed(360)))
      .toEqual({ nav: 280, sidebar: SIDEBAR_COLLAPSED, center: 1920 - 280 - SIDEBAR_COLLAPSED, details: 0 })
  })

  it('the collapsed nav rail frees its width for the concession chain', () => {
    expect(computeColumns(1920, NAV_COLLAPSED, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT)))
      .toEqual({ nav: NAV_COLLAPSED, sidebar: 280, center: 1920 - NAV_COLLAPSED - 280 - 360, details: 360 })
  })

  it('preferences beyond the clamp range are clamped before solving', () => {
    const cols = computeColumns(1920, NAV_DEFAULT, open(9999), open(1))
    expect(cols.sidebar).toBe(420)
    expect(cols.details).toBe(300)
    expect(computeColumns(1920, NAV_DEFAULT, open(1), open(DETAILS_DEFAULT)).sidebar).toBe(SIDEBAR_MIN)
  })

  it('step 2: details shrinks first, center pinned at min', () => {
    // nav 280 leaves 1250; 280+360+640 = 1280 > 1250 → details concedes to 330.
    const cols = computeColumns(1530, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(cols).toEqual({ nav: 280, sidebar: 280, center: CENTER_MIN, details: 330 })
  })

  it('boundary: exactly at the step-1/step-2 seam', () => {
    const wide = 280 + 300 + 360 + CENTER_MIN
    const cols = computeColumns(wide, NAV_DEFAULT, open(300), open(360))
    expect(cols).toEqual({ nav: 280, sidebar: 300, center: CENTER_MIN, details: 360 })
    const one = computeColumns(wide - 1, NAV_DEFAULT, open(300), open(360))
    expect(one).toEqual({ nav: 280, sidebar: 300, center: CENTER_MIN, details: 359 })
  })

  it('step 3: details auto-closes when its min still starves center — sidebar holds its preference', () => {
    // 280 + 280 + 300 + 640 = 1500 > 1490 → details 0; sidebar untouched.
    const cols = computeColumns(1490, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(cols).toEqual({ nav: 280, sidebar: 280, center: 1490 - 560, details: 0 })
  })

  it('neither nav nor sidebar concedes: center absorbs the deficit below CENTER_MIN', () => {
    // 980 < 280+280+640: both rails hold, center takes 420 < CENTER_MIN.
    const cols = computeColumns(980, NAV_DEFAULT, open(SIDEBAR_DEFAULT), closed(DETAILS_DEFAULT))
    expect(cols).toEqual({ nav: NAV_DEFAULT, sidebar: SIDEBAR_DEFAULT, center: 420, details: 0 })
  })

  it('sidebar-closed narrow window: details concedes then auto-closes', () => {
    const fits = computeColumns(
      NAV_COLLAPSED + SIDEBAR_COLLAPSED + DETAILS_MIN + CENTER_MIN,
      NAV_COLLAPSED, closed(300), open(DETAILS_DEFAULT),
    )
    expect(fits).toEqual({ nav: NAV_COLLAPSED, sidebar: SIDEBAR_COLLAPSED, center: CENTER_MIN, details: DETAILS_MIN })
    const starved = computeColumns(
      NAV_COLLAPSED + SIDEBAR_COLLAPSED + DETAILS_MIN + CENTER_MIN - 1,
      NAV_COLLAPSED, closed(300), open(DETAILS_DEFAULT),
    )
    expect(starved).toEqual({
      nav: NAV_COLLAPSED,
      sidebar: SIDEBAR_COLLAPSED,
      center: DETAILS_MIN + CENTER_MIN - 1,
      details: 0,
    })
  })

  it('tiny viewport: details closes, rails hold, center takes the remainder', () => {
    const cols = computeColumns(680, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(cols.details).toBe(0)
    expect(cols.nav).toBe(NAV_DEFAULT)
    expect(cols.sidebar).toBe(SIDEBAR_DEFAULT)
    expect(cols.center).toBe(Math.max(0, 680 - NAV_DEFAULT - SIDEBAR_DEFAULT))
  })

  it('recovery is pure: re-widening restores preferred widths untouched', () => {
    const squeezed = computeColumns(1380, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(squeezed.details).toBe(0)
    const restored = computeColumns(1920, NAV_DEFAULT, open(SIDEBAR_DEFAULT), open(DETAILS_DEFAULT))
    expect(restored.details).toBe(DETAILS_DEFAULT)
    expect(restored.sidebar).toBe(SIDEBAR_DEFAULT)
    expect(restored.nav).toBe(NAV_DEFAULT)
  })
})

describe('computeColumns — degenerate viewports', () => {
  it('sidebar closed and viewport below the rails + CENTER_MIN: details auto-closes, center takes the rest', () => {
    // Reaches step 3's auto-close with both rails up.
    expect(computeColumns(780, NAV_DEFAULT, closed(300), open(DETAILS_DEFAULT)))
      .toEqual({ nav: NAV_DEFAULT, sidebar: SIDEBAR_COLLAPSED, center: 780 - 280 - SIDEBAR_COLLAPSED, details: 0 })
  })
})
