import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createAuditLog, redact } from './audit'
import { FakeClock } from './clock'
import type { DbHandle } from './db'
import { createTestDb } from './test-utils'

describe('redact', () => {
  test('hides secret-looking keys at any depth', () => {
    expect(
      redact({
        phone: '+62812',
        pin: '1234',
        nested: [{ otpCode: '999999', apiToken: 't', name: 'A' }],
        code: '1',
      }),
    ).toEqual({
      phone: '+62812',
      pin: '[redacted]',
      nested: [{ otpCode: '[redacted]', apiToken: '[redacted]', name: 'A' }],
      code: '[redacted]',
    })
  })

  test('hides medical notes', () => {
    expect(redact({ input: { name: 'Nadia', medicalNotes: 'Asma' } })).toEqual({
      input: { name: 'Nadia', medicalNotes: '[redacted]' },
    })
  })

  test('an uploaded file is recorded by type and size, never its bytes', () => {
    const file = new File([new Uint8Array(1234)], 'me.jpg', { type: 'image/jpeg' })
    expect(redact({ id: 'm1', file })).toEqual({
      id: 'm1',
      file: { type: 'image/jpeg', bytes: 1234 },
    })
  })

  test('keeps keys that merely contain "code"', () => {
    expect(redact({ currencyCode: 'IDR' })).toEqual({ currencyCode: 'IDR' })
  })
})

describe('audit log', () => {
  let h: DbHandle
  beforeEach(() => {
    h = createTestDb()
  })
  afterEach(() => h.close())

  test('records an entry with the clock time and a redacted summary', () => {
    const audit = createAuditLog(h.db, new FakeClock('2026-03-01T10:00:00.000Z'))
    audit.record({
      actorAccountId: 'acc-1',
      source: 'mcp',
      action: 'identity.resetPin',
      entityType: 'account',
      entityId: 'acc-2',
      status: 'ok',
      summary: { input: { newPin: '4321' } },
    })

    expect(audit.recent()).toEqual([
      {
        id: 1,
        at: '2026-03-01T10:00:00.000Z',
        actorAccountId: 'acc-1',
        source: 'mcp',
        apiTokenId: null, // the operation registry sets it for MCP calls
        action: 'identity.resetPin',
        entityType: 'account',
        entityId: 'acc-2',
        status: 'ok',
        errorCode: null,
        summary: { input: { newPin: '[redacted]' } },
      },
    ])
  })
})
