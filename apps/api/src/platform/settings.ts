import {
  DEFAULT_SETTINGS,
  isValidTimeZone,
  type PublicSettings,
  type SettingKey,
  type Settings,
  type SettingsPatch,
  SettingsSchema,
} from '@gsa/shared'
import { Value } from '@sinclair/typebox/value'
import type { Clock } from './clock'
import type { Db } from './db'
import { AppError, type ErrorIssue } from './errors'
import { settings } from './settings.schema'

export type SettingsIssue = ErrorIssue

export class SettingsValidationError extends AppError {
  constructor(readonly issues: SettingsIssue[]) {
    super(
      422,
      'validation_failed',
      `Invalid settings: ${issues.map((i) => `${i.path} ${i.message}`).join('; ')}`,
      issues,
    )
    this.name = 'SettingsValidationError'
  }
}

const KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[]

function validate(candidate: Record<string, unknown>): SettingsIssue[] {
  const issues: SettingsIssue[] = [...Value.Errors(SettingsSchema, candidate)].map((e) => ({
    path: e.path || '/',
    message: e.message,
  }))
  if (typeof candidate.timezone === 'string' && !isValidTimeZone(candidate.timezone)) {
    issues.push({ path: '/timezone', message: 'Unknown IANA timezone' })
  }
  return issues
}

/**
 * Club-wide settings (PLT-2). Rows hold only keys that were changed; every
 * other key reads as its default. A stored value that no longer validates
 * (e.g. edited by hand) also reads as the default rather than breaking reads.
 *
 * Owner-only access is enforced by the operations in settings.routes.ts.
 */
export function createSettingsService(db: Db, clock: Clock) {
  function getAll(): Settings {
    const stored = new Map(
      db
        .select()
        .from(settings)
        .all()
        .map((r) => [r.key, r.value]),
    )
    const result: Record<string, unknown> = { ...DEFAULT_SETTINGS }
    for (const key of KEYS) {
      if (!stored.has(key)) continue
      const value = stored.get(key)
      if (validate({ ...result, [key]: value }).length === 0) result[key] = value
    }
    return result as Settings
  }

  function getPublic(): PublicSettings {
    const { clubName, logo, primaryColor, timezone, currency, locale } = getAll()
    return { clubName, logo, primaryColor, timezone, currency, locale }
  }

  function update(patch: SettingsPatch): Settings {
    const changes = Object.entries(patch).filter(([, v]) => v !== undefined)
    const candidate = { ...getAll(), ...Object.fromEntries(changes) }
    const issues = validate(candidate)
    if (issues.length > 0) throw new SettingsValidationError(issues)

    const updatedAt = clock.now().toISOString()
    db.transaction((tx) => {
      for (const [key, value] of changes) {
        tx.insert(settings)
          .values({ key, value, updatedAt })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } })
          .run()
      }
    })
    return getAll()
  }

  return { getAll, getPublic, update }
}

export type SettingsService = ReturnType<typeof createSettingsService>
