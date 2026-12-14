/* eslint-disable no-undef */
import assert from 'assert'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execSync, spawnSync } from 'child_process'
import nakoVersion from '../../src/nako_version.mjs'

// __dirname のために
import url from 'url'
const debug = false
// @ts-ignore
const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// PATH
const cnako3 = path.join(__dirname, '../../src/cnako3.mjs')

// eslint-disable-next-line no-undef
describe('node_test(cnako)', () => {
  const cmp = (/** @type {string} */ code, /** @type {string} */ exRes) => {
    const result = execSync(`node ${cnako3} -e "${code}"`).toString().replace(/\s+$/, '')
    if (debug) {
      console.log('code=' + code)
      console.log('result=' + result)
    }
    assert.strictEqual(result, exRes)
  }
  // --- バージョンチェック ---
  it('ナデシコバージョン:src/plugin_system.jsを正しく設定しているか？', async () => {
    cmp('ナデシコバージョンを表示', nakoVersion.version)
    cmp('ナデシコ種類を表示', 'cnako3')
  })
  // --- test ---
  it('print simple', async () => {
    cmp('3を表示', '3')
    cmp('1+2*3を表示', '7')
    cmp('A=30;「--{A}--」を表示', '--30--')
  }).timeout(15000)

  it('cnako3で文字列の添字と配列の範囲を参照できる #2590 #2599', () => {
    const result = spawnSync(process.execPath, [cnako3, '-e', '文章=「あ😀いう」;文章[1]を表示;文章[0…2]を表示;A=[0,1,2,3];A[0…3]をJSON変換して表示'], {
      encoding: 'utf8',
      timeout: 15000
    })
    assert.ifError(result.error)
    assert.strictEqual(result.status, 0, result.stderr)
    assert.strictEqual(result.stdout.trim(), '😀\nあ😀\n[0,1,2]')
  })

  const compileAndRun = (tempDir, code) => {
    const nakoFile = path.join(tempDir, 'main.nako3')
    const jsFile = path.join(tempDir, 'main.mjs')
    fs.writeFileSync(nakoFile, code)
    const compileResult = spawnSync(process.execPath, [cnako3, '-c', nakoFile], {
      cwd: tempDir,
      encoding: 'utf8',
      timeout: 30000
    })
    assert.ifError(compileResult.error)
    assert.strictEqual(compileResult.signal, null, `コンパイルがシグナルで終了しました: ${compileResult.signal}`)
    assert.strictEqual(compileResult.status, 0, compileResult.stderr)
    assert.strictEqual(fs.existsSync(jsFile), true, 'main.mjsが生成されるべき')
    const runResult = spawnSync(process.execPath, [jsFile], {
      cwd: tempDir,
      encoding: 'utf8',
      timeout: 30000
    })
    assert.ifError(runResult.error)
    assert.strictEqual(runResult.signal, null, `生成したJSがシグナルで終了しました: ${runResult.signal}`)
    assert.strictEqual(runResult.status, 0, runResult.stderr)
    return runResult.stdout.trim()
  }

  it('cnako3 -cで生成した単純なJSコードをNode.jsで実行できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-simple-'))
    try {
      assert.strictEqual(compileAndRun(tempDir, '1+2を表示。'), '3')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)

  it('cnako3 -cでNode用プラグインをコピーしてファイルコピーを実行できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-file-copy-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'source.txt'), 'plugin-node-ok')
      const output = compileAndRun(
        tempDir,
        '「source.txt」を「copied.txt」へファイルコピー。\n「copied.txt」を読んでトリムして表示。'
      )
      assert.strictEqual(output, 'plugin-node-ok')
      assert.strictEqual(
        fs.existsSync(path.join(tempDir, 'nako3runtime', 'plugin_node.mjs')),
        true,
        'Node用プラグインがnako3runtimeへコピーされるべき'
      )
      assert.strictEqual(fs.readFileSync(path.join(tempDir, 'copied.txt'), 'utf8'), 'plugin-node-ok')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)

  it('cnako3 -cで単独ファイルの外部JSプラグインを同梱できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-ext-plugin-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'ext_plugin.mjs'), `export default {
  'meta': {
    type: 'const',
    value: {
      pluginName: 'ext_plugin',
      description: '外部プラグインのテスト',
      pluginVersion: '1.0.0',
      nakoRuntime: ['cnako']
    }
  },
  '初期化': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function (sys) {}
  },
  '外部挨拶取得': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function () { return 'ext-plugin-ok' }
  }
}
`)
      const output = compileAndRun(tempDir, '!「ext_plugin.mjs」を取り込む。\n外部挨拶取得して表示。')
      assert.strictEqual(output, 'ext-plugin-ok')
      assert.strictEqual(
        fs.existsSync(path.join(tempDir, 'nako3runtime', 'plugins', 'ext_plugin.mjs')),
        true,
        '外部プラグインがnako3runtime/pluginsへコピーされるべき'
      )
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)

  it('cnako3 -cでnpmパッケージ形式の外部JSプラグインと依存パッケージを同梱できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-ext-pkg-'))
    try {
      const pkgDir = path.join(tempDir, 'vendor', 'node_modules', 'extpkg')
      const depDir = path.join(tempDir, 'vendor', 'node_modules', 'extdep')
      fs.mkdirSync(pkgDir, { recursive: true })
      fs.mkdirSync(depDir, { recursive: true })
      fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
        name: 'extpkg', version: '1.0.0', main: 'extpkg.js', dependencies: { extdep: '*' }
      }))
      fs.writeFileSync(path.join(pkgDir, 'extpkg.js'), `module.exports = {
  'meta': {
    type: 'const',
    value: {
      pluginName: 'extpkg',
      description: 'npm形式の外部プラグインのテスト',
      pluginVersion: '1.0.0',
      nakoRuntime: ['cnako']
    }
  },
  '初期化': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function (sys) {}
  },
  '依存挨拶取得': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function () { return require('extdep').message }
  }
}
`)
      fs.writeFileSync(path.join(depDir, 'package.json'), JSON.stringify({
        name: 'extdep', version: '1.0.0', main: 'index.js'
      }))
      fs.writeFileSync(path.join(depDir, 'index.js'), "module.exports = { message: 'ext-dep-ok' }\n")
      const pluginPath = path.join(pkgDir, 'extpkg.js').replace(/\\/g, '/')
      const output = compileAndRun(tempDir, `!「${pluginPath}」を取り込む。\n依存挨拶取得して表示。`)
      assert.strictEqual(output, 'ext-dep-ok')
      assert.strictEqual(
        fs.existsSync(path.join(tempDir, 'node_modules', 'extpkg', 'extpkg.js')),
        true,
        'パッケージがnode_modulesへコピーされるべき'
      )
      assert.strictEqual(
        fs.existsSync(path.join(tempDir, 'node_modules', 'extdep')),
        true,
        '依存パッケージがnode_modulesへコピーされるべき'
      )
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)

  it('cnako3 -cで生成先と同じnode_modulesにあるプラグインでも実行できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-ext-sameplace-'))
    try {
      // 生成先(tempDir/node_modules)とコピー元が同じ場所になるケース
      const pkgDir = path.join(tempDir, 'node_modules', 'extpkg2')
      fs.mkdirSync(pkgDir, { recursive: true })
      fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
        name: 'extpkg2', version: '1.0.0', main: 'extpkg2.js'
      }))
      fs.writeFileSync(path.join(pkgDir, 'extpkg2.js'), `module.exports = {
  'meta': { type: 'const', value: { pluginName: 'extpkg2', pluginVersion: '1.0.0', nakoRuntime: ['cnako'] } },
  '初期化': { type: 'func', josi: [], pure: true, fn: function (sys) {} },
  '同所挨拶取得': { type: 'func', josi: [], pure: true, fn: function () { return 'same-place-ok' } }
}
`)
      const pluginPath = path.join(pkgDir, 'extpkg2.js').replace(/\\/g, '/')
      const output = compileAndRun(tempDir, `!「${pluginPath}」を取り込む。\n同所挨拶取得して表示。`)
      assert.strictEqual(output, 'same-place-ok')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)

  it('cnako3 -cで識別子が衝突する名前の外部プラグインを2つ同梱できる #1865', function () {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nako3-compile-ext-collision-'))
    try {
      // a-b.mjs と a_b.mjs は生成コードのimport識別子が衝突しやすい名前の組み合わせ
      const makePlugin = (file, funcName, value) => {
        fs.writeFileSync(path.join(tempDir, file), `export default {
  'meta': { type: 'const', value: { pluginName: '${file}', pluginVersion: '1.0.0', nakoRuntime: ['cnako'] } },
  '初期化': { type: 'func', josi: [], pure: true, fn: function (sys) {} },
  '${funcName}': { type: 'func', josi: [], pure: true, fn: function () { return '${value}' } }
}
`)
      }
      makePlugin('a-b.mjs', '甲挨拶取得', 'a-b-ok')
      makePlugin('a_b.mjs', '乙挨拶取得', 'a_b-ok')
      const output = compileAndRun(
        tempDir,
        '!「a-b.mjs」を取り込む。\n!「a_b.mjs」を取り込む。\n甲挨拶取得して表示。乙挨拶取得して表示。'
      )
      assert.strictEqual(output, 'a-b-ok\na_b-ok')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }).timeout(30000)
})
