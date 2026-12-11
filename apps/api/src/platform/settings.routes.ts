import { PublicSettingsSchema } from '@gsa/shared'
import { Elysia } from 'elysia'
import type { SettingsService } from './settings'

/**
 * Public read of branding/locale/time settings, used by the SPA before login.
 * The owner-only full read and update are added as operations once auth and
 * the operation registry exist (T4, T10).
 */
export const settingsRoutes = (service: SettingsService) =>
  new Elysia().get('/settings/public', () => service.getPublic(), {
    response: PublicSettingsSchema,
  })
