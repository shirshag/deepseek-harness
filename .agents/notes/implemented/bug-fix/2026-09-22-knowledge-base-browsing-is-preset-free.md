# Agent Note: Knowledge Base browsing no longer depends on workspace staging

Status: implemented

> Scope: the staged-file read that the Knowledge Base dialog fires on open, the refusal text when staging is genuinely absent, and splitting a browser download from a workspace copy. Not in scope, by decision: removing the dead `cloud.list` / `cloud.download` RPCs, and whether `cordis` should mount the cloud-storage group at all.

## Problem

A user installed the packaged desktop app, signed in, opened the Knowledge Base, and got a red alert:

> This session's agent preset mounts no workspace staging. Select the "standard" or "code" agent preset — "minimal" and "cordis" mount none.

Two separate defects sat behind that one banner.

**The browser was working; a different call failed.** Listing is browser-side HTTP against the Admin API through `ctx.workbenchAccess`, in its own effect, and it renders regardless. The failure came from `api.cloud.staged`, fired on the same dialog open to fill the "available in this workspace" lane. That RPC only reads the `.dsh-cloud` manifest — it writes nothing — yet it was gated on the staging seam, so a read that asks *what is already staged* took the whole surface down with it. Ordering made the banner stick: the listing effect clears the dialog error synchronously as it starts, and the staged refusal lands asynchronously afterwards, so the error always won. The same gate reached the details panel's workspace-file list, where it was swallowed into a generic "Workspace files could not be loaded."

**The message asserted a cause it had not checked.** `cloudWorkspaceFor` emitted that fixed string for *any* unresolved `cloudWorkspace`, naming `minimal` and `cordis` without ever reading the session. At least three conditions produce it: no `agentPresets` roster composed at all; an agent that joined no standing mount, which the roster only *warns* about; or a session genuinely on one of those presets. A fresh machine with no `settings.yaml` resolves to `standard`, so the named presets were frequently not the cause, and an operator debugging from that text was sent to change a setting that had never been the problem.

This is the second time this class of coupling has bitten. The gate previously took the Knowledge Base down over Azure credentials it has no use for; that fix moved the gate off the `cloud-storage` group onto the `blob-store-azure` provider row, and the preset comment records why — "Gating the whole group took the Knowledge Base down with it." The seam survived; the coupling moved one level up.

## Decision

**A session with no staging seam has nothing staged, which is an answer.** `cloud.staged` returns an empty list instead of an error. Nothing can have been staged where nothing can stage, so reporting a failure was never the honest shape. `cloud.stageSignedUrl`, which writes, keeps the gate — it is the one call that genuinely needs the seam.

**The refusal reads the session.** `stagingUnavailable` distinguishes a deployment that composes no roster from a session whose recorded preset omits the seam, and names that preset. A session that records no preset at all says so, because that is a composition fault and not something a user fixes by picking differently.

**Downloading and staging are different acts, and now different controls.** The signed URL is resolved in the browser before the host is involved, so **Download** opens it there and works under every preset — the bytes never reach the host. **Add to workspace** is the old behaviour, offered only where the seam is mounted. This also repairs the wording: the button said "Download" while staging into the agent's workspace, which is not what the word means to a reader. A person on `minimal` can now obtain a document; they cannot hand it to the agent, which is the honest consequence of a preset that mounts no staging.

## Alternatives considered

- **Change the shipped default preset instead.** Fixes one user and leaves the coupling for everyone on `minimal` or `cordis`. The default is already `standard`, which is part of why the message was misleading.
- **Disable the download control when staging is absent.** Smallest change, but it leaves a tenant user able to see a document and unable to get it, for a reason that has nothing to do with wanting the file.
- **Fetch the bytes in-page and save through an object URL.** Identical behaviour on both surfaces, but it depends on the storage account's CORS policy, which is not ours to rely on. Opening the URL delegates to the browser, and the desktop shell's existing window-open fence routes it to the system browser.
- **Ungate `cloud.staged` entirely, without the empty answer.** Would have meant calling a service that is not there.

## Consequences

The Knowledge Base browses under every agent preset, and the details panel's workspace-file list stops reporting a preset problem it never had. A staged-read failure no longer sets the dialog-wide error at all, so a transient RPC failure cannot blank a working browser either.

The dialog now learns whether the session can stage from the staged read itself, rather than probing — the same call that fills the lane answers the capability question.

**A signed URL handed to the system browser lands in that browser's history.** It is short-lived and read-only, and the alternative depends on CORS. Worth revisiting before this ships to customers.

Two things this deliberately leaves standing: `cloud.list` and `cloud.download` have no browser caller post-migration and are dead, and `cordis` mounts no cloud-storage group although the preset README calls it a full copy of `standard`. Both want their own decision.
