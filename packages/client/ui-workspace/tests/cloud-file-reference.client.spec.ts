import { describe, expect, it } from 'vitest'
import {
  CLOUD_FILE_REFERENCE_SOURCE, cloudFileReference, cloudFileReferenceSource,
} from '../src/client/cloud-file-reference.ts'

describe('cloud file composer references', () => {
  it('keeps the staged path out of the visible chip and supplies it to the agent at send time', async () => {
    const reference = cloudFileReference('summary.pdf', '.dsh-cloud/reports/summary.pdf')
    expect(reference).toEqual({
      source: CLOUD_FILE_REFERENCE_SOURCE,
      ref: '.dsh-cloud/reports/summary.pdf',
      label: 'summary.pdf',
      clipboardText: '.dsh-cloud/reports/summary.pdf',
    })
    await expect(cloudFileReferenceSource.codec!.serialize(reference.ref, new AbortController().signal))
      .resolves.toBe('Use the staged workspace file at .dsh-cloud/reports/summary.pdf. Inspect it with workspace tools before responding.')
  })
})
