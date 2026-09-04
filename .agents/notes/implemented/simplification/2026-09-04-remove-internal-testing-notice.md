# Agent Note: Remove the internal-testing welcome notice

Status: implemented

English | [中文](2026-09-04-remove-internal-testing-notice.zh.md)

## Problem

The first-run "Internal Testing Notice" dialog reopened for every profile whose stored `ui-onboarding.welcomeNoticeVersion` differed from the shipped copy version: fresh profiles, profiles predating the last copy revision, and all remote browsers, whose acknowledgement never persisted beyond the process. The testing-stage notice had served its purpose and its removal was requested.

## Decision

The notice is absent from production code, configuration, schemas, and tests. `ui-settings-models` registers only the conditional DeepSeek credential step in `settings.onboarding`; the `WelcomeNotice` component, its acknowledgement store, the `onboarding-copy.ts` copy owner, and the `welcomeTitle`/`welcomeBody`/`welcomeContinue`/`welcomeError` locale keys are deleted. The Host half in `ui-settings-general` no longer registers the `ui-onboarding` user-settings namespace, and the API proxy no longer exposes it as a product settings namespace. The `settings.onboarding` slot, the shell coordinator, and the shared `OnboardingModal` are unchanged. This reverses the [versioned welcome onboarding restoration](../feature/2026-07-30-versioned-gui-welcome-onboarding.md) and the welcome step of the [shared-modal onboarding](../feature/2026-08-13-shared-modal-product-onboarding.md); those notes keep the history while their registration claims now point here.

## Alternatives considered

**Keep the `ui-onboarding` registration for existing documents.** Rejected: the settings seam preserves unregistered sections across updates and reads `undefined` for unregistered namespaces, so `settings.yaml` files carrying a `ui-onboarding` section stay valid with the section inert.

**Hide the dialog but keep the copy, store, and tests.** Rejected: an unregistered step leaves both locales' strings, the acknowledgement machinery, and their coverage shipping dead weight; deletion removes the surface instead of parking it.

## Consequences

No dialog renders before the DeepSeek credential step. Stored `ui-onboarding` sections become inert preserved data. The e2e scaffold's `welcomeNoticePending` option and the Chinese welcome goldens no longer match any product surface; migrating them needs a browser run and stays a follow-up. The remaining Models specs still pin the credential step, the shared modal, and the Models page.
