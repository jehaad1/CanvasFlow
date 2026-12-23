/**
 * Fractional indexing (order keys that sort as plain strings). Inserting between any two keys never
 * requires renumbering, which makes z-order conflict-free for collaboration. Based on the algorithm
 * described by David Greenspan ("Implementing Fractional Indexing").
 */
export type IndexKey = string

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const ZERO = '0'
/** `A` and 26 zeros. Written out: bundlers keep a sum with a call in it, even one marked pure. */
const SMALLEST_INT = 'A00000000000000000000000000'

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new Error(`${a} >= ${b}`)
  if (a.slice(-1) === ZERO || (b && b.slice(-1) === ZERO)) throw new Error('trailing zero')
  if (b) {
    let n = 0
    while ((a[n] || ZERO) === b[n]) n++
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n))
  }
  const digitA = a ? DIGITS.indexOf(a[0]!) : 0
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length
  if (digitB - digitA > 1) return DIGITS[Math.round(0.5 * (digitA + digitB))]!
  if (b && b.length > 1) return b.slice(0, 1)
  return DIGITS[digitA]! + midpoint(a.slice(1), null)
}

function integerLength(head: string): number {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 97 + 2
  if (head >= 'A' && head <= 'Z') return 90 - head.charCodeAt(0) + 2
  throw new Error(`invalid order key head: ${head}`)
}

function integerPart(key: string): string {
  const len = integerLength(key[0]!)
  if (len > key.length) throw new Error(`invalid order key: ${key}`)
  return key.slice(0, len)
}

export function isValidIndexKey(key: string): boolean {
  try {
    if (!key || key === SMALLEST_INT) return false
    const i = integerPart(key)
    const f = key.slice(i.length)
    for (let n = 1; n < key.length; n++) if (DIGITS.indexOf(key[n]!) < 0) return false
    return f.slice(-1) !== ZERO
  } catch {
    return false
  }
}

function incrementInteger(x: string): string | null {
  const n = x.length
  const last = x.charCodeAt(n - 1)
  // Fast path: incrementing the last digit without carry (98% of calls).
  if (last >= 48 && last < 57) return x.slice(0, n - 1) + String.fromCharCode(last + 1)
  if (last >= 65 && last < 90) return x.slice(0, n - 1) + String.fromCharCode(last + 1)
  if (last >= 97 && last < 122) return x.slice(0, n - 1) + String.fromCharCode(last + 1)
  const head = x[0]!
  const digs = x.slice(1).split('')
  let carry = true
  for (let i = digs.length - 1; carry && i >= 0; i--) {
    const d = DIGITS.indexOf(digs[i]!) + 1
    if (d === DIGITS.length) digs[i] = ZERO
    else {
      digs[i] = DIGITS[d]!
      carry = false
    }
  }
  if (carry) {
    if (head === 'Z') return 'a' + ZERO
    if (head === 'z') return null
    const h = String.fromCharCode(head.charCodeAt(0) + 1)
    if (h > 'a') digs.push(ZERO)
    else digs.pop()
    return h + digs.join('')
  }
  return head + digs.join('')
}

function decrementInteger(x: string): string | null {
  const [head, ...digs] = x.split('') as [string, ...string[]]
  let borrow = true
  for (let i = digs.length - 1; borrow && i >= 0; i--) {
    const d = DIGITS.indexOf(digs[i]!) - 1
    if (d === -1) digs[i] = DIGITS.slice(-1)
    else {
      digs[i] = DIGITS[d]!
      borrow = false
    }
  }
  if (borrow) {
    if (head === 'a') return 'Z' + DIGITS.slice(-1)
    if (head === 'A') return null
    const h = String.fromCharCode(head.charCodeAt(0) - 1)
    if (h < 'Z') digs.push(DIGITS.slice(-1))
    else digs.pop()
    return h + digs.join('')
  }
  return head + digs.join('')
}

/** A key strictly between a and b (null = open end). */
export function indexBetween(a: IndexKey | null | undefined, b: IndexKey | null | undefined): IndexKey {
  a = a ?? null
  b = b ?? null
  if (a !== null && b !== null && a >= b) throw new Error(`${a} >= ${b}`)
  if (a === null) {
    if (b === null) return 'a' + ZERO
    const ib = integerPart(b)
    const fb = b.slice(ib.length)
    if (ib === SMALLEST_INT) return ib + midpoint('', fb)
    if (ib < b) return ib
    const res = decrementInteger(ib)
    if (res === null) throw new Error('cannot decrement any more')
    return res
  }
  if (b === null) {
    const ia = integerPart(a)
    const fa = a.slice(ia.length)
    const i = incrementInteger(ia)
    return i === null ? ia + midpoint(fa, null) : i
  }
  const ia = integerPart(a)
  const fa = a.slice(ia.length)
  const ib = integerPart(b)
  const fb = b.slice(ib.length)
  if (ia === ib) return ia + midpoint(fa, fb)
  const i = incrementInteger(ia)
  if (i === null) throw new Error('cannot increment any more')
  if (i < b) return i
  return ia + midpoint(fa, null)
}

/** n keys evenly spread between a and b. */
export function indicesBetween(a: IndexKey | null | undefined, b: IndexKey | null | undefined, n: number): IndexKey[] {
  a = a ?? null
  b = b ?? null
  if (n <= 0) return []
  if (n === 1) return [indexBetween(a, b)]
  if (b === null) {
    let c = indexBetween(a, b)
    const out = [c]
    for (let i = 0; i < n - 1; i++) out.push((c = indexBetween(c, b)))
    return out
  }
  if (a === null) {
    let c = indexBetween(a, b)
    const out = [c]
    for (let i = 0; i < n - 1; i++) out.push((c = indexBetween(a, c)))
    return out.reverse()
  }
  const mid = Math.floor(n / 2)
  const c = indexBetween(a, b)
  return [...indicesBetween(a, c, mid), c, ...indicesBetween(c, b, n - mid - 1)]
}

/**
 * Like indicesBetween but never throws on keys from untrusted or merged data: invalid bounds are
 * ignored and equal or inverted bounds (two peers appending at once) place the keys after `a`.
 */
export function safeIndicesBetween(a: IndexKey | null | undefined, b: IndexKey | null | undefined, n: number): IndexKey[] {
  const lo = a && isValidIndexKey(a) ? a : null
  let hi = b && isValidIndexKey(b) ? b : null
  if (lo !== null && hi !== null && lo >= hi) hi = null
  return indicesBetween(lo, hi, n)
}

export function safeIndexBetween(a: IndexKey | null | undefined, b: IndexKey | null | undefined): IndexKey {
  const lo = a && isValidIndexKey(a) ? a : null
  let hi = b && isValidIndexKey(b) ? b : null
  if (lo !== null && hi !== null && lo >= hi) hi = null
  return indexBetween(lo, hi)
}

/** Comparison usable by Array.sort (code-unit order, never locale). */
export function compareIndex(a: IndexKey, b: IndexKey): number {
  return a < b ? -1 : a > b ? 1 : 0
}
