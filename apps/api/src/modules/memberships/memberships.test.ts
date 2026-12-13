import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import type { EventMap } from '../../platform/events'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

/** 10:00 on 4 March 2026 in Jakarta (the default club timezone). */
const NOW = '2026-03-04T03:00:00Z'

async function setup() {
  const clock = new FakeClock(NOW)
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  const make = (phone: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name: roles[0] as string, roles, pin: '1234' })
  const owner = await make('+6281200000001', ['owner'])
  const staff = await make('+6281200000002', ['staff'])
  const coach = await make('+6281200000003', ['coach'])
  const sari = await make('+6281200000004', ['holder'])
  const kid = (name: string) =>
    built.members.add(sari.id, {
      name,
      dateOfBirth: '2017-05-06',
      gender: 'female',
      isKid: true,
      emergencyName: 'Sari',
      emergencyPhone: '081200000004',
    })
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    token = built.identity.signIn(staff.id),
  ) => {
    const headers = new Headers({ cookie: `${SESSION_COOKIE}=${token}` })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await built.app.handle(
      new Request(`http://club.test/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
    const json: Json = await res.json().catch(() => null)
    return { status: res.status, body: json }
  }
  const monthly = built.membershipTypes.create({
    name: 'Bulanan',
    kind: 'period',
    priceMinor: 450_000,
    classTypeIds: ['group'],
  })
  const pack = built.membershipTypes.create({
    name: 'Paket 10',
    kind: 'pack',
    priceMinor: 2_500_000,
    classTypeIds: ['private'],
    credits: 10,
    validDays: 90,
  })
  const assign = (memberId: string, over: Record<string, unknown> = {}) =>
    call('POST', '/admin/memberships', {
      memberId,
      membershipTypeId: monthly.id,
      startDate: '2026-03-01',
      ...over,
    })
  const status = (id: string) => built.members.statusOf(id)?.status
  return { ...built, clock, call, kid, assign, status, monthly, pack, owner, staff, coach, sari }
}

describe('assigning (MSH-1, MSH-2, MSH-4)', () => {
  test('the first Membership activates a pending Member, and the event carries it', async () => {
    const { assign, kid, status, events, audit, monthly, sari } = await setup()
    const nadia = kid('Nadia')
    const seen: EventMap['membership.assigned'][] = []
    events.on('membership.assigned', (p) => void seen.push(p))
    expect(status(nadia.id)).toBe('pending')

    const res = await assign(nadia.id)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      membership: {
        memberId: nadia.id,
        type: { id: monthly.id, name: 'Bulanan', kind: 'period', archived: false },
        startDate: '2026-03-01',
        endDate: null,
        state: 'current',
      },
      memberStatus: 'active',
      activated: true,
    })
    expect(status(nadia.id)).toBe('active')
    expect(seen).toEqual([
      {
        membershipId: res.body.membership.id,
        memberId: nadia.id,
        accountId: sari.id,
        membershipTypeId: monthly.id,
        kind: 'period',
        startDate: '2026-03-01',
        endDate: null,
      },
    ])
    expect(audit.recent()[0]).toMatchObject({
      action: 'memberships.assign',
      entityType: 'membership',
      summary: { after: { membershipTypeId: monthly.id, memberActivated: true } },
    })

    // A second one: already active.
    const again = await assign(nadia.id, {
      membershipTypeId: monthly.id,
      startDate: '2026-04-01',
      endDate: '2026-06-30',
    })
    expect(again.body).toMatchObject({
      activated: false,
      memberStatus: 'active',
      membership: { state: 'upcoming' },
    })
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after.memberActivated')
    expect(seen).toHaveLength(2)
  })

  test('a pack ends when its validity runs out; it takes no end date', async () => {
    const { assign, kid, pack, events } = await setup()
    const seen: EventMap['membership.assigned'][] = []
    events.on('membership.assigned', (p) => void seen.push(p))
    const nadia = kid('Nadia')
    const res = await assign(nadia.id, { membershipTypeId: pack.id, startDate: '2026-03-04' })
    expect(res.body.membership).toMatchObject({
      startDate: '2026-03-04',
      endDate: '2026-06-01',
      state: 'current',
    })
    expect(seen[0]).toMatchObject({ kind: 'pack', endDate: '2026-06-01' })
    const refused = await assign(nadia.id, { membershipTypeId: pack.id, endDate: '2026-12-31' })
    expect(refused.status).toBe(422)
    expect(refused.body.details[0].path).toBe('/endDate')
    // "No end date" is the same as giving none.
    expect((await assign(nadia.id, { membershipTypeId: pack.id, endDate: null })).status).toBe(200)
  })

  test('a Membership already ended does not activate anyone', async () => {
    const { assign, kid, status } = await setup()
    const nadia = kid('Nadia')
    const res = await assign(nadia.id, { startDate: '2026-01-01', endDate: '2026-02-28' })
    expect(res.body).toMatchObject({
      activated: false,
      memberStatus: 'pending',
      membership: { state: 'ended' },
    })
    expect(status(nadia.id)).toBe('pending')
  })

  test.each([
    [{ membershipTypeId: 'nope' }, '/membershipTypeId'],
    [{ startDate: '2026-02-30' }, '/startDate'],
    [{ endDate: '2026-02-31' }, '/endDate'],
    [{ endDate: '2026-02-28' }, '/endDate'],
  ])('%o is refused at its field', async (over, path) => {
    const { assign, kid, status, memberships } = await setup()
    const nadia = kid('Nadia')
    const res = await assign(nadia.id, over)
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(path)
    expect(memberships.listForMember(nadia.id)).toEqual([])
    expect(status(nadia.id)).toBe('pending')
  })

  test('an archived membership type cannot be assigned; an unknown Member is 404', async () => {
    const { assign, kid, monthly, membershipTypes } = await setup()
    membershipTypes.setArchived(monthly.id, true)
    const res = await assign(kid('Nadia').id)
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe('/membershipTypeId')
    expect((await assign('nope')).status).toBe(404)
  })

  test('a failing in-transaction handler undoes the Membership and the activation', async () => {
    const { assign, kid, status, events, memberships } = await setup()
    const nadia = kid('Nadia')
    events.on(
      'membership.assigned',
      () => {
        throw new Error('billing broke')
      },
      { phase: 'inTransaction' },
    )
    expect((await assign(nadia.id)).status).toBe(500)
    expect(memberships.listForMember(nadia.id)).toEqual([])
    expect(status(nadia.id)).toBe('pending')
  })

  test('a used membership type can be archived but no longer deleted', async () => {
    const { assign, kid, call, monthly, owner, identity } = await setup()
    await assign(kid('Nadia').id)
    const asOwner = identity.signIn(owner.id)
    expect(
      (await call('GET', `/admin/membership-types/one?id=${monthly.id}`, undefined, asOwner)).body
        .inUse,
    ).toBe(true)
    const res = await call('POST', '/admin/membership-types/delete', { id: monthly.id }, asOwner)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('in_use')
  })
})

describe('listing and editing (MSH-1, MSH-3)', () => {
  test('a Member’s Memberships, oldest start first, with their state today', async () => {
    const { assign, kid, call } = await setup()
    const nadia = kid('Nadia')
    await assign(nadia.id, { startDate: '2026-04-01' })
    await assign(nadia.id, { startDate: '2026-01-01', endDate: '2026-03-03' })
    await assign(nadia.id, { startDate: '2026-02-01', endDate: '2026-03-04' })
    const res = await call('GET', `/admin/memberships?memberId=${nadia.id}`)
    expect(
      res.body.items.map((m: { startDate: string; state: string }) => [m.startDate, m.state]),
    ).toEqual([
      ['2026-01-01', 'ended'],
      ['2026-02-01', 'current'],
      ['2026-04-01', 'upcoming'],
    ])
    expect((await call('GET', '/admin/memberships?memberId=nope')).status).toBe(404)
  })

  test('ending, reopening and moving a period Membership; the type stays', async () => {
    const { assign, kid, call, audit, monthly } = await setup()
    const id = (await assign(kid('Nadia').id)).body.membership.id
    const ended = await call('PATCH', '/admin/memberships', {
      id,
      endDate: '2026-03-31',
      membershipTypeId: 'other',
    })
    expect(ended.body.membership).toMatchObject({ endDate: '2026-03-31', type: { id: monthly.id } })
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { startDate: '2026-03-01', endDate: null },
      after: { startDate: '2026-03-01', endDate: '2026-03-31' },
    })
    expect(
      (await call('PATCH', '/admin/memberships', { id, endDate: null })).body.membership.endDate,
    ).toBeNull()
    expect(
      (await call('PATCH', '/admin/memberships', { id, startDate: '2026-03-15' })).body.membership
        .startDate,
    ).toBe('2026-03-15')
    const before = await call('PATCH', '/admin/memberships', { id, endDate: '2026-03-14' })
    expect(before.status).toBe(422)
    expect(before.body.details[0].path).toBe('/endDate')
    await call('PATCH', '/admin/memberships', { id, endDate: '2026-03-31' })
    const late = await call('PATCH', '/admin/memberships', { id, startDate: '2026-04-01' })
    expect(late.status).toBe(422)
    expect(
      (await call('PATCH', '/admin/memberships', { id, startDate: '2026-13-01' })).body.details[0]
        .path,
    ).toBe('/startDate')
    expect((await call('PATCH', '/admin/memberships', { id: 'nope', endDate: null })).status).toBe(
      404,
    )
  })

  test('a pack can be ended early or extended, never left without an end', async () => {
    const { assign, kid, call, pack } = await setup()
    const id = (await assign(kid('Nadia').id, { membershipTypeId: pack.id })).body.membership.id
    expect(
      (await call('PATCH', '/admin/memberships', { id, endDate: '2026-03-10' })).body.membership
        .endDate,
    ).toBe('2026-03-10')
    expect((await call('PATCH', '/admin/memberships', { id, endDate: '2026-12-31' })).status).toBe(
      200,
    )
    const cleared = await call('PATCH', '/admin/memberships', { id, endDate: null })
    expect(cleared.status).toBe(422)
    expect(cleared.body.details[0].path).toBe('/endDate')
  })

  test('re-opening an ended Membership makes an inactive Member active again', async () => {
    const { assign, kid, call, status, memberships } = await setup()
    const nadia = kid('Nadia')
    const id = (await assign(nadia.id, { endDate: '2026-03-04' })).body.membership.id
    memberships.lapse('2026-03-05')
    expect(status(nadia.id)).toBe('inactive')
    const res = await call('PATCH', '/admin/memberships', { id, endDate: '2026-03-31' })
    expect(res.body).toMatchObject({ activated: true, memberStatus: 'active' })
    expect(status(nadia.id)).toBe('active')
    // A new assignment re-activates too.
    memberships.lapse('2026-04-01')
    expect((await assign(nadia.id, { startDate: '2026-04-01' })).body.activated).toBe(true)
  })
})

describe('the nightly job (MSH-2)', () => {
  test('lapses Members whose Memberships have all ended; running twice changes nothing', async () => {
    const { assign, kid, status, jobs, clock, h: _ } = { ...(await setup()), h }
    const ending = kid('Ending')
    const open = kid('Open')
    const later = kid('Later')
    const pending = kid('Pending')
    await assign(ending.id, { endDate: '2026-03-04' })
    await assign(open.id)
    await assign(later.id, { startDate: '2026-03-01', endDate: '2026-03-03' })
    await assign(later.id, { startDate: '2026-04-01' })

    // 00:20 on 5 March in Jakarta: the 00:15 slot of 5 March is due.
    clock.set('2026-03-04T17:20:00Z')
    await jobs.tick()
    expect([status(ending.id), status(open.id), status(later.id), status(pending.id)]).toEqual([
      'inactive',
      'active',
      'active',
      'pending',
    ])
    expect(jobs.lastSuccess('memberships.lapse')?.toISOString()).toBe('2026-03-04T17:15:00.000Z')

    // Same slot again, then the next night: nothing more changes.
    await jobs.tick()
    clock.set('2026-03-05T17:20:00Z')
    await jobs.tick()
    expect([status(ending.id), status(open.id), status(later.id)]).toEqual([
      'inactive',
      'active',
      'active',
    ])
  })

  test('a first run just after midnight, before the 00:15 slot, works as of the previous slot’s date', async () => {
    const { assign, kid, status, jobs, clock } = await setup()
    const a = kid('A')
    await assign(a.id, { endDate: '2026-03-05' })
    // 00:10 on 6 March: the latest slot is 00:15 on 5 March, when A still counted.
    clock.set('2026-03-05T17:10:00Z')
    await jobs.tick()
    expect(status(a.id)).toBe('active')
    clock.set('2026-03-05T17:15:00Z')
    await jobs.tick()
    expect(status(a.id)).toBe('inactive')
  })

  test('lapse works as of the date it is given', async () => {
    const { memberships, assign, kid, status } = await setup()
    const a = kid('A')
    await assign(a.id, { endDate: '2026-03-05' })
    expect(memberships.lapse('2026-03-05')).toEqual([])
    expect(status(a.id)).toBe('active')
    expect(memberships.lapse('2026-03-06')).toEqual([a.id])
    expect(memberships.lapse('2026-03-06')).toEqual([])
  })
})

describe('access', () => {
  test('owner and staff; coaches and holders are refused; all three are MCP tools', async () => {
    const { call, kid, identity, coach, sari, owner, operations, monthly } = await setup()
    const nadia = kid('Nadia')
    expect(
      (
        await call(
          'GET',
          `/admin/memberships?memberId=${nadia.id}`,
          undefined,
          identity.signIn(owner.id),
        )
      ).status,
    ).toBe(200)
    for (const who of [coach.id, sari.id]) {
      const token = identity.signIn(who)
      expect(
        (await call('GET', `/admin/memberships?memberId=${nadia.id}`, undefined, token)).status,
      ).toBe(403)
      expect(
        (
          await call(
            'POST',
            '/admin/memberships',
            { memberId: nadia.id, membershipTypeId: 'x', startDate: '2026-03-01' },
            token,
          )
        ).status,
      ).toBe(403)
    }
    const tools = operations.tools().map((t) => t.name)
    for (const n of ['memberships_list', 'memberships_assign', 'memberships_update'])
      expect(tools).toContain(n)
    // MCP-4: changing dates (ending a Membership) needs confirm: true.
    const defs = operations.tools()
    expect(defs.find((t) => t.name === 'memberships_update')?.destructive).toBe(true)
    expect(defs.find((t) => t.name === 'memberships_assign')?.destructive).toBe(false)
    const assigned = await call(
      'POST',
      '/admin/memberships',
      { memberId: nadia.id, membershipTypeId: monthly.id, startDate: '2026-03-01' },
      identity.signIn(owner.id),
    )
    const id = assigned.body.membership.id
    const actor = { accountId: owner.id, roles: ['owner' as const] }
    const end = { id, endDate: '2026-03-31' }
    expect(await operations.callTool('memberships_update', actor, end)).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(
      await operations.callTool('memberships_update', actor, { ...end, confirm: true }),
    ).toMatchObject({ ok: true })
  })
})
