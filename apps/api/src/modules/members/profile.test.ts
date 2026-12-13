import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { buildApp } from '../../app'
import { FakeClock } from '../../platform/clock'
import type { DbHandle } from '../../platform/db'
import { createTestDb, TEST_ARGON2 } from '../../platform/test-utils'
import { SESSION_COOKIE } from '../identity/routes'
import type { MemberInput } from './service'

// biome-ignore lint/suspicious/noExplicitAny: test helper over many response shapes
type Json = any

let h: DbHandle
let uploads: string
beforeEach(() => {
  h = createTestDb()
  uploads = mkdtempSync(join(tmpdir(), 'gsa-uploads-'))
})
afterEach(() => {
  h.close()
  rmSync(uploads, { recursive: true, force: true })
})

const kid = (name: string, over: Partial<MemberInput> = {}): MemberInput => ({
  name,
  dateOfBirth: '2017-05-14',
  gender: 'female',
  isKid: true,
  medicalNotes: '',
  emergencyName: 'Pak Andi',
  emergencyPhone: '0813 1111 2222',
  ...over,
})
const profile = (over: Record<string, unknown> = {}) => ({
  name: 'Nadia Putri Ayu',
  dateOfBirth: '2017-06-01',
  gender: 'female',
  medicalNotes: 'Asma ringan',
  emergencyName: 'Ibu Sari',
  emergencyPhone: '0812 5555 0001',
  ...over,
})

async function setup() {
  const clock = new FakeClock('2026-03-04T03:00:00Z')
  const built = buildApp({ db: h.db, clock, argon2: TEST_ARGON2, uploadsDir: uploads })
  const make = (phone: string, name: string, roles: ('owner' | 'staff' | 'coach' | 'holder')[]) =>
    built.identity.createAccount({ phone, name, roles, pin: '1234' })
  const staff = await make('+6281200000002', 'Staf Ani', ['staff'])
  const coach = await make('+6281200000003', 'Coach Dian', ['coach'])
  const sari = await make('+6281255550001', 'Ibu Sari', ['holder'])
  const budi = await make('+6281377770002', 'Pak Budi', ['holder'])
  const nadia = built.members.add(sari.id, kid('Nadia Putri'))
  const raka = built.members.add(budi.id, kid('Raka Pratama', { gender: 'male' }))

  const send = async (
    method: string,
    path: string,
    token?: string,
    body?: string | FormData,
    type?: string,
  ) => {
    const headers = new Headers()
    if (token) headers.set('cookie', `${SESSION_COOKIE}=${token}`)
    if (type) headers.set('content-type', type)
    return built.app.handle(new Request(`http://club.test/api${path}`, { method, headers, body }))
  }
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await send(
      method,
      path,
      token,
      body === undefined ? undefined : JSON.stringify(body),
      body === undefined ? undefined : 'application/json',
    )
    const json: Json = await res.json().catch(() => null)
    return { status: res.status, body: json }
  }
  const upload = async (token: string | undefined, id: string, file: Blob, name = 'photo.jpg') => {
    const form = new FormData()
    form.set('id', id)
    form.set('file', file, name)
    const res = await send('POST', '/members/avatar', token, form)
    const json: Json = await res.json().catch(() => null)
    return { status: res.status, body: json }
  }
  const token = (id: string) => built.identity.signIn(id)
  return {
    ...built,
    call,
    send,
    upload,
    as: {
      staff: token(staff.id),
      coach: token(coach.id),
      sari: token(sari.id),
      budi: token(budi.id),
    },
    m: { nadia, raka },
    coachId: coach.id,
    staffId: staff.id,
  }
}

/** A real photo: 800×600 JPEG, stored sideways with EXIF orientation 6 and a camera note. */
const photo = async (width = 800, height = 600) =>
  new Blob(
    [
      await sharp({ create: { width, height, channels: 3, background: '#3366cc' } })
        .jpeg()
        .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'PhoneCam' } } })
        .toBuffer(),
    ],
    { type: 'image/jpeg' },
  )
const avatarFiles = () => {
  try {
    return readdirSync(join(uploads, 'avatars'))
  } catch {
    return []
  }
}

