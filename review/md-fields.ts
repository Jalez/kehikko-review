/** Why a file is not a review this module can read: a line number (from 1) and what was expected there. */
export class Unreadable extends Error {
  constructor(
    readonly line: number,
    readonly why: string,
  ) {
    super(`line ${line}: ${why}`)
  }
}

export function uninline(raw: string, at: number): string {
  if (!raw.startsWith('"')) return raw
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Unreadable(at, 'a value that opens with a quote is a JSON string, and this one does not parse')
  }
  if (typeof value !== 'string') throw new Unreadable(at, 'a quoted value is a JSON string')
  return value
}

interface Bullet {
  name: string
  value: string
  at: number
  sub: { name: string; value: string; at: number }[]
}

export class Cursor {
  private i = 0
  constructor(private readonly all: string[]) {}

  get line(): number {
    return this.i + 1
  }

  peek(): string | undefined {
    return this.all[this.i]
  }

  done(): boolean {
    return this.i >= this.all.length
  }

  next(what: string): string {
    const line = this.all[this.i]
    if (line === undefined) throw new Unreadable(this.line, `the file ends where ${what} was expected`)
    this.i += 1
    return line
  }

  exact(text: string): void {
    const at = this.line
    const line = this.next(JSON.stringify(text))
    if (line !== text) throw new Unreadable(at, `expected ${JSON.stringify(text)}, found ${JSON.stringify(line.slice(0, 80))}`)
  }

  blank(): void {
    this.exact('')
  }

  /** `prefix` then the rest of the line. */
  after(prefix: string): { rest: string; at: number } {
    const at = this.line
    const line = this.next(JSON.stringify(prefix))
    if (!line.startsWith(prefix)) throw new Unreadable(at, `expected a line starting ${JSON.stringify(prefix)}, found ${JSON.stringify(line.slice(0, 80))}`)
    return { rest: line.slice(prefix.length), at }
  }

  fence(name: string): string {
    const at = this.line
    const open = this.next(`a \`\`\`text ${name} block`)
    const m = /^(`{3,})text (\S+)$/.exec(open)
    if (!m || m[2] !== name) throw new Unreadable(at, `expected a fenced block opened with \`\`\`text ${name}`)
    const ticks = m[1]!
    const body: string[] = []
    for (;;) {
      if (this.done()) throw new Unreadable(at, `the \`\`\`text ${name} block is never closed`)
      const line = this.next('the end of the block')
      if (line === ticks) break
      body.push(line)
    }
    return body.join('\n')
  }

  bullets(): Bullet[] {
    const out: Bullet[] = []
    while (!this.done() && this.peek()!.startsWith('- ')) {
      const at = this.line
      const m = /^- ([A-Z][A-Za-z ]*): (.*)$/.exec(this.next('a value'))
      if (!m) throw new Unreadable(at, 'expected "- Name: value"')
      const one: Bullet = { name: m[1]!, value: m[2]!, at, sub: [] }
      while (!this.done() && this.peek()!.startsWith('  - ')) {
        const subAt = this.line
        const s = /^ {2}- ([A-Z][A-Za-z ]*): (.*)$/.exec(this.next('a value'))
        if (!s) throw new Unreadable(subAt, 'expected "  - Name: value"')
        one.sub.push({ name: s[1]!, value: s[2]!, at: subAt })
      }
      out.push(one)
    }
    return out
  }
}

/** Takes named values off a list of bullets in order: the order the writer wrote them in is the only order read. */
export class Fields {
  private i = 0
  constructor(
    private readonly list: Bullet[],
    private readonly at: number,
  ) {}

  private here(): Bullet | undefined {
    return this.list[this.i]
  }

  maybe(name: string): string | undefined {
    const one = this.here()
    if (!one || one.name !== name) return undefined
    if (one.sub.length) throw new Unreadable(one.sub[0]!.at, `"${name}" has nothing under it`)
    this.i += 1
    return uninline(one.value, one.at)
  }

  take(name: string): string {
    const got = this.maybe(name)
    if (got === undefined) throw new Unreadable(this.here()?.at ?? this.at, `expected "- ${name}: …" here`)
    return got
  }

  /** A run of one name, each with what is under it. */
  many(name: string): Bullet[] {
    const out: Bullet[] = []
    while (this.here()?.name === name) out.push(this.list[this.i++]!)
    return out
  }

  end(): void {
    const left = this.here()
    if (left) throw new Unreadable(left.at, `"${left.name}" is not expected here`)
  }
}
