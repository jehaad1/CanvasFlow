import type { CanvasFlowPlugin, Editor } from './editor/Editor'
import type { CanvasFlowSnapshot } from './editor/migrations'
import type { InstanceState } from './editor/types'
import { STYLE_DEFINITIONS, STYLE_KEYS } from './styles'

/**
 * Key/value storage used for autosave. Implement it for anything: localStorage, IndexedDB,
 * AsyncStorage, expo-file-system, a REST API, Convex, Supabase…
 */
export interface StorageAdapter {
  get(key: string): Promise<string | null> | string | null
  set(key: string, value: string): Promise<void> | void
  remove?(key: string): Promise<void> | void
  /** Best-effort synchronous write used when the page is being closed. */
  setSync?(key: string, value: string): void
  /**
   * Optional cross-tab (cross-process) hook: call `callback` when `key` was written by someone else, never for this adapter's own
   * writes, and return the function that stops it. Core has no `window`, so the host provides it: a browser adapter wires the
   * `storage` event (localStorage) or a `BroadcastChannel`. Without it, two tabs on one key overwrite each other, last write wins.
   */
  subscribe?(key: string, callback: () => void): () => void
}

/** In-memory storage (tests, SSR, previews). */
export function memoryStorage(initial: Record<string, string> = {}): StorageAdapter & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    get: (k) => data.get(k) ?? null,
    set: (k, v) => void data.set(k, v),
    remove: (k) => void data.delete(k),
    setSync: (k, v) => void data.set(k, v),
  }
}

/**
 * `conflict`: the stored document was changed by someone else (another tab) while this one had unsaved edits. Local edits are
 * kept, and saved next to the document (`<key>:conflict`) so neither side is overwritten, until `resolveConflict` picks one.
 */
export type SaveState = 'idle' | 'loading' | 'saving' | 'saved' | 'error' | 'conflict'

export interface PersistenceOptions {
  /** Document key. The document is stored as `canvasflow:doc:<key>` and the session as `canvasflow:session:<key>`. */
  key: string
  storage: StorageAdapter
  /** Where session state (camera, page, prefs) goes; defaults to `storage`. */
  sessionStorage?: StorageAdapter
  /** Wait this long after the last edit before saving (ms, default 400). */
  delay?: number
  /** Which instance-state keys to remember per document (default: `DEFAULT_SESSION_KEYS`). */
  sessionKeys?: (keyof InstanceState)[]
  /** Called whenever the save state changes; `error` is set with `'error'`. Also readable as `controller.status`. */
  onStatus?: (state: SaveState, error?: unknown) => void
  /** Called once the stored document has been read: `found` is false for a new key, a corrupt document or an unreadable store. */
  onLoaded?: (found: boolean) => void
}

export const DEFAULT_SESSION_KEYS: (keyof InstanceState)[] = [
  'currentPageId',
  'cameras',
  'theme',
  'grid',
  'gridSnap',
  'objectSnap',
  'styles',
  'toolLocked',
  'isPenMode',
  'brushMode',
  'wheelBehavior',
]

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const SESSION_ENUMS: Record<string, readonly unknown[]> = {
  theme: ['light', 'dark'],
  direction: ['ltr', 'rtl'],
  grid: ['none', 'dots', 'lines'],
  brushMode: ['touch', 'contain'],
  wheelBehavior: ['pan', 'zoom'],
  gridSnap: [true, false],
  objectSnap: [true, false],
  toolLocked: [true, false],
  isPenMode: [true, false],
  isFocusMode: [true, false],
  reduceMotion: [true, false],
  readonly: [true, false],
}

/**
 * Restored session values, checked against the type each key expects. The stored text is whatever was in storage (another
 * app version, a hand edit, an attacker with access to localStorage), so a value of the wrong kind is dropped instead of
 * being written into the editor, where a string for a camera or `NaN` for a zoom would break every later frame.
 * Ids are only kept when such a record exists; keys this does not know are ignored.
 */
