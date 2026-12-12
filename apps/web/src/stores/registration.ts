import { defineStore } from 'pinia'
import { ref } from 'vue'
import { api } from '@/api/client'
import { errorCode } from '@/api/errors'
import { useSessionStore } from './session'

export type RegisterRequestResult =
  | 'ok'
  | 'phone_taken'
  | 'invalid_phone'
  | 'too_many_codes'
  | 'not_sent'
  | 'error'
export type RegisterVerifyResult = 'ok' | 'invalid_code' | 'code_expired' | 'error'
export type RegisterCompleteResult = 'ok' | 'grant_expired' | 'phone_taken' | 'error'

/**
 * Self-registration, steps 1–3 (MEM-1). Like forgot-PIN, the grant from the
 * verified code lives only in memory: a reload starts again.
 */
export const useRegistrationStore = defineStore('registration', () => {
  const phone = ref('')
  const grant = ref<string | null>(null)

  async function request(to: string): Promise<RegisterRequestResult> {
    const { data, error } = await api.api.auth.register.request.post({ phone: to })
    if (data) {
      phone.value = to
      grant.value = null
      return 'ok'
    }
    if (error?.status === 409) return 'phone_taken'
    if (error?.status === 429) return 'too_many_codes'
    if (error?.status === 502) return 'not_sent'
    if (error?.status === 422) return 'invalid_phone'
    return 'error'
  }

  async function verify(code: string): Promise<RegisterVerifyResult> {
    const { data, error } = await api.api.auth.register.verify.post({ phone: phone.value, code })
    if (data) {
      grant.value = data.grant
      return 'ok'
    }
    if (error?.status === 422)
      return errorCode(error) === 'invalid_code' ? 'invalid_code' : 'code_expired'
    return 'error'
  }

  async function complete(name: string, pin: string): Promise<RegisterCompleteResult> {
    if (!grant.value) return 'grant_expired'
    const { data, error } = await api.api.auth.register.complete.post({
      grant: grant.value,
      name,
      pin,
    })
    if (data) {
      grant.value = null
      useSessionStore().setAccount(data)
      return 'ok'
    }
    if (error?.status === 409) {
      grant.value = null
      return 'phone_taken'
    }
    if (error?.status === 422 && errorCode(error) === 'grant_expired') {
      grant.value = null
      return 'grant_expired'
    }
    return 'error'
  }

  return { phone, grant, request, verify, complete }
})
