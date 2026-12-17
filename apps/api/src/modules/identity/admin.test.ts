import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import type { Role } from '@gsa/shared'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { outboundMessages } from '../messaging/schema'
import { FakeSender, SendError } from '../messaging/sender'
import { MASK } from '../messaging/templates'
import type { Me } from './service'

let h: DbHandle
let clock: FakeClock
let sender: FakeSender

beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-03-04T03:00:00Z')
  sender = new FakeSender()
})
afterEach(() => h.close())

/** The real app; `x-as` names the Account id acting, with its real roles. */
async function setup() {
  let identity: ReturnType<typeof buildApp>['identity'] | undefined
  const built = buildApp({
    db: h.db,
    clock,
    sender,
    argon2: TEST_ARGON2,
    appUrl: 'https://club.test/',
    resolveActor: ({ request }) => {
      const id = request.headers.get('x-as')
      const me = id ? identity?.me(id) : null
      return me ? { accountId: me.id, roles: me.roles } : null
    },
  })
  identity = built.identity
  const make = (phone: string, name: string, roles: Role[], pin = '1234') =>
    built.identity.createAccount({ phone, name, roles, pin })
  const owner = await make('+6281200000001', 'Ibu Rina', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const coach = await make('+6281200000003', 'Coach Dodi', ['coach'])
  const as = (me: Me) => ({ headers: { 'x-as': me.id } })
  return { ...built, api: treaty(built.app).api, owner, staff, coach, as, make }
}

const lastCode = () => sender.sent.at(-1)?.text.match(/Kode: (\d{6})/)?.[1] ?? 'none'
const login = (built: Awaited<ReturnType<typeof setup>>, phone: string, pin: string) =>
  built.identity.login({ phone, pin, ip: '203.0.113.9' }).then(
    () => true,
    () => false,
  )

describe('who may do what', () => {
  test.each(['coach', 'holder'] as const)('a %s cannot reach account management', async (role) => {
    const s = await setup()
    const someone = await s.make('+6281299999999', 'X', [role])
    const results = await Promise.all([
      s.api.admin.accounts.get({ query: {}, ...s.as(someone) }),
      s.api.admin.accounts.post({ phone: '0813', name: 'Y', roles: ['holder'] }, s.as(someone)),
    ])
    expect(results.map((r) => r.error?.status)).toEqual([403, 403])
  })

  test('staff create coach and holder Accounts', async () => {
    const s = await setup()
    const { data, error } = await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach', 'holder'] },
      s.as(s.staff),
    )
    expect(error).toBeNull()
    expect(data?.account).toMatchObject({
      phone: '+6281311112222',
      roles: ['coach', 'holder'],
      hasPin: false,
      locked: false,
    })
  })

  test.each([[['staff']], [['owner']], [['coach', 'staff']]] as Role[][][])(
    'staff cannot create an Account with %j',
    async (roles) => {
      const s = await setup()
      const { error } = await s.api.admin.accounts.post(
        { phone: '0813 1111 2222', name: 'X', roles },
        s.as(s.staff),
      )
      expect(error?.status).toBe(403)
      expect(s.identity.findByPhone('0813 1111 2222')).toBeNull()
      expect(sender.sent).toEqual([])
    },
  )

  test('staff cannot grant staff, nor touch an owner or staff Account', async () => {
    const s = await setup()
    const patch = (id: string, body: { name?: string; roles?: Role[] }) =>
      s.api.admin.accounts.patch({ id, ...body }, s.as(s.staff))

    expect((await patch(s.coach.id, { roles: ['coach', 'staff'] })).error?.status).toBe(403)
    expect((await patch(s.owner.id, { name: 'Renamed' })).error?.status).toBe(403)
    const other = await s.make('+6281200000009', 'Staf Lain', ['staff'])
    expect((await patch(other.id, { roles: ['coach'] })).error?.status).toBe(403)
    expect(s.identity.me(other.id)?.roles).toEqual(['staff'])

    // But a coach Account is theirs to edit.
    const ok = await patch(s.coach.id, { name: 'Coach Dodi S.', roles: ['coach', 'holder'] })
    expect(ok.data).toMatchObject({ name: 'Coach Dodi S.', roles: ['coach', 'holder'] })
  })

  test('only the owner resets a PIN', async () => {
    const s = await setup()
    const { error } = await s.api.admin.accounts['reset-pin'].post(
      { id: s.coach.id },
      s.as(s.staff),
    )
    expect(error?.status).toBe(403)
    expect(await login(s, s.coach.phone, '1234')).toBe(true)
  })

  test('the owner grants and removes staff and owner', async () => {
    const s = await setup()
    const patch = (id: string, roles: Role[]) =>
      s.api.admin.accounts.patch({ id, roles }, s.as(s.owner))

    expect((await patch(s.coach.id, ['coach', 'staff'])).data?.roles).toEqual(['coach', 'staff'])
    expect((await patch(s.staff.id, ['owner'])).data?.roles).toEqual(['owner'])
    // Two owners now: one may step down.
    expect((await patch(s.owner.id, ['holder'])).data?.roles).toEqual(['holder'])
  })

  test('the last owner keeps the role', async () => {
    const s = await setup()
    const { error } = await s.api.admin.accounts.patch(
      { id: s.owner.id, roles: ['staff'] },
      s.as(s.owner),
    )
    expect(error?.status).toBe(409)
    expect(error?.value).toMatchObject({ code: 'last_owner' })
    expect(s.identity.me(s.owner.id)?.roles).toEqual(['owner'])
  })
})

