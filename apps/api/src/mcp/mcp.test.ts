import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { buildApp } from '../app'
import { SESSION_COOKIE } from '../modules/identity/routes'
import { auditLog } from '../platform/audit.schema'
import { FakeClock } from '../platform/clock'
import type { DbHandle } from '../platform/db'
import { createTestDb, TEST_ARGON2 } from '../platform/test-utils'

// biome-ignore lint/suspicious/noExplicitAny: JSON-RPC replies of many shapes
type Json = any

let h: DbHandle
beforeEach(() => {
  h = createTestDb()
})
afterEach(() => h.close())

const NOW = '2026-03-04T03:00:00Z'

async function setup() {
  const clock = new FakeClock(NOW)
  const b = buildApp({ db: h.db, clock, argon2: TEST_ARGON2 })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    b.identity.createAccount({ phone, name, roles, pin: '1234' })
  const owner = await make('+6281200000001', 'Pemilik', ['owner'])
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const sari = await make('+6281200000005', 'Ibu Sari', ['holder'])
  const staffToken = b.apiTokens.create(staff.id, { name: 'Claude' }).token
  const ownerToken = b.apiTokens.create(owner.id, { name: 'Claude' }).token

  let id = 0
  const post = (body: unknown, headers: Record<string, string>, method = 'POST') =>
    b.mcp.handle(
      new Request('http://club.test/mcp', {
        method,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: method === 'POST' ? JSON.stringify(body) : undefined,
      }),
    )
  const rpc = async (token: string, method: string, params?: unknown) => {
    const res = await post(
      { jsonrpc: '2.0', id: ++id, method, params },
      { authorization: `Bearer ${token}` },
    )
    return { status: res.status, body: (await res.json()) as Json }
  }
  /** A tool's result: its JSON, and whether MCP flagged it as an error. */
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const { body } = await rpc(token, 'tools/call', { name, arguments: args })
    return { isError: body.result.isError === true, value: JSON.parse(body.result.content[0].text) }
  }
  const auditRows = () => h.db.select().from(auditLog).all()
  return { ...b, clock, owner, staff, sari, staffToken, ownerToken, post, rpc, tool, auditRows }
}

describe('MCP over Streamable HTTP (MCP-1)', () => {
  test('initialize names the server and offers tools', async () => {
    const { rpc, staffToken } = await setup()
    const { status, body } = await rpc(staffToken, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    })
    expect(status).toBe(200)
    expect(body.result.serverInfo.name).toBe('gymnastics-club')
    expect(body.result.capabilities.tools).toEqual({})
  })

  test('only a Bearer API token signs in', async () => {
    const s = await setup()
    const ask = (headers: Record<string, string>) =>
      s.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers).then((r) => r.status)
    const cookie = `${SESSION_COOKIE}=${s.identity.signIn(s.owner.id)}`
    expect(await ask({})).toBe(401)
    expect(await ask({ cookie })).toBe(401) // a signed-in browser is not enough
    expect(await ask({ authorization: `Basic ${s.staffToken}` })).toBe(401)
    expect(await ask({ authorization: 'Bearer gsa_unknown' })).toBe(401)
    expect(await ask({ authorization: `Bearer ${s.staffToken}` })).toBe(200)
    const res = await s.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})
    expect(res.headers.get('www-authenticate')).toBe('Bearer')
  })

  test('only POST: no event stream to open', async () => {
    const s = await setup()
    const res = await s.post(null, { authorization: `Bearer ${s.staffToken}` }, 'GET')
    expect([res.status, res.headers.get('allow')]).toEqual([405, 'POST'])
  })

  test('a revoked or expired token stops working at once', async () => {
    const s = await setup()
    const brief = s.apiTokens.create(s.staff.id, { name: 'Sebentar', expiresInDays: 1 })
    expect((await s.rpc(brief.token, 'tools/list')).status).toBe(200)
    s.clock.set('2026-03-05T03:00:00Z') // exactly a day later
    expect((await s.rpc(brief.token, 'tools/list')).status).toBe(401)

    const listed = s.apiTokens.list(s.staff.id).find((t) => t.name === 'Claude')
    s.apiTokens.revoke(s.staff.id, listed?.id ?? 0)
    expect((await s.rpc(s.staffToken, 'tools/list')).status).toBe(401)
  })

  test('a token acts with the roles its Account has now', async () => {
    const s = await setup()
    s.identity.setRoles(s.staff.id, ['staff', 'owner'])
    const { body } = await s.rpc(s.staffToken, 'tools/list')
    expect(body.result.tools.map((t: Json) => t.name)).toContain('rates_setDefault')
    // No longer an admin (a coach and parent now): the token stops, even for tools a holder has.
    s.identity.setRoles(s.staff.id, ['coach', 'holder'])
    expect((await s.rpc(s.staffToken, 'tools/list')).status).toBe(401)
  })
})

