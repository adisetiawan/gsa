import { isAdmin, type Role } from '@gsa/shared'
import {
  createRouter,
  type RouteComponent,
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
const MemberProgress = () => import('@/views/progress/MemberProgressView.vue')

/** Built pages by route name; every other nav item shows the placeholder until its task lands. */
const views: Record<string, RouteComponent | (() => Promise<RouteComponent>)> = {
  'admin.dashboard': () => import('@/views/admin/DashboardView.vue'),
  'admin.whatsapp': () => import('@/views/admin/WhatsAppView.vue'),
  'admin.accounts': () => import('@/views/admin/AccountsView.vue'),
  'admin.ai': () => import('@/views/admin/ApiTokensView.vue'),
  'admin.members': () => import('@/views/admin/MembersView.vue'),
  'admin.classes': () => import('@/views/admin/classes/ClassesView.vue'),
  'admin.skills': () => import('@/views/admin/skills/SkillsView.vue'),
  'coach.members': () => import('@/views/coach/MembersView.vue'),
  'admin.schedule': () => import('@/views/admin/schedule/ScheduleView.vue'),
  'admin.billing': () => import('@/views/admin/billing/InvoicesView.vue'),
  'admin.coaches': () => import('@/views/admin/coaches/ReportView.vue'),
  'coach.schedule': () => import('@/views/coach/ScheduleView.vue'),
  'coach.leave': () => import('@/views/coach/LeaveView.vue'),
  schedule: () => import('@/views/holder/ScheduleView.vue'),
  home: () => import('@/views/holder/HomeView.vue'),
  invoices: () => import('@/views/holder/InvoicesView.vue'),
}

/** An area: one page per nav item, plus pages reached from them (`extra`). */
const area = (
  path: string,
  roles: Role[],
  nav: NavItem[],
  extra: RouteRecordRaw[] = [],
): RouteRecordRaw => ({
  path,
  component: AppLayout,
  meta: { roles, nav },
  children: [
    ...nav.map((item) => ({
      path: item.to === path ? '' : item.to.slice(path === '/' ? 1 : path.length + 1),
      name: item.name,
      component: views[item.name] ?? Placeholder,
      meta: { title: item.label, ...(item.roles ? { roles: item.roles } : {}) },
    })),
    ...extra,
  ],
})

/** A signed-out page in the small centred card. */
const authPage = (
  path: string,
  name: string,
  component: () => Promise<RouteComponent>,
): RouteRecordRaw => ({
  path,
  component: AuthLayout,
  meta: { guest: true },
  children: [{ path: '', name, component }],
})

export const routes: RouteRecordRaw[] = [
  authPage('/login', 'login', () => import('@/views/auth/LoginView.vue')),
  authPage('/forgot-pin', 'forgot-pin', () => import('@/views/auth/ForgotPinView.vue')),
  authPage('/set-pin', 'set-pin', () => import('@/views/auth/SetPinView.vue')),
  authPage('/invite', 'invite', () => import('@/views/auth/InviteView.vue')),
  authPage('/register', 'register', () => import('@/views/auth/RegisterView.vue')),
  {
    // MEM-1 step 4: signed in by step 3, still in the registration card.
    path: '/register/members',
    component: AuthLayout,
    meta: { roles: ['holder'] },
    children: [
      {
        path: '',
        name: 'register.members',
        component: () => import('@/views/auth/RegisterMembersView.vue'),
      },
    ],
  },
  area('/admin', ['owner', 'staff'], adminNav, [
    {
      path: 'schedule/clone',
      name: 'admin.schedule.clone',
      component: () => import('@/views/admin/schedule/CloneView.vue'),
      meta: { title: 'schedule.clone.title' },
    },
    {
      path: 'schedule/new',
      name: 'admin.schedule.new',
      component: () => import('@/views/admin/schedule/SessionFormView.vue'),
      meta: { title: 'schedule.new' },
    },
    {
      path: 'schedule/:id/attendance',
      name: 'admin.schedule.attendance',
      component: () => import('@/views/attendance/AttendanceView.vue'),
      props: { area: 'admin' },
      meta: { title: 'attendance.title' },
    },
    {
      path: 'schedule/:id',
      name: 'admin.schedule.detail',
      component: () => import('@/views/admin/schedule/SessionFormView.vue'),
      meta: { title: 'schedule.edit' },
    },
    {
      path: 'skills/levels',
      name: 'admin.skills.levels',
      component: () => import('@/views/admin/skills/NamedListView.vue'),
      props: { kind: 'levels' },
      meta: { title: 'skills.tabs.levels' },
    },
    {
      path: 'skills/categories',
      name: 'admin.skills.categories',
      component: () => import('@/views/admin/skills/NamedListView.vue'),
      props: { kind: 'categories' },
      meta: { title: 'skills.tabs.categories' },
    },
    {
      path: 'classes/memberships',
      name: 'admin.classes.memberships',
      component: () => import('@/views/admin/classes/MembershipTypesView.vue'),
      meta: { title: 'classes.tabs.memberships' },
    },
    {
      path: 'classes/memberships/new',
      name: 'admin.classes.memberships.new',
      component: () => import('@/views/admin/classes/MembershipTypeFormView.vue'),
      meta: { title: 'membershipTypes.new', roles: ['owner'] },
    },
    {
      path: 'classes/memberships/:id',
      name: 'admin.classes.memberships.detail',
      component: () => import('@/views/admin/classes/MembershipTypeFormView.vue'),
      meta: { title: 'membershipTypes.edit', roles: ['owner'] },
    },
    {
      path: 'attendance/uncovered',
      name: 'admin.uncovered',
      component: () => import('@/views/admin/UncoveredView.vue'),
      meta: { title: 'dashboard.uncovered' },
    },
    {
      path: 'messages',
      name: 'admin.messages',
      component: () => import('@/views/admin/FailedMessagesView.vue'),
      meta: { title: 'dashboard.failedMessages' },
    },
    {
      path: 'coaches/rates',
      name: 'admin.coaches.rates',
      component: () => import('@/views/admin/coaches/RatesView.vue'),
      meta: { title: 'nav.coaches' },
    },
    {
      path: 'classes/types',
      name: 'admin.classes.types',
      component: () => import('@/views/admin/classes/ClassTypesView.vue'),
      meta: { title: 'nav.classes' },
    },
    {
      path: 'classes/new',
      name: 'admin.classes.new',
      component: () => import('@/views/admin/classes/ClassFormView.vue'),
      meta: { title: 'classes.new' },
    },
    {
      path: 'classes/:id',
      name: 'admin.classes.detail',
      component: () => import('@/views/admin/classes/ClassFormView.vue'),
      meta: { title: 'classes.edit' },
    },
    {
      path: 'members/new',
      name: 'admin.members.new',
      component: () => import('@/views/admin/MemberNewView.vue'),
      meta: { title: 'members.admin.new' },
    },
    {
      path: 'members/:id/progress',
      name: 'admin.members.progress',
      component: MemberProgress,
      props: { area: 'admin' },
      meta: { title: 'progress.title' },
    },
    {
      path: 'members/:id',
      name: 'admin.members.detail',
      component: () => import('@/views/admin/MemberDetailView.vue'),
      meta: { title: 'nav.members' },
    },
    {
      path: 'billing/new',
      name: 'admin.billing.new',
      component: () => import('@/views/admin/billing/InvoiceFormView.vue'),
      meta: { title: 'billing.new' },
    },
    {
      path: 'billing/:id/edit',
      name: 'admin.billing.edit',
      component: () => import('@/views/admin/billing/InvoiceFormView.vue'),
      meta: { title: 'billing.edit' },
    },
    {
      path: 'billing/:id',
      name: 'admin.billing.detail',
      component: () => import('@/views/admin/billing/InvoiceView.vue'),
      meta: { title: 'nav.billing' },
    },
    {
      path: 'accounts/new',
      name: 'admin.accounts.new',
      component: () => import('@/views/admin/AccountNewView.vue'),
      meta: { title: 'accounts.new' },
    },
    {
      path: 'accounts/:id',
      name: 'admin.accounts.detail',
      component: () => import('@/views/admin/AccountDetailView.vue'),
      meta: { title: 'nav.accounts' },
    },
  ]),
  area('/coach', ['coach'], coachNav, [
    {
      path: 'members/:id',
      name: 'coach.members.detail',
      component: MemberProgress,
      props: { area: 'coach' },
      meta: { title: 'progress.title' },
    },
    {
      path: 'sessions/:id/attendance',
      name: 'coach.attendance',
      component: () => import('@/views/attendance/AttendanceView.vue'),
      props: { area: 'coach' },
      meta: { title: 'attendance.title' },
    },
  ]),
  area('/', ['holder'], holderNav, [
    {
      path: 'members/new',
      name: 'holder.members.new',
      component: () => import('@/views/holder/MemberNewView.vue'),
      meta: { title: 'members.home.add' },
    },
    {
      path: 'members/:id/progress',
      name: 'holder.progress',
      component: () => import('@/views/holder/ProgressView.vue'),
      meta: { title: 'progress.title' },
    },
    {
      path: 'invoices/:id',
      name: 'holder.invoice',
      component: () => import('@/views/holder/InvoiceView.vue'),
      meta: { title: 'nav.invoices' },
    },
    {
      path: 'members/:id',
      name: 'holder.member',
      component: () => import('@/views/holder/MemberView.vue'),
      meta: { title: 'nav.home' },
    },
  ]),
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
 * Route guard. Pages with `roles` need a signed-in Account with one of them,
 * at every level (an owner-only page inside the admin area needs both):
 * signed-out users go to login (and come back after), others to their own home.
 * The API checks access again on every call; this only keeps people out of
 * screens they cannot use.
 */
export function guard(
  to: { fullPath: string; matched: { meta: { roles?: Role[]; guest?: boolean } }[] },
  roles: readonly Role[] | null,
): true | RouteLocationRaw {
  const required = to.matched.flatMap((r) => (r.meta.roles ? [r.meta.roles] : []))
  const guestOnly = to.matched.some((r) => r.meta.guest)

  if (roles === null) {
    return required.length > 0 ? { name: 'login', query: { redirect: to.fullPath } } : true
  }
  if (guestOnly) return homeFor(roles)
  if (!required.every((allowed) => allowed.some((r) => roles.includes(r)))) return homeFor(roles)
  return true
}

/** Only same-site paths: `?redirect=//evil.example` must not send anyone off-site. */
export function safeRedirect(value: unknown): string | null {
  return typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.startsWith('/\\')
    ? value
    : null
}

/** `ready` resolves once the session is known, so the first navigation is guarded correctly. */
export function createAppRouter(
  history: RouterHistory,
  currentRoles: () => readonly Role[] | null,
  ready: Promise<unknown> = Promise.resolve(),
) {
  const router = createRouter({ history, routes })
  router.beforeEach(async (to) => {
    await ready.catch(() => {})
    return guard(to, currentRoles())
  })
  return router
}