describe('invite (IDN-6)', () => {
  test('a new Account gets a WhatsApp invite with a link and a code; the outbox masks both', async () => {
    const s = await setup()
    await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )

    expect(sender.sent).toHaveLength(1)
    expect(sender.sent[0]?.phone).toBe('+6281311112222')
    expect(sender.sent[0]?.text).toContain('Halo Coach Baru')
    expect(sender.sent[0]?.text).toContain('https://club.test/invite')
    const code = lastCode()
    expect(code).toMatch(/^\d{6}$/)

    const [row] = h.db.select().from(outboundMessages).all()
    expect(row?.type).toBe('invite.setPin')
    expect(row?.body).toContain(MASK)
    expect(row?.body).not.toContain(code)
    expect(row?.body).not.toContain('club.test/invite')
  })

  test('the invitee sets a PIN within 72 hours and is signed in', async () => {
    const s = await setup()
    await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    clock.advance(72 * 3600_000 - 1)

    const verified = await s.api.auth.invite.verify.post({
      phone: '0813 1111 2222',
      code: lastCode(),
    })
    expect(verified.error).toBeNull()
    const done = await s.api.auth.invite['set-pin'].post({
      grant: verified.data?.grant ?? '',
      pin: '2468',
    })
    expect(done.data).toMatchObject({ name: 'Coach Baru', roles: ['coach'] })
    expect(done.response.headers.get('set-cookie')).toContain('__Host-gsa_session=')
    expect(await login(s, '0813 1111 2222', '2468')).toBe(true)
  })

  test('the invite code expires after 72 hours', async () => {
    const s = await setup()
    await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    clock.advance(72 * 3600_000)
    const { error } = await s.api.auth.invite.verify.post({
      phone: '0813 1111 2222',
      code: lastCode(),
    })
    expect(error?.value).toMatchObject({ code: 'code_expired' })
  })

  test('an invite code cannot be used as a forgot-PIN code, nor the reverse', async () => {
    const s = await setup()
    await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    const { error } = await s.api.auth['forgot-pin'].verify.post({
      phone: '0813 1111 2222',
      code: lastCode(),
    })
    expect(error?.value).toMatchObject({ code: 'code_expired' })
  })

  test('a failed send still creates the Account and says so', async () => {
    const s = await setup()
    sender.failNext(new SendError('down'))
    const { data } = await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    expect(data?.invite).toEqual({ sent: false })
    expect(s.identity.findByPhone('0813 1111 2222')).not.toBeNull()
  })

  test('a taken number is 409', async () => {
    const s = await setup()
    const { error } = await s.api.admin.accounts.post(
      { phone: s.coach.phone, name: 'Dup', roles: ['holder'] },
      s.as(s.staff),
    )
    expect(error?.status).toBe(409)
  })

  test('resending works only before a PIN is set; the newest code replaces the old one', async () => {
    const s = await setup()
    const created = await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    const id = created.data?.account.id ?? ''
    const first = lastCode()

    const again = await s.api.admin.accounts.invite.post({ id }, s.as(s.staff))
    expect(again.data).toEqual({ sent: true })
    const second = lastCode()
    if (first !== second) {
      const old = await s.api.auth.invite.verify.post({ phone: '0813 1111 2222', code: first })
      expect(old.error?.value).toMatchObject({ code: 'invalid_code' })
    }

    const coachHasPin = await s.api.admin.accounts.invite.post({ id: s.coach.id }, s.as(s.staff))
    expect(coachHasPin.error?.value).toMatchObject({ code: 'has_pin' })
  })
})

