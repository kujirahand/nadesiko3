/**
 * nako_gen_template のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { wrapMainFunction, makeImportCode, replaceTemplateCode } from '../src/nako_gen_template.mjs'

describe('nako_gen_template_test', () => {
  it('同期は戻り値なし、非同期は Promise を返す文を作る', () => {
    const sync = wrapMainFunction('X()', '1', false, 0)
    assert.ok(sync.js.includes('function __eval_nako3sync_1__(__self) {'))
    assert.strictEqual(sync.runtimeResult, '')
    const asyn = wrapMainFunction('X()', '1', true, 3)
    assert.ok(asyn.js.includes('times="3"'))
    assert.strictEqual(asyn.runtimeResult, 'return __eval_nako3async_promise_1__')
  })

  it('import 文は重複する識別子に連番を付け、登録不要のファイルを除く', () => {
    const r = makeImportCode(['nako_errors.mjs', 'a_b.mjs', 'a-b.mjs', 'x/c.mjs'])
    assert.deepStrictEqual(r.importNames, ['nako3runtime_a_b', 'nako3runtime_a_b_2', 'nako3runtime_x_c'])
    assert.ok(r.codeImportFiles.includes('import nako3runtime_x_c from "./x/c.mjs"'))
  })

  it('テンプレートの置き換え', () => {
    assert.strictEqual(replaceTemplateCode('__a__-__a__', { a: '1' }), '1-1')
  })
})
