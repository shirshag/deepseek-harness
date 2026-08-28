# Agent Note: Tavily as the default Web search provider

Status: implemented

English | [中文](2026-08-19-tavily-default-web-search.zh.md)

## Problem

The shipped `web_search` route used DeepSeek's Anthropic-compatible Messages API with a native server tool. Each search therefore incurred a separate model request, shared the chat-model credential, and could return no structured search block even after spending model latency and tokens. Gyaani needs a dedicated retrieval provider whose result count and snippets map directly to the existing Web capability.

## Decision

The base bundle selects `@gyaani/dsh-web-search-tavily` under provider id `tavily`. The provider calls Tavily `POST /search` with Bearer authentication, forwards the tool's source bound as `max_results`, and maps ranked result content into the provider-neutral `WebSearchResult`. It resolves `TAVILY_API_KEY` through the credentials service for every operation and owns the `web-search-tavily` Settings section exposed by the Web plugin card.

The DeepSeek, Exa, and Perplexity implementations remain available for patch-layer compositions. The model-facing `web_search` name, schema, result rendering, session logging, and final source cap remain provider-neutral. Tavily Extract is not mounted as `web_fetch`; accepting model-selected URLs through a remote extraction service requires its own URL-policy and data-disclosure decision.

## Alternatives considered

**Keep DeepSeek search as the default.** Rejected because a full auxiliary Messages request is a heavier and less direct implementation of retrieval than Tavily's dedicated endpoint.

**Replace `web_fetch` with Tavily Extract in the same change.** Rejected because search-provider selection does not decide which URLs may leave the host or what content a remote extractor may receive.

**Reuse `DEEPSEEK_API_KEY`.** Rejected because Tavily has an independent credential and account. Sharing a reference would make provider selection send a secret to the wrong service.

## Consequences

Shipped Web and headless profiles require `TAVILY_API_KEY` for `web_search`; the DeepSeek model credential no longer authorizes search. Search uses the provider-neutral 30-second tool timeout instead of the former 60-second auxiliary-model allowance. Tavily's `searchDepth`, `chunksPerSource`, `topic`, and optional generated answer are deployment settings, while request-specific filters remain deferred until the Web Service Definition can express them without provider names.

Focused provider tests pin authentication, request mapping, response mapping, cancellation, errors, settings hot reload, and registration disposal. The assembled Web scenario uses the real Tavily provider against a local deterministic endpoint and pins the durable capped tool result.
