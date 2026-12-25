/**
 * モジュール変数をやめた処理のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { newToken } from '../src/nako_tools.mjs'
import { checkSpecialRetMark, getBlockStructure } from '../src/nako_indent.mjs'

describe('module_state_test', () => {
  it('newToken は指定したトークンの位置を引き継ぐ', () => {
    const t = newToken('eq', '=', { indent: 2, line: 3, file: 'a.nako3' })
    assert.deepStrictEqual([t.type, t.value, t.indent, t.line, t.file], ['eq', '=', 2, 3, 'a.nako3'])
  })

  it('改行マークはコードに含まれないものが毎回返る', () => {
    const mark = checkSpecialRetMark('')
    assert.ok(!(`x${mark}y`).includes(checkSpecialRetMark(`x${mark}y`)))
    assert.strictEqual(checkSpecialRetMark(''), mark)
  })

  it('改行マークを含むコードでも行数が変わらない', () => {
    const code = `A=「${checkSpecialRetMark('')}\nx」\nB=1`
    assert.strictEqual(getBlockStructure(code).lines.length, 3)
  })
})
