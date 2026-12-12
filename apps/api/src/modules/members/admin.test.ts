import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import { FakeSender } from '../messaging/sender'
import type { MemberInput } from './service'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
let clock: FakeClock
beforeEach(() => {
  h = createTestDb()
  clock = new FakeClock('2026-03-04T03:00:00Z')
})
afterEach(() => h.close())

const kid = (name: string, over: Partial<MemberInput> = {}): MemberInput => ({
  name,
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: '',
  emergencyName: 'Pak Andi',
  emergencyPhone: '0813 1111 2222',
  ...over,
})

async function setup() {
  const sender = new FakeSender()
  const built = buildApp({
    db: h.db,
    clock,
    argon2: TEST_ARGON2,
    sender,
    appUrl: 'https://club.test',
  })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Ibu Rina', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const sari = await make('+6281255550001', 'Ibu Sari', ['holder'])
  const budi = await make('+6281377770002', 'Pak Budi', ['holder'])

  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; token?: string } = {},
  ) => {
    const headers = new Headers()
    if (init.token) headers.set('cookie', `${SESSION_COOKIE}=${init.token}`)
    if (init.body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    )
    const body: Json = await res.json().catch(() => null)
    return { status: res.status, body }
  }
  const token = (id: string) => built.identity.signIn(id)
  const as = { owner: token(owner.id), staff: token(staff.id), sari: token(sari.id) }

  // GSA-0001…0004, created a minute apart: Sari owns two, Budi two.
  const add = (accountId: string, input: MemberInput) => {
    clock.advance(60_000)
    return built.members.add(accountId, input)
  }
  const nadia = add(sari.id, kid('Nadia Putri'))
  const raka = add(budi.id, kid('Raka Pratama', { gender: 'male' }))
  const self = add(sari.id, kid('Ibu Sari', { isKid: false, dateOfBirth: '1988-01-02' }))
  const dewi = add(budi.id, kid('Dewi Lestari'))
  h.sqlite.run("update members set status = 'active' where id = ?", [raka.id])

  return {
    ...built,
    call,
    as,
    sender,
    ids: { owner, staff, sari, budi },
    m: { nadia, raka, self, dewi },
  }
}

const names = (body: Json) => body.items.map((m: { name: string }) => m.name)
const list = (s: Awaited<ReturnType<typeof setup>>, query = '') =>
  s.call('GET', `/admin/members${query}`, { token: s.as.staff })

