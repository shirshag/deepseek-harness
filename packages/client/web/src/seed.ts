/**
 * Platform-singleton module-table. These are the ONLY entities the shell
 * shares into the frozen module table — fetch bundles resolve their externals
 * against exactly this set through the loader's require. Keys come from the
 * platform constant module ({@link ./platform.ts}, the single source
 * of truth with the tsdown client externals); values stay shell-static
 * imports so every bundle sees the same instance.
 */
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import * as ReactDomClient from 'react-dom/client'
import * as Cordis from '@gyaani/cordis'
import * as UiSlots from '@gyaani/dsh-client-ui-slots'
import * as WebReact from '@gyaani/dsh-client-web-react'
import * as UiPrimitives from '@gyaani/dsh-client-ui-primitives'
import * as UiAttachment from '@gyaani/dsh-client-ui-attachment'
import * as SchemaForm from '@gyaani/dsh-client-schema-form'
import type { PlatformModule } from './platform.ts'

/**
 * Build the static table handed to the module loader at boot.
 * @returns module specifier → exported entity (one entry per platform word).
 */
export function getStaticModules(): Record<string, unknown> {
  // The satisfies pin is the projection contract: a word added to
  // PLATFORM_MODULES without a static import here (or vice versa) fails to
  // compile instead of drifting into a runtime require miss.
  return {
    'react': React,
    'react/jsx-runtime': ReactJsxRuntime,
    'react-dom': ReactDom,
    'react-dom/client': ReactDomClient,
    '@gyaani/cordis': Cordis,
    '@gyaani/dsh-client-ui-slots': UiSlots,
    '@gyaani/dsh-client-web-react': WebReact,
    '@gyaani/dsh-client-ui-primitives': UiPrimitives,
    '@gyaani/dsh-client-ui-attachment': UiAttachment,
    '@gyaani/dsh-client-schema-form': SchemaForm,
  } satisfies Record<PlatformModule, unknown>
}
