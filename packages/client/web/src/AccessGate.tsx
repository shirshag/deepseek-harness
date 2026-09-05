/** Full-application gate for verified effective access. */

import { useCallback, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { WorkbenchAccessService } from '@gyaani/dsh-client-access/client'
import css from './AccessGate.module.css'

/** Access-gate inputs. */
export interface AccessGateProps {
  /** Observable access bootstrap service. */
  access: WorkbenchAccessService
  /** Protected application tree. */
  children: ReactNode
}

/** Render protected UI only after the current token generation is verified. */
export function AccessGate({ access, children }: AccessGateProps) {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const getSnapshot = useCallback(() => access.getSnapshot(), [access])
  const state = useSyncExternalStore(subscribe, getSnapshot)
  if (state.status === 'ready') return <>{children}</>
  if (state.status === 'retryable-error') {
    return (
      <main className={css.root}>
        <div className={css.card} role="alert">
          <div className={css.title}>Workbench could not verify access</div>
          <div>{state.message}</div>
          <button className={css.retry} type="button" onClick={() => { void access.retryEffectiveAccess() }}>Retry</button>
        </div>
      </main>
    )
  }
  return <main className={css.root}><div className={css.card}>Verifying Workbench access…</div></main>
}
