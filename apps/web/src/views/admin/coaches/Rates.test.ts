import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createAppI18n } from '@/i18n'
import { useBrandingStore } from '@/stores/branding'
import { useSessionStore } from '@/stores/session'
import RatesView from './RatesView.vue'

type Reply = { data: unknown; error: { status: number; value?: unknown } | null }
const ok = (data: unknown): Reply => ({ data, error: null })

const fake = vi.hoisted(() => ({
  list: vi.fn<(o: { query: Record<string, never> }) => Promise<Reply>>(),
  setDefault: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
  setCoach: vi.fn<(b: Record<string, unknown>) => Promise<Reply>>(),
}))
vi.mock('@/api/client', () => ({
  api: {
    api: {
      admin: {
        rates: Object.assign(() => {}, {
          get: fake.list,
          default: { put: fake.setDefault },
          coach: { put: fake.setCoach },
        }),
      },
    },
  },
}))

const RATES = {
  defaults: [
    { classType: { id: 'group', name: 'Group' }, archived: false, rate: 100000 },
    { classType: { id: 'private', name: 'Private 1-on-1' }, archived: false, rate: null },
    { classType: { id: 'old', name: 'Lama' }, archived: true, rate: null },
    { classType: { id: 'kept', name: 'Arsip bertarif' }, archived: true, rate: 50000 },
  ],
  coaches: [
    { coach: { id: 'c1', name: 'Coach Budi' }, rates: [{ classTypeId: 'group', rate: 150000 }] },
    { coach: { id: 'c2', name: 'Coach Citra' }, rates: [] },
  ],
}

async function render(roles: ('owner' | 'staff')[] = ['owner']) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const branding = useBrandingStore()
  branding.settings = { ...branding.settings, currency: 'IDR', locale: 'id-ID' }
  useSessionStore().setAccount({ id: 'o1', name: 'Pemilik', roles })
  const wrapper = mount(RatesView, {
    global: { plugins: [pinia, createAppI18n('en')] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
const texts = (w: VueWrapper, selector: string) =>
  w.findAll(selector).map((e) => e.text().replace(/\s+/g, ' '))

beforeEach(() => {
  fake.list.mockResolvedValue(ok(RATES))
  fake.setDefault.mockResolvedValue(ok({ classTypeId: 'group', rate: 120000 }))
  fake.setCoach.mockResolvedValue(ok({ coachId: 'c1', classTypeId: 'group', rate: null }))
})
afterEach(() => {
  vi.resetAllMocks()
  document.body.innerHTML = ''
})

describe('coach rates (PAY-1)', () => {
  test('defaults per class type (archived ones only if they have a rate), and what each coach is paid', async () => {
    const w = await render()
    expect(texts(w, '[data-test=default-rate]')).toEqual([
      'Rp 100.000 / hour',
      'No rate set: paid 0',
      'Rp 50.000 / hour',
    ])
    expect(w.findAll('[data-test=default]').map((d) => d.find('.font-medium').text())).toEqual([
      'Group',
      'Private 1-on-1',
      'Arsip bertarif',
    ])
    const coaches = w.findAll('[data-test=coach]')
    expect(coaches.map((c) => c.find('h3').text())).toEqual(['Coach Budi', 'Coach Citra'])
    expect(
      coaches[0]?.findAll('[data-test=paid]').map((p) => p.text().replace(/\s+/g, ' ')),
    ).toEqual(['Rp 150.000 / hour · own rate', 'No rate set: paid 0', 'Rp 50.000 / hour · default'])
    expect(coaches[1]?.findAll('[data-test=paid]')[0]?.text().replace(/\s+/g, ' ')).toBe(
      'Rp 100.000 / hour · default',
    )
    expect(w.find('[data-test=owner-only]').exists()).toBe(false)
  })

  test('the owner changes a default rate, or removes it', async () => {
    const w = await render()
    await w.findAll('[data-test=edit-default]')[0]?.trigger('click')
    expect((w.get('[data-test=rate-input]').element as HTMLInputElement).value).toBe('100000')
    await w.get('[data-test=rate-input]').setValue('120000')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.setDefault).toHaveBeenCalledWith({ classTypeId: 'group', rate: 120000 })
    expect(fake.list).toHaveBeenCalledTimes(2)
    expect(w.find('[data-test=rate-input]').exists()).toBe(false)

    await w.findAll('[data-test=edit-default]')[0]?.trigger('click')
    await w.get('[data-test=clear-rate]').trigger('click')
    await flushPromises()
    expect(fake.setDefault).toHaveBeenLastCalledWith({ classTypeId: 'group', rate: null })
  })

  test('a type with no rate starts empty and has nothing to remove', async () => {
    const w = await render()
    await w.findAll('[data-test=edit-default]')[1]?.trigger('click')
    expect((w.get('[data-test=rate-input]').element as HTMLInputElement).value).toBe('')
    expect(w.find('[data-test=clear-rate]').exists()).toBe(false)
    expect(w.get('[data-test=save-rate]').attributes('disabled')).toBeDefined()
  })

  test('the owner sets a coach’s own rate, or goes back to the default', async () => {
    const w = await render()
    // Citra, Group: paid the default, so the form starts empty.
    const citra = w.findAll('[data-test=coach]')[1]
    await citra?.findAll('[data-test=edit-coach-rate]')[0]?.trigger('click')
    expect((w.get('[data-test=rate-input]').element as HTMLInputElement).value).toBe('')
    expect(w.find('[data-test=clear-rate]').exists()).toBe(false)
    await w.get('[data-test=rate-input]').setValue('130000')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(fake.setCoach).toHaveBeenCalledWith({
      coachId: 'c2',
      classTypeId: 'group',
      rate: 130000,
    })

    // Budi, Group: his own rate, which can be removed.
    await w
      .findAll('[data-test=coach]')[0]
      ?.findAll('[data-test=edit-coach-rate]')[0]
      ?.trigger('click')
    expect((w.get('[data-test=rate-input]').element as HTMLInputElement).value).toBe('150000')
    await w.get('[data-test=clear-rate]').trigger('click')
    await flushPromises()
    expect(fake.setCoach).toHaveBeenLastCalledWith({
      coachId: 'c1',
      classTypeId: 'group',
      rate: null,
    })
  })

  test('only a whole amount can be saved; a refusal is shown', async () => {
    fake.setDefault.mockResolvedValue({
      data: null,
      error: {
        status: 422,
        value: {
          code: 'validation_failed',
          message: 'x',
          details: [{ path: '/rate', message: 'x' }],
        },
      },
    })
    const w = await render()
    await w.findAll('[data-test=edit-default]')[0]?.trigger('click')
    await w.get('[data-test=rate-input]').setValue('12.5')
    expect(w.get('[data-test=save-rate]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test=rate-input]').attributes('aria-invalid')).toBe('true')
    await w.get('[data-test=rate-input]').setValue('5')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toBe('Enter a whole amount from 0.')
  })

  test('staff see the rates but cannot change them', async () => {
    const w = await render(['staff'])
    expect(w.get('[data-test=owner-only]').text()).toBe('Only the owner can change rates.')
    expect(w.findAll('[data-test=default]')).toHaveLength(3)
    expect(w.find('[data-test=edit-default]').exists()).toBe(false)
    expect(w.find('[data-test=edit-coach-rate]').exists()).toBe(false)
  })
})
