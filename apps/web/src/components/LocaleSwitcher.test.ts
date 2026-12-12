import { mount } from '@vue/test-utils'
import { describe, expect, test } from 'vitest'
import { useI18n } from 'vue-i18n'
import { createAppI18n } from '@/i18n'
import LocaleSwitcher from './LocaleSwitcher.vue'

describe('LocaleSwitcher', () => {
  test('switches the UI language', async () => {
    const i18n = createAppI18n('id')
    const Title = {
      setup: () => ({ t: useI18n().t }),
      template: '<h1>{{ t("auth.title") }}</h1>',
    }
    const wrapper = mount(
      { components: { LocaleSwitcher, Title }, template: '<Title /><LocaleSwitcher />' },
      {
        global: { plugins: [i18n] },
      },
    )
    expect(wrapper.find('h1').text()).toBe('Masuk')

    await wrapper.find('button[title="English"]').trigger('click')

    expect(wrapper.find('h1').text()).toBe('Sign in')
    expect(wrapper.find('button[title="English"]').attributes('aria-pressed')).toBe('true')
  })
})
