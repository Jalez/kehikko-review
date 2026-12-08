import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { locate } from '../forge/locate.ts'
import { setVerdict } from '../review/draft.ts'
import { keyOf } from '../review/key.ts'
import { changeDraft, listDrafts, readDraftFor } from '../store.ts'

import { GH_URL, GL_URL } from './fake.ts'

/**
 * On the tree of spaces a review is about a change, the whole project's, so reviews are Root's:
 * `.kehikot/modules/review/`. The flat `.kehikot/review/` moves there once, on the first read after the host moved
 * the project, and is kept.
 */

const home = mkdtempSync(join(tmpdir(), 'kehikko-review-tree-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
let n = 0
const project = () => {
  const dir = join(home, `p${n++}`)
  mkdirSync(dir, { recursive: true })
  return dir
}
/** What the host's own move leaves: Root's switch, `modules/host/space.json`. */
const moveToTree = (dir: string) => {
  mkdirSync(join(dir, '.kehikot', 'modules', 'host'), { recursive: true })
  writeFileSync(join(dir, '.kehikot', 'modules', 'host', 'space.json'), '{}')
}
const gh = locate(GH_URL)!
const gl = locate(GL_URL)!

describe('on the tree of spaces', () => {
  test('the flat folder moves to Root once, on the first read, and the old folder is kept as it was', () => {
    const dir = project()
    expect(changeDraft(dir, gh, (draft) => setVerdict(draft, 'approve', 'fine')).ok).toBe(true)
    const flat = join(dir, '.kehikot', 'review', `${keyOf(gh)}.md`)
    const before = readFileSync(flat, 'utf8')
    moveToTree(dir)

    const read = readDraftFor(dir, gh)
    expect(read.ok && read.value.verdict).toBe('approve')
    const root = join(dir, '.kehikot', 'modules', 'review')
    expect(readFileSync(join(root, `${keyOf(gh)}.md`), 'utf8')).toBe(before)
    expect(existsSync(join(root, 'moved.json'))).toBe(true)

    /* Once: a later write goes to Root only. */
    expect(changeDraft(dir, gl, (draft) => setVerdict(draft, 'comment', 'a thought')).ok).toBe(true)
    expect(existsSync(join(root, `${keyOf(gl)}.md`))).toBe(true)
    expect(existsSync(join(dir, '.kehikot', 'review', `${keyOf(gl)}.md`))).toBe(false)
    expect(readFileSync(flat, 'utf8')).toBe(before)
    const listed = listDrafts(dir)
    expect(listed.ok && listed.value.length).toBe(2)
  })

  test('a project with nothing to move writes Root’s folder from the start, never the flat one', () => {
    const dir = project()
    moveToTree(dir)
    expect(changeDraft(dir, gh, (draft) => setVerdict(draft, 'approve', 'fine')).ok).toBe(true)
    expect(existsSync(join(dir, '.kehikot', 'modules', 'review', `${keyOf(gh)}.md`))).toBe(true)
    expect(existsSync(join(dir, '.kehikot', 'review'))).toBe(false)
  })

  test('a Root folder that already holds something without the switch is refused, and nothing is written', () => {
    const dir = project()
    changeDraft(dir, gh, (draft) => setVerdict(draft, 'approve', 'fine'))
    moveToTree(dir)
    mkdirSync(join(dir, '.kehikot', 'modules', 'review'), { recursive: true })
    writeFileSync(join(dir, '.kehikot', 'modules', 'review', 'stray.md'), 'x')
    expect(changeDraft(dir, gl, (draft) => setVerdict(draft, 'comment', 'a thought')).ok).toBe(false)
    expect(existsSync(join(dir, '.kehikot', 'modules', 'review', `${keyOf(gl)}.md`))).toBe(false)
  })
})
