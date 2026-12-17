#!/usr/bin/env bun
/**
 * T37: verifies every registered operation has a test, and that the tests
 * exercise authorization (a forbidden role is denied, or an anonymous call
 * answers 401). Run with `bun run check:authz`.
 *
 * An operation is "covered" when some `*.test.ts` mentions its route path,
 * its action name (audit assertions) or its MCP tool name; "authorized" when
 * a covering file also asserts a denial (403/401/forbidden/denied). This is a
 * guardrail, not a proof: it catches operations with no test at all, which is
 * the real drift risk.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { buildApp } from '../apps/api/src/app'
import { FakeClock } from '../apps/api/src/platform/clock'
import { toolName } from '../apps/api/src/platform/operations'
import { createTestDb } from '../apps/api/src/platform/test-utils'

const TEST_DIR = join(import.meta.dir, '../apps/api/src')

function* testFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) yield* testFiles(p)
    else if (p.endsWith('.test.ts')) yield p
  }
}

const sources = [...testFiles(TEST_DIR)].map((file) => ({ file, text: readFileSync(file, 'utf8') }))

const handle = createTestDb()
const { operations } = buildApp({ db: handle.db, clock: new FakeClock() })
handle.close()

const DENY = /\b(403|401|forbidden|denied)\b/

type Gap = { name: string; method: string; path: string; test: boolean; auth: boolean }
const gaps: Gap[] = []

for (const op of operations.list()) {
  // A test touches an operation three ways: the raw route path (`call('GET',
  // '/admin/…')`), the Eden client (`s.api.admin.accounts.one.get(…)`), or the
  // action name (an audit assertion). Eden derives its method from the path.
  const segments = op.path.slice(1).split('/').join('.')
  const edenSig = `${segments}.${op.method.toLowerCase()}(`
  const sigs = [op.path, edenSig, `'${op.name}'`, `"${op.name}"`, toolName(op.name)]
  const files = sources.filter(({ text }) => sigs.some((sig) => text.includes(sig)))
  const test = files.length > 0
  const auth = files.some(({ text }) => DENY.test(text))
  if (!test || !auth) gaps.push({ name: op.name, method: op.method, path: op.path, test, auth })
}

console.log(`Checked ${operations.list().length} operations across ${sources.length} test files.`)

if (gaps.length === 0) {
  console.log('Every operation has a test and an authorization denial assertion.')
  process.exit(0)
}

console.log('\nOperations missing a test or an authorization check:')
for (const g of gaps) {
  const flags = [g.test ? 'test' : 'NO TEST', g.auth ? 'auth' : 'NO AUTH'].join(', ')
  console.log(`  ${g.name.padEnd(28)} ${g.method.padEnd(6)} ${g.path.padEnd(34)} (${flags})`)
}
process.exit(1)
