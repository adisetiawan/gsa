import type { Role } from '@gsa/shared'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { api } from '@/api/client'

export type SessionAccount = { id: string; name: string; phone?: string; roles: Role[] }
export type LoginResult = 'ok' | 'invalid' | 'rate_limited' | 'error'

/**
 * The signed-in Account. The session itself is an HttpOnly cookie the page
 * cannot read; `load()` asks the server who it belongs to.
 */
export const useSessionStore = defineStore('session', () => {
  const account = ref<SessionAccount | null>(null)
  const roles = computed<Role[]>(() => account.value?.roles ?? [])

  function setAccount(next: SessionAccount | null) {
    account.value = next
  }

  async function load() {
    const { data } = await api.api.auth.me.get()
    account.value = data ?? null
  }

  async function login(phone: string, pin: string): Promise<LoginResult> {
    const { data, error } = await api.api.auth.login.post({ phone, pin })
    if (data) {
      account.value = data
      return 'ok'
    }
    if (error?.status === 401 || error?.status === 422) return 'invalid'
    if (error?.status === 429) return 'rate_limited'
    return 'error'
  }

  async function logout() {
    await api.api.auth.logout.post()
    account.value = null
  }

  return { account, roles, setAccount, load, login, logout }
})
