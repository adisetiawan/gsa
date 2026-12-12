import type { Role } from '@gsa/shared'

export { ADMIN_ROLES, isAdmin, ROLES, type Role } from '@gsa/shared'

/** Who is acting. `null` means nobody is signed in. */
export type Actor = { accountId: string; roles: readonly Role[] }

export type Rule<R = unknown> = (actor: Actor, resource: R) => boolean

export const anyRole =
  (roles: readonly Role[]): Rule =>
  (actor) =>
    actor.roles.some((r) => roles.includes(r))

/**
 * The single place authorization is decided (IDN-9). Every action has one rule;
 * actions without a rule, and anonymous actors, are denied. Operations register
 * a role rule for their name; services define finer rules (e.g. a holder may
 * only reach their own Members) and call `can(actor, action, resource)`.
 */
export function createAuthz() {
  const rules = new Map<string, Rule<never>>()

  return {
    define<R>(action: string, rule: Rule<R>) {
      if (rules.has(action)) throw new Error(`Authorization rule already defined: ${action}`)
      rules.set(action, rule as Rule<never>)
    },
    can<R>(actor: Actor | null, action: string, resource?: R): boolean {
      if (!actor) return false
      const rule = rules.get(action) as Rule<R | undefined> | undefined
      return rule ? rule(actor, resource) : false
    },
  }
}

export type Authz = ReturnType<typeof createAuthz>