describe('members.list (MEM-7)', () => {
  test('newest first, each with its holder, the total and counts per status', async () => {
    const s = await setup()
    const { body } = await list(s)
    expect(names(body)).toEqual(['Dewi Lestari', 'Ibu Sari', 'Raka Pratama', 'Nadia Putri'])
    expect(body.items[0]).toMatchObject({
      memberNo: 'GSA-0004',
      status: 'pending',
      holder: { name: 'Pak Budi', phone: '+6281377770002' },
    })
    expect(body.total).toBe(4)
    expect(body.counts).toEqual({ pending: 3, active: 1, inactive: 0 })
  })

  test('pending is the new-registrations queue: oldest first', async () => {
    const s = await setup()
    const { body } = await list(s, '?status=pending')
    expect(names(body)).toEqual(['Nadia Putri', 'Ibu Sari', 'Dewi Lestari'])
    expect(body.total).toBe(3)
  })

  test.each([
    ['name, any case', 'putri', ['Nadia Putri']],
    ['member number', 'GSA-0002', ['Raka Pratama']],
    ['member number, lower case', 'gsa-0003', ['Ibu Sari']],
    ['member number, digits only', '0004', ['Dewi Lestari']],
    ['member number, without the dash', 'gsa 0003', ['Ibu Sari']],
    ['holder phone, local format', '0813 7777', ['Dewi Lestari', 'Raka Pratama']],
    ['holder phone, international', '+62 812 5555', ['Ibu Sari', 'Nadia Putri']],
  ])('search by %s', async (_, q, expected) => {
    const s = await setup()
    expect(names((await list(s, `?q=${encodeURIComponent(q)}`)).body)).toEqual(expected)
  })

  test('short digit runs match member numbers, not every phone that contains them', async () => {
    const s = await setup()
    // Pak Budi's number ends in 0002 too.
    expect(names((await list(s, '?q=0002')).body)).toEqual(['Raka Pratama'])
    expect(names((await list(s, '?q=2')).body)).toEqual(['Raka Pratama'])
  })

  test('search and status combine; counts follow the search', async () => {
    const s = await setup()
    const { body } = await list(s, '?q=0813%207777&status=active')
    expect(names(body)).toEqual(['Raka Pratama'])
    expect(body.counts).toEqual({ pending: 1, active: 1, inactive: 0 })
    expect(body.total).toBe(1)
  })

  test('pages with limit and offset', async () => {
    const s = await setup()
    const { body } = await list(s, '?limit=2&offset=1')
    expect(names(body)).toEqual(['Ibu Sari', 'Raka Pratama'])
    expect(body.total).toBe(4)
  })

  test('a holder is forbidden; signed out is 401', async () => {
    const s = await setup()
    expect((await s.call('GET', '/admin/members', { token: s.as.sari })).status).toBe(403)
    expect((await s.call('GET', '/admin/members')).status).toBe(401)
    expect(
      (await s.call('GET', `/admin/members/one?id=${s.m.nadia.id}`, { token: s.as.sari })).status,
    ).toBe(403)
  })
})

describe('members.get', () => {
  test('the Member, its holder, and the holder’s other Members', async () => {
    const s = await setup()
    const { body } = await s.call('GET', `/admin/members/one?id=${s.m.nadia.id}`, {
      token: s.as.owner,
    })
    expect(body).toMatchObject({
      memberNo: 'GSA-0001',
      name: 'Nadia Putri',
      emergencyPhone: '+6281311112222',
      holder: { id: s.ids.sari.id, name: 'Ibu Sari', phone: '+6281255550001' },
    })
    expect(body.others.map((m: { name: string }) => m.name)).toEqual(['Ibu Sari'])
  })

  test('an unknown id is 404', async () => {
    const s = await setup()
    expect(await s.call('GET', '/admin/members/one?id=nope', { token: s.as.owner })).toMatchObject({
      status: 404,
      body: { code: 'not_found' },
    })
  })
})

