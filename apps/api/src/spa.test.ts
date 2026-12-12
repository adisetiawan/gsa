import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type PublicSettings } from '@gsa/shared'
import { buildManifest, spaRoutes } from './spa'

let dir: string
let settings: PublicSettings
const app = () => spaRoutes({ publicDir: dir, publicSettings: () => settings })
const get = (path: string) => app().handle(new Request(`http://local${path}`))

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gsa-spa-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<div id="app"></div>')
  writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)')
  writeFileSync(join(dir, 'icon.svg'), '<svg/>')
  writeFileSync(join(dir, '..', 'gsa-secret.txt'), 'secret')
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(join(dir, '..', 'gsa-secret.txt'), { force: true })
})

describe('SPA serving', () => {
  test('serves hashed assets with a long cache', async () => {
    const res = await get('/assets/index-abc.js')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('console.log(1)')
    expect(res.headers.get('cache-control')).toContain('immutable')
  })

  test('serves other files without a long cache', async () => {
    const res = await get('/icon.svg')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-cache')
  })

  test.each(['/', '/admin/members', '/coach/leave?x=1'])(
    'falls back to index.html for %s',
    async (path) => {
      const res = await get(path)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('<div id="app"></div>')
    },
  )

  test('unknown API paths stay JSON 404s', async () => {
    const res = await get('/api/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'not_found', message: 'Not found' })
  })

  test('does not serve files outside the public directory', async () => {
    const res = await get('/..%2fgsa-secret.txt')
    expect(await res.text()).not.toBe('secret')
  })

  test('says so when the SPA is not built', async () => {
    const res = await spaRoutes({
      publicDir: join(dir, 'missing'),
      publicSettings: () => settings,
    }).handle(new Request('http://local/admin'))
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('bun run build')
  })
})

describe('PWA manifest', () => {
  test('uses branding settings, with the placeholder icon until a logo is set', async () => {
    settings = {
      ...pick(DEFAULT_SETTINGS),
      clubName: 'Garuda Gymnastics Club',
      primaryColor: '#e11d48',
    }

    const res = await get('/manifest.webmanifest')

    expect(res.headers.get('content-type')).toBe('application/manifest+json')
    expect(await res.json()).toMatchObject({
      name: 'Garuda Gymnastics Club',
      short_name: 'Garuda Gymna',
      theme_color: '#e11d48',
      display: 'standalone',
      icons: [{ src: '/icon.svg' }],
    })
  })

  test('uses the uploaded logo once set', () => {
    expect(buildManifest({ ...pick(DEFAULT_SETTINGS), logo: '/uploads/logo.png' }).icons).toEqual([
      { src: '/uploads/logo.png', sizes: 'any', purpose: 'any' },
    ])
  })
})

function pick(s: typeof DEFAULT_SETTINGS): PublicSettings {
  const { clubName, logo, primaryColor, timezone, currency, locale } = s
  return { clubName, logo, primaryColor, timezone, currency, locale }
}