export function sanitizeSession(editor: Editor, stored: Record<string, unknown>): Partial<InstanceState> {
  const type = (id: unknown) => (typeof id === 'string' ? editor.store.get(id)?.typeName : undefined)
  const ids = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.slice(0, 100_000).filter((id) => type(id) === 'shape') : undefined)
  const checks: Record<string, (v: unknown) => unknown> = {
    currentPageId: (v) => (type(v) === 'page' ? v : undefined),
    selectedIds: ids,
    focusedGroupId: (v) => (v === null || type(v) === 'shape' ? v : undefined),
    opacity: (v) => (finite(v) && v >= 0 && v <= 1 ? v : undefined),
    cameras: (v) => {
      if (!isObj(v)) return undefined
      const out: Record<string, unknown> = {}
      for (const id of Object.keys(v)) {
        const c = v[id]
        // Only pages that exist: a camera for anything else is dead weight (and `__proto__` is never a page).
        if (type(id) === 'page' && isObj(c) && finite(c.x) && finite(c.y) && finite(c.z) && c.z > 0) out[id] = { x: clamp(c.x, -1e9, 1e9), y: clamp(c.y, -1e9, 1e9), z: clamp(c.z, 0.05, 16) }
      }
      return out
    },
    selections: (v) => {
      if (!isObj(v)) return undefined
      const out: Record<string, string[]> = {}
      for (const id of Object.keys(v)) if (type(id) === 'page') out[id] = ids(v[id]) ?? []
      return out
    },
    styles: (v) => {
      if (!isObj(v)) return undefined
      const out: Record<string, unknown> = { ...editor.state.styles }
      for (const k of STYLE_KEYS) {
        const x = v[k]
        // Open-ended styles (any CSS color, any font stack, any size) still have to be the right kind of value.
        const ok = k === 'color' || k === 'fillColor' || k === 'font' ? typeof x === 'string' && x.length > 0 && x.length <= 200 : k === 'fontSize' ? finite(x) && x >= 1 && x <= 1000 : (STYLE_DEFINITIONS[k].values as readonly unknown[]).includes(x)
        if (ok) out[k] = x
      }
      return out
    },
  }
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(stored)) {
    const own = (o: object) => Object.prototype.hasOwnProperty.call(o, k)
    const v = own(SESSION_ENUMS) ? (SESSION_ENUMS[k]!.includes(stored[k]) ? stored[k] : undefined) : own(checks) ? checks[k]!(stored[k]) : undefined
    if (v !== undefined) out[k] = v
  }
  return out as Partial<InstanceState>
}

export interface PersistenceController {
  /** Save now (e.g. before navigation). */
  flush(): Promise<void>
  /** Synchronous best-effort save (page unload). */
  flushSync(): void
  readonly status: SaveState
  readonly lastSaved: number | null
  readonly loaded: Promise<boolean>
  /**
   * Settle a `conflict`: `'local'` writes this tab's document over the stored one, `'external'` drops the local edits and loads the
   * stored document. Does nothing when there is no conflict.
   */
  resolveConflict(choice: 'local' | 'external'): Promise<void>
}

/**
 * Autosave & restore through any StorageAdapter. Input made before the stored document finishes
 * loading is kept (merged on top), saves are debounced and never overlap, failures retry.
 */
