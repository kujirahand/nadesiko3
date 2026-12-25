/**
 * DOMを文字列で指定する命令が sys.__query を使うことのテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import PartCanvas from '../../src/plugin_browser_canvas.mjs'
import PartDomParts from '../../src/plugin_browser_dom_parts.mjs'

/** __query の呼び出しを記録し、何も見つからない sys */
const makeSys = () => {
  const calls = []
  return {
    calls,
    __query: (dom, name, isGetFunc) => {
      calls.push([dom, name, isGetFunc])
      if (!isGetFunc) { throw new Error(`${name}で取得失敗`) }
      return null
    },
    __setSysVar: () => {},
    __addPropMethod: () => {}
  }
}

describe('plugin_browser_dom_query_test', () => {
  it('見つからなくても続行する命令は null を受け取る', () => {
    const sys = makeSys()
    assert.strictEqual(PartDomParts['DOM親要素設定'].fn('#x', sys), null)
    PartDomParts['DOM部品削除'].fn('#x', sys)
    assert.deepStrictEqual(sys.calls, [['#x', 'DOM親要素設定', true], ['#x', 'DOM部品削除', true]])
  })

  it('独自のエラーを出す命令はメッセージを変えない', () => {
    assert.throws(() => PartCanvas['描画開始'].fn('#x', makeSys()), /『描画開始』でCanvasを取得できませんでした。/)
  })

  it('要素が必須の命令は TypeError ではなく取得失敗のエラーになる', () => {
    assert.throws(() => PartDomParts['セレクトボックスアイテム設定'].fn([], '#x', makeSys()), /取得失敗/)
  })
})
