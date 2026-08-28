import { describe, expect, it } from 'vitest'
import {
  TAVILY_DEFAULT_BASE_URL,
  TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
  TAVILY_DEFAULT_SEARCH_DEPTH,
  TAVILY_DEFAULT_TOPIC,
  TavilySearchProvider,
} from '@gyaani/dsh-web-search-tavily'

const apiKey = process.env.TAVILY_API_KEY
const maybe = apiKey !== undefined && apiKey.length > 0 ? describe : describe.skip

maybe('TavilySearchProvider real API', () => {
  it('returns sources for a live query', async () => {
    const provider = new TavilySearchProvider(() => ({
      apiKey: apiKey!,
      baseURL: TAVILY_DEFAULT_BASE_URL,
      searchDepth: TAVILY_DEFAULT_SEARCH_DEPTH,
      chunksPerSource: TAVILY_DEFAULT_CHUNKS_PER_SOURCE,
      topic: TAVILY_DEFAULT_TOPIC,
      includeAnswer: false,
    }))
    const result = await provider.search({ query: 'Gyaani agent harness', maxResults: 5 })
    expect(result.sources.length).toBeGreaterThan(0)
    for (const source of result.sources) expect(source.url).toMatch(/^https?:\/\//)
  }, 30_000)
})
