/**
 * Shared browser platform modules. Seeding, bundling externals, and Vite
 * aliases consume this list so their module identities cannot drift.
 * @module @gyaani/dsh-client-web/src/platform
 */

/** The module specifiers the shell shares into the frozen module table. */
export const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@gyaani/cordis',
  '@gyaani/dsh-client-ui-slots',
  '@gyaani/dsh-client-web-react',
  '@gyaani/dsh-client-ui-primitives',
  '@gyaani/dsh-client-ui-attachment',
  '@gyaani/dsh-client-schema-form',
] as const

/** One platform module specifier (a seed-table key). */
export type PlatformModule = (typeof PLATFORM_MODULES)[number]
