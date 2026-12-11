import { PublicSettingsSchema, SettingsPatchSchema, SettingsSchema } from '@gsa/shared'
import { Elysia, t } from 'elysia'
import { defineOperation, type Operations } from './operations'
import type { SettingsService } from './settings'

export const settingsOperations = (service: SettingsService) => ({
  get: defineOperation({
    name: 'settings.get',
    description: 'Read every club setting: branding, timezone, billing day, discounts, reminders.',
    method: 'GET',
    path: '/admin/settings',
    roles: ['owner'],
    destructive: false,
    input: t.Object({}),
    response: SettingsSchema,
    handler: () => service.getAll(),
  }),
  update: defineOperation({
    name: 'settings.update',
    description: 'Change one or more club settings. Omitted keys keep their value.',
    method: 'PATCH',
    path: '/admin/settings',
    roles: ['owner'],
    destructive: false,
    input: SettingsPatchSchema,
    response: SettingsSchema,
    handler: ({ input, audit }) => {
      const keys = Object.keys(input) as (keyof typeof input)[]
      const pick = (s: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, s[k]]))
      const before = service.getAll()
      const after = service.update(input)
      audit({ entityType: 'settings', before: pick(before), after: pick(after) })
      return after
    },
  }),
})

/**
 * `GET /settings/public` is open: the SPA needs branding before login.
 * The full read and update are owner-only operations (also MCP tools).
 */
export const settingsRoutes = (service: SettingsService, ops: Operations) => {
  const op = settingsOperations(service)
  return new Elysia()
    .get('/settings/public', () => service.getPublic(), { response: PublicSettingsSchema })
    .get(op.get.path, ...ops.route(op.get))
    .patch(op.update.path, ...ops.route(op.update))
}