describe('members.create (MEM-4)', () => {
  const create = (s: Awaited<ReturnType<typeof setup>>, token: string, body: object) =>
    s.call('POST', '/admin/members', { token, body })

  test('a new number: a holder Account with an invite, and a pending Member', async () => {
    const s = await setup()
    const res = await create(s, s.as.staff, {
      holderPhone: '0857 1234 5678',
      holderName: 'Bu Tini',
      member: kid('Sinta'),
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      member: { memberNo: 'GSA-0005', name: 'Sinta', status: 'pending' },
      holder: { created: true },
      invite: { sent: true },
    })
    const holder = s.identity.findByPhone('+6285712345678')
    expect(holder).toMatchObject({ name: 'Bu Tini', roles: ['holder'] })
    expect(s.identity.hasPin(holder?.id as string)).toBe(false)
    expect(s.sender.sent.at(-1)).toMatchObject({ phone: '+6285712345678' })
    expect(s.sender.sent.at(-1)?.text).toContain('https://club.test/invite')
  })

  test('an existing holder: the Member is added to that Account, no invite', async () => {
    const s = await setup()
    const res = await create(s, s.as.staff, {
      holderPhone: '0812 5555 0001',
      holderName: 'ignored',
      member: kid('Bayu'),
    })
    expect(res.body).toMatchObject({ holder: { id: s.ids.sari.id, created: false }, invite: null })
    expect(s.sender.sent).toEqual([])
    expect(s.members.listForAccount(s.ids.sari.id).map((m) => m.name)).toEqual([
      'Nadia Putri',
      'Ibu Sari',
      'Bayu',
    ])
    expect(s.identity.me(s.ids.sari.id)?.name).toBe('Ibu Sari')
  })

  test('a coach parent: staff may add the holder role', async () => {
    const s = await setup()
    const coach = await s.identity.createAccount({
      phone: '+6281399990000',
      name: 'Coach Dodi',
      roles: ['coach'],
    })
    const res = await create(s, s.as.staff, {
      holderPhone: '081399990000',
      holderName: 'x',
      member: kid('Kiki'),
    })
    expect(res.status).toBe(200)
    expect(s.identity.me(coach.id)?.roles.sort()).toEqual(['coach', 'holder'])
  })

  test('a staff Account’s child: only the owner may add the holder role', async () => {
    const s = await setup()
    const asStaff = await create(s, s.as.staff, {
      holderPhone: '+6281200000002',
      holderName: 'x',
      member: kid('Anak Ani'),
    })
    expect(asStaff).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    expect(s.members.listForAccount(s.ids.staff.id)).toEqual([])
    expect(s.identity.me(s.ids.staff.id)?.roles).toEqual(['staff'])

    const asOwner = await create(s, s.as.owner, {
      holderPhone: '+6281200000002',
      holderName: 'x',
      member: kid('Anak Ani'),
    })
    expect(asOwner.status).toBe(200)
    expect(s.identity.me(s.ids.staff.id)?.roles.sort()).toEqual(['holder', 'staff'])
  })

  test('a refused Member leaves no Account, no invite and no role behind', async () => {
    const s = await setup()
    const bad = await create(s, s.as.staff, {
      holderPhone: '0857 1234 5678',
      holderName: 'Bu Tini',
      member: kid('Sinta', { dateOfBirth: '2030-01-01' }),
    })
    expect(bad.status).toBe(422)
    expect(s.identity.findByPhone('+6285712345678')).toBeNull()
    expect(s.sender.sent).toEqual([])

    const coach = await s.identity.createAccount({
      phone: '+6281399990000',
      name: 'Coach Dodi',
      roles: ['coach'],
    })
    s.members.add(coach.id, kid('Dodi', { isKid: false }))
    const second = await create(s, s.as.staff, {
      holderPhone: '+6281399990000',
      holderName: 'x',
      member: kid('Dodi lagi', { isKid: false }),
    })
    expect(second).toMatchObject({ status: 409, body: { code: 'self_exists' } })
    expect(s.identity.me(coach.id)?.roles).toEqual(['coach'])
  })

  test('a holder cannot create Members for others', async () => {
    const s = await setup()
    expect(
      (
        await create(s, s.as.sari, {
          holderPhone: '0857 1234 5678',
          holderName: 'x',
          member: kid('X'),
        })
      ).status,
    ).toBe(403)
  })

  test('audited with the holder, without health notes', async () => {
    const s = await setup()
    const res = await create(s, s.as.staff, {
      holderPhone: '0857 1234 5678',
      holderName: 'Bu Tini',
      member: kid('Sinta', { medicalNotes: 'Alergi kacang' }),
    })
    const entry = s.audit.recent().find((e) => e.action === 'members.create')
    expect(entry).toMatchObject({
      entityType: 'member',
      entityId: res.body.member.id,
      status: 'ok',
    })
    expect(entry?.summary).toMatchObject({
      after: { memberNo: 'GSA-0005', holderCreated: true, inviteSent: true },
    })
    expect(JSON.stringify(entry)).not.toContain('kacang')
  })
})

test('the admin operations are MCP tools; the holder ones are not', async () => {
  const s = await setup()
  const tools = s.operations.tools().map((t) => t.name)
  expect(tools).toEqual(expect.arrayContaining(['members_list', 'members_get', 'members_create']))
  expect(tools).not.toContain('members_addOwn')
  expect(tools).not.toContain('members_listOwn')
})
