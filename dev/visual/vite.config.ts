import { resolve } from 'node:path'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * Vite for the screenshot pages only (`review.shots.mjs`): the page's own plugins and alias, and
 * none of the module's doors, port or registration — nothing here is served to a host.
 */
const ROOT = resolve(import.meta.dirname, '..', '..')

export default defineConfig({
  root: ROOT,
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve(ROOT, 'src') } },
})
