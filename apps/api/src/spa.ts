import { resolve, sep } from 'node:path'
import type { PublicSettings } from '@gsa/shared'
import { Elysia } from 'elysia'

export type SpaOptions = {
  /** Directory holding the built SPA (`vite build` output). */
  publicDir: string
  publicSettings: () => PublicSettings
}

const PLACEHOLDER_ICON = { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }

/** PWA manifest from branding settings, so a new name/colour/logo needs no rebuild. */
export function buildManifest(s: PublicSettings) {
  return {
    name: s.clubName,
    short_name: s.clubName.length > 12 ? s.clubName.slice(0, 12).trimEnd() : s.clubName,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: s.primaryColor,
    lang: s.locale,
    icons: s.logo ? [{ src: s.logo, sizes: 'any', purpose: 'any' }] : [PLACEHOLDER_ICON],
  }
}

/**
 * Serves the built SPA next to the API: real files as-is (hashed assets cached
 * for a year), any other non-API path falls back to index.html so client-side
 * routes work on reload. Unknown `/api/*` paths stay JSON 404s.
 */
export function spaRoutes({ publicDir, publicSettings }: SpaOptions) {
  const root = resolve(publicDir)
  const index = Bun.file(resolve(root, 'index.html'))

  return new Elysia()
    .get(
      '/manifest.webmanifest',
      () =>
        new Response(JSON.stringify(buildManifest(publicSettings())), {
          headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' },
        }),
    )
    .get('/*', async ({ path }) => {
      if (path === '/api' || path.startsWith('/api/')) {
        return Response.json({ code: 'not_found', message: 'Not found' }, { status: 404 })
      }

      let decoded: string
      try {
        decoded = decodeURIComponent(path)
      } catch {
        return new Response('Bad request', { status: 400 })
      }
      const target = resolve(root, `.${decoded}`)
      if (target.startsWith(root + sep)) {
        const file = Bun.file(target)
        if (await file.exists()) {
          const immutable = decoded.startsWith('/assets/')
          return new Response(file, {
            headers: {
              'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
            },
          })
        }
      }

      if (!(await index.exists())) {
        return new Response(
          'The web app is not built. Run `bun run build`, or use `bun run dev`.',
          {
            status: 404,
          },
        )
      }
      return new Response(index, { headers: { 'cache-control': 'no-cache' } })
    })
}
