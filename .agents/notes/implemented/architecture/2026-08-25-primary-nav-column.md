# Agent Note: Primary-nav column in the app frame

Status: implemented

## Problem

The product needs a leftmost GYAANi navigation column (brand header, profile card, placeholder menu, collapse control) beside the existing session sidebar. The frame had three columns (`sidebar | center | details`), the sidebar slot is single-occupant, and its inner seats belong to ui-workspace and ui-settings — so the nav could not ride any existing slot without replacing an occupant or overloading the sidebar's semantics.

## Decision

`ui-layout` owns a fourth leading column. `computeColumns` takes the nav width as a pass-through input (the nav is toggle-only: no drag, no clamp, no concession — the solver subtracts it from the viewport before the sidebar/details chain), the layout store carries a `navOpen` flag with a `toggleNav` action, `ctx.layout` exposes `toggleNav()`, and AppFrame declares a new `nav` slot (`kind: single`, `scope: root`, owner share `collapsed`/`width` like the sidebar's). `ui-nav` is a new plugin package that occupies the slot with a static placeholder panel: seven menu items whose clicks move a local `aria-current` highlight, a fixed profile card, and the sidebar shell's freeze/fade collapse pattern simplified (no pointer-aware scrollbars, no rail-in translation).

The panel's fixed dark fill is a new static anchor (`enterprise-navy-850`, `rgb(25, 34, 46)`) plus `--dsw-specific-nav-*` tokens declared identically in both theme blocks, so no component carries a literal color.

## Alternatives considered

- **Render the nav inside ui-sidebar's shell** — it would couple two independently collapsible columns to one occupant and force the sidebar's seats to account for a foreign column.
- **Make the nav a concession participant** — it has no drag gesture and no user width preference, so clamp/min/max machinery would be dead surface; a boolean flag keeps the store honest.
- **Wire the menu to routes now** — no route targets exist; placeholder highlight-only items keep the visual contract without inventing navigation semantics.

## Consequences

The frame grid is four tracks; every consumer of `computeColumns`'s shape (tests, drag-handle offsets) accounts for the nav column. The nav rail costs 280px of center width by default and collapses to 56px independently of the sidebar. Menu items navigate nowhere and the profile card is static — wiring them to views or identity data is deferred until consumers exist. `ui-nav` registers through the three standard surfaces (tsconfig aggregate, `cordis.patch.yml` row, web-app dependency) like any client plugin.

Testing: `ui-layout`'s columns/store/service/apply/frame specs cover the four-column solver and the toggle; `ui-nav`'s apply and panel specs cover registration, selection, and the collapse settle.
