import type { WorkbenchConfig } from '@gyaani/dsh-client-access/client'

declare global {
  /** Build-validated deployment configuration embedded by Vite. */
  const __WORKBENCH_CONFIG__: WorkbenchConfig
}

export {}
