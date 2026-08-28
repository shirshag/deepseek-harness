import { describe, expect, it } from 'vitest'
import { directoryPrefix, objectKey, rootRelative } from '../src/paths.ts'

describe('objectKey', () => {
  it('joins caller paths under the configured scope', () => {
    expect(objectKey('data/reports', '2026/q1.csv')).toBe('data/reports/2026/q1.csv')
    expect(objectKey('', 'a/b.txt')).toBe('a/b.txt')
    expect(objectKey('/lead/slash/', 'x.txt')).toBe('lead/slash/x.txt')
  })

  it('rejects empty results', () => {
    expect(() => objectKey('', '')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
    expect(() => objectKey('scope', '/')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
  })

  it('rejects backslash separators', () => {
    expect(() => objectKey('', 'a\\b.txt')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
  })

  it('rejects traversal segments', () => {
    expect(() => objectKey('', '../escape.txt')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
    expect(() => objectKey('', 'a/./b')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
  })
})

describe('directoryPrefix', () => {
  it('returns an empty prefix for the scoped root', () => {
    expect(directoryPrefix('', '')).toBe('')
    expect(directoryPrefix('scope', '')).toBe('scope/')
    expect(directoryPrefix('scope', 'sub')).toBe('scope/sub/')
    expect(directoryPrefix('scope', 'sub/inner/')).toBe('scope/sub/inner/')
  })

  it('rejects traversal in directory paths too', () => {
    expect(() => directoryPrefix('', '..')).toThrow(expect.objectContaining({ code: 'BLOB_INVALID_PATH' }))
  })
})

describe('rootRelative', () => {
  it('passes names through without a scope', () => {
    expect(rootRelative('', 'container/a.txt')).toBe('container/a.txt')
  })

  it('strips the configured scope from backend-reported names', () => {
    expect(rootRelative('data/', 'data/reports/q1.csv')).toBe('reports/q1.csv')
    expect(rootRelative('data', 'data/sub/')).toBe('sub/')
  })

  it('fails loud when a backend name escapes the scope', () => {
    expect(() => rootRelative('data/', 'elsewhere/a.txt'))
      .toThrow(expect.objectContaining({ code: 'BLOB_PROVIDER_ERROR' }))
  })
})
