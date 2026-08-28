/**
 * Tavily Search provider over `POST /search`. The provider sends the seam's
 * source bound as `max_results` and maps ranked results into portable sources.
 * @module @gyaani/dsh-web-search-tavily/provider
 */

import type { CredentialRef } from '@gyaani/dsh-credentials'
import { WebError } from '@gyaani/dsh-web'
import type {
  WebSearchProvider,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@gyaani/dsh-web'
import type { TavilyErrorResponse, TavilyResult, TavilySearchResponse } from './types.ts'

/** Stable id this provider registers under. */
export const TAVILY_PROVIDER_ID = 'tavily'

/** Public Tavily endpoint; `/search` is appended. */
export const TAVILY_DEFAULT_BASE_URL = 'https://api.tavily.com'

/** Tavily search-depth values supported by the Search API. */
export type TavilySearchDepth = 'advanced' | 'basic' | 'fast' | 'ultra-fast'

/** Tavily topic values supported by the Search API. */
export type TavilyTopic = 'general' | 'news' | 'finance'

/** Default relevance/latency mode. */
export const TAVILY_DEFAULT_SEARCH_DEPTH: TavilySearchDepth = 'basic'

/** Default number of relevant chunks requested per source. */
export const TAVILY_DEFAULT_CHUNKS_PER_SOURCE = 3

/** Default search topic. */
export const TAVILY_DEFAULT_TOPIC: TavilyTopic = 'general'

/** Tavily's maximum `max_results` value. */
export const TAVILY_MAX_RESULTS = 20

/** Attribution header sent on every provider request. */
const USER_AGENT = 'deepseek-harness/0.0.1'

/** Resolved options used by one Tavily search. */
export interface TavilySearchProviderOptions {
  /** Literal API key; when present it wins over {@link resolveApiKey}. */
  apiKey?: string
  /** Resolve the current API key for one operation. */
  resolveApiKey?: () => Promise<string | undefined>
  /** Credential reference named by missing-key diagnostics. */
  apiKeyEnv?: CredentialRef
  /** Endpoint base; `/search` is appended. */
  baseURL: string
  /** Tavily relevance/latency mode. */
  searchDepth: TavilySearchDepth
  /** Relevant chunks requested per source, from 1 through 3. */
  chunksPerSource: number
  /** Search category. */
  topic: TavilyTopic
  /** Request Tavily's optional generated answer. */
  includeAnswer: boolean
}

/**
 * Map one Tavily result to a normalized source.
 * @param result - one entry of Tavily's `results[]`.
 * @returns the normalized source, or `undefined` when the entry has no URL.
 */
export function mapTavilyResult(result: TavilyResult): WebSearchSource | undefined {
  if (typeof result.url !== 'string' || result.url.length === 0) return undefined
  return {
    url: result.url,
    ...typeof result.title === 'string' && result.title.length > 0 ? { title: result.title } : {},
    ...typeof result.content === 'string' && result.content.length > 0 ? { snippet: result.content } : {},
    ...typeof result.published_date === 'string' && result.published_date.length > 0
      ? { publishedAt: result.published_date }
      : {},
  }
}

/**
 * Map a validated Tavily response to the web seam result.
 * @param response - the parsed `POST /search` response body.
 * @returns the normalized result with entries lacking a URL removed.
 */
export function mapTavilyResponse(response: TavilySearchResponse): WebSearchResult {
  if (!Array.isArray(response.results)) throw new TypeError('results must be an array')
  const sources = response.results
    .map(mapTavilyResult)
    .filter((source): source is WebSearchSource => source !== undefined)
  return {
    ...typeof response.answer === 'string' && response.answer.length > 0 ? { content: response.answer } : {},
    sources,
    truncated: false,
  }
}

/** Tavily-backed search provider; redirects fail as `WEB_PROVIDER_ERROR`. */
export class TavilySearchProvider implements WebSearchProvider {
  readonly id = TAVILY_PROVIDER_ID

  /**
   * @param resolveOptions - supplies one coherent settings snapshot per search.
   */
  constructor(private readonly resolveOptions: () => TavilySearchProviderOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return ((options.apiKey?.length ?? 0) > 0 || options.resolveApiKey !== undefined)
      && URL.canParse(options.baseURL)
      && isSearchDepth(options.searchDepth)
      && Number.isInteger(options.chunksPerSource)
      && options.chunksPerSource >= 1
      && options.chunksPerSource <= 3
      && isTopic(options.topic)
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const options = this.resolveOptions()
    const apiKey = await this.resolveKey(options, signal)
    throwIfAborted(signal)
    const maxResults = Math.min(request.maxResults ?? 5, TAVILY_MAX_RESULTS)
    let response: Response
    try {
      response = await fetch(`${options.baseURL}/search`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'authorization': `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'accept': 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify({
          query: request.query,
          search_depth: options.searchDepth,
          chunks_per_source: options.chunksPerSource,
          max_results: maxResults,
          topic: options.topic,
          include_answer: options.includeAnswer,
          include_raw_content: false,
          include_images: false,
        }),
        ...signal === undefined ? {} : { signal },
      })
    } catch (error: unknown) {
      if (signal?.aborted === true || isAbortError(error)) throw aborted(signal, error)
      throw new WebError(`Tavily search request failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }

    if (!response.ok) {
      let message = `Tavily API error (HTTP ${response.status})`
      try {
        const parsed = await response.json() as TavilyErrorResponse
        const detail = typeof parsed.detail === 'string' ? parsed.detail : parsed.detail?.error
        if (typeof detail === 'string' && detail.length > 0) message = detail
      } catch (error: unknown) {
        if (signal?.aborted === true || isAbortError(error)) throw aborted(signal, error)
      }
      throw new WebError(message, 'WEB_PROVIDER_ERROR')
    }

    try {
      return mapTavilyResponse(await response.json() as TavilySearchResponse)
    } catch (error: unknown) {
      if (signal?.aborted === true || isAbortError(error)) throw aborted(signal, error)
      throw new WebError(`Tavily returned an unprocessable response body: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
  }

  /** Resolve the operation's credential without retaining it on the provider. */
  private async resolveKey(options: TavilySearchProviderOptions, signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal)
    if (options.apiKey !== undefined && options.apiKey.length > 0) return options.apiKey
    let resolved: string | undefined
    try {
      resolved = await abortable(options.resolveApiKey?.() ?? Promise.resolve(undefined), signal)
    } catch (error: unknown) {
      if (signal?.aborted === true || isAbortError(error)) throw aborted(signal, error)
      throw new WebError(`Tavily credential resolution failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
    if (resolved !== undefined && resolved.length > 0) return resolved
    const ref = options.apiKeyEnv ?? 'TAVILY_API_KEY'
    throw new WebError(
      `Tavily search has no API key for "${ref}"; store it through the credentials service,`
      + ' export it in the launching environment, or set a literal "apiKey" in the'
      + ' web-search-tavily config',
      'WEB_PROVIDER_CREDENTIAL_MISSING',
    )
  }
}

/** Race credential preflight against caller cancellation. */
function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation
  if (signal.aborted) return Promise.reject(aborted(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(aborted(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    void operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/** Throw the stable cancellation error when the caller already aborted. */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw aborted(signal)
}

/** Build the provider's cancellation error. */
function aborted(signal?: AbortSignal, fallback?: unknown): WebError {
  return new WebError('Tavily search aborted', 'WEB_ABORTED', {
    cause: signal?.aborted === true ? signal.reason : fallback,
  })
}

/** True for fetch's conventional abort error. */
function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** True for a supported search-depth value. */
function isSearchDepth(value: string): value is TavilySearchDepth {
  return value === 'advanced' || value === 'basic' || value === 'fast' || value === 'ultra-fast'
}

/** True for a supported topic value. */
function isTopic(value: string): value is TavilyTopic {
  return value === 'general' || value === 'news' || value === 'finance'
}
