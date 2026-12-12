/**
 * Bootstrap: create the first owner Account, or make an existing Account an owner.
 *
 *   bun run create-owner <phone> [--name "Ibu Rina"] [--reset-pin]
 *   docker compose exec app bun run create-owner <phone>
 *
 * `--reset-pin` sets a new PIN for an existing Account and signs it out
 * everywhere: the way back in for an owner who forgot their PIN while
 * WhatsApp (and so forgot-PIN) is not working.
 *
 * The PIN is typed at a hidden prompt (or piped on stdin, one line per prompt),
 * never passed as an argument, so it does not land in shell history.
 */
import { normalizePhone } from '@gsa/shared'
import {
  createIdentityService,
  type IdentityService,
  PIN_PATTERN,
} from '../modules/identity/service'
import { systemClock } from '../platform/clock'
import { openDatabase, runMigrations } from '../platform/db'

export type Ask = (question: string, options?: { secret?: boolean }) => Promise<string>

export async function createOwner(
  identity: IdentityService,
  argv: string[],
  ask: Ask,
  log = console.log,
) {
  let name: string | undefined
  let resetPin = false
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--name') name = argv[++i]
    else if (argv[i] === '--reset-pin') resetPin = true
    else positional.push(argv[i] as string)
  }
  const phoneArg = positional[0]
  if (!phoneArg || positional.length > 1)
    throw new Error('Usage: create-owner <phone> [--name "Owner name"] [--reset-pin]')
  const phone = normalizePhone(phoneArg)
  if (!phone) throw new Error(`Not a valid phone number: ${phoneArg}`)

  const askPin = async () => {
    const pin = await ask('New 4-digit PIN: ', { secret: true })
    if (!PIN_PATTERN.test(pin)) throw new Error('The PIN must be exactly 4 digits')
    if ((await ask('Repeat the PIN: ', { secret: true })) !== pin)
      throw new Error('The PINs do not match')
    return pin
  }

  const existing = identity.findByPhone(phone)
  if (existing) {
    identity.addRole(existing.id, 'owner')
    const keepPin = identity.hasPin(existing.id) && !resetPin
    if (!keepPin) {
      await identity.setPin(existing.id, await askPin())
      if (resetPin) identity.revokeSessions(existing.id)
    }
    log(
      `${phone} (${existing.name}) is now an owner.${
        keepPin
          ? ' Their PIN is unchanged.'
          : resetPin
            ? ' New PIN set; signed out everywhere.'
            : ''
      }`,
    )
    return identity.me(existing.id)
  }

  const ownerName = (name ?? (await ask('Owner name: '))).trim()
  if (!ownerName) throw new Error('A name is required')
  const created = await identity.createAccount({
    phone,
    name: ownerName,
    roles: ['owner'],
    pin: await askPin(),
  })
  log(`Created owner ${created.phone} (${created.name}). Sign in with this number and PIN.`)
  return created
}

/** Reads one line per question. On a terminal, secret answers are typed in raw mode, so nothing is echoed. */
function terminalAsk(): Ask {
  const lines = (async function* () {
    let buffer = ''
    for await (const chunk of process.stdin) {
      buffer += chunk.toString()
      for (let at = buffer.search(/[\r\n]/); at >= 0; at = buffer.search(/[\r\n]/)) {
        yield buffer.slice(0, at)
        buffer = buffer.slice(buffer.startsWith('\r\n', at) ? at + 2 : at + 1)
      }
    }
    if (buffer) yield buffer
  })()

  return async (question, options = {}) => {
    const raw = Boolean(options.secret && process.stdin.isTTY)
    process.stdout.write(question)
    if (raw) process.stdin.setRawMode(true)
    try {
      let line = (await lines.next()).value ?? ''
      if (raw) {
        if (line.includes('\u0003')) process.exit(130) // Ctrl-C
        // Apply backspaces typed in raw mode.
        line = [...line].reduce(
          (typed, ch) => (ch === '\u007f' ? typed.slice(0, -1) : typed + ch),
          '',
        )
      }
      return line.trim()
    } finally {
      if (raw) {
        process.stdin.setRawMode(false)
        process.stdout.write('\n')
      }
    }
  }
}

if (import.meta.main) {
  const path = process.env.DATABASE_PATH ?? './data/gsa.sqlite'
  const { db, close } = openDatabase(path)
  try {
    runMigrations(db)
    await createOwner(
      createIdentityService({ db, clock: systemClock }),
      process.argv.slice(2),
      terminalAsk(),
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  } finally {
    close()
    process.stdin.pause()
  }
}
