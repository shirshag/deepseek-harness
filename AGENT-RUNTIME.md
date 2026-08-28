# The DSH Agent Runtime

How this harness actually executes: agents, the turn/step loop, tool calling, skills,
subagents, workflows, and the several distinct looping mechanisms — what each one is for,
and how they compose.

Written as a reference for understanding and for porting the design elsewhere.

---

## Table of contents

1. [Mental model](#1-mental-model)
2. [The spine — six packages](#2-the-spine--six-packages)
3. [What an Agent is](#3-what-an-agent-is)
4. [The loop: kick → turn → step (ReAct)](#4-the-loop-kick--turn--step-react)
5. [The session log is the source of truth](#5-the-session-log-is-the-source-of-truth)
6. [Interception points](#6-interception-points)
7. [Tool calling](#7-tool-calling)
8. [Skills](#8-skills)
9. [Subagents](#9-subagents)
10. [The multi-agent graph](#10-the-multi-agent-graph)
11. [Workflows — model-written orchestration scripts](#11-workflows--model-written-orchestration-scripts)
12. [Ralph — the fresh-agent loop](#12-ralph--the-fresh-agent-loop)
13. [Goals — the same-session loop](#13-goals--the-same-session-loop)
14. [Jobs — background tasks](#14-jobs--background-tasks)
15. [Plan mode](#15-plan-mode)
16. [System prompt assembly](#16-system-prompt-assembly)
17. [Agent presets and scope layering](#17-agent-presets-and-scope-layering)
18. [The five looping mechanisms compared](#18-the-five-looping-mechanisms-compared)
19. [Repo-wide type patterns](#19-repo-wide-type-patterns)
20. [Porting notes](#20-porting-notes)

---

## 1. Mental model

Three sentences that carry most of the design:

1. **An agent is a driver over an append-only event log.** Nothing is stored twice. The LLM
   message history is *derived* from the log (`deriveMessages()`), never maintained beside it.
2. **The loop is ReAct and nothing more.** `turn` = one prompt-to-quiescence unit; `step` =
   one model request plus its tool batch. Tool calls present → another step. No tool calls →
   turn over. Everything else — planning, delegation, orchestration, background work — is an
   **optional capability plugin**, not loop machinery.
3. **Capability seams, not features.** Bash, subagents, workflows, skills, goals, jobs, plan
   mode are each a *Service Definition + Service Providers + model-facing Consumer* triple.
   The agent loop depends on none of them.

The consequence worth internalizing: there is exactly one loop in `agent-loop`. Ralph loops,
goal loops, and workflow fan-out are **built on top of it as plugins**, never as modes inside it.

```
ctx.sessions     append-only log        ← single source of truth
ctx.systemPrompt prompt + tool schemas
ctx.llm          streaming model seam
ctx.tools        scoped registry + guarded pipeline
ctx.agents       Agent interface, registry, initiator scope
ctx.agentLoop    the one concrete driver
────────────────────────────────────────────────────────────
ctx.skills       ctx.subagents   ctx.workflowEngine
ctx.goals        ctx.jobs        ctx.planMode      ← optional, all plugins
```

---

## 2. The spine — six packages

| Package | Owns | Service |
|---|---|---|
| `core/session` | Append-only `SessionEvent` log and in-memory store | `ctx.sessions` |
| `core/system-prompt` | Prompt-section and tool-schema assembly | `ctx.systemPrompt` |
| `core/tools` | Scoped tool registry + guarded execution pipeline | `ctx.tools` |
| `core/agent` | `Agent` interface, live registry, initiator scope, `agent/*` events | `ctx.agents` |
| `core/agent-loop` | The concrete driver implementing the `Agent` contract | `ctx.agentLoop` |
| `core/scope` | Scoped-registration primitive the registries build on | — (library) |

`scope/` is the one non-service package — dependency-free (`createScope` / `scopeOf` /
`scopeTarget`), sitting below `session/` and `system-prompt/` in the module graph precisely so
they can consume it without a cycle.

**Extension plugins depend on `agent`, never on `agent-loop`.** That is what keeps the loop
swappable. If you replace the driver, every plugin keeps working.

The conversation vocabulary itself — `Message`, `ContentBlock`, `StreamChunk`, the model
request — is declared by `packages/llm`, not by core.

---

## 3. What an Agent is

### Identity and ownership

One `SessionId` is shared by the agent and its session. Agents are created through `ctx.agents`:

```ts
create(id, options, meta)     // fresh session
resume(ownerCtx, options)     // load persisted session first
```

Creation returns an **`AgentHandle`** — and the disposer is a *capability*:

```ts
interface AgentHandle {
  agent: Agent
  dispose(): Promise<void>   // stop loop → await exit → unregister →
}                            // remove session from store → unwind scoped world
```

`ctx.agents.get(id)` returns a bare `Agent`. Only the creating owner holds the handle. This is
the whole authorization story for teardown: possession of the handle.

`CreateAgentOptions.setup(agentCtx)` composes the agent's scoped world **while both ids are
still unpublished** — everything registered there exists before `agent/created` and before the
first prompt assembly. A setup rejection or commit throw rolls the whole creation back without
publishing either id. This is the window subagent backends use to install a child's tool
restriction and persona.

### The handle

```ts
interface Agent {
  readonly id: SessionId
  readonly options: AgentOptions      // provider, model, maxTokens
  readonly session: Session           // the durable log
  readonly inbox: Inbox               // durable pending work
  readonly status: AgentStatus        // 'idle' | 'running'
  readonly ctx: Context               // agent-scoped registration boundary

  cancel(cause, options?): void
  whenIdle(): Promise<void>
  runMaintenance<T>(task): Promise<T>

  send(message, target, wakeup): void  // the general form
  followup(message): void              // = send(m, 'next-turn', true)
  steer(message): void                 // = send(m, 'next-step', true)
  inject(message): void                // = send(m, 'next-step', false)
}
```

`followup`, `steer`, and `inject` are fixed-preset aliases over `send`. The distinction is
exactly two bits — **which queue**, and **does it wake the driver**:

| Method | Target queue | Wakes driver | Meaning |
|---|---|---|---|
| `followup` | `next-turn` | yes | Ordinary new prompt; becomes the sole message of its own turn |
| `steer` | `next-step` | yes | Mid-flight correction; consumed at the next step boundary |
| `inject` | `next-step` | **no** | Context for the next pre-step; never starts a turn on its own |

### Status

`'idle' | 'running'` only. `running` describes the **driver-wide drain interval** and may span
consecutive queued turns — it does not prove a turn is open. Disposal removes the agent from the
registry and emits `agent/disposed`; it is *not* a third status.

### The inbox

Two ordered pending-message lists the agent owns as a durable projection:

```ts
type InboxTarget = 'next-turn' | 'next-step'
```

Every pending occurrence is its `UserMessage`; `MessageId` is the sole identity. Mutations
(`append`, `prepend`, `replace`, `remove`, `clear`, `splice`, `claim`) record normalized durable
`agent/inbox/spliced` events and reject duplicate pending ids.

`claim(target)` removes the proposed step batch — all `next-step` input plus, at a turn
boundary, one `next-turn` message — through pure deletion splices *without* emitting discarded
notifications; the loop separately emits per-message claimed notifications.

Consumers pick their observation granularity: whole-queue consumers (UI projections)
reconstruct from durable splices; single-message followers use `agent/inbox/inserted`,
`claimed`, and `discarded`.

### Cancellation

```ts
type AgentCancelCause =
  | { kind: 'user' } | { kind: 'parent' }
  | { kind: 'hook'; reason: string } | { kind: 'disposed' }
```

The cause is a **TypeScript-enforced same-process input**, copied into `AbortSignal.reason` by
the holder. A signal grants cooperating listeners no classification authority. Durable
`turn/end` keeps only the coarse `{ kind: 'aborted' }` — recording *who* cancelled would need a
separate durable event rather than overloading the terminal result.

`cancel(cause, { keepInbox: true })` aborts the active turn but preserves queued and steering
work for a later turn, logging no cancelled splice. This is what `interrupt_agent` uses.

---

## 4. The loop: kick → turn → step (ReAct)

Source: `packages/core/agent-loop/src/agent.ts`.

Three nested levels. This is the entire control flow of the harness.

```
kick()                       driver reservation; loops turns until nothing pending
 └─ turn()                   turn/start … turn/end; loops steps
     └─ step()               one model request + its tool batch
```

### `kick` — the driver

```ts
private async kick(): Promise<void> {
  try   { while (await this.turn()) {} }
  catch { /* reported failures and cancellation contained at driver boundary */ }
  finally {
    if (this.phase.kind === 'running') {
      const { turn, wakeRequested } = this.phase
      this.setPhase({ kind: 'idle', lastTurn: turn })
      if (wakeRequested && this.inbox.hasPending) this.wakeDriver()
    }
  }
}
```

The `wakeRequested` latch is the fix for a real race: a wake submitted while the driver was
converging to idle must not be lost.

### `turn` — the step loop

Simplified from source:

```ts
private async turn(): Promise<boolean> {
  const turn = phase.turn + 1
  this.session.append('turn/start', { turn })

  let turnEnds: TurnEndReason | null = null
  let target: InboxTarget = 'next-turn'

  try {
    while (true) {
      const step = phase.step + 1
      const decision = await this.preStep(target, { turn, step })   // ← waterfall

      if (decision.kind === 'reject') { turnEnds = { kind: 'blocked' }; return false }
      if (turnEnds && decision.messages.length === 0) break
      // an emptied first step still owns the turn boundary but spends no model call
      if (phase.step === 0 && decision.messages.length === 0) {
        turnEnds = { kind: 'completed' }; return false
      }

      this.session.append('step/start', { turn, step })
      try {
        for (const m of decision.messages) this.session.append('user/message', m)
        const stepEnd = await this.step(decision.assembly)
        // max-tokens is STICKY: a later completed step must not downgrade the turn
        if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd
      } finally {
        this.session.append('step/end', { turn, step })
      }

      if (turnEnds && this.inbox.nextStep.length === 0) {
        await this.dispatch.serial('agent/turn-stopping', { turn, signal })   // ← one final drain
      }
      if (turnEnds && this.inbox.nextStep.length === 0) break
      target = 'next-step'
    }
  } finally {
    this.session.append('turn/end', { turn, reason: turnEnds })
  }

  if (!this.inbox.hasPending) return false
  phase.abort = new AbortController()   // fresh controller ⇒ stale latch is discarded
  phase.wakeRequested = false
  phase.step = 0
  return true                            // another turn
}
```

Note `target` flipping from `'next-turn'` to `'next-step'` after the first step — a turn claims
one ordinary message at its boundary, then only steering/injection for the rest of its life.

### `step` — the ReAct core

```ts
private async step(assembly): Promise<StepEndReason | null> {
  while (true) {
    const { request, preparedCall } = await this.buildRequest(...)   // agent/request waterfall
    const assembler = new BlockAssembler()

    for await (const chunk of stream) {
      this.session.append('assistant/chunk', { turn, step, chunk })
      assembler.push(chunk)
    }

    const finish = assembler.finish
    if (finish.kind === 'error' || finish.kind === 'aborted') {
      const action = await this.dispatch.waterfall('agent/request-error', {...})
      if (action?.kind !== 'retry') throw new LlmError(...)
      continue                                    // ← retry re-enters with a fresh request
    }

    this.session.append('assistant/message', { turn, step, message, usage })
    if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }

    const toolCalls = message.content.filter(b => b.type === 'tool-call')
    if (toolCalls.length === 0) return { kind: 'completed' }     // ← turn can end

    const { concluded } = await executeToolCalls(...)
    return concluded ? { kind: 'completed' } : null              // ← null = another step
  }
}
```

**`null` is the ReAct signal.** Tools ran and did not conclude the turn → the turn loop runs
another step, deriving fresh history from the log (which now contains the tool results).

**Three ways a step ends a turn:**

| Return | Meaning |
|---|---|
| `{ kind: 'completed' }` | Model emitted no tool calls — or a tool called `concludeTurn()` |
| `{ kind: 'max-tokens' }` | Output ceiling hit; **sticky** for the whole turn |
| `null` | Tool calls executed; continue to the next step |

### `preStep`

Before every step — including turn 1 step 1 and request-error retries:

```ts
const claimed  = this.inbox.claim(target, position.turn)
const assembly = await ctx.systemPrompt.assemble(assembleContextFor(this, signal))
const sections = renderContextSections(assembly)
const context  = this.runtimeContext.project(joinContextSections(sections), sections)

const decision = await this.dispatch.waterfall('agent/pre-step',
  { messages: claimed, turn, step, signal },
  async () => ({ kind: 'enter', messages: context ? [...claimed, context] : claimed }))
```

The default decision appends the **runtime-context projection** after the claimed messages.
This is where injected background context (workspace rules, runtime policy, the skill catalog)
lands. Listeners registering *later* prepend their material *earlier* in the batch — which is why
`tool-skill` registers its user-invocation listener before its catalog listener: background
first, the material to act on last, closest to the model's answer.

---

## 5. The session log is the source of truth

A `Session` is an **append-only log of typed `SessionEvent`s**. Message history is derived, not
stored. Every entry carries a monotonic `seq`, a `time`, and a `type`-discriminated `data`
payload; surface variants may cite earlier events in `sourceEventSeqs` and carry a `surfaceOp`.

Twelve event variants:

```
turn/start   turn/end     step/start   step/end
user/message assistant/chunk assistant/message
tool/call    tool/result  steering/message
todo/write   request/header
```

Plugins add their own by declaration merging into `SessionEventMap` — `plan/mode`,
`goal/change`, `subagent/descriptor`, `tool/code-dispatch`, `tool-workflow/run-start`, etc.

Why this matters for every other subsystem:

- **Fork = seed a prefix.** The fork subagent backend passes the parent's events up to and
  including its last `turn/end` — a *balanced completed-turn prefix*, contiguous from 0, so
  replay invariants accept it. The in-flight unbalanced turn is excluded.
- **Plan mode has no live mirror.** `foldPlanMode(events)` returns the last logged value. Resume,
  fork, and compaction recover it for free.
- **Goals replay-validate.** Round numbers must be positive, sequential, non-stale, within cap.
- **Replay reproduces presentation but not canonical values.** A tool's execution-local `value`
  is deliberately *not* persisted; only `content`, `error`, `meta`.

---

## 6. Interception points

Every extension point is a typed **Decision** waterfall. Call `next()` for the default, or
return a decision to short-circuit.

| Event | Mode | Purpose |
|---|---|---|
| `agent/pre-step` | waterfall | Reject the step, or rewrite the entered message batch |
| `agent/request` | waterfall | Reshape the model request before dispatch |
| `agent/request-error` | waterfall | Own recovery: return `{ kind: 'retry' }` |
| `agent/turn-stopping` | **serial** | Last chance to add work before a turn closes |
| `agent/status`, `agent/created`, `agent/disposed`, `agent/error` | emit | Observe-only |
| `agent/inbox/{inserted,claimed,discarded}` | emit | Message lifecycle |
| `agent/session-start` | emit | Carries `'startup' \| 'resume' \| 'clear' \| 'compact'` |
| `tools/pre-execute` | waterfall | allow / deny / ask |
| `tools/execute` | waterfall | Around-dispatch wrappers |
| `tools/post-execute` | waterfall | accept / replace / block |
| `tools/result` | emit | Immutable authoritative outcome |
| `skills/change` | emit | Catalog invalidation (carries no diff) |
| `subagent/{start,end}`, `workflow/*` | emit | Observe-only, contained, cloned payloads |

```ts
type PreStepDecision =
  | { kind: 'reject' }
  | { kind: 'enter'; messages: UserMessage[] }

type RequestErrorAction = { kind: 'retry' } | undefined
```

`agent/pre-step` is **the only serial listener chain before request derivation**.
`agent/turn-stopping` runs when a turn has no tool or steering continuation, before one final
steering drain — the hook a "are you really done?" policy attaches to.

---

## 7. Tool calling

### The definition

A registered tool is a model-facing `ToolSchema` plus `execute`, with optional final-content and
UI callbacks. Authors use the `defineTool` DSL rather than constructing it by hand:

```ts
const skillTool = defineTool({
  name: 'skill',
  description: 'Load the full instructions for an available skill. …',
  parameters: { name: { type: 'string', required: true, description: '…' } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { … } },
    render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
  },
  async execute(args, exec) { … },
  presentCall(args) { return { card: 'generic', title: `Load skill ${args.name}`, kind: 'read' } },
})
ctx.tools.register(skillTool)
```

Note the separation: `execute` returns a canonical **value**; `render` turns it into
model-facing **content**; `presentCall` describes the **UI card**. Presentation is a pure
function of args and the settled envelope — it never asks the engine to re-parse anything.

### The execution pipeline

`ctx.tools.execute()` takes a caller-owned `ToolExecutionInput` with a **required** signal,
materializes parsed JSON arguments **once** into a pipeline-owned `ToolExecution`, and runs:

```
tools/pre-execute       reorderable allow/deny/ask waterfall
        ↓
registered guards       monotonic — can only REDUCE permission
        ↓
tools/execute           around-dispatch wrappers (may replace the signal, never remove it)
        ↓
   tool body            receives ToolRunContext
        ↓
tools/post-execute      inspect / replace / block
        ↓
finalizeContent         optional, definition-owned, invoked exactly once
        ↓
tools/result            frozen, immutable, authoritative
```

Key invariants:

- **Arguments cannot be rewritten.** History, audit, UI, and execution must agree.
- **Guards have no `allow` result.** `undefined` preserves the waterfall decision; a returned
  reason denies. Listener ordering therefore cannot turn a denial back into permission.
- **`ask` only proceeds on `allowed-once`.** A non-grant, a missing approval channel, or an
  agent-less request all become denials.
- **Post-policy may replace content *or* value, never both.** Content replacement preserves the
  canonical value; value replacement is revalidated and recomputes content/metadata; `block`
  removes the value and becomes an `isError` carrying corrective feedback.
- **Unknown and throwing tools both become structured errors** — the call fails without ending
  the turn.

```ts
type PreToolDecision  = { kind: 'allow' } | { kind: 'deny'; reason: string } | { kind: 'ask'; reason?: string }
type PostToolDecision =
  | { kind: 'accept'; content?: ContentBlock[]; additionalContexts?: UserMessage[] }
  | { kind: 'accept'; value: JsonValue;         additionalContexts?: UserMessage[] }
  | { kind: 'block';  feedback: ContentBlock[]; additionalContexts?: UserMessage[] }

type ToolGuard = (execution: Readonly<ToolExecution>) => string | undefined
```

### Two powers a tool body has

```ts
interface ToolRunContext extends ToolExecution {
  deferContext(context: UserMessage): void   // attach context to THIS result;
                                             // loop appends it after tool/result
  concludeTurn(): void                       // mark a successful result terminal for the turn
}
```

`deferContext` is the composite-tool nested-dispatch channel — and also how a leaf tool mints a
plugin-sourced instruction without injecting inside its own still-open call. `concludeTurn`
rides on `ToolExecutionSuccess.concludesTurn`; a composite forwards it from a nested result, so
only an *authoritative nested success* can conclude the enclosing run. `exit_plan_mode` and
similar terminal tools use it.

### Scheduling: parallel pools and exclusive barriers

Source: `packages/core/agent-loop/src/tool-calls.ts`.

```ts
type ToolExecutionMode = { kind: 'parallel' } | { kind: 'exclusive' }
```

The loop asks the registry for each pending call's mode and forms groups:

```ts
while (next < planned.length) {
  const mode  = ctx.tools.executionMode(planned[next]).kind
  const group = mode === 'parallel' ? planned.slice(next) : [planned[next]]
  const outcome = await runGroup(ctx, turn, step, group, mode, signal, acceptContext)
  next += outcome.consumed
  concluded ||= outcome.concluded
  if (outcome.aborted) { /* synthetic error results for the rest */ return { concluded } }
}
```

- **Exclusive calls form barriers** and run alone.
- **Parallel calls use a bounded rolling pool** and are **reclassified before start** — a
  registry change mid-batch affects unstarted calls.
- **Dispatch may overlap; policy, results, and result context commit in model order.**
- **Abort records synthetic error results for skipped calls** so replay stays valid. A terminal
  scheduler failure preserves already-recorded `tool/call` events without fabricating results.

### Restriction

```ts
ctx.tools.restrict(...)   // one scope's live filter over what it inherits
```

A restricted tool **vanishes from the prompt AND refuses to execute** — one visibility, with
loud unknown-name validation. This is a *visibility* mechanism, explicitly **not an authority
ceiling** (see the agent-scope security non-goal note).

---

## 8. Skills

Skills are **optional instructions, not session events** — which is why their vocabulary lives
outside core. Four packages: service (`ctx.skills`), filesystem provider, optional badge
provider, and the model-facing consumer.

### Discovery

Ranked roots; lower rank wins a duplicate name within one registry layer:

| Rank | Source | Root |
|---|---|---|
| 100 | `project-dsh` | `<projectRoot>/.dsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| 400 | `user-dsh` | `<dshHome>/skills` (skips `.system`) |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | `bundled` | `Config.bundledSkillDir` / `$DSH_BUNDLED_SKILL_DIR` |

The registry is **host + per-scope layered**, the same shape as the tool registry: a
registration files into the layer of its calling context's scope. The nearest layer's entry wins
a duplicate name **outright**; rank decides duplicates only *within* one layer.

Two accepted layouts, no recursive globbing: directory bundle `<name>/SKILL.md`, or flat
`<name>.md`. Names are kebab-case.

### Invocation policy

Two frontmatter keys, both defaulting to `true`, normalized into positive booleans:

| Frontmatter | Policy | Effect |
|---|---|---|
| (omitted) | model ✓ user ✓ | Catalog + `/name` |
| `user-invocable: false` | model ✓ user ✗ | Model routes to it; users don't type it |
| `disable-model-invocation: true` | model ✗ user ✓ | Never in the catalog; only `/name` |
| both | model ✗ user ✗ | Only trusted `ctx.skills.get()` |

### The two surfaces

The **catalog** is a durable session message rendering `<available_skills>` with **name and
truncated description only** — never the body, never the absolute path — plus the framing "this
catalog contains summaries only; do not infer or follow a skill's instructions until it has been
loaded."

The **`skill` tool** returns the body wrapped in `<skill_content>` with a `<skill_resources>`
block naming the skill's absolute base directory. That single line is what makes every relative
script path inside a skill resolvable.

`execute()` guards in order: kebab-case validity → present in `list()` for this scope →
`isModelInvocable(summary)` → `get()` succeeds → `isModelInvocable(definition)` **re-checked on
the loaded body**, because `list()` and `get()` are separate reads and the catalog can change
between them.

### User invocation

A claimed user message whose first line starts with `/<name>` naming a user-invocable skill is a
deterministic load gesture, handled in `agent/pre-step`. Only `source.kind === 'user'` messages
are scanned — external text cannot forge it. This is the **only** entry point for
`disable-model-invocation` skills.

> The bundled `docx` / `pptx` / `xlsx` office skills are the flagship use of this seam. See
> `AGENT-OFFICE-PIPELINE` material for how document generation delegates entirely to skills.

---

## 9. Subagents

The seam that lets an agent delegate to a child agent. Unlike bash (one executor), **multiple
providers coexist by name** in one context — the registry follows the LLM adapter pattern.

### Providers

| Provider | Where the child runs | Sees parent history |
|---|---|---|
| `spawn` | In-process, fresh `Agent` | no |
| `fork` | In-process, seeded with parent's completed turns | **yes** |
| `acp` | Fresh subprocess, driven as an Agent Client Protocol client | no |
| `dsh-sdk` | Fresh subprocess running a full peer harness over stdio JSON-RPC | no |
| `claude-code` | Official Claude Agent SDK in the delegating workspace | no |
| `codex` | `codex app-server --stdio`, one ephemeral thread | no |

`spawn` and `fork` share one driver (`subagent-in-process-driver`); **the session seed is the
only behavioral difference.**

### Two capability-discovery mechanisms

Start-time features are advertised on a **static descriptor** checked *before* a run exists:

```ts
interface SubagentCapabilities {
  outputSchema: boolean   // ↔ request.outputSchema
  depthLimit:   boolean   // ↔ request.maxDepth
  toolFilter:   boolean   // ↔ request.toolFilter
  persona:      boolean   // ↔ request.persona
}
```

A request needing a capability the provider lacks is rejected loud
(`SubagentError('UNSUPPORTED_CAPABILITY')`) — **fail loud, no silent degradation**.

**Continuable** children are composed by the continuation manager itself, so they are gated by
one optional method **whose presence IS the capability**, with TS narrowing as the discovery
mechanism: `SubagentProvider.prepareContinuable`.

### One-shot runs

```ts
interface SubagentStartRequest {
  label?: string
  prompt: ContentBlock[]
  parent: Agent            // REQUIRED — supplies cwd, lineage, delegation depth
  signal: AbortSignal      // canonical cancellation, before AND after startup
  agentOptions?: AgentOptions
  outputSchema?: ObjectJsonSchema   // object-rooted, enforced subset
  maxDepth?: number
  toolFilter?: ToolRestriction
  persona?: string
}
```

In-process backends apply `toolFilter` and `persona` as **scoped registrations in the child's
creation window** — the persona shadows the deployment persona for that child alone.

A foreground call awaits `run.result` and **always** awaits `run.dispose()` in `finally`. Only
`completed` returns success; abort, refusal, and token-limit failures become errored results
whose message appends the child's preserved partial text after the stop-reason headline —
**a truncated answer is never reported as success, yet never silently lost.**

### Continuable children — the activation model

```
persisted Session
  └─ optional live Activation
       ├─ one retained AgentHandle
       ├─ Agent inbox as the ONLY turn FIFO
       └─ zero or more owned child Activations
```

**One durable child Session has at most one process-local Activation.** An Activation is not a
request, a result, a cancellation, or a Task — it may execute many FIFO turns and stays resident
while descendants it created are still running.

`startContinuable()` reserves the stable child id, snapshots the versioned `subagent/descriptor`
payload, asks the provider for a detached `ContinuableCreateSpec`, creates the child through a
private activation-owner scope, establishes parent ownership, and submits the initial prompt. It
resolves with `{ childId, messageId }` at **inbox acceptance** — not turn start, not log entry.
Every failure before acceptance rejects with neither id and rolls everything back.

`followup()` routes on residency alone:

| Activation state | Behavior |
|---|---|
| `running` | Enqueue in the same Activation |
| `waiting` | Wake the same Activation |
| none | Cold-resume a new Activation |

- `running` — active admission/turn, or waking inbox work
- `waiting` — quiescent but still owns ≥1 undisposed child Activation
- `settled` — quiescent with every owned child disposed → handle disposed, Activation removed

These are **derived from Agent quiescence and the owned-child set**, not a second state machine.

**Authority** comes from an exact live Agent tool context: the caller must be the durable child's
direct parent in `SessionHeader.parentSession`. `MessageSource` records *who* sent an admitted
message but grants **no authority**.

`interrupt(target, authority)` authorizes synchronously, issues
`cancel(cause, { keepInbox: true })`, and returns without awaiting quiescence. Unclaimed inbox
work and published descendants are untouched. An absent target is an accepted no-op; a
non-ancestor caller is `UNAUTHORIZED`.

```ts
type SubagentInterruptAuthority =
  | { kind: 'user';     parentSessionId: SessionId }   // durable address a human presented
  | { kind: 'ancestor'; agent: Agent }                 // exact live Agent whose lineage must contain the caller
```

### Depth and seeding

- **Delegation depth** = durable `SessionHeader.delegationDepth` + runtime
  `AgentOptions.subagentDepth`; absence means depth 0, greater present value is authoritative.
  The seam owns both — **the loop neither sets nor reads them.** Cold resume cannot lower depth.
- **Fork seeding** uses `CreateAgentOptions.seed` — the same primitive `ctx.agents.resume()`
  uses — with a balanced completed-turn prefix.

### Model-facing tools

| Package | Tools | Direction |
|---|---|---|
| `tool-subagent` | one per provider (`subagent`, …) | parent → child, start |
| `tool-subagent-control` | `send_message`, `interrupt_agent`, `list_agents` | parent → child, control |
| `tool-subagent-report` | `report` | **child → parent** |

`tool-subagent` binds **one provider to one tool name** — the model gets no provider selector.
Load another instance for another transport. Its description follows
`provider.inheritsParentContext`: fresh children require standalone prompts; forked children
already see completed parent turns.

`backgroundMode` selects the route: `one-shot` waits in the foreground by default and an
explicit `true` registers a plain parent-owned Job; `continuable` runs in the background by
default and returns `{ kind: 'continuable', subagentId }`.

---

## 10. The multi-agent graph

There are **two different graphs**, and conflating them is the classic mistake.

### Durable lineage (a tree, persisted)

`SessionHeader.parentSession` + `delegationDepth`. Survives process death. This is what
`listChildren()` / `listDescendants()` walk — a one-corpus walk crossing ordinary sessions and
one-shot children, rendered in stable pre-order with `parent=<id> depth=<n>`.

### Live ownership forest (process-local, Activations)

Every Activation owns an `ownedChildren: Set<SessionId>`. Because one Session has at most one
live Activation, the child Session id identifies the live child — no extra runtime-incarnation
reference needed.

Rules:
- Starting a child registers it in the parent's set **before the child can run**.
- A parent **cannot settle while its set is non-empty**.
- Child release requires: child quiescent → its own children disposed → final session flush
  settles → child's `AgentHandle` disposal completes.
- A top-level or non-continuation Agent has **no Activation** and stays outside the waiting graph.

Teardown is **child-first**, awaits every branch despite individual failures, and propagates
cancellation top-down. Manager unload drains every live forest;
`drainContinuableDescendants(parents)` drains only below specific host-owned Agents while
unrelated forests stay live. **Durable child Sessions survive process-local teardown.**

Final settlement awaits `ctx.sessions.flush(session)` but **ignores its participation boolean** —
an arbitrary listener cannot prove a persistence backend stored anything. A flush rejection is
logged without failing the Activation.

### What the model sees

`list_agents(scope?)` — `children` (depth-1) or `descendants`. Status comes from the live Agent
registry:

| Status | Meaning |
|---|---|
| `running` | Active driver |
| `idle` | Resident between turns, possibly waiting on agents it started |
| `ready` | Storage only — resumable, **not terminal** |

Only depth-1 children are `send_message` candidates; deeper entries are `interrupt_agent`
candidates only. One-shot session-backed subagents appear in the service result (for UIs) but
are **omitted from the model tool** because they cannot accept `send_message`.

---

## 11. Workflows — model-written orchestration scripts

The seam that lets an agent run a **model-written JavaScript orchestration script** that starts
subagents. One engine per context (`ctx.workflowEngine`) — no named-provider registry.

- **Service:** `dsh-workflow`
- **Provider:** `dsh-workflow-worker-thread` — one `node:worker_threads` worker per run, the
  script's `vm` context inside it
- **Consumer:** `dsh-tool-workflow`

### The request

```ts
interface WorkflowStartRequest {
  script: string              // plain JS body; top-level await allowed; ends with `return <json>`
  meta: WorkflowMeta          // plain JSON DATA, shape-validated BEFORE any script runs
  args?: unknown              // exposed verbatim as the `args` global
  subagentProvider?: string   // engine-wide override; the script cannot observe or change it
  maxTotalAgents?: number     // per-run child ceiling
  parent: Agent               // REQUIRED — every child is attributed to it
  signal?: AbortSignal
}
```

`meta` and `args` are **plain JSON data** — no script text is ever evaluated to obtain them.
Validation rejects loud before anything runs.

### The script DSL

Globals injected into the worker's vm context:

| Global | Purpose |
|---|---|
| `agent(prompt, opts?)` | Start one subagent; returns its result. Options: `label`, `phase`, `schema`, `provider`, `model` |
| `parallel(thunks)` | Run thunks concurrently; each caught failure → `null` |
| `pipeline(items, ...stages)` | Stage items through successive transforms |
| `phase(title)` | Progress narration matched against `meta.phases` |
| `log(...)` | Observer narration |
| `args` | The caller's input, verbatim |

```js
phase("survey")
const findings = await parallel(files.map(f => () => agent(`Audit ${f}`, { schema: FindingSchema })))
phase("synthesize")
return await agent(`Summarize: ${JSON.stringify(findings.filter(Boolean))}`)
```

`meta.phases` is **progress vocabulary only** — `phase()` calls match titles for observers; **no
execution structure is implied.** The graph is whatever the script's control flow does.

### Failure discipline

`WorkflowError.fatal` is the important rule. Hook misuse — bad arguments, an unknown or deferred
`agent()` option, a schema outside the structured-output subset, a tripped cap, a seam start
failure, cancellation — throws with `fatal: true`, and **`parallel()`/`pipeline()` RE-THROW fatal
errors instead of mapping the item to `null`.**

> A typo'd option must kill the script loudly, never dissolve into something that reads as an
> ordinary child failure.

Per-item `null` is reserved for genuine child-run failures and ordinary in-stage script errors.

### Result and lifecycle

```ts
interface WorkflowResult {
  value: unknown                    // script's return value; meaningful only for `completed`
  stopReason: 'completed' | 'cancelled' | 'error'
  error?: string
  agentsStarted: number             // script-side count on graceful settle;
}                                   // host-observed count on termination paths
```

`WorkflowRun.result` **never rejects** — a script failure resolves with `stopReason: 'error'`.
Once cancelled, the run **settles within the engine's bounded grace even if the script never
does** (force-settle `cancelled`, then terminate the worker), so a consumer awaiting `result` is
never wedged. `dispose()` = cancel + bounded settle + child quiescence; it never hangs.

### Observability

All `workflow/*` events are **observe-only emits carrying DATA SNAPSHOTS**. Every payload starts
with `WorkflowRunInfo` (id + meta), **never the live `WorkflowRun`** — a subscriber cannot gain
`cancel`/`dispose`. `workflow/end` deliberately omits the result value. Every listener receives
its own payload clone; every emit is per-listener contained.

The top-level consumer projects display facts into the calling parent Session
(`tool-workflow/run-start`, member start/end paired by `runId + seq`, `run-end` only after
quiescence). **Nested transport calls write no record.** The first append failure disables later
writes for that run, so the log stays a legal continuous prefix.

---

## 12. Ralph — the fresh-agent loop

`ralph({ objective, maxRounds? })` gives **one immutable objective to a sequence of fresh child
agents**. It is the reference demonstration that a specialized orchestration policy is an
ordinary plugin: **no Ralph mode and no fresh-agent loop was added to `agent-loop`.**

Mechanism: a *fixed* workflow script over `ctx.workflowEngine` + `ctx.subagents`.

Each child receives **only**:
- the immutable objective
- its round number and cap
- a shared-workspace-as-authority instruction
- the previous structured handoff

**The workspace is long-term memory.** Parent conversation and prior child sessions are not
seeded. The provider must report `inheritsParentContext: false` and support structured output.

Report schema: `status: continue | complete | blocked`, plus non-empty summary, evidence, next
steps, blocker text. Invalid, missing, or oversized reports **fail the workflow** rather than
being truncated or mistaken for cap exhaustion.

Terminal result: `complete` | `blocked` | `budget-limited`, with the last bounded report and the
round count. The renderer explicitly says **a worker reported the outcome — not independent
certification.**

An ordinary child failure names the failed round and retains the last successful handoff. **Ralph
does not retry.** Cancellation is an error; partial output is never success.

| Config | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | Fresh structured-output provider for every round |
| `maxRounds` | `256` | Default **and** deployment ceiling |
| `maxHandoffChars` | `16384` | Serialized round-report ceiling |
| `maxResultChars` | `16384` | Rendered parent-result ceiling |

The resolved cap is carried as `WorkflowStartRequest.maxTotalAgents`, coordinating the fixed loop
with the engine's total-child backstop. The configured provider rides as
`subagentProvider`, so **the fixed script cannot inspect or change routing** and the ordinary
model-written `workflow` tool gains no provider selector.

---

## 13. Goals — the same-session loop

Where Ralph discards context every round, a **goal** keeps it: the same session iterates toward
an objective across many turns.

```ts
type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'

interface GoalSnapshot extends GoalRef {
  objective: string
  phase: GoalPhase
  blockedReason?: { code: string; message: string }   // present iff blocked
  maxGoalRounds: number
}
```

`GoalRef = { id, revision }` is a **compare-and-set identity** — every accepted durable mutation
increments the revision, so a stale caller loses.

Two separate questions, deliberately not merged:
- **Durable phase** — what happened to the objective
- **Process-local `activation`** — whether a continuation consumer may start another round
  (never persisted)

Every mutation is a durable `goal/change` event carrying either a complete post-mutation snapshot
or a clear tombstone. Only admitted `user/message` events with `GoalMessageSource` advance
`roundsStarted`; **replay rejects non-positive rounds, gaps, stale revisions, stopped phases, and
cap overflow.**

---

## 14. Jobs — background tasks

Generic long-running runtime. `JobId` is `<kind>-N`; **access control relies on owner
authorization, not id secrecy.**

```ts
interface JobKindMap { bash: 'bash'; subagent: 'subagent' }   // merge-extensible
type JobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
```

Division of labor: the runtime finishes preflight (access, cleanup) **before** calling `run()`
and commits with no later failable step. **Producers own execution resources; the runtime owns
identity, access, and lifecycle state.** Producer-specific facts go in `JobSnapshot.detail`.

This is the route a one-shot subagent takes with `run_in_background: true` — generic task tools
own its later status, collection, cancellation, and notices.

---

## 15. Plan mode

Per-agent collaboration state, and the clearest example of "logged state with no live mirror."

`plan/mode` (`{ active: boolean }`) is a **log-only, whole-value-replace** session event: durable
and replayable, **never in the model transcript**. `foldPlanMode(events, end?)` returns the last
logged value, or `false`. Resume, fork, and compaction recover it for free.

**Plan mode is soft guidance.** Sandbox mode and approval policy enforce restrictions
independently; neither reads nor writes plan state.

While active it contributes the `plan:policy` prompt section at order 50. The append point is a
**prepended `agent/pre-step` listener** that calls downstream listeners first and appends only
after they accept the step — so an append failure can never block a turn. A selection made after
a turn's final accepted pre-step stays pending until a later one.

`exit_plan_mode` **stays registered while plan mode is inactive** — entering or leaving changes
only the prompt section, never the request tool catalog (which would break KV-cache prefix
stability). It requires a markdown plan starting with `#`, presents it through the
user-questions seam, and records a *silent* pending exit — so plan guidance remains active for
the rest of the current tool batch.

Keep-planning is a **failed call carrying the user's feedback**, so the model revises and
presents again.

---

## 16. System prompt assembly

```ts
interface PromptSection {
  name: string                                       // duplicate registration throws
  order: number                                      // ascending concatenation
  text: string | ((context: AssembleContext) => string)
}
```

| Order | Convention |
|---|---|
| `-100` | Harness identity |
| negative | Anything else that must precede the persona |
| `0` | Deployment persona |
| `50` | `plan:policy` |
| `100–199` | Tool guidance |

**Tool guidance ships with the tool plugin, never in the deployment persona.** A scoped tool
restriction hides the schema but does *not* remove independently registered guidance — a real
gotcha when restricting tools.

```ts
interface ToolProviderResult {
  schemas: readonly ToolSchema[]        // model-visible set for THIS assembly
  knownNames?: readonly string[]        // pre-restriction universe, for config validation
}
```

`knownNames` exists to distinguish a **configured-name typo** from a **known tool deliberately
hidden in this scope**.

Section text may reference `{{variable}}`s, interpolated later by `renderPrompt`. One effective
`complete` section becomes the sole prompt section after cooperative assembly.

---

## 17. Agent presets and scope layering

A **preset** is an agent-plane Cordis composition (`agent.cordis.yml` + `preset.yml`) mounted
**once per process** under a standing scope. Every session naming it **joins by scope
parentage**.

```yaml
- id: persona
  name: '@gyaani/dsh-persona'
  config:
    text: >-
      You are a coding agent powered by the {{model}} model. Your working directory is {{cwd}}.

- id: skill-filesystem
  name: '@gyaani/dsh-skill-filesystem'
  config:
    customSkillDirs:
      - !!js "…fileURLToPath(new URL('../../skills/', baseUrl))"

- id: tool-skill
  name: '@gyaani/dsh-tool-skill'
```

The plane split is strict:

| Plane | Owns |
|---|---|
| **Host** (`base.cordis.yml` + `web.cordis.yml`) | The registries themselves, sandbox and approval stack, persistence, model route |
| **Preset** (`agent.cordis.yml`) | Persona, tools, skills, prompt sections — everything model-facing |

A service row in a preset **must** sit inside a group carrying an `isolate` realm. Without one it
publishes into the root realm where it is process-global — another preset publishing the same
name collides, and a host reader would resolve one preset's instance for every session.
`dsh-agent-presets` **rejects that at mount.**

### mount vs composeFrom — the subtle one

```ts
mount(agentCtx, id?)              // resolve the preset, ensure its standing mount, parent the scope
composeFrom(agentCtx, parentCtx)  // join the SAME standing composition another agent runs on
```

`composeFrom` is **a bind, not a mount**. The parent's generation is already composed, so the
child gets *that exact instance* — same plugin objects, same tool registrations, same prompt
sections.

Re-resolving the parent's preset by id would re-read the roster, and a composition file edited
since the parent started would hand the child a **different generation** than the one its
parent's history was produced under. A preset deleted since would fail the child outright while
its parent keeps running.

`composeFrom` is also **synchronous with no composition failure mode of its own** — which is
exactly what lets the two in-process subagent drivers compose children inside a synchronous
`setup`.

A parent that joined no preset (rosterless deployment) yields no join and no error: the
model-facing rows sit in the host composition and the child already sees them through the global
layer.

**Discovery is unmemoized** — `list()` and `resolve()` re-read the roots on every call, so a
preset authored while the process runs is visible immediately.

---

## 18. The five looping mechanisms compared

This is the table that answers "which one do I reach for?"

| Mechanism | Loop lives in | Context between iterations | Who decides to continue | Cancellable | Use for |
|---|---|---|---|---|---|
| **Step loop (ReAct)** | `agent-loop` | Full — same session log | The model (emits tool calls or not) | Turn signal | Everything ordinary |
| **Turn loop** | `agent-loop` | Full — same session log | Inbox has pending work | Turn signal | Queued follow-ups |
| **Goal** | `dsh-goal` plugin | Full — same session | Durable phase + round cap + activation | Phase change | Long objectives with memory |
| **Workflow** | Worker-thread script | Whatever the script passes | The script's own control flow | `run.cancel()`, bounded settle | Fan-out, pipelines, DAGs |
| **Ralph** | Fixed workflow script | **Only** the structured handoff + workspace | Child's `status` field or cap | Workflow cancel | Iterative work where context rot is the enemy |

And the delegation options:

| Delegation | Child sees parent history | Result timing | Continuable | Process |
|---|---|---|---|---|
| `subagent` (spawn) | no | foreground await | no | in-process |
| `subagent` (fork) | **yes** (completed turns) | foreground await | no | in-process |
| `subagent` + `run_in_background` | per provider | via Job | no | per provider |
| `subagent` (continuable mode) | no | none — child owns its turns | **yes** | in-process |
| `workflow` `agent()` | no | script awaits | no | per provider |
| `acp` / `dsh-sdk` / `codex` / `claude-code` | no | foreground await | no | subprocess |

**Rules of thumb encoded in the shipped guidance:**
- One or two delegations → plain subagent calls.
- Explicit user ask for orchestration → `workflow`.
- Explicit user ask for a Ralph loop → `ralph`.
- Ordinary long-running objective → same-session goal tools.

---

## 19. Repo-wide type patterns

Two patterns recur everywhere. Learn them once.

### The `…Map → derived-union` pattern

An interface keyed by a discriminant tag, from which the union is derived with `keyof`. Plugins
add variants by **declaration merging** — no edit to the owning package.

```ts
interface ThingMap {
  'a': { kind: 'a' }
  'b': { kind: 'b' }
}
type ThingKind = keyof ThingMap          // 'a' | 'b'
type Thing = ThingMap[keyof ThingMap]    // the discriminated union

declare module '@gyaani/dsh-llm' {
  interface ThingMap { 'c': { kind: 'c' } }
}
```

Six canonical maps: `ContentBlockMap`, `MessageSourceMap`, `FinishReasonMap` (dsh-llm);
`TurnTriggerMap`, `TurnEndReasonMap`, `SessionEventMap` (dsh-session). Plus `JobKindMap`,
`ToolErrorInfo`, and others in capability packages.

Convention: **`switch` on the tag, never chained `if`s** — each arm narrows, and a typo'd tag
fails to compile.

### Branded IDs

```ts
type Branded<B extends string> = string & { readonly [BRAND]: B }
```

Structurally strings, non-interchangeable at the type level. A `SessionId` cannot be passed where
a `CallId` is expected. Construction goes through a per-type factory; comparison, logging, and
JSON behave as ordinary strings.

`Branded` lives in a **type-only package with no runtime code and no harness dependency**, so any
package can brand its own ids without depending on an unrelated capability package.

---

## 20. Porting notes

If you are rebuilding this architecture elsewhere, these are the decisions that actually carry
the weight — in rough order of leverage.

### Must-haves

1. **Derive history from an append-only log.** Do not maintain a message array beside the log.
   Fork, resume, compaction, plan mode, and goal replay all become nearly free consequences.
2. **`turn` and `step` as durable, nested, always-balanced events.** Every other durable event is
   turn-enclosed. This is what makes a seed prefix valid and replay checkable.
3. **The step returns `null` to continue.** Keep the ReAct signal in one place.
4. **One driver, capabilities as plugins.** The moment a "Ralph mode" or "plan mode" branch
   appears inside your loop, the design is lost.
5. **Monotonic guards with no `allow` result.** Policy that can only reduce permission is
   order-independent and auditable. Everything else is a footgun.
6. **Arguments are immutable after logging.** History, audit, UI, and execution must agree.
7. **Fail loud on missing capability.** A provider that quietly ignores `outputSchema` produces
   bugs no one can find.

### High-leverage details people miss

- **Sticky `max-tokens`.** A later completed step must not downgrade the turn outcome.
- **Reclassify tool modes before start**, so registry changes affect unstarted calls.
- **Synthetic error results for aborted-but-unstarted calls**, or replay breaks.
- **A `presentCall` that is a pure function of args** — never ask the engine to re-parse.
- **`knownNames` beside `schemas`**, to tell a typo from a deliberate hide.
- **Publishing at inbox acceptance**, not at turn start — the caller's signal owns admission only.
- **Ignore the flush participation boolean.** A listener cannot prove a backend stored anything.
- **Clone every observe-only event payload**, and contain every listener.
- **Bounded settle on cancel.** A consumer awaiting a result must never be wedged by a stuck
  script.

### Deliberate non-goals in this design

- **Agent scope is not a security boundary.** `toolFilter` changes visibility, not authority.
- **`MessageSource` is attribution, not authorization.** Authority comes from an exact live Agent
  object or a durable parent address.
- **Cancellation cause is not durable.** `turn/end` records only `{ kind: 'aborted' }`.
- **Canonical tool values are not persisted.** Replay reproduces presentation, not intermediates.
- **Phases imply no execution structure.** They are progress vocabulary for observers.

---

## Source map

| Concern | Path |
|---|---|
| Agent interface, registry, events | `packages/core/agent/src/{index,types}.ts` |
| The loop | `packages/core/agent-loop/src/agent.ts` |
| Tool scheduling | `packages/core/agent-loop/src/tool-calls.ts` |
| Tool registry and pipeline | `packages/core/tools/src/index.ts` |
| Session log | `packages/core/session/` |
| Prompt assembly | `packages/core/system-prompt/src/index.ts` |
| Scope primitive | `packages/core/scope/` |
| Subagent seam | `packages/subagent/subagent/src/{types,index,continuation}.ts` |
| Subagent providers | `packages/subagent/subagent-*/` |
| Workflow seam | `packages/workflow/workflow/src/{types,runtime-types}.ts` |
| Workflow engine | `packages/workflow/workflow-worker-thread/src/{runtime,host,meta,protocol}.ts` |
| Ralph | `packages/workflow/tool-ralph/` |
| Skills | `packages/skill/{skill,skill-filesystem,tool-skill}/src/index.ts` |
| Goals | `packages/goal/goal/src/types.ts` |
| Jobs | `packages/jobs/jobs/src/types.ts` |
| Plan mode | `packages/plan/plan-mode/src/index.ts` |
| Presets | `apps/cli/config/agent-presets/*/agent.cordis.yml` |

**Subsystem docs** (`docs/subsystems/`) are the authoritative prose: `core.md`, `tools.md`,
`session.md`, `subagent.md`, `workflow.md`, `skills.md`, `goal.md`, `plan.md`, `jobs.md`,
`scope.md`, `system-prompt.md`, `compaction.md`, `commands.md`.

**Design rationale** lives in `.agents/notes/implemented/` — every non-obvious decision above has
a dated note explaining what was rejected and why.
