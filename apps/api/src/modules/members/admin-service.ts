import type { Actor, Authz } from '../../platform/authz'
import { AppError } from '../../platform/errors'
import { type AccountAdmin, MANAGE_ACCOUNT } from '../identity/admin-service'
import type { IdentityService } from '../identity/service'
import type { MemberInput, MembersService } from './service'

/**
 * MEM-4: admins create a Member directly, for walk-ins, without the OTP step
 * (ADR 0003). The holder is found by phone, or created and sent the set-PIN
 * invite like any admin-created Account (IDN-6).
 */
export function createMemberAdmin(deps: {
  authz: Authz
  identity: IdentityService
  accounts: AccountAdmin
  members: MembersService
}) {
  const { authz, identity, accounts, members } = deps

  return {
    async create(
      actor: Actor,
      input: { holderPhone: string; holderName: string; member: MemberInput },
    ) {
      // Checked first, so a mistake in the Member never leaves an Account (and an invite) behind.
      members.validate(input.member)

      const existing = identity.findByPhone(input.holderPhone)
      if (existing) {
        // Owning Members needs the holder role; adding it is a role change (IDN-7).
        const needsRole = !existing.roles.includes('holder')
        const change = { current: existing.roles, next: [...existing.roles, 'holder' as const] }
        if (needsRole && !authz.can(actor, MANAGE_ACCOUNT, change))
          throw new AppError(403, 'forbidden', 'Only the owner can manage owner and staff Accounts')
        // The Member first: if it is refused (a second self profile), the roles stay as they were.
        const member = members.add(existing.id, input.member)
        if (needsRole) identity.addRole(existing.id, 'holder')
        return { member, holder: { id: existing.id, created: false }, invite: null }
      }

      const { account, invite } = await accounts.create(actor, {
        phone: input.holderPhone,
        name: input.holderName,
        roles: ['holder'],
      })
      const member = members.add(account.id, input.member)
      return { member, holder: { id: account.id, created: true }, invite }
    },
  }
}

export type MemberAdmin = ReturnType<typeof createMemberAdmin>
