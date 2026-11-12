const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

// Bytes at or above this would favor the first characters (256 is not a multiple of 62).
const LIMIT = 256 - (256 % ALPHABET.length)

function randomChars(count: number): string {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  let out = ''
  if (c?.getRandomValues) {
    // A broken source (constant bytes) must not spin forever: give up after a few rounds.
    for (let round = 0; round < 8 && out.length < n; round++) {
      // Request extra bytes for rejected values; stay under the 65536 byte API limit.
      const bytes = c.getRandomValues(new Uint8Array(Math.min(65536, Math.ceil((n - out.length) * 1.1) + 4)))
      for (let i = 0; i < bytes.length && out.length < n; i++) if (bytes[i]! < LIMIT) out += ALPHABET[bytes[i]! % ALPHABET.length]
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
