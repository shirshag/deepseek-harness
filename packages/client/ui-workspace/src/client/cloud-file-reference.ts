/** Cloud-file composer references and their prompt serialization. */

import type { InputTriggerSource, ReferenceInsert } from '@gyaani/dsh-client-ui-input-trigger/client'

/** Stable input-trigger source name for workspace-staged cloud files. */
export const CLOUD_FILE_REFERENCE_SOURCE = 'cloud-file'

/** Build the structured composer reference for one staged cloud file. */
export function cloudFileReference(label: string, path: string): ReferenceInsert {
  return {
    source: CLOUD_FILE_REFERENCE_SOURCE,
    ref: path,
    label,
    clipboardText: path,
  }
}

/** Serialize staged cloud files into the model-visible workspace instruction. */
export const cloudFileReferenceSource: InputTriggerSource = {
  trigger: '@',
  name: CLOUD_FILE_REFERENCE_SOURCE,
  candidates: () => Promise.resolve([]),
  onPick: () => undefined,
  codec: {
    clipboardText: path => path,
    serialize: path => Promise.resolve(`Use the staged workspace file at ${path}. Inspect it with workspace tools before responding.`),
  },
}
