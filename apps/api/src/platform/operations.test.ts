import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { treaty } from '@elysiajs/eden'
import { Elysia, t } from 'elysia'
import { createAuditLog } from './audit'
import { createAuthz } from './authz'
import { FakeClock } from './clock'
import type { DbHandle } from './db'
import { AppError } from './errors'
import { createOperations, defineOperation } from './operations'
import { actor, asRole, createTestDb, headerActorResolver } from './test-utils'

const Item = t.Object({ id: t.String(), name: t.String() })

const items = new Map<string, string>()

const list = defineOperation({
  name: 'demo.list',
  description: 'List items.',
  method: 'GET',
  path: '/admin/items',
  roles: ['owner', 'staff'],
  destructive: false,
  input: t.Object({ prefix: t.Optional(t.String()) }),
  response: t.Array(Item),
  handler: ({ input }) =>
    [...items]
      .filter(([, name]) => name.startsWith(input.prefix ?? ''))
      .map(([id, name]) => ({ id, name })),
})

const rename = defineOperation({
  name: 'demo.rename',
  description: 'Rename an item.',
  method: 'PATCH',
  path: '/admin/items',
  roles: ['owner'],
  destructive: false,
  input: t.Object({ id: t.String(), name: t.String() }),
  response: Item,
  handler: ({ input, audit }) => {
    const before = items.get(input.id)
    if (before === undefined) throw new AppError(404, 'not_found', 'No such item')
    items.set(input.id, input.name)
    audit({
      entityType: 'item',
      entityId: input.id,
      before: { name: before },
      after: { name: input.name },
    })
    return { id: input.id, name: input.name }
  },
})

const remove = defineOperation({
  name: 'demo.remove',
  description: 'Delete an item.',
  method: 'DELETE',
  path: '/admin/items',
  roles: ['owner', 'staff'],
  destructive: true,
  input: t.Object({ id: t.String() }),
  response: t.Object({ removed: t.Boolean() }),
  handler: ({ input }) => ({ removed: items.delete(input.id) }),
})

const coachNote = defineOperation({
  name: 'demo.coachNote',
  description: 'Coach-only action.',
  method: 'POST',
  path: '/coach/notes',
  roles: ['coach'],
  destructive: false,
  input: t.Object({ text: t.String() }),
  response: t.Object({ ok: t.Boolean() }),
  handler: () => ({ ok: true }),
})

let h: DbHandle
const setup = () => {
  const audit = createAuditLog(h.db, new FakeClock())
  const ops = createOperations({ authz: createAuthz(), audit, resolveActor: headerActorResolver })
  const app = new Elysia({ prefix: '/api' })
    .get(list.path, ...ops.route(list))
    .patch(rename.path, ...ops.route(rename))
    .delete(remove.path, ...ops.route(remove))
    .post(coachNote.path, ...ops.route(coachNote))
  return { ops, audit, api: treaty(app).api }
}

beforeEach(() => {
  h = createTestDb()
  items.clear()
  items.set('a', 'Apple')
  items.set('b', 'Banana')
})
afterEach(() => h.close())

describe('REST', () => {
  test('runs the handler with typed input for an allowed role', async () => {
    const { api } = setup()

    const { data, error } = await api.admin.items.get({
      query: { prefix: 'B' },
      ...asRole('staff'),
    })

    expect(error).toBeNull()
    expect(data).toEqual([{ id: 'b', name: 'Banana' }])
  })

  test('answers 401 when nobody is signed in', async () => {
    const { api } = setup()

    const { error } = await api.admin.items.get({ query: {} })

    expect(error?.status).toBe(401)
    expect(error?.value).toMatchObject({ code: 'unauthorized' })
  })

  test('answers 403 for a role the operation does not allow, and audits the denial', async () => {
    const { api, audit } = setup()

    const { error } = await api.admin.items.patch({ id: 'a', name: 'Avocado' }, asRole('staff'))

    expect(error?.status).toBe(403)
    expect(items.get('a')).toBe('Apple')
    expect(audit.recent()).toMatchObject([
      {
        action: 'demo.rename',
        status: 'denied',
        errorCode: 'forbidden',
        actorAccountId: 'acc-staff',
      },
    ])
  })

  test('audits a mutation with before/after detail', async () => {
    const { api, audit } = setup()

    const { data } = await api.admin.items.patch({ id: 'a', name: 'Avocado' }, asRole('owner'))

    expect(data).toEqual({ id: 'a', name: 'Avocado' })
    expect(audit.recent()).toMatchObject([
      {
        actorAccountId: 'acc-owner',
        source: 'rest',
        action: 'demo.rename',
        entityType: 'item',
        entityId: 'a',
        status: 'ok',
        summary: {
          input: { id: 'a', name: 'Avocado' },
          before: { name: 'Apple' },
          after: { name: 'Avocado' },
        },
      },
    ])
  })

  test('does not audit reads', async () => {
    const { api, audit } = setup()
    await api.admin.items.get({ query: {}, ...asRole('owner') })
    expect(audit.recent()).toEqual([])
  })

  test('turns an AppError into its status and body, and audits it', async () => {
    const { api, audit } = setup()

    const { error } = await api.admin.items.patch({ id: 'zzz', name: 'X' }, asRole('owner'))

    expect(error?.status).toBe(404)
    expect(error?.value).toEqual({ code: 'not_found', message: 'No such item' })
    expect(audit.recent()).toMatchObject([{ status: 'error', errorCode: 'not_found' }])
  })

  test('does not require confirm for destructive operations over REST', async () => {
    const { api } = setup()
    const { data } = await api.admin.items.delete({ id: 'a' }, asRole('staff'))
    expect(data).toEqual({ removed: true })
  })

  test('refuses to register the same operation twice', () => {
    const { ops } = setup()
    expect(() => ops.route(list)).toThrow('already registered')
  })
})