describe('holder access to their own Members (MEM-5)', () => {
  test('reads one of their Members; another Account’s is 404, as if it did not exist', async () => {
    const { call, as, m } = await setup()
    const own = await call('GET', `/members/one?id=${m.nadia.id}`, as.sari)
    expect(own.status).toBe(200)
    expect(own.body).toMatchObject({ name: 'Nadia Putri', avatarUrl: null })

    expect((await call('GET', `/members/one?id=${m.raka.id}`, as.sari)).status).toBe(404)
    expect((await call('GET', '/members/one?id=nope', as.sari)).status).toBe(404)
    expect((await call('GET', `/members/one?id=${m.nadia.id}`, as.staff)).status).toBe(403)
    expect((await call('GET', `/members/one?id=${m.nadia.id}`)).status).toBe(401)
  })

  test('edits the profile; kid-or-adult stays as created; audited without health notes', async () => {
    const { call, as, m, audit } = await setup()
    const res = await call('PATCH', '/members', as.sari, {
      id: m.nadia.id,
      ...profile(),
      isKid: false,
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      name: 'Nadia Putri Ayu',
      dateOfBirth: '2017-06-01',
      medicalNotes: 'Asma ringan',
      emergencyName: 'Ibu Sari',
      emergencyPhone: '+6281255550001',
      isKid: true,
      memberNo: m.nadia.memberNo,
      status: 'pending',
    })
    const entry = audit.recent()[0]
    expect(entry).toMatchObject({ action: 'members.updateOwn', entityId: m.nadia.id, status: 'ok' })
    expect(entry?.summary).toMatchObject({
      before: { name: 'Nadia Putri', medicalNotes: '[redacted]' },
      after: { name: 'Nadia Putri Ayu', medicalNotes: '[redacted]' },
    })
    expect(JSON.stringify(entry)).not.toContain('Asma')
    // Unchanged fields are not listed.
    expect(entry?.summary).not.toHaveProperty('after.gender')
  })

  test('cannot edit another Account’s Member, and nothing changes', async () => {
    const { call, as, m, members } = await setup()
    const res = await call('PATCH', '/members', as.sari, { id: m.raka.id, ...profile() })
    expect(res.status).toBe(404)
    expect(members.detail(m.raka.id).name).toBe('Raka Pratama')
  })

  test.each([
    ['dateOfBirth', { dateOfBirth: '2027-01-01' }],
    ['emergencyPhone', { emergencyPhone: '12' }],
    ['name', { name: '   ' }],
  ])('a bad %s is refused with its field', async (field, over) => {
    const { call, as, m } = await setup()
    const res = await call('PATCH', '/members', as.sari, { id: m.nadia.id, ...profile(over) })
    expect(res.status).toBe(422)
    expect(res.body.details[0].path).toBe(`/${field}`)
  })
})

describe('admin profile edits', () => {
  test('staff edit any Member; holders cannot use the admin route', async () => {
    const { call, as, m } = await setup()
    const res = await call('PATCH', '/admin/members', as.staff, {
      id: m.raka.id,
      ...profile({ name: 'Raka P.' }),
    })
    expect(res.status).toBe(200)
    expect(res.body.name).toBe('Raka P.')
    expect(
      (await call('PATCH', '/admin/members', as.sari, { id: m.nadia.id, ...profile() })).status,
    ).toBe(403)
    expect(
      (await call('PATCH', '/admin/members', as.staff, { id: 'nope', ...profile() })).status,
    ).toBe(404)
  })

  test('profile edits are an MCP tool; avatars are not', async () => {
    const { operations } = await setup()
    const tools = operations.tools().map((t) => t.name)
    expect(tools).toContain('members_update')
    expect(tools).not.toContain('members_setAvatar')
    expect(tools).not.toContain('members_avatar')
  })
})

