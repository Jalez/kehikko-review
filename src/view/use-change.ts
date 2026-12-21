import { useEffect, useRef, useState } from 'react'
import type { Api, ChangeRead } from '@/wire/api'
import type { DiffState } from './document.tsx'

export type Loaded<T> = { at: 'loading' } | { at: 'error'; error: string } | { at: 'ok'; value: T }

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Read the tracker head first, then load the patch for that exact head. */
export function useChange(api: Api, url: string, hintHead: string | null) {
  /* ---- the change ---- */
  const [change, setChange] = useState<Loaded<ChangeRead>>({ at: 'loading' })
  const [again, setAgain] = useState(0)
  /* What the last successful read was a read OF, and the head it found. */
  const read = useRef<{ key: string; head: string } | null>(null)
  useEffect(() => {
    const key = `${url}|${again}`
    /* `hintHead` is a dependency on purpose: the host's reading naming a head this page has not seen
       is the one signal it gets that somebody pushed. The forge is then asked, and what IT says is
       the head. */
    if (read.current?.key === key && (hintHead === null || hintHead === read.current.head)) return
    let live = true
    setChange((was) => (was.at === 'ok' && read.current?.key === key ? was : { at: 'loading' }))
    api
      .change(url)
      .then((value) => {
        if (!live) return
        read.current = { key, head: value.head }
        setChange({ at: 'ok', value })
      })
      .catch((e: unknown) => live && setChange({ at: 'error', error: say(e) }))
    return () => {
      live = false
    }
  }, [api, url, again, hintHead])

  const head = change.at === 'ok' ? change.value.head : null
  const commits = change.at === 'ok' ? change.value.commits : []

  /* ---- the diff of the whole change at that head: once per head ---- */
  const [patch, setPatch] = useState<DiffState>({ at: 'loading' })
  const [diffAgain, setDiffAgain] = useState(0)
  useEffect(() => {
    if (!head) return
    let live = true
    setPatch((was) => (was.at === 'ok' && was.value.key === `${url}|${head}` ? was : { at: 'loading' }))
    api
      .patch(url, head)
      .then((value) => live && setPatch({ at: 'ok', value }))
      .catch((e: unknown) => live && setPatch({ at: 'error', error: say(e) }))
    return () => {
      live = false
    }
  }, [api, url, head, diffAgain])

  return {
    change, head, commits, patch,
    retryChange: () => setAgain((n) => n + 1),
    retryDiff: () => setDiffAgain((n) => n + 1),
  }
}
