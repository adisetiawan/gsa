import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { AppError } from '../../platform/errors'

/** MEM-6: what a holder may upload. */
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024
export const AVATAR_SIZE = 256
const FORMATS = new Set(['jpeg', 'png', 'webp'])
/** Stored names are ours: a UUID and `.webp`, nothing a client chose. */
const STORED_NAME = /^[0-9a-f-]{36}\.webp$/

const unsupported = () =>
  new AppError(422, 'unsupported_image', 'Upload a JPEG, PNG or WebP photo', [
    { path: '/file', message: 'Not a JPEG, PNG or WebP image' },
  ])

/**
 * Avatars on the uploads volume (ADR 0010). Every upload is re-encoded: a
 * 256 px square WebP, turned upright from its EXIF orientation, with all
 * metadata (camera, GPS) dropped, under a random name.
 */
export function createAvatarStore(dir: string) {
  const folder = join(dir, 'avatars')

  return {
    /** Checks the bytes are a JPEG, PNG or WebP image, resizes, stores; returns the file name. */
    async save(file: Blob): Promise<string> {
      if (file.size > AVATAR_MAX_BYTES)
        throw new AppError(422, 'file_too_large', 'The photo is larger than 5 MB', [
          { path: '/file', message: 'Larger than 5 MB' },
        ])
      const input = Buffer.from(await file.arrayBuffer())
      // The pixel cap refuses decompression bombs (a tiny file that decodes to gigapixels).
      const image = sharp(input, { limitInputPixels: 40_000_000 })
      const format = await image.metadata().then(
        (m) => m.format,
        () => undefined,
      )
      if (!format || !FORMATS.has(format)) throw unsupported()
      const output = await image
        .rotate()
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer()
        .catch(() => {
          throw unsupported()
        })
      const name = `${crypto.randomUUID()}.webp`
      await mkdir(folder, { recursive: true })
      await Bun.write(join(folder, name), output)
      return name
    },

    /** The stored file, or null for a name we did not write. */
    file(name: string) {
      return STORED_NAME.test(name) ? Bun.file(join(folder, name)) : null
    },

    /** Best effort: a missing file is already gone. */
    async remove(name: string) {
      if (STORED_NAME.test(name)) await rm(join(folder, name), { force: true })
    },
  }
}

export type AvatarStore = ReturnType<typeof createAvatarStore>
