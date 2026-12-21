import { describe, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { defineSteps, parseFeature, runFeatures, useCaseProblems } from 'journey-protocol/testing/gherkin'

type Walk = Generator<void> | AsyncGenerator<void>

class World {
  walk?: Walk

  async end() {
    await this.walk?.return(undefined)
  }
}

const read = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8')

export function checkCoverage() {
  const known = Array.from(read('../docs/use-cases.md').matchAll(/\*\*(UC-[A-Z0-9-]+)\*\*/g), match => match[1]!)
  const features = readdirSync(import.meta.dir).filter(file => file.endsWith('.feature')).map(file => {
    const source = file.replace(/\.feature$/, '')
    if (!read('../test/' + source).includes(`journeys('${file}')`)) throw Error('Missing binding for ' + file)
    return parseFeature(file, read(file))
  })
  const errors = useCaseProblems(features, known, [])
  if (!features.length || errors.length) throw Error(errors.join('\n') || 'No features')
}

// Keep the fixture local to the walk. When runs up to the yield, Then resumes
// with the same page or server and checks its response. A mismatch fails closed.
export function journeys(file: string) {
  const walks = new Map<string, { outcome: string, start: () => Walk }>()
  function journey(action: string, outcome: string, start: () => Walk) {
    if (walks.has(action)) throw Error('Repeated action ' + action)
    walks.set(action, { outcome, start })
  }

  function runJourneys() {
    const steps = defineSteps<World>(define => {
      for (const [action, { outcome, start }] of walks) {
        define(action, async world => {
          if (world.walk) throw Error('Repeated action')
          world.walk = start()
          if ((await world.walk.next()).done) throw Error('Missing outcome')
        })
        define(outcome, async world => {
          if (!world.walk) throw Error('Missing action')
          if (!(await world.walk.next()).done) throw Error('Incomplete outcome')
        })
      }
    })
    const text = read(file)
    for (const { name, steps: lines } of parseFeature(file, text).scenarios) {
      const [when, then] = lines
      if (lines.length !== 2 || when?.keyword !== 'When' || then?.keyword !== 'Then' ||
          walks.get(when.text)?.outcome !== then.text) throw Error('Incomplete or unmatched scenario ' + name)
    }
    runFeatures({ features: [{ file, text }], steps, world: async () => new World(), runner: { describe, test }, main: true })
  }
  return { journey, runJourneys: () => describe('Documented journeys', runJourneys) }
}
