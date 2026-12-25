/**
 * nako_ast_walk のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { getBlocks, getChildren } from '../src/nako_ast_walk.mjs'

const leaf = (value) => ({ type: 'word', value })

describe('nako_ast_walk_test', () => {
  it('getBlocks はオブジェクトでない要素を除く', () => {
    assert.deepStrictEqual(getBlocks({ type: 'block', blocks: [leaf('a'), null, 'x'] }), [leaf('a')])
    assert.deepStrictEqual(getBlocks({ type: 'eol' }), [])
  })

  it('getChildren は blocks・index・name の順に返す', () => {
    const node = { type: 'ref_array', blocks: [leaf('a')], index: [leaf('i')], name: leaf('n') }
    assert.deepStrictEqual(getChildren(node).map((n) => n.value), ['a', 'i', 'n'])
  })

  it('プロパティ名の index はたどらない', () => {
    for (const type of ['ref_prop', 'let_prop']) {
      assert.deepStrictEqual(getChildren({ type, blocks: [], index: [leaf('key')], name: 'A' }), [])
    }
  })
})
