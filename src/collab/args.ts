import type { ServerOptions } from './server'

/** The options the command line can set (a subset of {@link ServerOptions}). */
export type CliOptions = Pick<ServerOptions, 'port' | 'dataDir' | 'allowedOrigins' | 'tombstoneTtlMs' | 'maxRooms' | 'maxClientsPerRoom' | 'maxMessagesPerSecond' | 'maxRoomBytes'>

export type ParsedArgs = { kind: 'run'; options: CliOptions } | { kind: 'help'; text: string } | { kind: 'error'; message: string }

export const HELP = `canvasflow-server: WebSocket relay for CanvasFlow rooms (ws://host:port/<room>)

Usage: canvasflow-server [options]

  --port <n>                     Port to listen on, 0 to 65535 (default: $PORT, else 8787)
  --data <dir>                   Directory for room snapshots (default: ./canvasflow-data)
  --origin <origin>              Allow this Origin to connect; repeat for several. When any is given, a missing or
                                 unlisted Origin is refused with HTTP 403 (default: any origin)
  --tombstone-ttl <ms>           Forget records this long after they were deleted (default: keep them forever)
  --max-rooms <n>                Most rooms held at once, at least 1 (default: 1000)
  --max-clients-per-room <n>     Most clients in one room, at least 1 (default: 200)
  --max-messages-per-second <n>  Messages one connection may send per second; 0 turns the limit off (default: 200)
  --max-room-bytes <n>           Largest a room's document may grow, in bytes (default: 67108864)
  -h, --help                     Show this help
`

const err = (message: string): ParsedArgs => ({ kind: 'error', message })

/** A whole number in `[min, max]`. */
function int(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null
}

/** A finite number of at least `min` (`allowInfinity` also accepts the text `Infinity`). */
function num(raw: string, min: number, allowInfinity = false): number | null {
  if (!raw.trim()) return null
  const n = Number(raw)
  if (Number.isNaN(n) || n < min || (!allowInfinity && !Number.isFinite(n))) return null
  return n
}

/**
 * Read `canvasflow-server`'s command line (`process.argv.slice(2)`). Pure: it touches no process state, so it is easy to test.
 * Values come as `--flag value` or `--flag=value`; `--origin` may repeat. Anything unknown or out of range is an error that
 * names the flag, rather than being ignored.
 */
export function parseArgs(argv: readonly string[], env: { PORT?: string } = {}): ParsedArgs {
  const options: CliOptions = { dataDir: './canvasflow-data' }
  const origins: string[] = []
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i]!
    if (flag === '--help' || flag === '-h') return { kind: 'help', text: HELP }
    if (!flag.startsWith('--')) return err(`unexpected argument "${flag}"`)
    let value: string | undefined
    const eq = flag.indexOf('=')
    if (eq > 0) {
      value = flag.slice(eq + 1)
      flag = flag.slice(0, eq)
    }
    switch (flag) {
      case '--port':
      case '--data':
      case '--origin':
      case '--tombstone-ttl':
      case '--max-rooms':
      case '--max-clients-per-room':
      case '--max-messages-per-second':
      case '--max-room-bytes':
        break
      default:
        return err(`unknown option "${flag}"`)
    }
    if (value === undefined) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) return err(`${flag} needs a value`)
      value = next
      i++
    }
    switch (flag) {
      case '--port': {
        const n = int(value, 0, 65535)
        if (n === null) return err(`--port must be a whole number from 0 to 65535 (got "${value}")`)
        options.port = n
        break
      }
      case '--data':
        if (!value) return err('--data needs a directory')
        options.dataDir = value
        break
      case '--origin':
        if (!value.trim()) return err('--origin needs an origin such as https://app.example.com')
        origins.push(value.trim())
        break
      case '--tombstone-ttl': {
        const n = num(value, 0)
        if (n === null) return err(`--tombstone-ttl must be a number of milliseconds, 0 or more (got "${value}")`)
        options.tombstoneTtlMs = n
        break
      }
      case '--max-rooms': {
        const n = int(value, 1, Number.MAX_SAFE_INTEGER)
        if (n === null) return err(`--max-rooms must be a whole number, 1 or more (got "${value}")`)
        options.maxRooms = n
        break
      }
      case '--max-clients-per-room': {
        const n = int(value, 1, Number.MAX_SAFE_INTEGER)
        if (n === null) return err(`--max-clients-per-room must be a whole number, 1 or more (got "${value}")`)
        options.maxClientsPerRoom = n
        break
      }
      case '--max-messages-per-second': {
        const n = num(value, 0)
        if (n === null) return err(`--max-messages-per-second must be a number, 0 or more; 0 turns the limit off (got "${value}")`)
        options.maxMessagesPerSecond = n
        break
      }
      case '--max-room-bytes': {
        const n = num(value, 1, true)
        if (n === null) return err(`--max-room-bytes must be a number of bytes, 1 or more (got "${value}")`)
        options.maxRoomBytes = n
        break
      }
    }
  }
  if (origins.length) options.allowedOrigins = origins
  // `--port` wins; otherwise a `PORT` the server would read is checked here, so a bad one is a one-line error, not a stack trace.
  if (options.port === undefined && env.PORT?.trim()) {
    const n = int(env.PORT, 0, 65535)
    if (n === null) return err(`PORT must be a whole number from 0 to 65535 (got "${env.PORT}")`)
    options.port = n
  }
  return { kind: 'run', options }
}
