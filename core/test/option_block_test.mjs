/**
 * 『実行速度優先』『パフォーマンスモニタ適用』の共通部分のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { NakoCompiler } from '../src/nako3.mjs'
import { parseToPlainAst } from './fixtures/parser_corpus.mjs'

const firstOptions = (code) => parseToPlainAst(code).blocks.find((n) => n.type !== 'eol').options

describe('option_block_test', () => {
  it('指定したオプションだけが有効になる', () => {
    assert.deepStrictEqual(firstOptions('「行番号無し/それ無効」で実行速度優先\nここまで\n'),
      { 行番号無し: true, 暗黙の型変換無し: false, 強制ピュア: false, それ無効: true })
    assert.deepStrictEqual(firstOptions('「全て」にパフォーマンスモニタ適用\nここまで\n'),
      { ユーザ関数: true, システム関数本体: true, システム関数: true })
  })

  it('存在しないオプションは構文名つきの警告になる', async () => {
    const nako = new NakoCompiler()
    let log = ''
    nako.getLogger().addListener('warn', ({ noColor }) => { log += noColor })
    await nako.runAsync('「謎」にパフォーマンスモニタ適用\nここまで', 'main.nako3')
    assert.strictEqual(log, '[警告]main.nako3(1行目): パフォーマンスモニタ適用文のオプション『謎』は存在しません。')
  })
})
