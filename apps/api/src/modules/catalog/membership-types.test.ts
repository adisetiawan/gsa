import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

async function setup() {
  const built = buildApp({
    db: h.db,
    clock: new FakeClock('2026-03-04T03:00:00Z'),
    argon2: TEST_ARGON2,
  })
  const make = (phone: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name: roles[0] as string, roles, pin: '1234' })
  const owner = await make('+6281200000001', ['owner'])
  const staff = await make('+6281200000002', ['staff'])
  const coach = await make('+6281200000003', ['coach'])
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const headers = new Headers()
    if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`)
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
  const token = (id: string) => built.identity.signIn(id)
  return {
    ...built,
    call,
    as: { owner: token(owner.id), staff: token(staff.id), coach: token(coach.id) },
    actor: {
      owner: { accountId: owner.id, roles: ['owner' as const] },
      staff: { accountId: staff.id, roles: ['staff' as const] },
    },
  }
}

const monthly = (over: Record<string, unknown> = {}) => ({
  name: 'Bulanan 2x seminggu',
  kind: 'period',
  priceMinor: 450_000,
  classTypeIds: ['group'],
  weeklyCap: 2,
  ...over,
})
const pack = (over: Record<string, unknown> = {}) => ({
  name: 'Paket 10 sesi privat',
  kind: 'pack',
  priceMinor: 2_500_000,
  classTypeIds: ['private'],
  credits: 10,
  validDays: 90,
  ...over,
})

describe('membership types (CAT-3)', () => {
  test('a period type: monthly, optional weekly cap, the class types it covers', async () => {
    const { call, as, audit } = await setup()
    const res = await call(
      'POST',
      '/admin/membership-types',
      as.owner,
      monthly({ classTypeIds: ['trial', 'group', 'group'] }),
    )
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      name: 'Bulanan 2x seminggu',
      kind: 'period',
      priceMinor: 450_000,
      period: 'month',
      weeklyCap: 2,
      credits: null,
      validDays: null,
      absentConsumesCredit: false,
      classTypes: [
        { id: 'group', name: 'Group', archived: false },
        { id: 'trial', name: 'Trial', archived: false },
      ],
      archived: false,
      inUse: false,
    })
    expect(audit.recent()[0]).toMatchObject({
      action: 'membershipTypes.create',
      summary: { after: { priceMinor: 450_000, classTypeIds: ['group', 'trial'] } },
    })
    const uncapped = await call(
      'POST',
      '/admin/membership-types',
      as.owner,
      monthly({ name: 'Bebas', weeklyCap: undefined }),
    )
    expect(uncapped.body.weeklyCap).toBeNull()
  })

  test('a pack type: credits, valid days, and whether an absence uses a credit', async () => {
    const { call, as } = await setup()
    const res = await call('POST', '/admin/membership-types', as.owner, pack())
    expect(res.body).toMatchObject({
      kind: 'pack',
      period: null,
      weeklyCap: null,
      credits: 10,
      validDays: 90,
      absentConsumesCredit: false,
    })
    const strict = await call(
      'POST',
      '/admin/membership-types',
      as.owner,
      pack({ name: 'Paket ketat', absentConsumesCredit: true }),
    )
    expect(strict.body.absentConsumesCredit).toBe(true)
    // "No cap" is not a period field being misused: a form may send it for any kind.
    const noCap = await call(
      'POST',
      '/admin/membership-types',
      as.owner,
      pack({ name: 'Paket tanpa batas', weeklyCap: null }),
    )
    expect(noCap.status).toBe(200)
    expect(noCap.body.weeklyCap).toBeNull()
  })

  test.each([
    ['a period with credits', monthly({ credits: 10 }), '/credits'],
    ['a period with valid days', monthly({ validDays: 30 }), '/validDays'],
    [
      'a period with the absence flag',
      monthly({ absentConsumesCredit: true }),
      '/absentConsumesCredit',
    ],
    ['a pack with a weekly cap', pack({ weeklyCap: 2 }), '/weeklyCap'],
    ['a pack without credits', pack({ credits: undefined }), '/credits'],
    ['a pack without valid days', pack({ validDays: undefined }), '/validDays'],
    ['an unknown class type', monthly({ classTypeIds: ['nope'] }), '/classTypeIds'],
    ['a blank name', monthly({ name: '  ' }), '/name'],
  ])('%s is refused at its field', async (_, body, path) => {
    const { call, as, membershipTypes } = await setup()
    const res = await call('POST', '/admin/membership-types', as.owner, body)
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(path)
    expect(membershipTypes.list({ includeArchived: true })).toEqual([])
  })

  test.each([
    ['a negative price', monthly({ priceMinor: -1 })],
    ['a fractional price', monthly({ priceMinor: 10.5 })],
    ['no class types', monthly({ classTypeIds: [] })],
    ['a weekly cap of 0', monthly({ weeklyCap: 0 })],
    ['0 credits', pack({ credits: 0 })],
    ['an unknown kind', monthly({ kind: 'yearly' })],
  ])('%s is refused by the input rules', async (_, body) => {
    const { call, as } = await setup()
    expect((await call('POST', '/admin/membership-types', as.owner, body)).status).toBe(422)
  })

  test('staff read them but cannot change them; coaches cannot read them', async () => {
    const { call, as } = await setup()
    const made = (await call('POST', '/admin/membership-types', as.owner, monthly())).body
    expect((await call('GET', '/admin/membership-types', as.staff)).body.items).toHaveLength(1)
    expect((await call('GET', `/admin/membership-types/one?id=${made.id}`, as.staff)).status).toBe(
      200,
    )
    expect(
      (await call('POST', '/admin/membership-types', as.staff, monthly({ name: 'X' }))).status,
    ).toBe(403)
    expect(
      (await call('PATCH', '/admin/membership-types', as.staff, { id: made.id, priceMinor: 1 }))
        .status,
    ).toBe(403)
    expect(
      (
        await call('POST', '/admin/membership-types/archive', as.staff, {
          id: made.id,
          archived: true,
        })
      ).status,
    ).toBe(403)
    expect(
      (await call('POST', '/admin/membership-types/delete', as.staff, { id: made.id })).status,
    ).toBe(403)
    expect((await call('GET', '/admin/membership-types', as.coach)).status).toBe(403)
  })

  test('edits keep the kind; fields of the other kind are refused; a cap can be removed', async () => {
    const { call, as, audit } = await setup()
    const made = (await call('POST', '/admin/membership-types', as.owner, monthly())).body
    const res = await call('PATCH', '/admin/membership-types', as.owner, {
      id: made.id,
      priceMinor: 500_000,
      weeklyCap: null,
      kind: 'pack',
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ kind: 'period', priceMinor: 500_000, weeklyCap: null })
    expect(audit.recent()[0]?.summary).toMatchObject({
      before: { priceMinor: 450_000, weeklyCap: 2 },
      after: { priceMinor: 500_000, weeklyCap: null },
    })
    expect(audit.recent()[0]?.summary).not.toHaveProperty('after.name')
    const wrong = await call('PATCH', '/admin/membership-types', as.owner, {
      id: made.id,
      credits: 5,
    })
    expect(wrong.status).toBe(422)
    expect(wrong.body.details[0].path).toBe('/credits')

    const p = (await call('POST', '/admin/membership-types', as.owner, pack())).body
    const packEdit = await call('PATCH', '/admin/membership-types', as.owner, {
      id: p.id,
      credits: 12,
      absentConsumesCredit: true,
      classTypeIds: ['private', 'trial'],
    })
    expect(packEdit.body).toMatchObject({ credits: 12, validDays: 90, absentConsumesCredit: true })
    expect(packEdit.body.classTypes.map((c: { id: string }) => c.id)).toEqual(['private', 'trial'])
    expect(
      (await call('PATCH', '/admin/membership-types', as.owner, { id: p.id, weeklyCap: 1 })).status,
    ).toBe(422)
    expect(
      (await call('PATCH', '/admin/membership-types', as.owner, { id: 'nope', priceMinor: 1 }))
        .status,
    ).toBe(404)
  })

  test('names are unique without case, archived ones too', async () => {
    const { call, as } = await setup()
    const made = (await call('POST', '/admin/membership-types', as.owner, monthly())).body
    await call('POST', '/admin/membership-types/archive', as.owner, { id: made.id, archived: true })
    expect(
      (
        await call(
          'POST',
          '/admin/membership-types',
          as.owner,
          pack({ name: 'BULANAN  2x seminggu' }),
        )
      ).body.code,
    ).toBe('name_taken')
    expect(
      (
        await call('PATCH', '/admin/membership-types', as.owner, {
          id: made.id,
          name: 'bulanan 2x SEMINGGU',
        })
      ).status,
    ).toBe(200)
  })

  test('an archived class type cannot be added, but one already covered stays', async () => {
    const { call, as } = await setup()
    const made = (
      await call(
        'POST',
        '/admin/membership-types',
        as.owner,
        monthly({ classTypeIds: ['group', 'trial'] }),
      )
    ).body
    await call('POST', '/admin/class-types/archive', as.owner, { id: 'trial', archived: true })
    expect(
      (
        await call(
          'POST',
          '/admin/membership-types',
          as.owner,
          monthly({ name: 'B', classTypeIds: ['trial'] }),
        )
      ).status,
    ).toBe(422)
    const kept = await call('PATCH', '/admin/membership-types', as.owner, {
      id: made.id,
      classTypeIds: ['trial', 'group'],
    })
    expect(kept.status).toBe(200)
    expect(kept.body.classTypes).toContainEqual({ id: 'trial', name: 'Trial', archived: true })
    expect(
      (
        await call('PATCH', '/admin/membership-types', as.owner, {
          id: made.id,
          classTypeIds: ['free', 'trial', 'private'],
        })
      ).status,
    ).toBe(200)
  })

  test('archived types leave the list unless asked for, and come back', async () => {
    const { call, as } = await setup()
    const made = (await call('POST', '/admin/membership-types', as.owner, monthly())).body
    expect(
      (
        await call('POST', '/admin/membership-types/archive', as.owner, {
          id: made.id,
          archived: true,
        })
      ).body.archived,
    ).toBe(true)
    expect((await call('GET', '/admin/membership-types', as.staff)).body.items).toEqual([])
    expect(
      (await call('GET', '/admin/membership-types?includeArchived=true', as.staff)).body.items,
    ).toHaveLength(1)
    await call('POST', '/admin/membership-types/archive', as.owner, {
      id: made.id,
      archived: false,
    })
    expect((await call('GET', '/admin/membership-types', as.staff)).body.items).toHaveLength(1)
  })

  test('delete works while unused; once used it is refused and the type is kept', async () => {
    const { call, as, membershipTypes, audit } = await setup()
    const unused = (await call('POST', '/admin/membership-types', as.owner, pack())).body
    expect(
      (await call('POST', '/admin/membership-types/delete', as.owner, { id: unused.id })).body,
    ).toEqual({ deleted: true })
    expect(audit.recent()[0]).toMatchObject({
      action: 'membershipTypes.delete',
      summary: { before: { name: 'Paket 10 sesi privat' } },
    })
    expect(
      (await call('GET', `/admin/membership-types/one?id=${unused.id}`, as.owner)).status,
    ).toBe(404)

    const used = (await call('POST', '/admin/membership-types', as.owner, monthly())).body
    // T20's Memberships plug in here.
    membershipTypes.registerUsage((id) => (id === used.id ? 3 : 0))
    expect(
      (await call('GET', `/admin/membership-types/one?id=${used.id}`, as.owner)).body.inUse,
    ).toBe(true)
    const refused = await call('POST', '/admin/membership-types/delete', as.owner, { id: used.id })
    expect(refused.status).toBe(409)
    expect(refused.body.code).toBe('in_use')
    expect((await call('GET', `/admin/membership-types/one?id=${used.id}`, as.owner)).status).toBe(
      200,
    )
    expect(
      (await call('POST', '/admin/membership-types/delete', as.owner, { id: 'nope' })).status,
    ).toBe(404)
  })

  test('on MCP: all six are tools; delete needs confirm; staff are refused there too', async () => {
    const { operations, actor } = await setup()
    const tools = operations.tools()
    const names = tools.map((t) => t.name)
    for (const n of ['list', 'get', 'create', 'update', 'archive', 'delete'])
      expect(names).toContain(`membershipTypes_${n}`)
    expect(tools.find((t) => t.name === 'membershipTypes_delete')?.destructive).toBe(true)

    expect(
      await operations.callTool('membershipTypes_create', actor.staff, monthly()),
    ).toMatchObject({ ok: false, status: 403 })
    const made = await operations.callTool('membershipTypes_create', actor.owner, monthly())
    expect(made.ok).toBe(true)
    const id = (made as { value: { id: string } }).value.id
    expect(await operations.callTool('membershipTypes_delete', actor.owner, { id })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(
      await operations.callTool('membershipTypes_delete', actor.owner, { id, confirm: true }),
    ).toMatchObject({ ok: true })
  })
})
