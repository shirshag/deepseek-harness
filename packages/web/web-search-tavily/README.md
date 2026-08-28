# @gyaani/dsh-web-search-tavily

English | [中文](README.zh.md)

A [Tavily](https://tavily.com)-backed `WebSearchProvider` for the harness [web capability seam](../web/README.md) (`ctx.web`). It calls `POST {baseURL}/search`, sends the requested source bound as `max_results`, and maps Tavily's ranked `results[]` into the normalized `WebSearchResult`.

This implementation package registers a provider into `ctx.web`; it does not own the service or register the model-facing tool. It resolves its credential and Settings section for each search, so a saved key or setting reaches the next operation without restarting or re-registering the provider.

## Config

| Key | Default | Meaning |
|---|---|---|
| `apiKey` | omitted | Literal Tavily API key. Prefer `apiKeyEnv`; a non-empty literal wins. |
| `apiKeyEnv` | `TAVILY_API_KEY` | Credential reference resolved through `ctx.credentials`, or the launch environment when that service is absent. A missing value fails with `WEB_PROVIDER_CREDENTIAL_MISSING`. |
| `baseURL` | `https://api.tavily.com` | Endpoint base; `/search` is appended. An unparseable value makes the provider unavailable. |
| `searchDepth` | `basic` | Tavily relevance/latency mode: `advanced`, `basic`, `fast`, or `ultra-fast`. |
| `chunksPerSource` | `3` | Relevant snippets requested per source. Must be an integer from 1 through 3. |
| `topic` | `general` | Search category: `general`, `news`, or `finance`. |
| `includeAnswer` | `false` | Request Tavily's optional generated answer as `WebSearchResult.content`. |

```yaml
- id: web-search-tavily
  name: '@gyaani/dsh-web-search-tavily'
  config:
    apiKeyEnv: TAVILY_API_KEY
    searchDepth: basic
```

The entry is the base layer of the `web-search-tavily` Settings section. `apiKey` is secret-role configuration and is redacted from every described layer; the Web plugin card writes the referenced credential through the credentials service instead of storing it in the Settings document.

## Mapping and failures

Each result maps `url` to `url`, non-empty `title` to `title`, non-empty `content` to `snippet`, and non-empty `published_date` to `publishedAt`. Entries without a URL are dropped. A non-empty optional `answer` maps to `content`. The request's `maxResults` becomes `max_results`, capped at Tavily's API maximum of 20; the web service still enforces the final returned-source bound.

Tavily HTTP details such as `detail.error` surface through `WebError` `WEB_PROVIDER_ERROR`; network and response parsing failures use the same code. Caller cancellation uses `WEB_ABORTED`. Redirects are rejected before their target is contacted.

## Model Experience

Indirectly, through [`dsh-tool-web`](../tool-web/README.md), the conversation model sees Tavily URLs, titles, ranked content snippets, publication dates, and the optional answer. Provider-private scores, raw content, images, favicons, usage data, and request ids remain outside context.

#### KV Cache effect

Append-only; search output follows the reusable request prefix.

## Known Limitations and Deferred Work

- **The provider exposes only provider-wide controls** — per-call domain, country, date, exact-match, image, raw-content, and safe-search filters require provider-neutral request fields before the model tool can request them.
- **Tavily Extract is not a `web_fetch` provider** — Extract accepts caller-selected URLs and needs a separate URL-policy decision before it can replace the shipped fetch operation safely.
- **Synchronous availability cannot query the credential store** — a configured provider with an unresolved key stays registered and fails its operation with `WEB_PROVIDER_CREDENTIAL_MISSING`.
