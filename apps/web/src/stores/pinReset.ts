import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '@/api/client'
import { useSessionStore } from './session'

export type RequestResult = 'ok' | 'invalid_phone' | 'too_many_codes' | 'not_sent' | 'error'
export type VerifyResult = 'ok' | 'invalid_code' | 'code_expired' | 'error'
export type ResetResult = 'ok' | 'grant_expired' | 'invalid_pin' | 'error'

const codeOf = (error: { value?: unknown } | null) => {
  const value = error?.value
  return value && typeof value === 'object' && 'code' in value ? String(value.code) : undefined
}

/**
 * Forgot-PIN (IDN-5) across its screens. The grant from a verified code is a
 * secret: it lives only in memory, never in the URL or storage, so a reload
 * starts the flow again.
 */
export const usePinResetStore = defineStore('pinReset', () => {
  const phone = ref('')
  const grant = ref<string | null>(null)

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

  async function verify(code: string): Promise<VerifyResult> {
    const { data, error } = await api.api.auth['forgot-pin'].verify.post({
      phone: phone.value,
      code,
    })
    if (data) {
      grant.value = data.grant
      return 'ok'
    }
    if (error?.status === 422)
      return codeOf(error) === 'invalid_code' ? 'invalid_code' : 'code_expired'
    return 'error'
  }

  async function reset(pin: string): Promise<ResetResult> {
    if (!grant.value) return 'grant_expired'
    const { data, error } = await api.api.auth['forgot-pin'].reset.post({ grant: grant.value, pin })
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

  return { phone, grant, request, verify, reset }
})
