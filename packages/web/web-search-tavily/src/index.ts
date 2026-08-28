/**
 * Register a Tavily Search provider in `ctx.web`. Settings and credentials are
 * resolved for each operation, so saved changes reach the next search.
 * @module @gyaani/dsh-web-search-tavily
 */

import type { Context } from '@gyaani/cordis'
import { credentialRef } from '@gyaani/dsh-credentials'
import { launchEnvironmentOf } from '@gyaani/dsh-launch-environment'
import { installSettingsSection, settingsNamespace } from '@gyaani/dsh-settings'
import type {} from '@gyaani/dsh-web'
import z from '@gyaani/schemastery'
import {
  TAVILY_DEFAULT_BASE_URL,
  TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
  TAVILY_DEFAULT_SEARCH_DEPTH,
  TAVILY_DEFAULT_TOPIC,
  TavilySearchProvider,
} from './provider.ts'
import type {
  TavilySearchDepth,
  TavilySearchProviderOptions,
  TavilyTopic,
} from './provider.ts'

export {
  mapTavilyResponse,
  mapTavilyResult,
  TAVILY_DEFAULT_BASE_URL,
  TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
  TAVILY_DEFAULT_SEARCH_DEPTH,
  TAVILY_DEFAULT_TOPIC,
  TAVILY_MAX_RESULTS,
  TAVILY_PROVIDER_ID,
  TavilySearchProvider,
} from './provider.ts'
export type { TavilySearchDepth, TavilySearchProviderOptions, TavilyTopic } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-tavily'

/** The web seam this provider registers into. */
export const inject = ['web']

const DEFAULT_API_KEY_ENV = 'TAVILY_API_KEY'

/** Plugin configuration. */
export interface Config {
  /** Literal Tavily API key; prefer {@link apiKeyEnv}. */
  apiKey?: string
  /** Credential reference resolved for each search. */
  apiKeyEnv?: string
  /** Endpoint base; `/search` is appended. */
  baseURL?: string
  /** Relevance/latency mode. */
  searchDepth?: TavilySearchDepth
  /** Relevant chunks requested per source, from 1 through 3. */
  chunksPerSource?: number
  /** Search category. */
  topic?: TavilyTopic
  /** Include Tavily's optional generated answer. */
  includeAnswer?: boolean
}

export const Config: z<Config> = z.object({
  apiKey: z.string().role('secret'),
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV),
  baseURL: z.string().default(TAVILY_DEFAULT_BASE_URL),
  searchDepth: z.union(['advanced', 'basic', 'fast', 'ultra-fast'] as const).default(TAVILY_DEFAULT_SEARCH_DEPTH),
  chunksPerSource: z.number().step(1).min(1).max(3).default(TAVILY_DEFAULT_CHUNKS_PER_SOURCE),
  topic: z.union(['general', 'news', 'finance'] as const).default(TAVILY_DEFAULT_TOPIC),
  includeAnswer: z.boolean().default(false),
})

/** Settings namespace owned by the Tavily provider. */
export const WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE = settingsNamespace('web-search-tavily')

/** Project one resolved settings section into one operation's provider options. */
function resolveOptions(ctx: Context, config: Config): TavilySearchProviderOptions {
  const apiKeyEnv = credentialRef(config.apiKeyEnv ?? DEFAULT_API_KEY_ENV)
  const literalApiKey = config.apiKey !== undefined && config.apiKey.length > 0
    ? config.apiKey
    : undefined
  return {
    ...literalApiKey === undefined ? {} : { apiKey: literalApiKey },
    resolveApiKey: async () => {
      const credentials = ctx.get('credentials')
      if (credentials !== undefined) return (await credentials.resolve(apiKeyEnv))?.value
      const ambient = launchEnvironmentOf(ctx).get(apiKeyEnv)
      return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
    },
    apiKeyEnv,
    baseURL: config.baseURL ?? TAVILY_DEFAULT_BASE_URL,
    searchDepth: config.searchDepth ?? TAVILY_DEFAULT_SEARCH_DEPTH,
    chunksPerSource: config.chunksPerSource ?? TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
    topic: config.topic ?? TAVILY_DEFAULT_TOPIC,
    includeAnswer: config.includeAnswer ?? false,
  }
}

/**
 * Register the Tavily provider with `ctx.web`.
 * @param ctx - plugin context carrying Web, Settings, and credential services.
 * @param config - the composition-level provider settings.
 */
export function apply(ctx: Context, config: Config): void {
  let current: () => Config = () => config
  installSettingsSection(ctx, WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE, Config, config, {
    setSource: (source) => { current = source },
    onChange: () => {},
  })
  ctx.web.registerSearchProvider(new TavilySearchProvider(() => resolveOptions(ctx, current())))
}