export function persistencePlugin(opts: PersistenceOptions): CanvasFlowPlugin & { controller: PersistenceController } {
  let status: SaveState = 'idle'
  let lastSaved: number | null = null
  let resolveLoaded: (v: boolean) => void = () => {}
  const loaded = new Promise<boolean>((r) => (resolveLoaded = r))
  // A plugin can be set up again after a dispose (React StrictMode): only the newest setup settles `loaded`.
  let setups = 0
  let flushImpl: () => Promise<void> = async () => {}
  let flushSyncImpl: () => void = () => {}
  let resolveImpl: (choice: 'local' | 'external') => Promise<void> = async () => {}
  // A document changed elsewhere while this one had unsaved edits.
  let conflict = false
  const controller: PersistenceController = {
    flush: () => flushImpl(),
    flushSync: () => flushSyncImpl(),
    resolveConflict: (choice) => resolveImpl(choice),
    get status() {
      return status
    },
    get lastSaved() {
      return lastSaved
    },
    loaded,
  }
  const setStatus = (s: SaveState, err?: unknown) => {
    // A save that goes to the side copy must not hide the conflict; only an error (or resolving it) changes the status.
    if (conflict && s !== 'error') {
      if (status === 'conflict') return
      s = 'conflict'
    }
    status = s
    // The host's callback is the host's code: when it throws, saving, loading and the editor's own setup must go on.
    try {
      opts.onStatus?.(s, err)
    } catch (e) {
      console.error('[canvasflow] persistence onStatus threw', e)
    }
  }

  return {
    name: 'persistence',
    controller,
    setup(editor: Editor) {
      const generation = ++setups
      conflict = false
      const settleDisposed = () => {
        if (generation === setups) resolveLoaded(false)
      }
      const docKey = `canvasflow:doc:${opts.key}`
      const sessionKey = `canvasflow:session:${opts.key}`
      const session = opts.sessionStorage ?? opts.storage
      const keys = opts.sessionKeys ?? DEFAULT_SESSION_KEYS
      let isLoaded = false
      let dirty = false
      let saving: Promise<void> | null = null
      let timer: ReturnType<typeof setTimeout> | null = null
      let sessionTimer: ReturnType<typeof setTimeout> | null = null
      let disposed = false
      // The document text this tab last read or wrote: a notification carrying the same text is our own echo.
      let lastRaw: string | null = null
      let applyingExternal = false
      let unsubscribe: (() => void) | null = null
      const conflictKey = `${docKey}:conflict`
      // The document goes to its own key, unless a conflict is open: then to the side copy, so the other tab's version stays.
      const targetKey = () => (conflict ? conflictKey : docKey)

      const serializeSession = () => {
        const s = editor.state
        const pick: Record<string, unknown> = {}
        for (const k of keys) pick[k] = s[k]
        return JSON.stringify(pick)
      }

      const save = async (): Promise<void> => {
        if (!isLoaded || !dirty) return
        if (saving) {
          await saving
          return save()
        }
        dirty = false
        setStatus('saving')
        const run = async () => {
          // Yield first so `saving` is assigned before any (synchronous) storage error.
          await Promise.resolve()
          try {
            const text = JSON.stringify(editor.getSnapshot())
            const key = targetKey()
            if (key === docKey) lastRaw = text
            await opts.storage.set(key, text)
            lastSaved = Date.now()
            setStatus('saved')
          } catch (err) {
            dirty = true
            setStatus('error', err)
            // Retry with backoff.
            if (!disposed) {
              // One timer at a time: an edit may have scheduled a save already, and a timer that is overwritten can no longer be cleared.
              if (timer) clearTimeout(timer)
              timer = setTimeout(() => {
                timer = null
                void save()
              }, 3000)
            }
          }
        }
        const current = run().finally(() => {
          if (saving === current) saving = null
        })
        saving = current
        await saving
      }

      const schedule = () => {
        dirty = true
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          void save()
        }, opts.delay ?? 400)
      }

      // Never write before the stored session was read: it would replace it with the defaults.
      const writeSession = async () => {
        if (!isLoaded) return
        try {
          await session.set(sessionKey, serializeSession())
        } catch {
          // best effort
        }
      }

      flushImpl = async () => {
        if (timer) clearTimeout(timer)
        timer = null
        await writeSession()
        await save()
      }
      flushSyncImpl = () => {
        if (!isLoaded) return
        try {
          session.setSync?.(sessionKey, serializeSession())
        } catch {
          // best effort
        }
        try {
          if (dirty) {
            const text = JSON.stringify(editor.getSnapshot())
            const key = targetKey()
            if (key === docKey) lastRaw = text
            opts.storage.setSync?.(key, text)
          }
        } catch {
          // best effort
        }
      }

      /** Replace the document with the one another tab stored. Returns false when that text is not a usable snapshot. */
      const adoptExternal = (raw: string): boolean => {
        let snap: CanvasFlowSnapshot
        try {
          const parsed = JSON.parse(raw) as CanvasFlowSnapshot | null
          if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.records) || !parsed.records.length) return false
          snap = parsed
        } catch {
          return false
        }
        applyingExternal = true
        try {
          editor.loadSnapshot(snap)
        } catch {
          return false
        } finally {
          applyingExternal = false
        }
        // What was just read is not a local edit: nothing to save, and no echo to the tab it came from.
        if (timer) clearTimeout(timer)
        timer = null
        dirty = false
        lastRaw = raw
        return true
      }

      const onExternalChange = async () => {
        if (disposed || !isLoaded) return
        let raw: string | null
        try {
          raw = await opts.storage.get(docKey)
        } catch {
          return
        }
        // Gone, our own write coming back, or nothing new.
        if (disposed || raw === null || raw === lastRaw) return
        if (dirty || saving || timer || conflict) {
          // Keep editing locally; the next save goes to the side copy instead of over the other tab's document.
          // A pending save stays scheduled: it already targets the side copy once `conflict` is set.
          const first = !conflict
          conflict = true
          if (first) {
            if (timer) clearTimeout(timer)
            timer = null
            setStatus('conflict')
            dirty = true
            if (saving === null) void save()
            else schedule()
          }
          return
        }
        if (adoptExternal(raw)) setStatus('saved')
      }

      resolveImpl = async (choice) => {
        if (!conflict) return
        // A write to the side copy may still be in flight: let it land before the copy is removed, or it would come back.
        if (saving) await saving
        if (!conflict) return
        conflict = false
        if (choice === 'local') {
          dirty = true
          await save()
        } else {
          let raw: string | null = null
          try {
            raw = await opts.storage.get(docKey)
          } catch {
            // The stored document cannot be read right now: keep the local one.
          }
          if (raw === null || !adoptExternal(raw)) {
            dirty = true
            await save()
          } else setStatus('saved')
        }
        // The side copy has done its job.
        try {
          await opts.storage.remove?.(conflictKey)
        } catch {
          // best effort
        }
      }

      const offChange = editor.on('change', (c) => {
        if (applyingExternal) return
        if (c.source !== 'system' || Object.keys(c.diff.added).length) schedule()
      })
      const offState = editor.on('state', ({ keys: changed }) => {
        if (!changed.some((k) => keys.includes(k))) return
        if (sessionTimer) clearTimeout(sessionTimer)
        sessionTimer = setTimeout(() => void writeSession(), 300)
      })

      setStatus('loading')
      ;(async () => {
        let snap: CanvasFlowSnapshot | null = null
        let raw: string | null = null
        // Keep what could not be read, so replacing it with a fresh document is not a silent loss.
        const keepCorrupt = async (err: unknown) => {
          setStatus('error', err)
          if (!raw) return
          // `set` may throw before it returns a promise: neither shape of failure may stop the load.
          try {
            await opts.storage.set(`${docKey}:corrupt`, raw)
          } catch {
            // best effort
          }
        }
        // Storage can fail for a moment (IndexedDB busy, quota checks): retry before giving up.
        for (let attempt = 0; ; attempt++) {
          try {
            raw = await opts.storage.get(docKey)
            break
          } catch (err) {
            if (disposed) return settleDisposed()
            if (attempt < 2) {
              await new Promise<void>((r) => setTimeout(() => r(), 250 * 4 ** attempt))
              continue
            }
            // Unreadable is not empty: leave saving off so the stored document is never overwritten.
            setStatus('error', err)
            resolveLoaded(false)
            try {
              opts.onLoaded?.(false)
            } catch (e) {
              console.error('[canvasflow] persistence onLoaded threw', e)
            }
            return
          }
        }
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as CanvasFlowSnapshot | null
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) snap = parsed
            else throw new Error('not a CanvasFlow snapshot')
          } catch (err) {
            await keepCorrupt(err)
          }
        }
        if (disposed) return settleDisposed()
        // Shapes drawn while loading survive: re-add them on top of the stored document.
        const early = editor.getCurrentPageShapes().length ? editor.getContent(editor.getCurrentPageShapes().map((s) => s.id)) : null
        // Only a document that replaced the current one needs the early shapes put back; otherwise they are still there.
        let replaced = false
        if (snap?.records.length) {
          // Reading the stored document is not an edit: writing it back on open would rewrite it for nothing (a board from a newer
          // build would lose the records this build cannot keep, and two tabs opening one board would trade writes).
          applyingExternal = true
          try {
            editor.loadSnapshot(snap)
            replaced = true
          } catch (err) {
            snap = null
            await keepCorrupt(err)
          } finally {
            applyingExternal = false
          }
        }
        if (early && replaced) editor.putContent(early, { preservePosition: true, select: false })
        try {
          const rawSession = await session.get(sessionKey)
          if (rawSession) {
            const stored = JSON.parse(rawSession) as Partial<InstanceState> | null
            if (stored && typeof stored === 'object') {
              // Only the keys this plugin manages, each checked against the type it expects.
              const pick: Record<string, unknown> = {}
              for (const k of keys) if (Object.prototype.hasOwnProperty.call(stored, k)) pick[k] = (stored as Record<string, unknown>)[k]
              editor.updateState(sanitizeSession(editor, pick))
            }
          }
        } catch {
          // A corrupt session is not worth an error.
        }
        if (disposed) return settleDisposed()
        isLoaded = true
        lastRaw = raw
        if (status !== 'error') setStatus(snap ? 'saved' : 'idle')
        try {
          if (opts.storage.subscribe) unsubscribe = opts.storage.subscribe(docKey, () => void onExternalChange())
        } catch (err) {
          // Cross-tab sync is best effort: an adapter that cannot subscribe still loads and saves.
          console.error('[canvasflow] storage subscribe threw', err)
        }
        if (early) schedule()
        // Settle `loaded` first: a throwing host callback must not leave it pending forever.
        resolveLoaded(!!snap)
        try {
          opts.onLoaded?.(!!snap)
        } catch (err) {
          console.error('[canvasflow] persistence onLoaded threw', err)
        }
      })()

      return () => {
        flushSyncImpl()
        void flushImpl()
        disposed = true
        unsubscribe?.()
        unsubscribe = null
        offChange()
        offState()
        if (timer) clearTimeout(timer)
        if (sessionTimer) clearTimeout(sessionTimer)
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Assets

export interface AssetInfo {
  name: string
  mimeType: string
  w: number
  h: number
}

/**
 * Where binary assets (images…) live. Without one, images are embedded as data URLs. With one,
 * documents stay small and sync-friendly (store files in S3, Convex storage, Cloudinary…).
 */
export interface AssetStore {
  upload(file: Blob, info: AssetInfo): Promise<{ src: string }>
  /** Map a stored src to a displayable URL (signed URLs, CDNs). */
  resolve?(src: string): string
}
