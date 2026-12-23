const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

// Bytes at or above this would favor the first characters (256 is not a multiple of 62).
// Written out: a value computed from ALPHABET would keep both in every bundle.
const LIMIT = 248

/** Random bytes waiting to be used (asking for a few at a time costs far more than the bytes), and the source they came from. */
let pool: Uint8Array
let next = 0
let source: unknown

function randomChars(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  let out = ''
  if (c?.getRandomValues) {
    // A broken source (constant bytes) must not spin forever: give up after a few rounds that gave nothing.
    for (let misses = 0; misses < 2048 && out.length < n; misses++) {
      if (source !== c.getRandomValues || next >= pool.length) {
        pool = c.getRandomValues(new Uint8Array(1024))
        source = c.getRandomValues
        next = 0
      }
      // Each byte is used once.
      const byte = pool[next++]!
      if (byte < LIMIT) {
        out += ALPHABET[byte % ALPHABET.length]
        misses = 0
      }
    }
  }
  while (out.length < n) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)]
  return out
}

/** Collision-resistant id with a readable prefix: `shape:3f9K…`. */
export function createId(prefix = 'id'): string {
  return `${prefix}:${randomChars(16)}`
}

export function createShortId(n = 10): string {
  return randomChars(n)
}
