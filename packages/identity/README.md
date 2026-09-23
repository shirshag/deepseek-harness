# identity/ — shared identity

English | [中文](README.zh.md)

Who a caller is. Two kinds live here and must not be confused: correlation values that identify no account, and the authenticated Workbench principal that does.

| Package | Role | ctx key |
|---|---|---|
| [`access-envelope/`](access-envelope/README.md) | Cordis-free Workbench effective-access protocol: API path resolution, response normalization, organization selection, identity brands | — |
| [`anonymous-user-id/`](anonymous-user-id/README.md) | Persists one anonymous Harness-home correlation id for telemetry, feedback, and DeepSeek requests | — |
| [`workbench-identity/`](workbench-identity/README.md) | Service Definition turning a presented credential into a verified principal | `workbenchIdentity` |
| [`workbench-identity-admin-api/`](workbench-identity-admin-api/README.md) | Provider verifying the caller's bearer against the Gyaani Admin API | `workbenchIdentity` |

`anonymous-user-id` represents no account and grants nothing. `workbenchIdentity` is an authentication result and is the only value in this directory that may be used to decide what a caller may reach.
