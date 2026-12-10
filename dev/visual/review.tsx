import '../../src/index.css'

import { createRoot } from 'react-dom/client'

import { emptyDraft } from '../../review/draft.ts'
import { changeOf, type Comment, type Draft } from '../../review/shape.ts'
import { locate } from '../../forge/locate.ts'
import type { Thread } from '../../forge/threads.ts'
import { Screen } from '../../src/app.tsx'
import { pageParser, patchCache } from '../../src/diff/patch.ts'
import type { Api, ChangeRead } from '../../src/wire/api.ts'
import type { Host } from '../../src/wire/use-kehikot.ts'

/**
 * The review page with a change, its diff and points, for screenshots (`review.shots.mjs`): no
 * host, no server, no tracker. The diff is parsed by the real worker, as on the page.
 *
 *   ?theme=light|dark  ?state=review|compose|apart|alone (no project: the diff alone, pointed at README.md:13)
 */

const params = new URLSearchParams(location.search)
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const state = params.get('state') ?? 'review'
document.documentElement.classList.add(theme)

const URL_ = 'https://github.com/o/r/pull/46'
const HEAD = 'f982d895148c2dd49f71ccbaa31ee0d829e8ae8f'
const OLD = '1111111111111111111111111111111111111111'
const BASE = '8315a0b86c2026fe769cdc53c77711d08920942f'
const AT = '2026-12-10T10:00:00.000Z'

const PATCH = `diff --git a/src/parse/lines.ts b/src/parse/lines.ts
index 1111111..2222222 100644
--- a/src/parse/lines.ts
+++ b/src/parse/lines.ts
@@ -36,10 +36,12 @@ export function splitLines(text: string): string[] {
   if (!text) return []
   // Windows line ends are read as Unix ones.
   const normal = text.replace(/\\r\\n/g, '\\n')
-  const lines = normal.split('\\n').slice(0, -1)
+  const lines = normal.split('\\n')
+  if (lines.at(-1) === '') lines.pop()
   return lines
 }

+/** How many lines a text has, the last one counted whether or not it ends in a newline. */
 export function countLines(text: string): number {
   return splitLines(text).length
 }
diff --git a/src/view/a-rather-long-folder-name/with-a-long-file-name-that-wraps.tsx b/src/view/a-rather-long-folder-name/with-a-long-file-name-that-wraps.tsx
index 3333333..4444444 100644
--- a/src/view/a-rather-long-folder-name/with-a-long-file-name-that-wraps.tsx
+++ b/src/view/a-rather-long-folder-name/with-a-long-file-name-that-wraps.tsx
@@ -1,4 +1,4 @@
-import { useState } from 'react'
+import { useMemo, useState } from 'react'

 export function Lines({ text }: { text: string }) {
   const [open, setOpen] = useState(false)
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -10,3 +10,4 @@
 ## Lines

 A file without a final newline keeps its last line.
+A file with Windows line ends is read the same.
`

const comment = (over: Partial<Comment> & { id: string }): Comment => ({
  view: 'all',
  commit: HEAD,
  path: 'src/parse/lines.ts',
  side: 'new',
  line: 40,
  quote: '',
  body: '',
  by: 'agent',
  at: AT,
  ...over,
})

const DRAFT: Draft = {
  ...emptyDraft(changeOf(locate(URL_)!)),
  head: HEAD,
  verdict: 'request-changes',
  summary: 'One thing blocks this: the last line of a file is still dropped when it has no final newline.',
  comments: [
    comment({
      id: 'c-000000000001',
      startLine: 39,
      line: 40,
      quote: "  const lines = normal.split('\\n')\n  if (lines.at(-1) === '') lines.pop()",
      body: 'This keeps the last line now, but a text that is only "\\n" gives [""] instead of []. Return early when normal is "\\n".',
      meta: {
        run: 'review-pass',
        severity: 'blocking',
        evidence: [{ kind: 'test', ref: 'test/lines.test.ts:12' }],
        challenge: 'An empty line is rare. It is not: every editor writes one.',
        ruling: 'required',
        reason: 'Every one-line file with a newline reads as one empty line.',
      },
    }),
    comment({ id: 'c-000000000006', line: 41, quote: '  return lines', body: 'Name this better.', declined: { at: AT, reason: 'The name is fine as it is.' } }),
    comment({ id: 'c-000000000002', line: 44, quote: '/** How many lines a text has, the last one counted whether or not it ends in a newline. */', body: 'Good: the comment says the rule.', by: 'person' }),
    comment({
      id: 'c-000000000003',
      path: 'src/view/a-rather-long-folder-name/with-a-long-file-name-that-wraps.tsx',
      line: 1,
      quote: "import { useMemo, useState } from 'react'",
      body: 'useMemo is imported and never used.',
      kept: AT,
    }),
    comment({ id: 'c-000000000004', path: 'README.md', line: 13, quote: 'A file with Windows line ends is read the same.', body: 'Say which line ends: CRLF.', by: 'person', sent: { at: AT, url: 'https://github.com/o/r/pull/46#discussion_r1' } }),
    comment({ id: 'c-000000000005', commit: OLD, line: 38, quote: '  const lines = text.split(/\\r?\\n/)', body: 'Split on both line ends here instead of replacing first.' }),
  ],
  replies: [
    { id: 'r-000000000001', thread: 'gh-comment:7', where: 'src/parse/lines.ts:41', from: 'ada', said: 'It does, two lines up.', body: 'Agreed: it already returns early, nothing to change.', todo: '', by: 'agent', at: AT },
  ],
}

