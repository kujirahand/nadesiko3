/* eslint-disable no-undef */
import { describe, it } from 'node:test'
import assert from 'assert'
import { NakoCompiler } from '../src/nako3.mjs'

// システム変数『回数』への代入は警告を出す (2027年5月以降はエラー化予定) #2703
describe('回数への代入警告 #2703', async () => {
  /** コードを実行して、警告ログと実行結果を返す */
  const run = async (/** @type {string} */code) => {
    let warn = ''
    const nako = new NakoCompiler()
    nako.getLogger().addListener('warn', ({ level, noColor }) => { if (level === 'warn') { warn += noColor } })
    const res = await nako.runAsync(code, 'main.nako3')
    return { warn, log: res.log }
  }

  it('回数=1 で警告が出る(エラーにはならず実行できる)', async () => {
    const { warn, log } = await run('回数=1\n回数を表示')
    assert(warn.includes('2027年5月以降はエラー'), warn)
    assert(warn.includes('https://github.com/kujirahand/nadesiko3/issues/2703'), warn)
    assert.strictEqual(log, '1')
  })

  it('関数内での「回数を1増やす」でも警告が出る', async () => {
    const { warn } = await run(
      '●(Aを)テスト\n' +
      '  回数を1増やす\n' +
      'ここまで\n' +
      '3をテスト\n')
    assert(warn.includes('2027年5月以降はエラー'), warn)
  })

  it('ループ内で回数を参照するだけでは警告が出ない', async () => {
    const { warn, log } = await run(
      '3回\n' +
      '  回数を表示\n' +
      'ここまで\n')
    assert.strictEqual(warn, '')
    assert.strictEqual(log, '1\n2\n3')
  })

  it('件数=1 のような通常の変数では警告が出ない', async () => {
    const { warn, log } = await run('件数=1\n件数を1増やす\n件数を表示')
    assert.strictEqual(warn, '')
    assert.strictEqual(log, '2')
  })
})
