import { isAdmin, type Role } from '@gsa/shared'
import {
  createRouter,
  type RouteLocationRaw,
  type RouteRecordRaw,
  type RouterHistory,
} from 'vue-router'
import type { NavItem } from '@/layouts/nav'
import { adminNav, coachNav, holderNav } from '@/layouts/nav'

declare module 'vue-router' {
  interface RouteMeta {
    /** Roles allowed in this area. Missing means public. */
    roles?: Role[]
    /** Only for signed-out users (login, register). */
    guest?: boolean
    nav?: NavItem[]
    /** i18n key of the page title. */
    title?: string
  }
}

const AppLayout = () => import('@/layouts/AppLayout.vue')
const AuthLayout = () => import('@/layouts/AuthLayout.vue')
const Placeholder = () => import('@/views/PlaceholderView.vue')

const area = (path: string, roles: Role[], nav: NavItem[]): RouteRecordRaw => ({
  path,
  component: AppLayout,
  meta: { roles, nav },
  children: nav.map((item) => ({
    path: item.to === path ? '' : item.to.slice(path === '/' ? 1 : path.length + 1),
    name: item.name,
    component: Placeholder,
    meta: { title: item.label },
  })),
})

export const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    component: AuthLayout,
    meta: { guest: true },
    children: [{ path: '', name: 'login', component: () => import('@/views/LoginView.vue') }],
  },
  area('/admin', ['owner', 'staff'], adminNav),
  area('/coach', ['coach'], coachNav),
  area('/', ['holder'], holderNav),
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/views/NotFoundView.vue'),
  },
]

/** Where a signed-in Account lands: its most powerful area. */
export function homeFor(roles: readonly Role[]): RouteLocationRaw {
  if (isAdmin(roles)) return { name: 'admin.dashboard' }
  if (roles.includes('coach')) return { name: 'coach.today' }
  return { name: 'home' }
}

/**
 * Route guard. Pages with `roles` need a signed-in Account with one of them:
 * signed-out users go to login (and come back after), others to their own home.
 * The API checks access again on every call; this only keeps people out of
 * screens they cannot use.
 */
export function guard(
  to: { fullPath: string; matched: { meta: { roles?: Role[]; guest?: boolean } }[] },
  roles: readonly Role[] | null,
): true | RouteLocationRaw {
  const required = to.matched.find((r) => r.meta.roles)?.meta.roles
  const guestOnly = to.matched.some((r) => r.meta.guest)

  if (roles === null) {
    return required ? { name: 'login', query: { redirect: to.fullPath } } : true
  }
  if (guestOnly) return homeFor(roles)
  if (required && !required.some((r) => roles.includes(r))) return homeFor(roles)
  return true
}

export function createAppRouter(
  history: RouterHistory,
  currentRoles: () => readonly Role[] | null,
) {
  const router = createRouter({ history, routes })
  router.beforeEach((to) => guard(to, currentRoles()))
  return router
}
