/**
 * Decoding of the two admin endpoints, driven by bodies shaped exactly as the
 * staging backend answers them.
 */

import { describe, expect, it } from 'vitest'
import { decodeModelList, decodeModelUsage } from '@gyaani/dsh-client-managed-models/client'

/** One `/v1/model-list` body, field for field as staging returns it. */
const MODEL_LIST = {
  success: true,
  message: 'LLM model list retrieved',
  data: {
    models: [{
      id: 'gyaani-fast',
      display_name: 'Gyaani Fast',
      description: 'General purpose, low latency',
      connection: 'AbYlhcQu7niP8oq72LpCWO8=',
      connection_expires_at: 1789707751090,
      context_window: 1000000,
      max_output_tokens: 8192,
      input_modalities: ['text'],
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
        default_effort: 'high',
      },
      sort_order: 10,
      enabled: true,
    }],
  },
}

/** One `/v1/model-usage` body, including the uuid row staging returns. */
const MODEL_USAGE = {
  success: true,
  message: 'LLM model usage retrieved',
  data: {
    models: [
      {
        id: 'e07a267a-50c4-4887-99c7-637866f789c4',
        token_limit: 0,
        used_tokens: 0,
        remaining_tokens: 0,
        period_end: '2026-10-01T00:00:00Z',
      },
      {
        id: 'gyaani-fast',
        token_limit: 5000000,
        used_tokens: 244857,
        remaining_tokens: 4755143,
        period_end: '2026-10-01T00:00:00Z',
      },
    ],
  },
}

describe('decodeModelList', () => {
  it('decodes a staging row, forwarding the sealed blob verbatim', () => {
    const [row] = decodeModelList(MODEL_LIST)
    expect(row).toEqual({
      id: 'gyaani-fast',
      display_name: 'Gyaani Fast',
      description: 'General purpose, low latency',
      connection: 'AbYlhcQu7niP8oq72LpCWO8=',
      connection_expires_at: 1789707751090,
      context_window: 1000000,
      max_output_tokens: 8192,
      input_modalities: ['text'],
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
        default_effort: 'high',
      },
      sort_order: 10,
      enabled: true,
    })
  })

  it('keeps the backend spelling rather than translating it', () => {
    const [row] = decodeModelList(MODEL_LIST)
    // snake_case travels all the way to the host, so the contract has one
    // spelling and the host validates what the backend actually sent.
    expect(Object.keys(row ?? {})).toEqual(expect.arrayContaining(['context_window', 'max_output_tokens']))
  })

  it('omits absent optional fields rather than filling them in', () => {
    const [row] = decodeModelList({
      success: true,
      data: { models: [{ id: 'bare', connection: 'x', context_window: 1, max_output_tokens: 1 }] },
    })
    expect(row).toEqual({ id: 'bare', connection: 'x', context_window: 1, max_output_tokens: 1 })
  })

  it('refuses a body whose success is not literally true', () => {
    expect(() => decodeModelList({
      success: false,
      code: 'MODEL_CONNECTION_UNAVAILABLE',
      message: 'A configured LLM model connection is unavailable',
    })).toThrow(/reported failure: A configured LLM model connection is unavailable/)
  })

  it('refuses a body with no data or no models array', () => {
    expect(() => decodeModelList({ success: true })).toThrow(/without a data object/)
    expect(() => decodeModelList({ success: true, data: {} })).toThrow(/without a models array/)
    expect(() => decodeModelList('nope')).toThrow(/did not answer with a JSON object/)
  })

  it.each(['id', 'connection'] as const)('refuses a row with no %s', (field) => {
    const models = [{ id: 'a', connection: 'x', context_window: 1, max_output_tokens: 1, [field]: '' }]
    expect(() => decodeModelList({ success: true, data: { models } }))
      .toThrow(new RegExp(`no usable "${field}"`))
  })

  it.each(['context_window', 'max_output_tokens'] as const)('refuses a row with no %s', (field) => {
    const models = [{ id: 'a', connection: 'x', context_window: 1, max_output_tokens: 1, [field]: 0 }]
    expect(() => decodeModelList({ success: true, data: { models } }))
      .toThrow(new RegExp(`route "a" has no usable "${field}"`))
  })

  it('refuses a reasoning block with no efforts array', () => {
    const models = [{ id: 'a', connection: 'x', context_window: 1, max_output_tokens: 1, reasoning: {} }]
    expect(() => decodeModelList({ success: true, data: { models } }))
      .toThrow(/route "a" has a reasoning block with no efforts array/)
  })
})

describe('decodeModelUsage', () => {
  it('decodes every published row, including one with no matching route', () => {
    expect(decodeModelUsage(MODEL_USAGE)).toEqual([
      {
        id: 'e07a267a-50c4-4887-99c7-637866f789c4',
        tokenLimit: 0,
        usedTokens: 0,
        remainingTokens: 0,
        periodEnd: '2026-10-01T00:00:00Z',
      },
      {
        id: 'gyaani-fast',
        tokenLimit: 5000000,
        usedTokens: 244857,
        remainingTokens: 4755143,
        periodEnd: '2026-10-01T00:00:00Z',
      },
    ])
  })

  it('takes remaining_tokens as published rather than recomputing it', () => {
    // Deliberately inconsistent arithmetic: the server figure is authoritative
    // and a locally derived one would disagree with the admin console.
    const [row] = decodeModelUsage({
      success: true,
      data: { models: [{ id: 'a', token_limit: 100, used_tokens: 10, remaining_tokens: 55 }] },
    })
    expect(row?.remainingTokens).toBe(55)
  })

  it('refuses a failure envelope', () => {
    expect(() => decodeModelUsage({ success: false, message: 'nope' })).toThrow(/reported failure: nope/)
  })
})
