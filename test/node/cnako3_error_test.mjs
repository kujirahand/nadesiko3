/* eslint-disable no-undef */
// 未捕捉エラーの出力先と終了コードの一貫性テスト (#2499)
import assert from 'assert'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { spawnSync } from 'child_process'

// __dirname のために
import url from 'url'
// @ts-ignore
const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// PATH
const cnako3 = path.join(__dirname, '../../src/cnako3.mjs')

// 実行時エラーになるプログラム
const SRC_RUNTIME_ERROR = 'A = 1n\n(A + 1)を表示。\n'
// 文法エラーになるプログラム
const SRC_SYNTAX_ERROR = 'あああ いいい\n'
// 正常なプログラム
const SRC_OK = '1+2を表示。\n'
// エラー監視で捕捉するプログラム
const SRC_CATCH = 'A = 1n\nエラー監視\n  (A + 1)を表示。\nエラーならば\n  「ERR」と表示。\nここまで。\n'

describe('cnako3_error_test (#2499)', () => {
  let tmpDir = ''
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3_err_'))
  })
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  /** ソースを書き出して直接実行する */
  const runDirect = (name, src) => {
    const file = path.join(tmpDir, name + '.nako3')
    fs.writeFileSync(file, src, 'utf-8')
    return spawnSync('node', [cnako3, file], { encoding: 'utf-8' })
  }
  /** ソースを -c でコンパイルして生成JSを実行する */
  const runCompiled = (name, src) => {
    const dir = path.join(tmpDir, name + '_c')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, name + '.nako3')
    fs.writeFileSync(file, src, 'utf-8')
    const comp = spawnSync('node', [cnako3, '-c', file], { encoding: 'utf-8' })
    assert.strictEqual(comp.status, 0, comp.stderr)
    return spawnSync('node', [path.join(dir, name + '.mjs')], { encoding: 'utf-8', cwd: dir })
  }

  it('実行時エラー: 直接実行はstderrに出力して終了コード1', function () {
    this.timeout(30000)
    const r = runDirect('rt_error', SRC_RUNTIME_ERROR)
    assert.strictEqual(r.status, 1)
    assert.ok(r.stderr.includes('実行時エラー'), r.stderr)
    assert.ok(!r.stdout.includes('実行時エラー'), r.stdout)
  })

  it('実行時エラー: 生成JS実行も終了コード1で、直接実行と一致する', function () {
    this.timeout(30000)
    const d = runDirect('rt_error2', SRC_RUNTIME_ERROR)
    const c = runCompiled('rt_error2', SRC_RUNTIME_ERROR)
    assert.strictEqual(c.status, 1)
    assert.ok(c.stderr.includes('実行時エラー'), c.stderr)
    assert.strictEqual(d.status, c.status)
  })

  it('文法エラー: stderrに出力して終了コード1', function () {
    this.timeout(30000)
    const r = runDirect('syntax_error', SRC_SYNTAX_ERROR)
    assert.strictEqual(r.status, 1)
    assert.ok(r.stderr.includes('エラー'), r.stderr)
    assert.ok(!r.stdout.includes('エラー'), r.stdout)
  })

  it('正常なプログラム: 終了コード0でstderrは空', function () {
    this.timeout(30000)
    const d = runDirect('ok', SRC_OK)
    assert.strictEqual(d.status, 0)
    assert.strictEqual(d.stdout.trim(), '3')
    assert.strictEqual(d.stderr, '')
    const c = runCompiled('ok', SRC_OK)
    assert.strictEqual(c.status, 0)
    assert.strictEqual(c.stdout.trim(), '3')
    assert.strictEqual(c.stderr, '')
  })

  it('非同期プログラムの実行時エラー: 例外にならなくても終了コード1', function () {
    this.timeout(30000)
    // 「待つ」を使うと非同期モードで生成され、エラーは例外ではなく
    // numFailures の増加として報告される経路を通る
    const r = runDirect('async_error', '0.1秒待つ。\nA = 1n\n(A + 1)を表示。\n')
    assert.strictEqual(r.status, 1)
    assert.ok(r.stderr.includes('実行時エラー'), r.stderr)
    assert.ok(!r.stdout.includes('実行時エラー'), r.stdout)
  })

  it('非同期プログラムでもエラー監視が捕捉したエラーは失敗扱いにしない', function () {
    this.timeout(30000)
    const r = runDirect('async_catch', '0.1秒待つ。\n' + SRC_CATCH)
    assert.strictEqual(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes('ERR'), r.stdout)
  })

  it('ワンライナーの実行時エラー: stderrに出力して終了コード1', function () {
    this.timeout(30000)
    const r = spawnSync('node', [cnako3, '-e', 'A=1n;(A+1)を表示'], { encoding: 'utf-8' })
    assert.strictEqual(r.status, 1)
    assert.ok(r.stderr.includes('実行時エラー'), r.stderr)
    assert.ok(!r.stdout.includes('実行時エラー'), r.stdout)
  })

  it('ワンライナーの再試行で成功したらstderrは空で終了コード0', function () {
    this.timeout(30000)
    const r = spawnSync('node', [cnako3, '-e', 'A=1'], { encoding: 'utf-8' })
    assert.strictEqual(r.status, 0, r.stderr)
    assert.strictEqual(r.stderr, '')
  })

  it('-c -r: 実行時エラーのプログラムは終了コード1', function () {
    this.timeout(30000)
    const dir = path.join(tmpDir, 'cr_error')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'cr_error.nako3')
    fs.writeFileSync(file, SRC_RUNTIME_ERROR, 'utf-8')
    const r = spawnSync('node', [cnako3, '-c', '-r', file], { encoding: 'utf-8', cwd: dir })
    assert.strictEqual(r.status, 1, r.stdout + r.stderr)
  })

  it('『回数』への代入の移行警告(#2703)はstdoutに出てstderrには出ない', function () {
    this.timeout(30000)
    const r = runDirect('kaisu_warn', '回数=3\n回数を表示。\n')
    assert.strictEqual(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes('2703'), r.stdout)
    assert.ok(!r.stderr.includes('2703'), r.stderr)
  })

  it('エラー監視で捕捉したエラーは失敗扱いにしない', function () {
    this.timeout(30000)
    const r = runDirect('catch', SRC_CATCH)
    assert.strictEqual(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes('ERR'), r.stdout)
  })
})
