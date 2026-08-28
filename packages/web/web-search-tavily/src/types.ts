/**
 * Provider-private wire types for Tavily Search (`POST /search`).
 * @module @gyaani/dsh-web-search-tavily/types
 */

/** One ranked Tavily result. */
export interface TavilyResult {
  title?: string | null
  url: string
  content?: string | null
  published_date?: string | null
}

/** Tavily's successful search response. */
export interface TavilySearchResponse {
  answer?: string | null
  results: TavilyResult[]
}

/** Tavily's error response. */
export interface TavilyErrorResponse {
  detail?: { error?: string } | string
}