describe('the SPEC story: a staff token handles invoices but not rates (E2E 6)', () => {
  test('lists unpaid invoices and records a payment; every call is audited with its token', async () => {
    const s = await setup()
    const invoice = s.invoices.create(s.staff.id, {
      accountId: s.sari.id,
      lines: [{ description: 'Kaos', amount: 150_000 }],
      issue: true,
    })
    const unpaid = await s.tool(s.staffToken, 'invoices_list', { status: 'issued' })
    expect(unpaid.isError).toBe(false)
    expect(unpaid.value.items.map((i: Json) => [i.number, i.balance])).toEqual([
      [invoice.number, 150_000],
    ])
    const paid = await s.tool(s.staffToken, 'invoices_pay', {
      invoiceId: invoice.id,
      amount: 150_000,
      method: 'Transfer',
    })
    expect([paid.isError, paid.value.status, paid.value.balance]).toEqual([false, 'paid', 0])

    const staffTokenId = s.apiTokens.list(s.staff.id)[0]?.id
    const rows = s.auditRows().filter((r) => r.source === 'mcp')
    expect(rows.map((r) => [r.action, r.status, r.actorAccountId])).toEqual([
      ['invoices.list', 'ok', s.staff.id],
      ['invoices.pay', 'ok', s.staff.id],
    ])
    for (const r of rows) expect(r.apiTokenId).toBe(staffTokenId as number)
    expect(JSON.stringify(rows)).not.toContain(s.staffToken)
  })

  test('cannot change rates: not offered, and refused when called anyway', async () => {
    const s = await setup()
    const { body } = await s.rpc(s.staffToken, 'tools/list')
    const names = body.result.tools.map((t: Json) => t.name)
    expect(names).toContain('invoices_pay')
    expect(names).not.toContain('rates_setDefault')

    const call = await s.tool(s.staffToken, 'rates_setDefault', {
      classTypeId: 'group',
      rate: 100_000,
      confirm: true,
    })
    expect([call.isError, call.value.status, call.value.code]).toEqual([true, 403, 'forbidden'])
    const [row] = s.auditRows()
    expect([row?.action, row?.status, row?.source]).toEqual(['rates.setDefault', 'denied', 'mcp'])
  })
})

describe('destructive tools need confirm: true (MCP-4)', () => {
  test('a rate change without confirm is refused and changes nothing; with it, it goes through', async () => {
    const s = await setup()
    const refused = await s.tool(s.ownerToken, 'rates_setDefault', {
      classTypeId: 'group',
      rate: 100_000,
    })
    expect([refused.isError, refused.value.code]).toEqual([true, 'confirm_required'])
    expect(s.rates.list().defaults.find((d) => d.classType.id === 'group')?.rate).toBeNull()

    const done = await s.tool(s.ownerToken, 'rates_setDefault', {
      classTypeId: 'group',
      rate: 100_000,
      confirm: true,
    })
    expect(done).toEqual({ isError: false, value: { classTypeId: 'group', rate: 100_000 } })
  })

  test('tools say so to the assistant', async () => {
    const s = await setup()
    const { body } = await s.rpc(s.ownerToken, 'tools/list')
    const byName = new Map(body.result.tools.map((t: Json) => [t.name, t]))
    const voidTool = byName.get('invoices_void') as Json
    expect(voidTool.inputSchema.required).toContain('confirm')
    expect(voidTool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true })
    expect((byName.get('invoices_list') as Json).annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
    })
  })
})

