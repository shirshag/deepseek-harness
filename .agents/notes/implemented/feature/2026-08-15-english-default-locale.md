# Agent Note: English is the product locale default

Status: implemented

English | [中文](2026-08-15-english-default-locale.zh.md)

## Problem

The Web UI opened in Chinese whenever the browser preferred `zh`, and missing English keys fell back to Chinese. Users who wanted an English product still saw Chinese copy, including a stored `zh` preference from first launch.

## Decision

The product locale default and dictionary fallback are English. The UI ignores the browser language and a stored `zh` preference unless a spec sets `window.__DSH_USE_BROWSER_LOCALE` (the `usePinnedBrowserLanguages` helper). A Language-row switch to Chinese is forced back to English in production: `setLocale` passes through the product gate and the row offers English only, so the `zh` dictionaries stay registered but dormant. The document `lang` attribute follows the active locale. The HTML shell is `lang="en"`.

## Alternatives considered

**Delete every Chinese dictionary.** Rejected: bilingual registration is the locale contract, and dozens of specs pin Chinese copy through the browser helper.

**Keep browser detection and only change the unmatched fallback.** Rejected: a `zh-CN` browser would still open in Chinese.

## Consequences

New and existing sessions show English. The Language row offers English only in production and a stored `zh` preference is ignored. Specs that call `usePinnedBrowserLanguages('zh-CN')` still see Chinese copy.
