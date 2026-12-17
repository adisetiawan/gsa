#!/usr/bin/env bun
/**
 * T37: a small load test against the running app. Fires concurrent requests
 * at `/api/health` (public) and the admin week grid (authenticated), and
 * reports p50/p95/max. Run with the `compose.test.yml` stack up:
 *
 *   docker compose -f deploy/compose.test.yml up -d --build --wait
 *   bun scripts/load-test.ts
 */

const BASE = process.env.BASE_URL ?? 'http://localhost:3000'
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 20)
const REQUESTS = Number(process.env.REQUESTS ?? 400)

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.floor(sorted.length * p))
  return sorted[i]
}

async function run(url: string, init: RequestInit = {}): Promise<number[]> {
  const latencies: number[] = []
  let next = 0
  async function worker() {
    while (next < REQUESTS) {
      const n = next++
      if (n >= REQUESTS) return
      const t0 = performance.now()
      await fetch(url, init)
      latencies.push(performance.now() - t0)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  latencies.sort((a, b) => a - b)
  return latencies
}

function report(name: string, xs: number[]) {
  const p50 = percentile(xs, 0.5)
  const p95 = percentile(xs, 0.95)
  const max = xs[xs.length - 1] ?? 0
  console.log(
    `${name.padEnd(28)} n=${String(xs.length).padStart(4)}  p50=${p50.toFixed(1).padStart(6)}ms  p95=${p95.toFixed(1).padStart(6)}ms  max=${max.toFixed(1).padStart(6)}ms`,
  )
  return { p50, p95, max, n: xs.length }
}

// Sign in as the seeded owner to reach the admin week grid.
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ phone: '+6281200000001', pin: '1234' }),
})
const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''
const week = new Date().toISOString().slice(0, 10)

console.log(`Load test: ${REQUESTS} requests × ${CONCURRENCY} concurrent against ${BASE}\n`)
const health = await run(`${BASE}/api/health`)
report('/api/health (public)', health)

const grid = await run(`${BASE}/api/admin/sessions?week=${week}`, {
  headers: { cookie },
})
report('/api/admin/sessions?week= (grid)', grid)
