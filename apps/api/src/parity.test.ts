import { afterAll, describe, expect, test } from 'bun:test'
import { buildApp } from './app'
import { isAdmin } from './platform/authz'
import { FakeClock } from './platform/clock'
import { toolName } from './platform/operations'
import { createTestDb } from './platform/test-utils'

// MCP-3: REST and MCP are fed by one registry. This guards the wiring around it.
const h = createTestDb()
const { app, operations } = buildApp({ db: h.db, clock: new FakeClock() })
afterAll(() => h.close())

const routes = app.routes.map((r) => `${r.method} ${r.path}`)
const ops = operations.list()

describe('operation parity', () => {
  test('there are operations to check', () => {
    expect(ops.length).toBeGreaterThan(0)
  })

  test.each(ops.map((op) => [op.name, op] as const))(
    '%s is mounted at its declared method and path',
    (_, op) => {
      expect(routes).toContain(`${op.method} /api${op.path}`)
    },
  )

  test('every admin operation is an MCP tool, and nothing else is', () => {
    const expected = ops.filter((op) => isAdmin(op.roles)).map((op) => toolName(op.name))
    expect(operations.tools().map((tool) => tool.name)).toEqual(expected)
  })

  test('every destructive tool requires confirm', () => {
    for (const tool of operations.tools().filter((x) => x.destructive)) {
      expect(tool.inputSchema.required).toContain('confirm')
    }
  })

  test('every /api/admin route is an operation, so none bypasses authorization or audit', () => {
    const declared = new Set(ops.map((op) => `${op.method} /api${op.path}`))
    const adminRoutes = routes.filter((r) => r.split(' ')[1]?.startsWith('/api/admin'))
    expect(adminRoutes.filter((r) => !declared.has(r))).toEqual([])
  })
})
