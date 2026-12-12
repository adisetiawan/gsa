import type { Role } from '@gsa/shared'
import { describe, expect, test } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter } from './router'

const at = async (path: string, roles: Role[] | null) => {
  const router = createAppRouter(createMemoryHistory(), () => roles)
  await router.push(path)
  return router.currentRoute.value
}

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
  ] as const)('a %s may open %s', async (role, path, name) => {
    expect((await at(path, [role])).name).toBe(name)
  })

  test('an Account with several roles may use each area', async () => {
    expect((await at('/coach', ['staff', 'coach'])).name).toBe('coach.today')
    expect((await at('/', ['coach', 'holder'])).name).toBe('home')
  })

  test('a signed-in user opening login goes home', async () => {
    expect((await at('/login', ['coach'])).name).toBe('coach.today')
  })

  test('unknown paths show not-found', async () => {
    expect((await at('/nope/here', null)).name).toBe('not-found')
  })
})
