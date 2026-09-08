# Agent Note: Gyaani product brand

Status: implemented

English | [中文](2026-08-15-gyaani-product-brand.zh.md)

## Problem

User-visible product copy, titles, and marks still named the product DeepSeek Harness. That name collided with the DeepSeek model provider in the GUI, docs, and agent identity, and it is the wrong product name for this fork.

## Decision

The product name is **Gyaani**. Display strings, document titles, the agent identity opener, package descriptions, and brand marks use that name. DeepSeek remains the default model provider: catalog display names, `@gyaani` package scope, `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL`, `dsh-llm-deepseek`, and model ids stay as they are. Public SDK type names (`DeepSeekHarness`) and Python import paths stay as they are. Frozen archived Agent Notes are untouched.

The Web UI title, PWA name, boot wordmark, sidebar wordmark, and favicon render Gyaani. The welcome notice version was `2026-08-15.1` so existing acknowledgements saw the renamed copy; the notice itself was later deleted by the [internal-testing notice removal](../simplification/2026-09-04-remove-internal-testing-notice.md).

## Alternatives considered

**Rename npm scope, env vars, and SDK class names in the same change.** Rejected: those are identifiers and provider credentials, not product display brand. Renaming them would break every composition, snapshot, and installed profile without changing what the user sees.

**Keep the DeepSeek whale mark and only change the word "Harness".** Rejected: the whale and "deepseek-official" letterforms are DeepSeek brand art.

## Consequences

Docs, CLI help, system prompts, and the GUI now say Gyaani. Snapshot expected system prompts follow the new identity string. Translation pairing records must be re-confirmed for every pair whose English or Chinese side contained the old product name. Provider onboarding and model pickers still say DeepSeek.
