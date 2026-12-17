import type { Role } from '@gsa/shared'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, test, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import App from '@/App.vue'
import { createAppI18n } from '@/i18n'
import { createAppRouter } from '@/router'
import { useSessionStore } from '@/stores/session'

// Offline: every API call answers "no data", so the shell renders without a server.
vi.mock('@/api/client', () => {
  const offline = (): unknown =>
    new Proxy(() => {}, {
      get: (_, key) => (key === 'then' ? undefined : offline()),
      apply: async () => ({ data: null, error: { status: 503 } }),
    })
  return { api: offline() }
})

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
    const wrapper = await render('/admin/billing', ['owner'])
    const items = [
      'Dasbor',
      'Anggota',
      'Jadwal',
      'Tagihan',
      'Pelatih',
      'Kelas',
      'Keterampilan',
      'WhatsApp',
      'Akun',
      'Pengaturan',
      'Asisten AI',
    ]

    expect(labels(wrapper, 'aside nav')).toEqual(items)
    expect(wrapper.find('main h1').text()).toBe('Tagihan')

    // Phone bar: the first 4 and "More"; the rest wait in the sheet.
    expect(labels(wrapper, 'nav.fixed')).toEqual(items.slice(0, 4))
    const more = wrapper.get('[data-test=more]')
    expect(more.text()).toBe('Lainnya')
    expect(more.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[data-test=more-sheet]').exists()).toBe(false)

    await more.trigger('click')
    expect(more.attributes('aria-expanded')).toBe('true')
    expect(labels(wrapper, '[data-test=more-sheet]')).toEqual(items.slice(4))
  })

  test('the sheet closes on Escape, on the backdrop, and after choosing a page', async () => {
    const wrapper = await render('/admin/billing', ['owner'])
    const more = wrapper.get('[data-test=more]')
    const isOpen = () => wrapper.find('[data-test=more-sheet]').exists()

    await more.trigger('click')
    await wrapper.get('nav.fixed').trigger('keydown', { key: 'Escape' })
    expect(isOpen()).toBe(false)

    await more.trigger('click')
    await wrapper.get('[data-test=more-backdrop]').trigger('click')
    expect(isOpen()).toBe(false)

    await more.trigger('click')
    await wrapper.get('[data-test=more-sheet] a[href="/admin/settings"]').trigger('click')
    // The page is loaded lazily: wait for the navigation, however long the import takes.
    await vi.waitFor(async () => {
      await flushPromises()
      expect(isOpen()).toBe(false)
    })
  })

  test('a page inside "More" marks the button, and the item in the sheet, as current', async () => {
    const wrapper = await render('/admin/settings', ['owner'])
    expect(wrapper.get('[data-test=more]').classes()).toContain('text-primary')
    await wrapper.get('[data-test=more]').trigger('click')
    const current = wrapper
      .findAll('[data-test=more-sheet] a')
      .filter((a) => a.attributes('aria-current') === 'page')
    expect(current.map((a) => a.text())).toEqual(['Pengaturan'])

    const onBar = await render('/admin/billing', ['owner'])
    expect(onBar.get('[data-test=more]').classes()).not.toContain('text-primary')
  })

  test('a sub-page keeps its section current (an Account under Akun)', async () => {
    const wrapper = await render('/admin/accounts/new', ['owner'])
    const active = wrapper
      .findAll('aside nav a')
      .filter((a) => a.attributes('aria-current') === 'page')
    expect(active.map((a) => a.text())).toEqual(['Akun'])

    // On phones Akun sits in the sheet; it is marked there too.
    expect(wrapper.get('[data-test=more]').classes()).toContain('text-primary')
    await wrapper.get('[data-test=more]').trigger('click')
    const inSheet = wrapper
      .findAll('[data-test=more-sheet] a')
      .filter((a) => a.attributes('aria-current') === 'page')
    expect(inSheet.map((a) => a.text())).toEqual(['Akun'])
  })

  test('staff do not see owner-only pages', async () => {
    const wrapper = await render('/admin/billing', ['staff'])
    expect(labels(wrapper, 'aside nav')).not.toContain('WhatsApp')
    await wrapper.get('[data-test=more]').trigger('click')
    expect(labels(wrapper, '[data-test=more-sheet]')).toEqual([
      'Pelatih',
      'Kelas',
      'Keterampilan',
      'Akun',
      'Pengaturan',
      'Asisten AI', // each admin's own tokens: staff too
    ])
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
    // Short navs fit the phone bar whole: no "More".
    expect(labels(wrapper, 'nav.fixed')).toEqual(['Beranda', 'Jadwal', 'Tagihan', 'Profil'])
    expect(wrapper.find('[data-test=more]').exists()).toBe(false)
  })
})
