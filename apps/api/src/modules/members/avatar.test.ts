import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createAvatarStore } from './avatar'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'gsa-avatars-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const RED = { r: 255, g: 0, b: 0 }
const BLUE = { r: 0, g: 0, b: 255 }

describe('avatar store', () => {
  test('turns a photo upright from its EXIF orientation', async () => {
    // Stored sideways: left half red, right half blue, "rotate 90° clockwise to view" (6).
    // Upright, red is on top: the top-right corner is red, not blue.
    const left = await sharp({ create: { width: 200, height: 200, channels: 3, background: RED } })
      .png()
      .toBuffer()
    const raw = await sharp({ create: { width: 400, height: 200, channels: 3, background: BLUE } })
      .composite([{ input: left, left: 0, top: 0 }])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer()
    const store = createAvatarStore(dir)
    const name = await store.save(new Blob([raw]))

    const file = store.file(name)
    const { data, info } = await sharp(Buffer.from(await (file as Blob).arrayBuffer()))
      .raw()
      .toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => data[(y * info.width + x) * info.channels] as number
    expect(at(236, 20)).toBeGreaterThan(200) // red channel high: red
    expect(at(236, 236)).toBeLessThan(60) // blue below
  })

  test('only reads and deletes names it could have written', async () => {
    writeFileSync(join(dir, 'secret.webp'), 'x')
    const store = createAvatarStore(dir)
    for (const name of ['../secret.webp', 'secret.webp', '../../etc/passwd', ''])
      expect(store.file(name)).toBeNull()
    await store.remove('../secret.webp')
    expect(await Bun.file(join(dir, 'secret.webp')).exists()).toBe(true)
  })
})
