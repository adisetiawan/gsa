import { mount } from '@vue/test-utils'
import { describe, expect, test } from 'vitest'
import CodeInput from './CodeInput.vue'
import OtpInput from './OtpInput.vue'
import PinInput from './PinInput.vue'

const mountCode = (props: Partial<InstanceType<typeof CodeInput>['$props']> = {}) =>
  mount(CodeInput, {
    props: { length: 6, autocomplete: 'one-time-code', name: 'code', label: 'Code', ...props },
    attachTo: document.body,
  })
const boxes = (w: { findAll: (s: string) => { text: () => string }[] }) =>
  w.findAll('[data-test=box]').map((b) => b.text())

describe('CodeInput', () => {
  test('keeps digits only, up to the length, and draws them in the boxes', async () => {
    const w = mountCode({ length: 4 })
    await w.get('input').setValue('1a2 3-45')

    expect((w.get('input').element as HTMLInputElement).value).toBe('1234')
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual(['1234'])
    expect(boxes(w)).toEqual(['1', '2', '3', '4'])
  })

  test('a pasted or autofilled code fills every box and completes once', async () => {
    const w = mountCode()
    await w.get('input').setValue('12 34 56')

    expect(boxes(w)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(w.emitted('complete')).toEqual([['123456']])
  })

  test('typing digit by digit completes only at the last one', async () => {
    const w = mountCode({ length: 4 })
    for (const value of ['1', '12', '123']) await w.get('input').setValue(value)
    expect(w.emitted('complete')).toBeUndefined()
    await w.get('input').setValue('1234')
    expect(w.emitted('complete')).toEqual([['1234']])
  })

  test('backspace removes the last digit', async () => {
    const w = mountCode({ length: 4, modelValue: '123' })
    await w.get('input').setValue('12')
    expect(boxes(w)).toEqual(['1', '2', '', ''])
  })

  test('one labelled field for assistive tech; the boxes are hidden from it', () => {
    const w = mountCode({ invalid: true })
    const input = w.get('input')
    expect(w.get('label').attributes('for')).toBe(input.attributes('id'))
    expect(input.attributes('inputmode')).toBe('numeric')
    expect(input.attributes('maxlength')).toBe('6')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(w.get('[aria-hidden=true]').findAll('[data-test=box]')).toHaveLength(6)
  })

  test('the box for the next digit is highlighted while focused', async () => {
    const w = mountCode({ length: 4, modelValue: '12' })
    await w.get('input').trigger('focus')
    const active = w.findAll('[data-test=box]').map((b) => b.classes().includes('border-primary'))
    expect(active).toEqual([false, false, true, false])
  })
})

describe('PinInput', () => {
  test('4 masked digits as a password field', async () => {
    const w = mount(PinInput, { props: { label: 'PIN' } })
    const input = w.get('input')
    expect(input.attributes()).toMatchObject({
      type: 'password',
      maxlength: '4',
      name: 'pin',
      autocomplete: 'current-password',
    })
    await input.setValue('1234')
    expect(boxes(w)).toEqual(['•', '•', '•', '•'])
    expect(w.emitted('complete')).toEqual([['1234']])
  })

  test('new-password on set-PIN screens', () => {
    const w = mount(PinInput, { props: { label: 'PIN', autocomplete: 'new-password' } })
    expect(w.get('input').attributes('autocomplete')).toBe('new-password')
  })
})

describe('OtpInput', () => {
  test('6 visible digits with one-time-code autofill', async () => {
    const w = mount(OtpInput, { props: { label: 'Code' } })
    const input = w.get('input')
    expect(input.attributes()).toMatchObject({
      type: 'text',
      maxlength: '6',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
    })
    await input.setValue('654321')
    expect(boxes(w)).toEqual(['6', '5', '4', '3', '2', '1'])
    expect(w.emitted('complete')).toEqual([['654321']])
  })
})
