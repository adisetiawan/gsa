import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createIdentityService } from '../modules/identity/service'
import { FakeClock } from '../platform/clock'
import type { DbHandle } from '../platform/db'
import { createTestDb, TEST_ARGON2 } from '../platform/test-utils'
import { type Ask, createOwner } from './create-owner'

let h: DbHandle
let identity: ReturnType<typeof createIdentityService>
beforeEach(() => {
  h = createTestDb()
  identity = createIdentityService({ db: h.db, clock: new FakeClock(), argon2: TEST_ARGON2 })
})
afterEach(() => h.close())

/** Answers prompts in order and records which were secret. */
const answers = (...replies: string[]) => {
  const asked: { question: string; secret: boolean }[] = []
  const ask: Ask = async (question, options) => {
    asked.push({ question, secret: Boolean(options?.secret) })
    const reply = replies.shift()
    if (reply === undefined) throw new Error(`unexpected prompt: ${question}`)
    return reply
  }
  return { ask, asked }
}
const quiet = () => {}

describe('create-owner', () => {
  test('creates an owner who can sign in; the PIN is asked twice, hidden', async () => {
    const { ask, asked } = answers('1234', '1234')

    const owner = await createOwner(identity, ['0812-3456-7890', '--name', 'Ibu Rina'], ask, quiet)

    expect(owner).toMatchObject({ phone: '+6281234567890', name: 'Ibu Rina', roles: ['owner'] })
    expect(asked.every((a) => a.secret)).toBe(true)
    const { account } = await identity.login({ phone: '081234567890', pin: '1234', ip: 'x' })
    expect(account.roles).toEqual(['owner'])
  })

  test('asks for the name when it is not given', async () => {
    const { ask, asked } = answers('Ibu Rina', '1234', '1234')
    expect((await createOwner(identity, ['+6281234567890'], ask, quiet))?.name).toBe('Ibu Rina')
    expect(asked[0]).toEqual({ question: 'Owner name: ', secret: false })
  })

  test('an existing Account gains the owner role and keeps its PIN', async () => {
    await identity.createAccount({
      phone: '+6281234567890',
      name: 'Coach',
      roles: ['coach'],
      pin: '1111',
    })
    const { ask, asked } = answers()

    const owner = await createOwner(identity, ['+6281234567890'], ask, quiet)

    expect(owner?.roles).toEqual(['coach', 'owner'])
    expect(asked).toEqual([])
    expect(
      (await identity.login({ phone: '+6281234567890', pin: '1111', ip: 'x' })).account.id,
    ).toBe(owner?.id ?? 'missing')
  })

  test('an existing Account without a PIN is asked for one', async () => {
    await identity.createAccount({ phone: '+6281234567890', name: 'Invited', roles: [] })
    await createOwner(identity, ['+6281234567890'], answers('4321', '4321').ask, quiet)
    expect(identity.hasPin(identity.findByPhone('+6281234567890')?.id ?? '')).toBe(true)
  })

  test.each<[string[], string[], string]>([
    [[], [], 'Usage'],
    [['nope'], [], 'Not a valid phone number'],
    [['+6281234567890', '--name', 'A'], ['12345'], '4 digits'],
    [['+6281234567890', '--name', 'A'], ['1234', '4321'], 'do not match'],
  ])('refuses %j with %j', async (argv, replies, message) => {
    await expect(createOwner(identity, argv, answers(...replies).ask, quiet)).rejects.toThrow(
      message,
    )
    expect(identity.findByPhone('+6281234567890')).toBeNull()
  })

  test('--reset-pin replaces the PIN of an existing Account and ends its sessions', async () => {
    const coach = await identity.createAccount({
      phone: '+6281234567890',
      name: 'Coach',
      roles: ['owner'],
      pin: '1111',
    })
    const { token } = await identity.login({ phone: '+6281234567890', pin: '1111', ip: 'x' })
    const { ask, asked } = answers('2222', '2222')

    await createOwner(identity, ['+6281234567890', '--reset-pin'], ask, quiet)

    expect(asked.every((a) => a.secret)).toBe(true)
    expect(identity.authenticate(token)).toBeNull()
    expect(
      (await identity.login({ phone: '+6281234567890', pin: '2222', ip: 'x' })).account.id,
    ).toBe(coach.id)
  })
})
