import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const argv = process.argv.slice(2)
export const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : fallback
}
export const dists = () => {
  const out = []
  argv.forEach((a, i) => {
    if (a !== '--dist') return
    const [name, ...rest] = argv[i + 1].split('=')
    out.push({ name, dir: resolve(rest.join('=')) })
  })
  return out.length ? out : [{ name: 'A', dir: resolve('dist') }]
}
export const quantile = (xs, q) => {
  const s = xs.slice().sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * q))]
}
export const stats = (xs) => ({ n: xs.length, min: r2(Math.min(...xs)), median: r2(quantile(xs, 0.5)), p95: r2(quantile(xs, 0.95)), spreadPct: Math.round(((quantile(xs, 0.75) - quantile(xs, 0.25)) / (quantile(xs, 0.5) || 1)) * 100) })
export const r2 = (n) => Math.round(n * 100) / 100
export const geomean = (xs) => Math.exp(xs.reduce((a, x) => a + Math.log(x), 0) / xs.length)
/** ABBA order cancels slow drift in machine load. */
export const interleave = (list, rounds) => Array.from({ length: rounds }, (_, i) => (i % 2 ? list.slice().reverse() : list)).flat()
export function save(data) {
  const f = arg('json')
  if (f) writeFileSync(f, JSON.stringify(data, null, 1))
}
export function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** `by`: which statistic the change is computed from (`min` for CPU time: other programs can only add to it). */
export function table(names, results, unit = 'ms', by = 'median') {
  const keys = Object.keys(results[names[0]])
  const ratios = []
  console.log(`${'case'.padEnd(40)} ${names.map((n) => `${n} ${by} (p95, spread)`.padStart(30)).join(' ')}${names.length > 1 ? '   change' : ''}`)
  for (const k of keys) {
    const s = names.map((n) => results[n][k])
    if (s.some((x) => !x)) continue
    let line = `${k.padEnd(40)} ${s.map((x) => `${x[by]} ${unit} (${x.p95}, ${x.spreadPct}%)`.padStart(30)).join(' ')}`
    if (s.length > 1 && s[0][by] > 0 && s.at(-1)[by] > 0) {
      const ratio = s.at(-1)[by] / s[0][by]
      ratios.push(ratio)
      line += `  ${((ratio - 1) * 100).toFixed(0).padStart(5)}%`
    }
    console.log(line)
  }
  if (ratios.length) console.log(`geometric mean of times: ${((geomean(ratios) - 1) * 100).toFixed(1)}% (speedup x${(1 / geomean(ratios)).toFixed(2)})`)
}
