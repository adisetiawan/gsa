import { AppError } from '../../platform/errors'
import type { OtpService } from './otp'
import type { IdentityService } from './service'

const phoneTaken = () =>
  new AppError(409, 'phone_taken', 'This number already has an account. Sign in instead.')

/**
 * MEM-1 steps 1–3 (ADR 0003): a code to the number, verify it, then name and
 * PIN create a `holder` Account and sign this browser in. Step 4 (Members) is
 * the members module's, behind the new session.
 */
export function createRegistration(identity: IdentityService, otp: OtpService) {
  return {
    /**
     * A number that already has an Account is told so before any code is
     * sent: registration cannot hide it anyway, and the user belongs on login.
     */
    async request(phone: string) {
      if (identity.findByPhone(phone)) throw phoneTaken()
      const { expiresInSeconds } = await otp.issue({ phone, purpose: 'register', deliver: true })
      return { expiresInSeconds }
    },

    verify(phone: string, code: string) {
      return otp.verify({ phone, purpose: 'register', code })
    },

    async complete(input: { grant: string; name: string; pin: string }) {
      // Checked before the grant is spent, so a typo does not cost it.
      identity.assertPin(input.pin)
      const name = input.name.trim()
      if (!name)
        throw new AppError(422, 'validation_failed', 'A name is required', [
          { path: '/name', message: 'A name is required' },
        ])
      const phone = otp.consume({ grant: input.grant, purpose: 'register' })
      // If an admin created an Account for this number since the code was
      // sent, createAccount refuses it (409 phone_taken) and the user signs in.
      const account = await identity.createAccount({
        phone,
        name,
        roles: ['holder'],
        pin: input.pin,
      })
      return { token: identity.signIn(account.id), account }
    },
  }
}

export type Registration = ReturnType<typeof createRegistration>