describe('list tools are paged with cursor and limit (MCP-5)', () => {
  test('a list without its own paging: pages of limit, then the rest', async () => {
    const s = await setup()
    const first = await s.tool(s.ownerToken, 'accounts_list', { limit: 2 })
    expect(first.value.items.map((a: Json) => a.name)).toEqual(['Ibu Sari', 'Pemilik'])
    expect(first.value.total).toBe(3)
    const second = await s.tool(s.ownerToken, 'accounts_list', {
      limit: 2,
      cursor: first.value.nextCursor,
    })
    expect(second.value.items.map((a: Json) => a.name)).toEqual(['Staf Ani'])
    expect(second.value.nextCursor).toBeNull()
  })

  test('a list that pages itself: the count covers every match', async () => {
    const s = await setup()
    for (const amount of [1_000, 2_000, 3_000])
      s.invoices.create(s.staff.id, {
        accountId: s.sari.id,
        lines: [{ description: 'Biaya', amount }],
        issue: true,
      })
    const first = await s.tool(s.staffToken, 'invoices_list', { limit: 2 })
    expect([first.value.items.length, first.value.total, first.value.sums.total]).toEqual([
      2, 3, 6_000,
    ])
    const rest = await s.tool(s.staffToken, 'invoices_list', { cursor: first.value.nextCursor })
    expect([rest.value.items.length, rest.value.nextCursor]).toEqual([1, null])
    const all = [...first.value.items, ...rest.value.items].map((i: Json) => i.total)
    expect(all.sort()).toEqual([1_000, 2_000, 3_000])
  })

  test('50 by default', async () => {
    const s = await setup()
    for (let i = 0; i < 51; i++)
      s.invoices.create(s.staff.id, {
        accountId: s.sari.id,
        lines: [{ description: 'Biaya', amount: 1_000 }],
      })
    const page = await s.tool(s.staffToken, 'invoices_list')
    expect([page.value.items.length, page.value.total]).toEqual([50, 51])
    expect(page.value.nextCursor).not.toBeNull()
  })

  test('a bad cursor or limit is refused at that argument', async () => {
    const s = await setup()
    for (const name of ['accounts_list', 'invoices_list'])
      for (const [args, path] of [
        [{ cursor: 'nonsense' }, '/cursor'],
        [{ cursor: 5 }, '/cursor'],
        [{ limit: 0 }, '/limit'],
        [{ limit: 201 }, '/limit'],
        [{ limit: 2.5 }, '/limit'],
      ] as const) {
        const r = await s.tool(s.staffToken, name, args)
        expect([r.isError, r.value.code, r.value.details.map((d: Json) => d.path)]).toEqual([
          true,
          'validation_failed',
          [path],
        ])
      }
  })

  test('list tools take cursor and limit, not offset; a week is not a list', async () => {
    const s = await setup()
    const { body } = await s.rpc(s.staffToken, 'tools/list')
    const props = (name: string) =>
      Object.keys(body.result.tools.find((t: Json) => t.name === name).inputSchema.properties)
    expect(props('invoices_list')).toEqual([
      'status',
      'overdue',
      'accountId',
      'q',
      'cursor',
      'limit',
    ])
    expect(props('accounts_list')).toEqual(['q', 'role', 'cursor', 'limit'])
    expect(props('sessions_week')).toEqual(['week'])
    // A change that answers a list is not a list to page.
    expect(props('levels_reorder')).toEqual(['ids'])
  })
})
