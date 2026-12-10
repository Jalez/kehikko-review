/*
 * Screenshots of the review in the change's diff (`dev/visual/review.html`): verdict, summary and Send at the
 * top, then the diff with an agent's point, an approved one, the person's own and a sent one under their lines,
 * and the points not on a line folded after it. In three states — the review; a new point being written under a
 * range; and the folded points opened — at 900, 380, 280 and 200 pixels, light and dark. Drawn by Vite with the
 * real diff worker; run in GitHub Actions (`.github/workflows/visual.yml`), which keeps the pictures.
 *
 * At every width it fails when the page scrolls sideways, when a card is drawn past the window's edge, or when a
 * point is not under the line it is on.
 *
 *     node dev/visual/review.shots.mjs     # SHOTS_DIR=<dir>, else a temporary directory
 */
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = process.env.SHOTS_DIR ?? join(tmpdir(), 'kehikko-review-shots')
const WIDTHS = [900, 380, 280, 200]
const THEMES = ['light', 'dark']
const STATES = ['review', 'compose', 'apart', 'alone']

mkdirSync(OUT, { recursive: true })
const { createServer } = await import('vite')
const server = await createServer({ configFile: join(HERE, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } })
await server.listen()
const address = server.httpServer?.address()
const origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
const { chromium } = await import('playwright-core')
const browser = await chromium.launch()
const failures = []
let shots = 0

try {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
      page.on('pageerror', (error) => failures.push(`${theme}-${width}: ${error.message}`))
      for (const state of STATES) {
        const name = `${state}-${width}-${theme}`
        await page.goto(`${origin}/dev/visual/review.html?state=${state}&theme=${theme}`)
        /* The diff parsed by the worker, and every open file's lines drawn. */
        if (state === 'alone') await page.locator('[data-located="yes"]').first().waitFor({ state: 'visible', timeout: 30_000 })
        else {
          await page.locator('[data-comment="c-000000000001"]').waitFor({ state: 'visible', timeout: 30_000 })
          await page.locator('[data-thread="gh-comment:7"]').waitFor({ state: 'visible', timeout: 10_000 })
        }
        if (state === 'compose') await page.locator('[data-testid="new-point"] textarea').waitFor({ state: 'visible', timeout: 10_000 })
        if (state === 'apart') {
          await page.locator('[data-testid="apart"] summary').click()
          await page.locator('[data-comment="c-000000000005"]').waitFor({ state: 'visible', timeout: 10_000 })
        }
        await page.waitForTimeout(250)
        const fit = await page.evaluate((w) => {
          const main = document.querySelector('main')
          const cards = [...document.querySelectorAll('[data-comment], [data-thread]')].filter((c) => c.getBoundingClientRect().height > 0)
          const outside = cards.filter((c) => {
            const box = c.getBoundingClientRect()
            return box.left < -0.5 || box.right > w + 0.5
          }).map((c) => c.getAttribute('data-comment'))
          /* Each inline point is right under its line: the row before its inset. */
          const misplaced = [...document.querySelectorAll('.diff-inset [data-comment], .diff-inset [data-thread]')].filter((c) => {
            const row = c.closest('.diff-inset')?.previousElementSibling
            return !row || !row.classList.contains('diff-row')
          }).map((c) => c.getAttribute('data-comment'))
          return { scrolls: main.scrollWidth > main.clientWidth + 1, outside, misplaced, cards: cards.length }
        }, width)
        if (fit.scrolls || fit.outside.length || fit.misplaced.length || (!fit.cards && state !== 'alone') || (fit.cards && state === 'alone')) failures.push(`${name}: ${JSON.stringify(fit)}`)
        if (state === 'compose') {
          await page.locator('[data-testid="new-point"]').scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(OUT, `${name}.png`) })
        } else if (state === 'apart') {
          await page.locator('[data-testid="apart"]').scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(OUT, `${name}.png`) })
        } else {
          /* The page scrolls inside its own <main>: the window is made as tall as the review to take it whole. */
          const tall = await page.evaluate(() => document.querySelector('main').scrollHeight)
          await page.setViewportSize({ width, height: Math.min(Math.max(tall, 900), 6000) })
          await page.waitForTimeout(150)
          await page.screenshot({ path: join(OUT, `${name}.png`) })
          await page.setViewportSize({ width, height: 900 })
        }
        shots += 1
      }
      await page.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}

console.log(`${shots} screenshots in ${OUT}`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
