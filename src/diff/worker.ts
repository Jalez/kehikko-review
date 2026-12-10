import { HeldPatch, type Ask } from './held.ts'

/**
 * The page's diff parser, off the page's thread.
 *
 * It holds the patches it parsed (by the key the page gave: the change and its head) and answers
 * three questions: the index of a patch, one file's lines, and whether points written against
 * another head still say the same. A message that is not one of those is ignored. Nothing here
 * reaches the network or the page's storage: text comes in, parsed lines go out.
 */

type Asked =
  | { id: number; kind: 'parse'; key: string; text: string }
  | { id: number; kind: 'file'; key: string; at: number }
  | { id: number; kind: 'check'; key: string; asks: Ask[] }
  | { id: number; kind: 'forget'; key: string }

const held = new Map<string, HeldPatch>()
/** As many patches as the page keeps (`patch.ts`). */
const KEEP = 8

/* The worker's own global, typed by what is used of it: the page's `dom` types are the program's, not `webworker`'s. */
const scope = self as unknown as { onmessage: ((event: MessageEvent<Asked>) => void) | null; postMessage(message: unknown): void }

scope.onmessage = (event: MessageEvent<Asked>) => {
  const asked = event.data
  if (!asked || typeof asked !== 'object' || typeof asked.id !== 'number') return
  try {
    if (asked.kind === 'parse') {
      const patch = new HeldPatch(asked.text)
      held.delete(asked.key)
      held.set(asked.key, patch)
      while (held.size > KEEP) {
        const oldest = held.keys().next()
        if (oldest.done) break
        held.delete(oldest.value)
      }
      scope.postMessage({ id: asked.id, ok: true, value: patch.index })
      return
    }
    if (asked.kind === 'forget') {
      held.delete(asked.key)
      scope.postMessage({ id: asked.id, ok: true, value: null })
      return
    }
    const patch = held.get(asked.key)
    if (!patch) {
      scope.postMessage({ id: asked.id, ok: false, error: 'gone' })
      return
    }
    if (asked.kind === 'file') scope.postMessage({ id: asked.id, ok: true, value: patch.file(asked.at) })
    else if (asked.kind === 'check') scope.postMessage({ id: asked.id, ok: true, value: patch.check(asked.asks) })
  } catch (e) {
    scope.postMessage({ id: asked.id, ok: false, error: e instanceof Error ? e.message : String(e) })
  }
}