describe('avatars (MEM-6)', () => {
  test('an upload becomes a 256 px WebP, upright, with no metadata, under a random name', async () => {
    const { upload, send, as, m, audit } = await setup()
    const res = await upload(as.sari, m.nadia.id, await photo())
    expect(res.status).toBe(200)
    expect(res.body.avatarUrl).toMatch(/^\/api\/members\/avatar\?file=[0-9a-f-]{36}\.webp$/)
    expect(avatarFiles()).toHaveLength(1)
    expect(avatarFiles()[0]).not.toContain('photo')

    const served = await send('GET', res.body.avatarUrl.replace('/api', ''), as.sari)
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/webp')
    expect(served.headers.get('cache-control')).toBe('private, no-store')
    const meta = await sharp(Buffer.from(await served.arrayBuffer())).metadata()
    expect(meta).toMatchObject({ format: 'webp', width: 256, height: 256 })
    expect(meta.exif).toBeUndefined()
    expect(meta.orientation).toBeUndefined()

    expect(audit.recent()[0]).toMatchObject({
      action: 'members.setAvatar',
      entityId: m.nadia.id,
      summary: { input: { file: { type: 'image/jpeg' } }, after: { avatar: 'added' } },
    })
  })

  test('the Member shows its avatar URL; a new photo replaces the old file', async () => {
    const { upload, call, send, as, m } = await setup()
    const first = (await upload(as.sari, m.nadia.id, await photo())).body.avatarUrl
    const second = (await upload(as.sari, m.nadia.id, await photo(300, 900))).body.avatarUrl
    expect(second).not.toBe(first)
    expect(avatarFiles()).toHaveLength(1)
    expect((await call('GET', `/members/one?id=${m.nadia.id}`, as.sari)).body.avatarUrl).toBe(
      second,
    )
    expect((await send('GET', first.replace('/api', ''), as.sari)).status).toBe(404)
  })

  test('the holder and admins see it; another holder gets 404, signed out 401', async () => {
    const { upload, send, as, m } = await setup()
    const url = (await upload(as.sari, m.nadia.id, await photo())).body.avatarUrl.replace(
      '/api',
      '',
    )
    expect((await send('GET', url, as.staff)).status).toBe(200)
    expect((await send('GET', url, as.budi)).status).toBe(404)
    expect((await send('GET', url)).status).toBe(401)
  })

  test('a coach sees the photo only of a Member in a session they coach (T23)', async () => {
    const { upload, send, as, m, catalog, scheduling, coachId, identity } = await setup()
    const url = (await upload(as.sari, m.nadia.id, await photo())).body.avatarUrl.replace(
      '/api',
      '',
    )
    expect((await send('GET', url, as.coach)).status).toBe(404)
    const other = await identity.createAccount({
      phone: '+6281200000009',
      name: 'Coach Lain',
      roles: ['coach'],
      pin: '1234',
    })
    const klass = catalog.createClass({
      name: 'Tumbling',
      classTypeId: 'group',
      durationMinutes: 60,
      coachIds: [coachId],
    })
    const session = scheduling.create({ classId: klass.id, date: '2026-03-10', startTime: '16:00' })
    // Put in directly (Nadia is pending); assigning is tested in scheduling.
    const join = (memberId: string) =>
      h.sqlite.run(
        `insert into session_members values ('${session.id}', '${memberId}', '${coachId}', '2026-03-04T00:00:00Z')`,
      )
    join(m.raka.id)
    expect((await send('GET', url, as.coach)).status).toBe(404)
    join(m.nadia.id)
    expect((await send('GET', url, as.coach)).status).toBe(200)
    // Listed on the session but no longer a coach: a holder only, so no.
    h.sqlite.run(`insert into session_coaches values ('${session.id}', '${other.id}')`)
    h.sqlite.run(`update account_roles set role = 'holder' where account_id = '${other.id}'`)
    expect((await send('GET', url, identity.signIn(other.id))).status).toBe(404)
  })

  test('only the holder or an admin may upload', async () => {
    const { upload, as, m } = await setup()
    expect((await upload(as.budi, m.nadia.id, await photo())).status).toBe(404)
    expect((await upload(as.coach, m.nadia.id, await photo())).status).toBe(403)
    expect((await upload(undefined, m.nadia.id, await photo())).status).toBe(401)
    expect((await upload(as.staff, m.nadia.id, await photo())).status).toBe(200)
    expect(avatarFiles()).toHaveLength(1)
  })

  test.each([
    [
      'text named .jpg',
      async () => new Blob(['not an image'], { type: 'image/jpeg' }),
      'unsupported_image',
    ],
    [
      'a GIF',
      async () =>
        new Blob(
          [
            await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
              .gif()
              .toBuffer(),
          ],
          {
            type: 'image/gif',
          },
        ),
      'unsupported_image',
    ],
    [
      'over 5 MB',
      async () => new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/jpeg' }),
      'file_too_large',
    ],
  ])('%s is refused and nothing is stored', async (_, file, code) => {
    const { upload, as, m, members } = await setup()
    const res = await upload(as.sari, m.nadia.id, await file())
    expect(res.status).toBe(422)
    expect(res.body.code).toBe(code)
    expect(avatarFiles()).toHaveLength(0)
    expect(members.detail(m.nadia.id).avatarUrl).toBeNull()
  })

  test('names we did not write are never read from disk', async () => {
    const { send, as } = await setup()
    for (const file of ['../gsa.sqlite', 'avatars/x.webp', 'x.webp', ''])
      expect(
        (await send('GET', `/members/avatar?file=${encodeURIComponent(file)}`, as.staff)).status,
      ).toBeOneOf([404, 422])
  })
})
