import { describe, expect, test } from 'bun:test'
import { MASK, type MessageType, render, TEMPLATES, TemplateError } from './templates'

describe('templates', () => {
  test('fills every placeholder', () => {
    const { text } = render('invoice.issued', {
      number: 'INV-2026-0001',
      club: 'Garuda Gym',
      amount: 'Rp 750.000',
      dueDate: '8 Mar 2026',
      url: 'https://club.example.com/invoices/1',
    })
    expect(text).toBe(
      'Tagihan INV-2026-0001 dari Garuda Gym sebesar Rp 750.000 telah terbit, jatuh tempo 8 Mar 2026.\nRincian: https://club.example.com/invoices/1',
    )
  })

  test('a missing placeholder throws', () => {
    // @ts-expect-error -- `code` is required by the template's type
    expect(() => render('otp.register', { club: 'G', minutes: 5 })).toThrow(
      new TemplateError('otp.register: missing code'),
    )
  })

  test('an unknown placeholder throws, so typos do not silently drop text', () => {
    expect(() =>
      // @ts-expect-error -- `cod` is not a placeholder of this template
      render('otp.register', { club: 'G', code: '123456', minutes: 5, cod: 'x' }),
    ).toThrow('unknown placeholder cod')
  })

  test('secrets are masked in the stored copy only', () => {
    const { text, stored } = render('invite.setPin', {
      name: 'Budi',
      club: 'Garuda Gym',
      link: 'https://club.example.com/set-pin?t=abc',
      code: '482913',
    })
    expect(text).toContain('482913')
    expect(text).toContain('t=abc')
    expect(stored).not.toContain('482913')
    expect(stored).not.toContain('t=abc')
    expect(stored).toContain(MASK)
    expect(stored).toContain('Budi')
  })

  test('every secret is a placeholder of its template', () => {
    for (const [type, t] of Object.entries(TEMPLATES)) {
      for (const s of t.secret) expect(`${type}:${t.text.includes(`{${s}}`)}`).toBe(`${type}:true`)
    }
  })

  test('every template is written in Indonesian, not left as English', () => {
    const english = /\b(the|your|please|reminder|invoice is)\b/i
    for (const type of Object.keys(TEMPLATES) as MessageType[]) {
      expect(`${type}:${english.test(TEMPLATES[type].text)}`).toBe(`${type}:false`)
    }
  })
})
