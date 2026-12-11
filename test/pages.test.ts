import { describe, expect, test } from 'bun:test'

import { locate } from '../forge/locate.ts'
import { MAX_PAGES, PER_PAGE, everyPage, pageOf } from '../forge/pages.ts'
import { commits, commitsCommand } from '../forge/read.ts'
import { inlineThreadsCommand, postedOf, threads } from '../forge/threads.ts'
import type { Ran, Run } from '../forge/run.ts'

import { GH_URL, GL_URL, fake, pathOf } from './fake.ts'

/**
 * Lists read page by page (#780): a fake forge that answers in pages of at most 100, as GitHub and
 * GitLab do, and every read takes every page.
 */

const gh = locate(GH_URL)!
const gl = locate(GL_URL)!

/** A forge holding `items` behind `path`, answering `page=N` with that page, 100 at a time. */
function paged(path: string, items: unknown[]) {
  return (run: Run): string | undefined => {
    const asked = pathOf(run)
    if (!asked.startsWith(path)) return undefined
    const n = Number(/[?&]page=(\d+)/.exec(asked)?.[1] ?? '1')
    return JSON.stringify(items.slice((n - 1) * PER_PAGE, n * PER_PAGE))
  }
}

const range = (n: number, make: (i: number) => unknown) => Array.from({ length: n }, (_, i) => make(i))

describe('every page', () => {
  test('the first request is the command as built; the next add page=N, until a page is short', async () => {
    const forge = fake(paged('repos/o/r/pulls/46/commits', range(250, (i) => ({ i }))))
    const got = await everyPage(forge.run, commitsCommand(gh), 1_000_000)
    expect(got.ok && got.items).toHaveLength(250)
    expect(got.ok && got.more).toBe(false)
    expect(forge.calls.map(pathOf)).toEqual([
      'repos/o/r/pulls/46/commits?per_page=100',
      'repos/o/r/pulls/46/commits?per_page=100&page=2',
      'repos/o/r/pulls/46/commits?per_page=100&page=3',
    ])
  })

  test('a list of exactly a page asks once more and stops at the empty page; the cap says there is more', async () => {
    const exact = fake(paged('repos/o/r/pulls/46/commits', range(100, (i) => ({ i }))))
    expect((await everyPage(exact.run, commitsCommand(gh), 1_000_000)).ok).toBe(true)
    expect(exact.calls).toHaveLength(2)
    const huge = fake(paged('repos/o/r/pulls/46/commits', range(PER_PAGE * MAX_PAGES + 5, (i) => ({ i }))))
    const got = await everyPage(huge.run, commitsCommand(gh), 1_000_000)
    expect(got.ok && got.more).toBe(true)
    expect(huge.calls).toHaveLength(MAX_PAGES)
  })

  test('a failed page fails the read in the tracker’s words; a page that is not a list is refused', async () => {
    const failing = fake((run) => (pathOf(run).includes('page=2') ? ({ ok: false, status: 502, text: '', error: 'gh: Bad Gateway (HTTP 502)' } as Ran) : JSON.stringify(range(100, (i) => i))))
    expect(await everyPage(failing.run, commitsCommand(gh), 1_000_000)).toEqual({ ok: false, error: 'gh: Bad Gateway (HTTP 502)' })
    const odd = fake(() => '{"not":"a list"}')
    expect((await everyPage(odd.run, commitsCommand(gh), 1_000_000)).ok).toBe(false)
  })

  test('pageOf adds page to a GitLab path before --hostname, and to a path with no query', () => {
    expect(pageOf(inlineThreadsCommand(gl), 3).args).toEqual(['api', 'projects/g%2Fsub%2Fp/merge_requests/7/discussions?per_page=100&page=3', '--hostname', 'gitlab.example'])
    expect(pageOf({ cmd: 'gh', args: ['api', 'user'] }, 2).args).toEqual(['api', 'user?page=2'])
    expect(pageOf(inlineThreadsCommand(gl), 1)).toEqual(inlineThreadsCommand(gl))
  })
})

describe('the reads that page', () => {
  test('GitLab: a note on a discussion past the first page is found (#780)', async () => {
    /* 130 system-note discussions first, as a busy merge request has, then the one with the note. */
    const discussions = [
      ...range(130, (i) => ({ id: `${(i + 1).toString(16).padStart(16, '0')}`, notes: [{ id: 1000 + i, system: true, body: 'added 1 commit', author: { username: 'ada' } }] })),
      { id: 'abcdef0123456789', notes: [{ id: 4242, body: 'This drops the last line.', author: { username: 'bo' }, created_at: '2026-12-11T00:00:00Z', position: { new_path: 'a.ts', new_line: 3 } }] },
    ]
    const forge = fake(paged('projects/g%2Fsub%2Fp/merge_requests/7/discussions', discussions))
    const got = await threads(forge.run, gl)
    if (!got.ok) throw new Error(got.error)
    expect(got.value.map((t) => t.id)).toEqual(['gl-discussion:abcdef0123456789'])
    expect(postedOf(got.value, GL_URL).map((n) => n.id)).toEqual(['4242'])
    expect(forge.calls).toHaveLength(2)
  })

  test('GitHub: review comments on every page, and every page of review threads through the GraphQL cursor', async () => {
    const comments = range(120, (i) => ({ id: i + 1, user: { login: 'ada' }, body: `note ${i + 1}`, path: 'a.ts', line: 3, side: 'RIGHT', created_at: '2026-12-11T00:00:00Z' }))
    const graphql = (after: string | undefined) =>
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: after
                ? { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ isResolved: true, isOutdated: false, comments: { nodes: [{ databaseId: 120 }] } }] }
                : { pageInfo: { hasNextPage: true, endCursor: 'Y3Vyc29yOjEwMA==' }, nodes: [{ isResolved: false, isOutdated: false, comments: { nodes: [{ databaseId: 1 }] } }] },
            },
          },
        },
      })
    const inline = paged('repos/o/r/pulls/46/comments', comments)
    const forge = fake((run) => {
      if (pathOf(run) === 'graphql') {
        const at = run.args.indexOf('after=Y3Vyc29yOjEwMA==')
        return graphql(at > 0 ? 'Y3Vyc29yOjEwMA==' : undefined)
      }
      return inline(run) ?? (pathOf(run).includes('per_page') ? '[]' : undefined)
    })
    const got = await threads(forge.run, gh)
    if (!got.ok) throw new Error(got.error)
    const inlineThreads = got.value.filter((t) => t.id.startsWith('gh-comment:'))
    expect(inlineThreads).toHaveLength(120)
    expect(inlineThreads.find((t) => t.id === 'gh-comment:1')?.resolved).toBe(false)
    expect(inlineThreads.find((t) => t.id === 'gh-comment:120')?.resolved).toBe(true)
    const asks = forge.calls.filter((run) => pathOf(run) === 'graphql')
    expect(asks).toHaveLength(2)
    expect(asks[1]!.args.slice(-2)).toEqual(['-f', 'after=Y3Vyc29yOjEwMA=='])
  })

  test('a change’s commits on every page, oldest first, and no "more" when all came', async () => {
    const list = range(150, (i) => ({ sha: (i + 1).toString(16).padStart(40, '0'), commit: { message: `c${i}`, author: { name: 'a', date: '' } }, parents: [] }))
    const forge = fake(paged('repos/o/r/pulls/46/commits', list))
    const got = await commits(forge.run, gh)
    if (!got.ok) throw new Error(got.error)
    expect(got.value.commits).toHaveLength(150)
    expect(got.value.more).toBe(false)
  })
})
