import { describe, expect, test } from 'bun:test'
import { formatMemberNo } from './members'

describe('formatMemberNo', () => {
  test('pads to 4 digits and grows past them', () => {
    expect(formatMemberNo(1)).toBe('GSA-0001')
    expect(formatMemberNo(42)).toBe('GSA-0042')
    expect(formatMemberNo(12345)).toBe('GSA-12345')
  })
})
