# @gyaani/dsh-client-ui-nav

Primary-nav plugin: the leftmost GYAANI product navigation column — brand header, static profile card, authorized Dashboard and Knowledge Base entries, and the bottom-pinned sign-out and collapse controls. It registers into the layout-owned `nav` slot and owns its whole column; the layout hands it the live column state (`collapsed`, `width`) and the injected `toggleNav` routes through the layout service. Contract: the [slot system standard](../../../.agents/notes/implemented/architecture/2026-07-22-slot-type-chain-implementation.md).

Each menu item calls the injected access service's central policy table. Dashboard requires `knowledge_base` plus `knowledge_base:kb.dashboard.read`; Knowledge Base requires `knowledge_base` plus `knowledge_base:kb.read`. Missing either field hides the item. Roles, including `platform_super_admin`, do not grant a bypass. Clicking an available item remains a visual placeholder: it moves a local active highlight (`aria-current`) but navigates nowhere, and no store is registered. Sign out ends the session through the access service, which discards the stored tokens, tells the other tabs on this origin, and leaves for the login route — so the panel unmounts underneath the click and there is no post-click state to render. Collapse follows the sidebar shell's slide-plus-crossfade pattern, simplified: wide content freezes at its expanded width and fades out in place while the sliding column clips it, unmounts at settle, and the 56px icon rail renders in its place; a cold collapsed render skips the fade, and reduced-motion disables the transition.

`NavPanelComponentProps` composes the layout owner share and the injected `toggleNav` callback. There is no plugin store, and all copy is literal English — the panel registers no locale namespace.

The `/client` exports are the plugin body (`apply`/`inject`) plus the contract types only; NavPanel and the menu table remain package-internal behind the slot registration.

## Model Experience

None, as the panel renders static placeholder navigation; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **Menu items navigate nowhere** — Dashboard and Knowledge Base retain a local highlight; wiring them to views needs route targets that do not exist yet.
- **The profile card is fixed copy** — "Business User / Solution GPT" is static; binding it to identity or session data is deferred until a consumer exists.
- **No persistence** — the active menu item and the collapsed state are component/panel-transient; reload restores the expanded panel with Dashboard active.
