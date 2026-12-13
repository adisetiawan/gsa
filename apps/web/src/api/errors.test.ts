import { describe, expect, test } from 'vitest'
import { errorCode, errorField, errorPath } from './errors'

describe('API error helpers', () => {
  const failure = (value: unknown) => ({ value })

  test('the first validation issue’s path, and its first field', () => {
    const many = failure({
      code: 'validation_failed',
      details: [
        { path: '/lines/2/amount', message: 'x' },
        { path: '/dueDate', message: 'y' },
      ],
    })
    expect(errorPath(many)).toBe('/lines/2/amount')
    expect(errorField(many)).toBe('lines')
    expect(errorCode(many)).toBe('validation_failed')
  })

  test('nothing to point at', () => {
    for (const value of [
      undefined,
      'text',
      { code: 'x' },
      { details: 'no' },
      { details: [] },
      { details: [{ path: 3 }] },
    ]) {
      expect(errorPath(failure(value))).toBeUndefined()
      expect(errorField(failure(value))).toBeUndefined()
    }
    expect(errorPath(null)).toBeUndefined()
    expect(errorCode(failure({ message: 'x' }))).toBeUndefined()
  })
})