describe('MCP registry', () => {
  test('exposes admin operations only', () => {
    const { ops } = setup()
    expect(ops.tools().map((tool) => tool.name)).toEqual([
      'demo_list',
      'demo_rename',
      'demo_remove',
    ])
  })

  test('destructive tools declare a required confirm argument', () => {
    const { ops } = setup()
    const tool = ops.tools().find((x) => x.name === 'demo_remove')
    expect(tool?.inputSchema.required).toEqual(['id', 'confirm'])
    expect(tool?.description).toContain('confirm: true')
  })

  test('a destructive tool without confirm is rejected, changes nothing and is audited', async () => {
    const { ops, audit } = setup()

    const outcome = await ops.callTool('demo_remove', actor('staff'), { id: 'a' })

    expect(outcome).toMatchObject({ ok: false, status: 400, body: { code: 'confirm_required' } })
    expect(items.has('a')).toBe(true)
    expect(audit.recent()).toMatchObject([
      { source: 'mcp', action: 'demo.remove', status: 'error', errorCode: 'confirm_required' },
    ])
  })

  test('a destructive tool with confirm runs', async () => {
    const { ops } = setup()
    const outcome = await ops.callTool('demo_remove', actor('staff'), { id: 'a', confirm: true })
    expect(outcome).toEqual({ ok: true, value: { removed: true } })
    expect(items.has('a')).toBe(false)
  })

  test('access is checked before confirm and arguments', async () => {
    const { ops } = setup()
    const outcome = await ops.callTool('demo_rename', actor('staff'), {})
    expect(outcome).toMatchObject({ ok: false, status: 403 })
  })

  test('arguments are validated against the input schema', async () => {
    const { ops } = setup()

    const outcome = await ops.callTool('demo_rename', actor('owner'), { id: 'a' })

    expect(outcome).toMatchObject({ ok: false, status: 422, body: { code: 'validation_failed' } })
    expect(items.get('a')).toBe('Apple')
  })

  test('reads are audited when they come through MCP', async () => {
    const { ops, audit } = setup()

    const outcome = await ops.callTool('demo_list', actor('owner'), {})

    expect(outcome.ok).toBe(true)
    expect(audit.recent()).toMatchObject([{ source: 'mcp', action: 'demo.list', status: 'ok' }])
  })

  test('an admin operation can stay off MCP', async () => {
    const { ops } = setup()
    ops.route(
      defineOperation({
        name: 'demo.upload',
        description: 'Upload a file.',
        method: 'POST',
        path: '/admin/upload',
        roles: ['owner', 'staff'],
        destructive: false,
        mcp: false,
        input: t.Object({}),
        response: t.Object({}),
        handler: () => ({}),
      }),
    )
    expect(ops.tools().map((tool) => tool.name)).not.toContain('demo_upload')
    expect(await ops.callTool('demo_upload', actor('owner'), {})).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  test('coach operations and unknown names are not tools', async () => {
    const { ops } = setup()
    expect(await ops.callTool('demo_coachNote', actor('coach'), { text: 'x' })).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(await ops.callTool('nope', actor('owner'), {})).toMatchObject({ ok: false, status: 404 })
  })

  test('an MCP call without an actor is rejected', async () => {
    const { ops } = setup()
    expect(await ops.callTool('demo_list', null, {})).toMatchObject({ ok: false, status: 401 })
  })
})
