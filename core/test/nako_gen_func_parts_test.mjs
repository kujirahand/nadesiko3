/**
 * 関数定義の生成(引数バインド・暗黙の戻り値)のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { NakoCompiler } from '../src/nako3.mjs'

const run = async (code) => (await new NakoCompiler().runAsync(code, 'main.nako3')).log

describe('nako_gen_func_parts_test', () => {
  it('引数が順にバインドされ、「それ」が暗黙の戻り値になる', async () => {
    assert.strictEqual(await run('●F(AとBで)\nそれはA-B\nここまで\n10と3でFして表示'), '7')
  })

  it('厳しくチェックでは引数と戻り値の undefined を警告する', async () => {
    const nako = new NakoCompiler()
    let log = ''
    nako.getLogger().addListener('warn', ({ noColor }) => { log += noColor + '\n' })
    await nako.runAsync('!厳しくチェック\n●F(Xで)\nそれはX\nここまで\nF', 'main.nako3')
    assert.ok(log.includes('ユーザ関数『main__F』の引数『X』にundefinedが渡されました'), log)
    assert.ok(log.includes('ユーザ関数『main__F』からundefinedが返されています'), log)
  })
})
