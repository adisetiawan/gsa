import type { Role } from '@gsa/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, test } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

async function render(path: string, roles: Role[]) {
  const pinia = createPinia()
  useSessionStore(pinia).setAccount({ id: 'acc', name: 'Test', roles })
  const router = createAppRouter(createMemoryHistory(), () => roles)
  await router.push(path)
  const wrapper = mount(App, { global: { plugins: [pinia, createAppI18n('id'), router] } })
  await flushPromises()
  return wrapper
}

const labels = (wrapper: Awaited<ReturnType<typeof render>>, selector: string) =>
  wrapper.findAll(`${selector} a`).map((a) => a.text())

describe('AppLayout', () => {
  test('admin area: every item in the sidebar and in the mobile bottom nav', async () => {
    const wrapper = await render('/admin/members', ['owner'])
    const items = ['Dasbor', 'Anggota', 'Jadwal', 'Tagihan', 'Pelatih', 'WhatsApp', 'Pengaturan']

    expect(labels(wrapper, 'aside nav')).toEqual(items)
    expect(labels(wrapper, 'nav.fixed')).toEqual(items)
    expect(wrapper.find('main h1').text()).toBe('Anggota')
  })

  test('staff do not see owner-only pages', async () => {
    const wrapper = await render('/admin/members', ['staff'])
    expect(labels(wrapper, 'aside nav')).not.toContain('WhatsApp')
    expect(labels(wrapper, 'nav.fixed')).not.toContain('WhatsApp')
  })

  test('marks the current page as active', async () => {
    const wrapper = await render('/coach/leave', ['coach'])
    const active = wrapper
      .findAll('aside nav a')
      .filter((a) => a.attributes('aria-current') === 'page')
    expect(active.map((a) => a.text())).toEqual(['Izin'])
  })

  test('holder area has its own nav', async () => {
    const wrapper = await render('/', ['holder'])
    expect(labels(wrapper, 'aside nav')).toEqual(['Beranda', 'Jadwal', 'Tagihan', 'Profil'])
  })
})