const THREADS: Thread[] = [
  {
    id: 'gh-comment:7',
    where: 'src/parse/lines.ts:41',
    path: 'src/parse/lines.ts',
    side: 'new',
    line: 41,
    resolved: false,
    notes: [
      { author: 'bo', body: 'Could this return early for an empty text instead?', at: AT, id: '7', url: 'https://github.com/o/r/pull/46#discussion_r7' },
      { author: 'ada', body: 'It does, two lines up.', at: AT, id: '8' },
    ],
  },
  {
    id: 'gh-comment:9',
    where: 'src/parse/lines.ts:37',
    path: 'src/parse/lines.ts',
    side: 'new',
    line: 37,
    resolved: true,
    notes: [{ author: 'cy', body: 'Say why Windows line ends are normalised here.', at: AT, id: '9' }],
  },
  { id: 'gh-conversation', where: 'the conversation', notes: [{ author: 'bo', body: 'Thanks, this fixes the bug I hit last week.', at: AT, id: '3' }] },
]

const change: ChangeRead = {
  target: locate(URL_)!,
  ref: 'o/r#46',
  head: HEAD,
  base: BASE,
  start: BASE,
  title: 'fix: keep the last line of a file without a final newline',
  state: 'open',
  draft: false,
  author: 'ada',
  url: URL_,
  description: '',
  requested: [],
  commits: [
    { sha: OLD, title: 'first try', author: 'ada', at: AT, parents: [BASE] },
    { sha: HEAD, title: 'keep the last line', author: 'ada', at: AT, parents: [OLD] },
  ],
  more: false,
}

const patches = patchCache(pageParser())
const resolved = <T,>(value: T) => Promise.resolve(value)
const api: Api = {
  change: () => resolved(change),
  patch: (url, head) => patches(`${url}|${head}`, () => resolved({ text: PATCH, truncated: false })),
  draft: () => resolved(DRAFT),
  draftChanges: (_p, _u, onChange) => {
    onChange()
    return () => {}
  },
  login: () => resolved('jaakko'),
  addComment: () => resolved(DRAFT),
  reword: () => resolved(DRAFT),
  drop: () => resolved(DRAFT),
  setVerdict: () => resolved(DRAFT),
  send: () => Promise.reject(new Error('Nothing is sent from a screenshot.')),
  takeProposal: () => resolved(DRAFT),
  shots: () => resolved({ shots: { pairs: [], single: [], refused: [], more: false } }),
  keep: () => resolved(DRAFT),
  resolve: () => resolved(DRAFT),
  dropEvidence: () => resolved(DRAFT),
  evidenceUrl: () => '',
  evidenceText: () => resolved(''),
  focus: () => resolved(undefined),
  rewordReply: () => resolved(DRAFT),
  dropReply: () => resolved(DRAFT),
  sendReply: () => resolved(DRAFT),
  threads: () => resolved(THREADS),
  draftReply: () => resolved(DRAFT),
  keepReply: () => resolved(DRAFT),
}

const host: Host = {
  where: 'hosted',
  project: 'Thesis',
  projectPath: state === 'alone' ? null : '/work/thesis',
  epic: null,
  theme,
  selection: ['gh#46'],
  trackerAt: AT,
  request: () =>
    resolved({
      at: AT,
      refreshing: false,
      sources: [],
      missing: [],
      rows: [{ ref: 'gh#46', tracker: 'github', host: 'github.com', repo: 'o/r', number: 46, kind: 'change', state: 'open', title: change.title, url: URL_, readAt: AT }],
    }),
  pressed: true,
  ...(state === 'alone'
    ? { location: { change: 'gh#46', path: 'README.md', line: 13, side: 'new' as const, commit: HEAD, intent: 'show' as const, by: 'kehikot.elsewhere', at: AT } }
    : {}),
  ...(state === 'compose'
    ? { location: { change: 'gh#46', path: 'src/parse/lines.ts', line: 46, endLine: 47, side: 'new' as const, commit: HEAD, intent: 'comment' as const, by: 'kehikot.elsewhere', at: AT } }
    : {}),
}

createRoot(document.getElementById('root')!).render(<Screen host={host} api={api} />)
