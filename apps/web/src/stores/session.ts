import type { Role } from '@gsa/shared'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

export type SessionAccount = { id: string; name: string; roles: Role[] }

/**
 * The signed-in Account. Nothing signs in until T10, which adds `load()`
 * (from the session cookie) and `login()`; until then the account is null.
 */
export const useSessionStore = defineStore('session', () => {
  const account = ref<SessionAccount | null>(null)
  const roles = computed<Role[]>(() => account.value?.roles ?? [])

  function setAccount(next: SessionAccount | null) {
    account.value = next
  }

  return { account, roles, setAccount }
})
