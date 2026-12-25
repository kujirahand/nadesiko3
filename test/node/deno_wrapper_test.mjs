/**
 * deno_wrapper の createDenoProcess のテスト (#2739)
 */
import { describe, it, afterEach } from 'node:test'
import assert from 'assert'
import { createDenoProcess } from '../../src/deno_wrapper.mjs'

describe('deno_wrapper_test', () => {
  afterEach(() => { delete globalThis.Deno })

  it('Deno の情報を process の形で返す', () => {
    const codes = []
    globalThis.Deno = { build: { os: 'linux', arch: 'x86_64' }, exit: (c) => codes.push(c), cwd: () => '/tmp/x' }
    const p = createDenoProcess()
    assert.strictEqual(p.platform, 'linux')
    assert.strictEqual(p.arch, 'x86_64')
    assert.strictEqual(p.cwd(), '/tmp/x')
    p.exit(2)
    assert.deepStrictEqual(codes, [2])
  })
})
