import { describe, expect, test } from 'bun:test'
import { anyRole, createAuthz } from './authz'
import { actor } from './test-utils'

describe('can()', () => {
  test('applies the rule defined for the action', () => {
    const authz = createAuthz()
    authz.define('settings.update', anyRole(['owner']))

    expect(authz.can(actor('owner'), 'settings.update')).toBe(true)
    expect(authz.can(actor('staff'), 'settings.update')).toBe(false)
  })

  test('denies anonymous actors and actions without a rule', () => {
    const authz = createAuthz()
    authz.define('x', () => true)

    expect(authz.can(null, 'x')).toBe(false)
    expect(authz.can(actor('owner'), 'not.defined')).toBe(false)
  })

  test('passes the resource to the rule', () => {
    const authz = createAuthz()
    authz.define<{ ownerId: string }>('member.view', (a, m) => m.ownerId === a.accountId)

    expect(authz.can(actor('holder'), 'member.view', { ownerId: 'acc-holder' })).toBe(true)
    expect(authz.can(actor('holder'), 'member.view', { ownerId: 'someone-else' })).toBe(false)
  })

  test('refuses a second rule for the same action', () => {
    const authz = createAuthz()
    authz.define('x', () => true)
    expect(() => authz.define('x', () => false)).toThrow('already defined')
  })
})