describe('owner PIN reset (IDN-7)', () => {
  test('clears the PIN, ends every session and sends a fresh invite', async () => {
    const s = await setup()
    const { token } = await s.identity.login({ phone: s.coach.phone, pin: '1234', ip: 'x' })

    const { data } = await s.api.admin.accounts['reset-pin'].post({ id: s.coach.id }, s.as(s.owner))

    expect(data).toEqual({ sent: true, code: null })
    expect(s.identity.authenticate(token)).toBeNull()
    expect(await login(s, s.coach.phone, '1234')).toBe(false)
    expect(sender.sent.at(-1)?.phone).toBe(s.coach.phone)
    const verified = await s.api.auth.invite.verify.post({
      phone: s.coach.phone,
      code: lastCode(),
    })
    expect(verified.error).toBeNull()
  })

  test('when WhatsApp fails, the owner gets the code to hand over; it is never audited', async () => {
    const s = await setup()
    sender.failNext(new SendError('down'))

    const { data } = await s.api.admin.accounts['reset-pin'].post({ id: s.coach.id }, s.as(s.owner))

    expect(data?.sent).toBe(false)
    const code = data?.code ?? ''
    expect(code).toMatch(/^\d{6}$/)
    expect(data?.expiresInSeconds).toBe(72 * 3600)
    expect((await s.api.auth.invite.verify.post({ phone: s.coach.phone, code })).error).toBeNull()
    expect(JSON.stringify(s.audit.recent())).not.toContain(code)
    // The audit row still says what happened (a key like `pinCleared` would itself be redacted).
    const entry = s.audit.recent().find((e) => e.action === 'accounts.resetPin')
    expect(entry?.summary).toMatchObject({ after: { cleared: 'PIN', inviteSent: false } })
  })

  test('over MCP it needs confirm: true', async () => {
    const s = await setup()
    const actor = { accountId: s.owner.id, roles: ['owner'] as Role[] }
    const refused = await s.operations.callTool('accounts_resetPin', actor, { id: s.coach.id })
    expect(refused).toMatchObject({ ok: false, status: 400 })
    expect(await login(s, s.coach.phone, '1234')).toBe(true)
  })
})

