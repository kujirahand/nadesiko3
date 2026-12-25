/**
 * POST系命令の送信内容のテスト (#2739)
 */
import { describe, it, afterEach } from 'node:test'
import assert from 'assert'
import { NakoCompiler } from '../../core/src/nako3.mjs'
import PluginNode from '../../src/plugin_node.mjs'

describe('plugin_node_post_test', () => {
  const orgFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = orgFetch })

  const send = async (code) => {
    const calls = []
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options })
      return { text: async () => 'OK' }
    }
    const nako = new NakoCompiler()
    nako.addPluginFile('PluginNode', 'plugin_node.js', PluginNode)
    await nako.runAsync(code, 'main.nako3')
    return calls
  }

  for (const [name, code] of [
    ['POST送信時', 'P={"a b":"あ&=","n":1}\n●CB\nここまで\n「CB」の「http://x/」へPをPOST送信時'],
    ['POST保障送信', 'P={"a b":"あ&=","n":1}\n「http://x/」へPをPOST保障送信']
  ]) {
    it(`${name}はパラメータをURLエンコードして送る`, async () => {
      const calls = await send(code)
      assert.strictEqual(calls.length, 1)
      assert.strictEqual(calls[0].options.method, 'POST')
      assert.strictEqual(calls[0].options.body, 'a%20b=%E3%81%82%26%3D&n=1')
    })
  }
})
