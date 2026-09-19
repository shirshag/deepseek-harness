/**
 * The trigger that makes the route set follow the Workbench session.
 *
 * Publishing is driven by access state rather than by a timer or a UI action:
 * a user who has just signed in must find the picker already populated, and a
 * user who has signed out must not leave their routes registered for whoever
 * signs in next on the same install.
 * @module @gyaani/dsh-client-managed-models/client/auto-refresh
 */

import type { ManagedModelsService } from './types.ts'

/** The access-service surface this trigger observes. */
export interface AutoRefreshAccessSource {
  /** The cached immutable state reference; identity changes on replacement. */
  getSnapshot(): { readonly status: string }
  /** Subscribe to state replacement. */
  subscribe(listener: () => void): () => void
}

/** Report a failed publish. Nothing here retries: the next state change does. */
export type AutoRefreshErrorSink = (error: unknown) => void

/**
 * Publish the admin route set whenever the Workbench session becomes ready,
 * and revoke it when the session ends.
 *
 * `loading` and `retryable-error` deliberately do nothing. Both are transient
 * states the access service resolves on its own, and revoking on either would
 * empty the picker during an ordinary token refresh.
 *
 * Work is serialized through one promise chain, so a sign-out arriving while a
 * publish is still in flight revokes after it rather than racing it — the
 * reverse order would leave the previous user's routes registered.
 * @param access - the Workbench access service to observe.
 * @param models - the provider to publish through.
 * @param onError - receives a failed publish or revoke.
 * @returns the disposer: unsubscribes and abandons any in-flight publish.
 */
export function startAutoRefresh(
  access: AutoRefreshAccessSource,
  models: ManagedModelsService,
  onError: AutoRefreshErrorSink,
): () => void {
  // Snapshot identity, not status, is what distinguishes one signed-in session
  // from the next: a user switch replaces a `ready` state with another `ready`
  // state, and comparing statuses alone would leave the first user's routes
  // registered for the second.
  let published: unknown
  let queue: Promise<void> = Promise.resolve()
  let disposed = false
  const controller = new AbortController()

  const enqueue = (work: () => Promise<unknown>): void => {
    queue = queue.then(async () => {
      if (disposed) return
      try {
        await work()
      } catch (error) {
        onError(error)
      }
    })
  }

  const react = (): void => {
    const state = access.getSnapshot()
    if (state.status === 'ready') {
      if (state === published) return
      published = state
      enqueue(() => models.refresh(controller.signal))
      return
    }
    if (state.status === 'unauthorized' && published !== undefined) {
      published = undefined
      enqueue(() => models.signOut())
    }
  }

  const unsubscribe = access.subscribe(react)
  // The session is often already ready by the time this plugin mounts, and no
  // further state replacement would follow to announce it.
  react()

  return () => {
    disposed = true
    unsubscribe()
    controller.abort()
  }
}