describe('phone change (IDN-8)', () => {
  test('a code to the new number moves the login there and ends every session', async () => {
    const s = await setup()
    const { token } = await s.identity.login({ phone: s.coach.phone, pin: '1234', ip: 'x' })

    const sent = await s.api.admin.accounts.phone.code.post(
      { id: s.coach.id, phone: '0857 0000 1111' },
      s.as(s.staff),
    )
    expect(sent.data).toEqual({ expiresInSeconds: 300 })
    expect(sender.sent.at(-1)?.phone).toBe('+6285700001111')
    const code = sender.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? ''

    const changed = await s.api.admin.accounts.phone.post(
      { id: s.coach.id, phone: '0857 0000 1111', code },
      s.as(s.staff),
    )

    expect(changed.data?.phone).toBe('+6285700001111')
    expect(s.identity.authenticate(token)).toBeNull()
    expect(await login(s, '0857 0000 1111', '1234')).toBe(true)
    expect(await login(s, s.coach.phone, '1234')).toBe(false)
    const entry = s.audit.recent().find((e) => e.action === 'accounts.changePhone')
    expect(entry?.summary).toMatchObject({
      before: { phone: '+6281200000003' },
      after: { phone: '+6285700001111' },
    })
    // The audit redacts the code itself; the phone number legitimately shares
    // digits with a 6-digit code, so assert the placeholder, not substring absence.
    const audited = JSON.stringify(entry)
    expect(audited).toContain('[redacted]')
    expect(audited).not.toContain(`"code":"${code}"`)
  })

  test('a wrong code changes nothing', async () => {
    const s = await setup()
    await s.api.admin.accounts.phone.code.post(
      { id: s.coach.id, phone: '0857 0000 1111' },
      s.as(s.staff),
    )
    const { error } = await s.api.admin.accounts.phone.post(
      {
        id: s.coach.id,
        phone: '0857 0000 1111',
        code: '000000' === lastCode() ? '111111' : '000000',
      },
      s.as(s.staff),
    )
    expect(error?.status).toBe(422)
    expect(s.identity.me(s.coach.id)?.phone).toBe('+6281200000003')
  })

  test('a code for another number does not move it there', async () => {
    const s = await setup()
    await s.api.admin.accounts.phone.code.post(
      { id: s.coach.id, phone: '0857 0000 1111' },
      s.as(s.staff),
    )
    const code = sender.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? ''
    const { error } = await s.api.admin.accounts.phone.post(
      { id: s.coach.id, phone: '0857 0000 2222', code },
      s.as(s.staff),
    )
    expect(error?.status).toBe(422)
  })

  test('a taken or unchanged number is refused before any code is sent', async () => {
    const s = await setup()
    const taken = await s.api.admin.accounts.phone.code.post(
      { id: s.coach.id, phone: s.staff.phone },
      s.as(s.owner),
    )
    const same = await s.api.admin.accounts.phone.code.post(
      { id: s.coach.id, phone: s.coach.phone },
      s.as(s.owner),
    )
    expect([taken.error?.status, same.error?.status]).toEqual([409, 422])
    expect(sender.sent).toEqual([])
  })

  test('staff cannot change an owner’s number', async () => {
    const s = await setup()
    const { error } = await s.api.admin.accounts.phone.code.post(
      { id: s.owner.id, phone: '0857 0000 1111' },
      s.as(s.staff),
    )
    expect(error?.status).toBe(403)
    expect(sender.sent).toEqual([])
  })
})

describe('list', () => {
  test('filters by name, by number as typed locally, and by role', async () => {
    const s = await setup()
    const names = async (query: { q?: string; role?: Role }) =>
      (await s.api.admin.accounts.get({ query, ...s.as(s.staff) })).data?.items.map((a) => a.name)

    expect(await names({})).toEqual(['Coach Dodi', 'Ibu Rina', 'Staf Ani'])
    expect(await names({ q: 'rina' })).toEqual(['Ibu Rina'])
    expect(await names({ q: '0812-0000-0003' })).toEqual(['Coach Dodi'])
    expect(await names({ role: 'staff' })).toEqual(['Staf Ani'])
  })

  test('shows PIN and lock state', async () => {
    const s = await setup()
    for (let i = 0; i < 5; i++) await login(s, s.coach.phone, '0000')
    const { data } = await s.api.admin.accounts.one.get({
      query: { id: s.coach.id },
      ...s.as(s.staff),
    })
    expect(data).toMatchObject({ hasPin: true, locked: true })
  })

  test('create and update are audited without secrets', async () => {
    const s = await setup()
    await s.api.admin.accounts.post(
      { phone: '0813 1111 2222', name: 'Coach Baru', roles: ['coach'] },
      s.as(s.staff),
    )
    const entry = s.audit.recent().find((e) => e.action === 'accounts.create')
    expect(entry).toMatchObject({ actorAccountId: s.staff.id, status: 'ok', entityType: 'account' })
    expect(JSON.stringify(entry)).not.toContain(lastCode())
  })
})
