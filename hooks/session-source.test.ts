import { expect, test } from 'claude-code/testing'
import { decodeBase64, encodeBase64, newTail, readNewLines } from './session-source'
import type { Io } from './session-source'

const enc = new TextEncoder()

/** A read-only fs over one in-memory file; `failAt` makes the next read at that offset throw once. */
function fakeIo(initial: string) {
  const state = { bytes: enc.encode(initial), failAt: -1, reads: [] as Array<[number, number]>, sleeps: 0 }
  const io = {
    fs: {
      stat: async () => ({ kind: 'file', size: state.bytes.length, mtimeMs: 1, isLink: false, version: 1 }),
      read: async (_path: string, o: { offset: number; length: number }) => {
        state.reads.push([o.offset, o.length])
        if (o.offset === state.failAt) {
          state.failAt = -1
          throw new Error('EIO')
        }
        return { base64: encodeBase64(state.bytes.subarray(o.offset, o.offset + o.length)) }
      },
    },
    clock: {
      sleep: async () => {
        state.sleeps++
      },
    },
  } as unknown as Pick<Io, 'fs' | 'clock'>
  return { io, state, append: (text: string) => {
    const more = enc.encode(text)
    const next = new Uint8Array(state.bytes.length + more.length)
    next.set(state.bytes)
    next.set(more, state.bytes.length)
    state.bytes = next
  } }
}

async function collect(io: Pick<Io, 'fs' | 'clock'>, tail: ReturnType<typeof newTail>, chunk?: number) {
  const lines: string[] = []
  const ok = await readNewLines(io, tail, (ls) => lines.push(...ls), chunk)
  return { ok, lines }
}

test('readNewLines keeps a multi-byte character split across a chunk boundary whole', async () => {
  const { io, state } = fakeIo('aé€b\n😀x\n')
  const tail = newTail('/f')
  expect(await collect(io, tail, 3)).toEqual({ ok: true, lines: ['aé€b', '😀x'] })
  expect(state.reads.every(([, len]) => len <= 3)).toBe(true)
  expect(state.sleeps).toBeGreaterThan(0) // yields between chunks
})

test('readNewLines carries a partial line to the next tick', async () => {
  const f = fakeIo('one\ntw')
  const tail = newTail('/f')
  expect(await collect(f.io, tail)).toEqual({ ok: true, lines: ['one'] })
  expect(tail.offset).toBe(6)
  f.append('o\nthree')
  expect(await collect(f.io, tail)).toEqual({ ok: true, lines: ['two'] })
  f.append('\n')
  expect(await collect(f.io, tail)).toEqual({ ok: true, lines: ['three'] })
})

test('readNewLines reports a truncated file', async () => {
  const f = fakeIo('aaaa\nbbbb\n')
  const tail = newTail('/f')
  await collect(f.io, tail)
  f.state.bytes = enc.encode('a\n')
  expect((await collect(f.io, tail)).ok).toBe(false)
})

test('readNewLines: a newline exactly at the chunk boundary', async () => {
  const f = fakeIo('abc\ndef\n')
  const tail = newTail('/f')
  expect(await collect(f.io, tail, 4)).toEqual({ ok: true, lines: ['abc', 'def'] })
  expect(f.state.reads).toEqual([[0, 4], [4, 4]])
  expect(tail.rest.length).toBe(0)
})

test('readNewLines reads at most 4 MiB per call by default', async () => {
  const f = fakeIo('x\n')
  await collect(f.io, newTail('/f'))
  expect(f.state.reads).toEqual([[0, 2]])
})

test('a failed read mid-file keeps earlier chunks and resumes without losing lines', async () => {
  const f = fakeIo('aaa\nbbb\nccc\n')
  f.state.failAt = 4
  const tail = newTail('/f')
  const lines: string[] = []
  let failed = false
  await readNewLines(f.io, tail, (ls) => lines.push(...ls), 4).catch(() => {
    failed = true
  })
  expect(failed).toBe(true)
  expect(lines).toEqual(['aaa'])
  expect(tail.offset).toBe(4)
  await readNewLines(f.io, tail, (ls) => lines.push(...ls), 4)
  expect(lines).toEqual(['aaa', 'bbb', 'ccc'])
})

test('base64 roundtrips lengths 0-4 with padding', () => {
  const cases: Array<[number[], string]> = [
    [[], ''],
    [[1], 'AQ=='],
    [[1, 2], 'AQI='],
    [[1, 2, 3], 'AQID'],
    [[251, 255, 191, 4], '+/+/BA=='],
  ]
  for (const [bytes, text] of cases) {
    expect(encodeBase64(new Uint8Array(bytes))).toBe(text)
    expect([...decodeBase64(text)]).toEqual(bytes)
  }
})
