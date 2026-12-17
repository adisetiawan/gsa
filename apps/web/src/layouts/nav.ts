import type { Role } from '@gsa/shared'

export type NavItem = {
  /** Route name. */
  name: string
  to: string
  /** i18n key. */
  label: string
  /** Inline SVG path (24×24, stroke), so the shell needs no icon package. */
  icon: string
  /** Narrows the area's roles for this page (e.g. owner-only within admin). */
  roles?: Role[]
}

const icon = {
  home: 'M3 11.5 12 4l9 7.5M5 10v10h14V10',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4m8-4v4',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6m-6 4h6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9a7 7 0 0 1 14 0',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-13v5l3 2',
  plane: 'M3 12h18M12 3c3 3 3 15 0 18',
  wallet: 'M3 7h18v12H3zM16 13h2M3 7l12-4v4',
  grid: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
  users:
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 10a7 7 0 0 1 14 0m1-10a3 3 0 1 0 0-6m2 16a6 6 0 0 0-3-5',
  whistle: 'M4 14a5 5 0 1 0 10 0V9h7V5H9a5 5 0 0 0-5 5z',
  layers: 'M12 3 3 8l9 5 9-5zM3 13l9 5 9-5',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  chat: 'M4 5h16v11H8l-4 4zM8 10h.01M12 10h.01M16 10h.01',
  key: 'M15 7a4 4 0 1 1-3.9 4.9L4 19v2h3v-2h2v-2h2l1.1-1.1A4 4 0 0 1 15 7zm1 2h.01',
  spark: 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8-3 2-1-2-4-2 1-2-2V4h-4v2l-2 2-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 2v2h4v-2l2-2 2 1 2-4-2-1z',
}

export const holderNav: NavItem[] = [
  { name: 'home', to: '/', label: 'nav.home', icon: icon.home },
  { name: 'schedule', to: '/schedule', label: 'nav.schedule', icon: icon.calendar },
  { name: 'invoices', to: '/invoices', label: 'nav.invoices', icon: icon.receipt },
  { name: 'profile', to: '/profile', label: 'nav.profile', icon: icon.user },
]

export const coachNav: NavItem[] = [
  { name: 'coach.today', to: '/coach', label: 'nav.today', icon: icon.clock },
  { name: 'coach.members', to: '/coach/members', label: 'nav.members', icon: icon.users },
  { name: 'coach.schedule', to: '/coach/schedule', label: 'nav.schedule', icon: icon.calendar },
  { name: 'coach.leave', to: '/coach/leave', label: 'nav.leave', icon: icon.plane },
  { name: 'coach.earnings', to: '/coach/earnings', label: 'nav.earnings', icon: icon.wallet },
]

export const adminNav: NavItem[] = [
  { name: 'admin.dashboard', to: '/admin', label: 'nav.dashboard', icon: icon.grid },
  { name: 'admin.members', to: '/admin/members', label: 'nav.members', icon: icon.users },
  { name: 'admin.schedule', to: '/admin/schedule', label: 'nav.schedule', icon: icon.calendar },
  { name: 'admin.billing', to: '/admin/billing', label: 'nav.billing', icon: icon.receipt },
  { name: 'admin.coaches', to: '/admin/coaches', label: 'nav.coaches', icon: icon.whistle },
  { name: 'admin.classes', to: '/admin/classes', label: 'nav.classes', icon: icon.layers },
  { name: 'admin.skills', to: '/admin/skills', label: 'nav.skills', icon: icon.star },
  {
    name: 'admin.whatsapp',
    to: '/admin/whatsapp',
    label: 'nav.whatsapp',
    icon: icon.chat,
    roles: ['owner'],
  },
  { name: 'admin.accounts', to: '/admin/accounts', label: 'nav.accounts', icon: icon.key },
  { name: 'admin.settings', to: '/admin/settings', label: 'nav.settings', icon: icon.cog },
  { name: 'admin.ai', to: '/admin/ai', label: 'nav.ai', icon: icon.spark },
]

/** The items of an area that these roles may open. */
export const visibleNav = (nav: NavItem[], roles: readonly Role[]) =>
  nav.filter((item) => !item.roles || item.roles.some((r) => roles.includes(r)))
