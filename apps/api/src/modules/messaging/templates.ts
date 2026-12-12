/**
 * Every WhatsApp message the app sends (ADR 0008, MSG-6), in Bahasa Indonesia.
 * Plain text with `{placeholders}`. Adding a type is an "ask first" change.
 *
 * `secret` placeholders (codes, PIN links) are masked in the stored outbox row,
 * so these messages are only ever sent immediately on the OTP fast lane.
 */
export const TEMPLATES = {
  'otp.register': {
    text: 'Kode verifikasi {club}: {code}\nBerlaku {minutes} menit. Jangan berikan kode ini kepada siapa pun.',
    secret: ['code'],
  },
  'otp.resetPin': {
    text: 'Kode untuk mengatur ulang PIN {club}: {code}\nBerlaku {minutes} menit. Abaikan pesan ini jika Anda tidak memintanya.',
    secret: ['code'],
  },
  'invite.setPin': {
    text: 'Halo {name}, akun Anda di {club} sudah dibuat.\nBuat PIN Anda di {link}\nKode: {code}',
    secret: ['link', 'code'],
  },
  'session.reminder': {
    text: 'Pengingat dari {club}: {members} ada sesi {className} pada {date} pukul {time} bersama {coaches}.',
    secret: [],
  },
  'session.reminderCoach': {
    text: 'Pengingat dari {club}: Anda melatih {className} pada {date} pukul {time} ({participants} peserta).',
    secret: [],
  },
  'session.cancelled': {
    text: 'Info dari {club}: sesi {className} pada {date} pukul {time} dibatalkan. {reason}',
    secret: [],
  },
  'invoice.issued': {
    text: 'Tagihan {number} dari {club} sebesar {amount} telah terbit, jatuh tempo {dueDate}.\nRincian: {url}',
    secret: [],
  },
  'payment.dueReminder': {
    text: 'Pengingat dari {club}: tagihan {number} sebesar {amount} jatuh tempo {dueDate}.\nRincian: {url}',
    secret: [],
  },
  'payment.overdue': {
    text: 'Tagihan {number} dari {club} sebesar {amount} sudah lewat jatuh tempo ({dueDate}). Mohon segera melakukan pembayaran.\nRincian: {url}',
    secret: [],
  },
  'coach.weeklySummary': {
    text: 'Ringkasan minggu {week} dari {club}: {sessions} sesi, {hours} jam mengajar, pendapatan {earnings}.',
    secret: [],
  },
  'leave.notice': {
    text: '{coach} mengajukan izin {period}. Sesi yang perlu pengganti: {sessions}.\nDetail: {url}',
    secret: [],
  },
} as const satisfies Record<string, { text: string; secret: readonly string[] }>

export type MessageType = keyof typeof TEMPLATES

/** Types that may wait in the queue: those without secret placeholders. */
export type QueueType = {
  [K in MessageType]: (typeof TEMPLATES)[K]['secret'] extends readonly [] ? K : never
}[MessageType]

type PlaceholdersOf<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? P | PlaceholdersOf<Rest>
  : never

/** The exact variables a message type needs, derived from its template text. */
export type MessageVars<T extends MessageType> = Record<
  PlaceholdersOf<(typeof TEMPLATES)[T]['text']>,
  string | number
>

export const MASK = '••••••'
const PLACEHOLDER = /\{(\w+)\}/g

export class TemplateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TemplateError'
  }
}

export const hasSecrets = (type: MessageType) => TEMPLATES[type].secret.length > 0

/**
 * Renders a message. Fails if a placeholder has no value, or a value has no
 * placeholder (a typo would otherwise silently drop text). Returns the text to
 * send and the text to store, with secret values masked.
 */
export function render<T extends MessageType>(
  type: T,
  vars: MessageVars<T>,
): { text: string; stored: string } {
  const template = TEMPLATES[type]
  if (!template) throw new TemplateError(`Unknown message type: ${String(type)}`)
  const values = vars as Record<string, string | number | undefined>
  const names = new Set([...template.text.matchAll(PLACEHOLDER)].map((m) => m[1] as string))

  const missing = [...names].filter((n) => values[n] === undefined || values[n] === null)
  if (missing.length > 0) throw new TemplateError(`${type}: missing ${missing.join(', ')}`)
  const extra = Object.keys(values).filter((k) => !names.has(k))
  if (extra.length > 0) throw new TemplateError(`${type}: unknown placeholder ${extra.join(', ')}`)

  const secret = new Set<string>(template.secret)
  const fill = (masked: boolean) =>
    template.text.replace(PLACEHOLDER, (_, name: string) =>
      masked && secret.has(name) ? MASK : String(values[name]),
    )
  return { text: fill(false), stored: fill(true) }
}
