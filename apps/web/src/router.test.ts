import type { Role } from '@gsa/shared'
import { describe, expect, test } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter, safeRedirect } from './router'

const at = async (path: string, roles: Role[] | null) => {
  const router = createAppRouter(createMemoryHistory(), () => roles)
  await router.push(path)
  return router.currentRoute.value
}

describe('progress pages (PRG)', () => {
  test.each([
    ['/coach/members', ['coach'], 'coach.members'],
    ['/coach/members/m1', ['coach'], 'coach.members.detail'],
    ['/coach/members/m1', ['holder'], 'home'],
    ['/admin/members/m1/progress', ['staff'], 'admin.members.progress'],
    ['/admin/members/m1/progress', ['coach'], 'coach.today'],
    ['/members/m1/progress', ['holder'], 'holder.progress'],
  ] as const)('%s as %j opens %s', async (path, roles, name) => {
    expect((await at(path, [...roles])).name).toBe(name)
  })
})

describe('route guards', () => {
  test('a signed-out visitor is sent to login and brought back afterwards', async () => {
    const route = await at('/admin/members', null)
    expect(route.name).toBe('login')
    expect(route.query.redirect).toBe('/admin/members')
  })

  test('the login page is open to signed-out visitors', async () => {
    expect((await at('/login', null)).name).toBe('login')
  })

  test.each([
    ['holder', '/admin', 'home'],
    ['coach', '/admin/settings', 'coach.today'],
    ['holder', '/coach', 'home'],
    ['staff', '/coach', 'admin.dashboard'],
  ] as const)('a %s opening %s lands on their own home', async (role, path, name) => {
    expect((await at(path, [role])).name).toBe(name)
  })

  test.each([
    ['owner', '/admin/settings', 'admin.settings'],
    ['staff', '/admin/members', 'admin.members'],
    ['coach', '/coach/leave', 'coach.leave'],
    ['holder', '/invoices', 'invoices'],
    ['owner', '/admin/whatsapp', 'admin.whatsapp'],
  ] as const)('a %s may open %s', async (role, path, name) => {
    expect((await at(path, [role])).name).toBe(name)
  })

  test('an owner-only page inside the admin area keeps staff out', async () => {
    expect((await at('/admin/whatsapp', ['staff'])).name).toBe('admin.dashboard')
    expect((await at('/admin/whatsapp', ['staff', 'owner'])).name).toBe('admin.whatsapp')
  })

  test('the area roles still apply to a page with its own roles', async () => {
    // A coach who is not an admin never reaches an admin page, even an owner-only one.
    expect((await at('/admin/whatsapp', ['coach'])).name).toBe('coach.today')
  })

  test('an Account with several roles may use each area', async () => {
    expect((await at('/coach', ['staff', 'coach'])).name).toBe('coach.today')
    expect((await at('/', ['coach', 'holder'])).name).toBe('home')
  })

  test.each(['/login', '/forgot-pin', '/set-pin'])(
    'a signed-in user opening %s goes home',
    async (path) => {
      expect((await at(path, ['coach'])).name).toBe('coach.today')
    },
  )

  test.each([
    ['/forgot-pin', 'forgot-pin'],
    ['/set-pin', 'set-pin'],
  ])('%s is open to signed-out visitors', async (path, name) => {
    expect((await at(path, null)).name).toBe(name)
  })

  test('unknown paths show not-found', async () => {
    expect((await at('/nope/here', null)).name).toBe('not-found')
  })
})

describe('safeRedirect', () => {
  test.each([
    ['/admin/members?x=1', '/admin/members?x=1'],
    ['//evil.example', null],
    ['/\\evil.example', null],
    ['https://evil.example', null],
    [undefined, null],
    [['/a'], null],
  ])('%j → %j', (input, expected) => {
    expect(safeRedirect(input)).toBe(expected)
  })
})
