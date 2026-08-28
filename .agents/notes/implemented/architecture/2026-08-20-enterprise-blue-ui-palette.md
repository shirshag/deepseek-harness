# Agent Note: Enterprise blue application palette

Status: implemented

English | [中文](2026-08-20-enterprise-blue-ui-palette.zh.md)

## Problem

The application needs the reference design's enterprise character: blue identifies primary actions and operational state, a cool neutral canvas keeps content quiet, and the persistent navigation remains distinct from the working area without reducing sidebar readability.

## Decision

`packages/client/ui-theme/src/styles/design-platform.css` owns the palette. Its enterprise-blue static steps feed the brand, primary-action, and business-state aliases in both colour schemes; the light base and module surfaces use the cooler neutral rungs.

The sidebar uses dedicated navy fill, border, control, hover, and label tokens. `ui-sidebar` applies them to its shell controls and remaps the general label and hover aliases only inside the workspace-navigation region. The settings panel remains a descendant of the sidebar shell but does not receive that remapping, so it keeps the standard light or dark dialog palette.

## Alternatives considered

- **Set colours directly in individual components** — this would leave the same action or state inconsistent across conversation, settings, and workspace views, and would bypass the token palette's light/dark ownership.
- **Remap general text aliases on the entire sidebar root** — the settings panel is rendered beneath that root, so it would inherit light navigation text on an elevated standard dialog surface.

## Consequences

Primary buttons, send controls, links, operational emphasis, and navigation share the reference's blue-and-navy visual language while existing component geometry and theme preference behavior remain unchanged.

`packages/client/ui-theme/tests/enterprise-palette.client.spec.ts` pins the blue semantic aliases and the complete two-scheme sidebar token set. `packages/client/ui-sidebar/tests/sidebar-styles.client.spec.ts` pins the navigation-only remapping that preserves dialog contrast.
