import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '@/api/client'
import { errorCode as codeOf } from '@/api/errors'
import { useSessionStore } from './session'

export type RequestResult = 'ok' | 'invalid_phone' | 'too_many_codes' | 'not_sent' | 'error'
export type VerifyResult = 'ok' | 'invalid_code' | 'code_expired' | 'error'
export type ResetResult = 'ok' | 'grant_expired' | 'invalid_pin' | 'error'

/** Which code the grant came from: forgot-PIN (IDN-5) or an admin's invite (IDN-6). */
export type PinPurpose = 'reset_pin' | 'set_pin'

/**
 * Setting a PIN after a code, across its screens: forgot-PIN (IDN-5) and the
 * invite (IDN-6). The grant from a verified code is a secret: it lives only in
 * memory, never in the URL or storage, so a reload starts the flow again.
 */
export const usePinResetStore = defineStore('pinReset', () => {
  const phone = ref('')
  const grant = ref<string | null>(null)
  const purpose = ref<PinPurpose>('reset_pin')

  async function request(to: string): Promise<RequestResult> {
    const { data, error } = await api.api.auth['forgot-pin'].request.post({ phone: to })
    if (data) {
      phone.value = to
      grant.value = null
      return 'ok'
    }
    if (error?.status === 429) return 'too_many_codes'
    if (error?.status === 502) return 'not_sent'
    if (error?.status === 422) return 'invalid_phone'
    return 'error'
  }

  async function verify(code: string, as: PinPurpose = 'reset_pin'): Promise<VerifyResult> {
    const body = { phone: phone.value, code }
    const { data, error } =
      as === 'set_pin'
        ? await api.api.auth.invite.verify.post(body)
        : await api.api.auth['forgot-pin'].verify.post(body)
    if (data) {
      grant.value = data.grant
      purpose.value = as
      return 'ok'
    }
    if (error?.status === 422)
      return codeOf(error) === 'invalid_code' ? 'invalid_code' : 'code_expired'
    return 'error'
  }

  async function reset(pin: string): Promise<ResetResult> {
    if (!grant.value) return 'grant_expired'
    const body = { grant: grant.value, pin }
    const { data, error } =
      purpose.value === 'set_pin'
        ? await api.api.auth.invite['set-pin'].post(body)
        : await api.api.auth['forgot-pin'].reset.post(body)
    if (data) {
      grant.value = null
      phone.value = ''
      useSessionStore().setAccount(data)
      return 'ok'
    }
    if (error?.status === 422) {
      if (codeOf(error) === 'grant_expired') {
        grant.value = null
        return 'grant_expired'
      }
      return 'invalid_pin'
    }
    return 'error'
  }

  return { phone, grant, purpose, request, verify, reset }
})
