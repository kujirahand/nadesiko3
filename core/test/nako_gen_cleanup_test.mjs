/**
 * 生成コードの後処理 nako_gen_cleanup のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { cleanGeneratedCode, trim } from '../src/nako_gen_cleanup.mjs'

describe('nako_gen_cleanup_test', () => {
  it('連続するセミコロンと改行を1つにまとめる', () => {
    assert.strictEqual(cleanGeneratedCode('a();;;\n\n\nb();'), 'a();\nb();')
  })

  it('行頭のセミコロンと空行を削除し、指定した段数だけ字下げする', () => {
    assert.strictEqual(cleanGeneratedCode(';a()\n   \n  ;b()', 2), '    a()\n      b()')
  })

  it('文字列・テンプレート・コメント・正規表現の中は変えない (#2153)', () => {
    for (const code of ['x=";;"', 'x=\';;\'', 'x=`;;\ny`', '// ;;', '/* ;;\n */', 'x=/;;/']) {
      assert.strictEqual(cleanGeneratedCode(code), code)
    }
  })

  it('エスケープした引用符では文字列が終わらない', () => {
    const code = 'x="\\";;";;'
    assert.strictEqual(cleanGeneratedCode(code), 'x="\\";;";')
  })

  it('trim は前後の空白と改行を削除する', () => {
    assert.strictEqual(trim(' \n a \n '), 'a')
  })
})
