# Agent Note: Gyaani npm package scope

Status: implemented

## Problem

The first-party package scope identified Gyaani packages with the same organization name as the DeepSeek model provider. Package identity therefore obscured the distinction between the product and an external service it integrates with.

## Decision

All first-party packages use the `@gyaani` npm scope. This includes harness packages, applications, native packages, and the vendored Cordis packages published with the harness. Imports, package manifests, Cordis plugin names, workspace metadata, generated references, and lockfile links use that scope with no compatibility aliases.

DeepSeek integrations retain their external identifiers. `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, DeepSeek API URLs, provider IDs, and model IDs continue to identify the service. Packages that implement those integrations use the Gyaani scope while retaining their `deepseek` package suffixes.

This decision supersedes the npm-scope portion of the [Gyaani product-brand decision](2026-08-15-gyaani-product-brand.md) and updates the rescope target in the [vendored Cordis decision](2026-08-10-vendor-package-rescope.md). Frozen archived Agent Notes retain their historical identifiers.

## Alternatives considered

**Keep the existing package scope while using Gyaani only in display text.** Rejected because package names, plugin names, and published artifacts are user-facing product identity and continue to imply that Gyaani belongs to the model provider.

**Rename DeepSeek API identifiers with the package scope.** Rejected because those identifiers select an external provider and its credentials. Changing them would make the integration incompatible without improving Gyaani package identity.

## Consequences

Installed profiles and source consumers must use the Gyaani package names. Pre-release composition does not accept the former scope. The source tree and generated outputs use one package identity, while provider configuration remains compatible with DeepSeek.
