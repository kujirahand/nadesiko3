 
/**
 * file: plugin_node.mjs
 * node.js のためのプラグイン
 */
import fs from 'node:fs'
import { exec, execSync, spawn } from 'node:child_process'
import path from 'node:path'
import assert from 'node:assert'
// ハッシュ関数で利用
import crypto from 'node:crypto'
import os from 'node:os'
import url from 'node:url'
import opener from 'opener'
import iconv from 'iconv-lite'
import shellQuote from 'shell-quote'
import fse from 'fs-extra'
import { NakoSystem } from '../core/src/plugin_api.mjs'

 
import { getEnv, isWindows, getCommandLineArgs } from './deno_wrapper.mjs'

const __filename = url.fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ローカル関数
function fileExists(f: string): boolean {
  try {
    fs.statSync(f)
    return true

  } catch {
    return false
  }
}

function isDir(f: string): boolean {
  try {
    const st = fs.statSync(f)
    return st.isDirectory()

  } catch {
    return false
  }
}

function commandExists(command: string): boolean {
  // PATH上の各ディレクトリに通常ファイルとして実行可能なものが存在するかを確認する
  // (`which`に依存しないため、minimalなLinux環境でも誤検知しない) (#2491)
  const dirs = (getEnv('PATH') || '').split(path.delimiter)
  for (const dir of dirs) {
    if (dir === '') { continue }
    // command にパス区切り文字が混入してもPATH外を参照しないようにする
    const full = path.join(dir, path.basename(command))
    try {
      const st = fs.statSync(full)
      if (st.isFile()) {
        fs.accessSync(full, fs.constants.X_OK)
        return true
      }
    } catch {
      // 次のPATHディレクトリを確認する
    }
  }
  return false
}

function pickLinuxTerminal(): { cmd: string, args: string[] } | null {
  const candidates = [
    { cmd: 'x-terminal-emulator', args: ['-e', 'bash', '-c'] },
    { cmd: 'gnome-terminal', args: ['--', 'bash', '-c'] },
    { cmd: 'konsole', args: ['-e', 'bash', '-c'] },
    { cmd: 'xfce4-terminal', args: ['-e', 'bash', '-c'] },
    { cmd: 'xterm', args: ['-e', 'bash', '-c'] }
  ]
  for (const cand of candidates) {
    if (commandExists(cand.cmd)) { return cand }
  }
  return null
}

function escapeAppleScriptCommand(command: string): string {
  return command.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function runCommandInNewConsole(command: string, sys: NakoSystem): void {
  if (getEnv('NAKO3_DISABLE_NEW_CONSOLE') === '1') {
    exec(command, (err, stdout, stderr) => {
      if (err) { console.error(stderr) } else if (stdout) { console.log(stdout) }
    })
    return
  }
  if (sys.tags.isWin) {
    const child = spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', command], { detached: true, windowsHide: false, stdio: 'ignore' })
    child.unref()
    return
  }
  if (sys.tags.isMac) {
    const osaScript = `tell application "Terminal" to do script "${escapeAppleScriptCommand(command)}"`
    const child = spawn('osascript', ['-e', osaScript], { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  if (nodeProcess.platform === 'linux') {
    const term = pickLinuxTerminal()
    if (term) {
      const child = spawn(term.cmd, [...term.args, command], { detached: true, stdio: 'ignore' })
      child.unref()
      return
    }
  }
  exec(command, (err, stdout, stderr) => {
    if (err) { console.error(stderr) } else if (stdout) { console.log(stdout) }
  })
}

function runCommandInNewConsoleWait(command: string, sys: NakoSystem): Promise<number> {
  if (getEnv('NAKO3_DISABLE_NEW_CONSOLE') === '1') {
    return new Promise((resolve) => {
      try {
        execSync(command, { stdio: 'inherit' })
        resolve(0)
      } catch (err) {
        // 非0終了の場合でも終了コードを返す（rejectせず）
        resolve((err as any).status ?? 1)
      }
    })
  }
  if (sys.tags.isWin) {
    return new Promise((resolve, reject) => {
      const child = spawn('cmd.exe', ['/c', 'start', '""', '/wait', 'cmd.exe', '/c', command], { stdio: 'ignore' })
      child.on('error', (err) => reject(err))
      child.on('exit', (code) => resolve(code ?? 0))
    })
  }
  if (sys.tags.isMac) {
    // macOS の Terminal + do script は、osascript の終了しか待てず、
    // 実際のコマンド完了待機にはならない。
    // runCommandInNewConsoleWait の「待機」契約を守るため、
    // macOS では新規コンソール起動を諦めて同期実行にフォールバックする。
    return new Promise((resolve) => {
      try {
        execSync(command, { stdio: 'inherit' })
        resolve(0)
      } catch (err) {
        // 非0終了の場合でも終了コードを返す（rejectせず）
        resolve((err as any).status ?? 1)
      }
    })
  }
  if (nodeProcess.platform === 'linux') {
    const term = pickLinuxTerminal()
    if (term) {
      return new Promise((resolve, reject) => {
        const child = spawn(term.cmd, [...term.args, command], { stdio: 'ignore' })
        child.on('error', (err) => reject(err))
        child.on('exit', (code) => resolve(code ?? 0))
      })
    }
  }
  return new Promise((resolve) => {
    try {
      execSync(command, { stdio: 'inherit' })
      resolve(0)
    } catch (err) {
      // 非0終了の場合でも終了コードを返す（rejectせず）
      resolve((err as any).status ?? 1)
    }
  })
}

let nodeProcess: any = globalThis.process

// ファイル操作のヘルパー関数

/**
 * ディレクトリを再帰的に走査してファイルのリストを取得する
 * @param baseDir - 基底ディレクトリ（相対パス計算の基準）
 * @param curPath - 現在のパス
 * @returns ファイルの絶対パスと相対パスのリスト
 */
async function listFilesRecursive(baseDir: string, curPath: string): Promise<Array<{src: string, rel: string}>> {
  let stat: any
  try {
    stat = await fs.promises.stat(curPath)
  } catch {
    return []
  }
  if (stat.isFile()) {
    return [{ src: curPath, rel: path.relative(baseDir, curPath) }]
  }
  const result: Array<{src: string, rel: string}> = []
  const entries = await fs.promises.readdir(curPath, { withFileTypes: true })
  for (const entry of entries) {
    const sub = await listFilesRecursive(baseDir, path.join(curPath, entry.name))
    result.push(...sub)
  }
  return result
}

/**
 * 進捗コールバック付きでマージコピーを実行する
 * ・コールバックが設定されていない場合は単純なfse.copyを使用
 * ・ファイルを一つずつコピーし、各ファイル処理後にコールバックを呼び出す
 * ・sys.tags.__fileProcessStopがtrueになったら途中で停止する
 */
async function copyMergeWithProgress(src: string, dest: string, overwrite: boolean, sys: NakoSystem): Promise<void> {
  const callback = sys.tags.__fileProcessCallback
  // 強制停止フラグをリセット
  sys.tags.__fileProcessStop = false

  if (!callback) {
    // コールバックなし：単純なコピー（fs-extraのcopyは { overwrite: true } でマージ）
    await fse.copy(src, dest, { overwrite })
    return
  }

  // ファイル一覧を取得（ディレクトリの場合は再帰的に）
  const files = await listFilesRecursive(src, src)
  const total = files.length

  for (let i = 0; i < files.length; i++) {
    // 強制停止チェック
    if (sys.tags.__fileProcessStop) { break }

    const file = files[i]
    // コピー先のパスを計算（relが空の場合はdest自身）
    const destFile = file.rel === '' ? dest : path.join(dest, file.rel)

    // コピー先のディレクトリを作成
    await fse.mkdirp(path.dirname(destFile))
    // ファイルをコピー
    await fse.copy(file.src, destFile, { overwrite })

    // 進捗情報を『対象』に設定してコールバックを呼び出す
    const progress = { 件数: total, 現在: i + 1 }
    sys.__setSysVar('対象', progress)
    try {
      callback(progress, sys)
    } catch (cbErr: any) {
      // コールバック内のエラーはログに記録してコピー処理を継続
      if (sys.logger) { sys.logger.error(cbErr) }
    }
  }
}

/**
 * ワイルドカード文字列を正規表現に変換する (#2492)
 * 「*」を「.*」に変換し、それ以外の正規表現メタ文字をエスケープして「^...$」で囲む
 * 「;」で区切られた複数パターンの指定にも対応
 */
function wildcardToRegExp(pattern: string): RegExp {
  const patterns = pattern
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => {
      // 正規表現メタ文字をエスケープ (ただし * は後で .* に変換)
      const escaped = p.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
      return escaped.replace(/\\\*/g, '.*')
    })
  if (patterns.length === 0) {
    return /^.*$/i
  }
  return new RegExp(`^(?:${patterns.join('|')})$`, 'i')
}

// Denoのためのラッパー
if (typeof (globalThis as any).Deno !== 'undefined') {
  nodeProcess = {
    platform: (globalThis as any).Deno.build.os,
    arch: (globalThis as any).Deno.build.arch,
    argv: getCommandLineArgs(),
    exit: (code: number) => {
      (globalThis as any).Deno.exit(code)
    },
    cwd: () => {
      return (globalThis as any).Deno.cwd()
    }
  }
}

export default {
  'meta': {
    type: 'const',
    value: {
      pluginName: 'plugin_node', // プラグインの名前
      description: 'Node.js向けプラグイン', // プラグインの説明
      pluginVersion: '3.6.0', // プラグインのバージョン
      nakoRuntime: ['cnako'], // 対象ランタイム
      nakoVersion: '3.6.0' // 要求なでしこバージョン
    }
  },
  '初期化': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      sys.engine = 'cnako'
      sys.pathSeparator = path.sep // パス記号 #2185
      // OS判定
      const isWin = isWindows()
      sys.tags.isWin = isWin
      sys.tags.isMac = (nodeProcess.platform === 'darwin')
      // プラグインの初期化
      sys.tags.__quotePath = (fpath: string) => {
        if (isWin) {
          fpath = fpath.replace(/"/g, '')
          fpath = fpath.replace(/%/g, '"^%"')
          fpath = '"' + fpath + '"'
        } else {
          // console.log('before:', fpath)
          fpath = shellQuote.quote([fpath])
          // console.log('after:', fpath)
        }
        return fpath
      }
      sys.tags.__getBinPath = (tool: any) => {
        let fpath = tool
        if (isWin) {
          if (!fileExists(tool)) {
            const root = path.resolve(path.join(__dirname, '..'))
            fpath = path.join(root, 'bin', tool + '.exe')
            if (fileExists(fpath)) { return `${fpath}` }
            return tool
          }
        }
        return fpath
      }
      sys.tags.__getBokanPath = () => {
        // Electronから実行した場合
        if (nodeProcess.argv.length === 1) {
          return path.dirname(path.resolve(nodeProcess.argv[0]))
        }
        // cnako3のときランタイムを除いたメインファイルのパスを取得する
        let mainfile = '.'
        for (let i = 0; i < nodeProcess.argv.length; i++) {
          const f = nodeProcess.argv[i]
          const bf = path.basename(f)
          if (bf === 'node' || bf === 'node.exe') { continue } // runtime
          if (bf === 'cnako3.mjs' || bf === 'cnako3.mts') { continue } // mts/mjs
          if (bf.substring(0, 1) === '-') { continue } // options
          mainfile = f
          break
        }
        return path.dirname(path.resolve(mainfile))
      }
      sys.__setSysVar('コマンドライン', nodeProcess.argv)
      sys.__setSysVar('ナデシコランタイムパス', nodeProcess.argv[0])
      sys.__setSysVar('ナデシコランタイム', path.basename(nodeProcess.argv[0]))
      sys.__setSysVar('母艦パス', sys.tags.__getBokanPath())
      sys.__setSysVar('AJAX:ONERROR', (err: any) => { console.log(err) })

      // 『尋』『文字尋』『標準入力取得時』『標準入力全取得』のための一時変数
      // nadesiko3-serverを起動した時、ctrl+cでプロセスが止まらない(#1668)を考慮した設計にする
      // 非同期通信を使うと標準入力を占有してしまうため、一時的に全部の標準入力を取得しておいて、残りをバッファに入れておく仕組みにする
      // 加えて、pause/resumeを使わない仕掛けにする
      // 標準入力の行読み取りを単一リスナーで処理し、共有キュー/ハンドラーで配信する
      sys.tags.__stdinSetup = false
      sys.tags.__stdinQueue = []
      sys.tags.__stdinWaiters = []
      sys.tags.__lineHandlers = []
      sys.tags.__stdinEnded = false
      sys.tags.__endWaiters = []
      sys.tags.__stdinRaw = ''
      sys.tags.__setupStdin = () => {
        if (sys.tags.__stdinSetup) { return }
        sys.tags.__stdinSetup = true
        let partial = ''
        const emitLine = (line: string) => {
          // 永続ハンドラーへ通知（『標準入力取得時』など）
          for (const h of sys.tags.__lineHandlers) {
            try { h(line) } catch { /* ignore */ }
          }
          // 一度きりの待機者（『尋』『文字尋』）へ優先的に配信、なければキュー
          if (sys.tags.__stdinWaiters.length > 0) {
            const w = sys.tags.__stdinWaiters.shift()
            if (w) { w(line) }
          } else {
            sys.tags.__stdinQueue.push(line)
          }
        }
        nodeProcess.stdin.on('data', (buf: Buffer) => {
          // 生データも保持（『標準入力全取得』向け）
          try { sys.tags.__stdinRaw += buf.toString() } catch { /* ignore */ }
          const bufStr = buf.toString()
          for (let i = 0; i < bufStr.length; i++) {
            const c = bufStr.charAt(i)
            if (c === '\r') { continue }
            if (c === '\n') {
              emitLine(partial)
              partial = ''
              continue
            }
            partial += c
          }
        })
        nodeProcess.stdin.on('end', () => {
          if (partial !== '') {
            emitLine(partial)
            partial = ''
          }
          sys.tags.__stdinEnded = true
          if (sys.tags.__endWaiters && Array.isArray(sys.tags.__endWaiters)) {
            for (const w of sys.tags.__endWaiters) {
              try { w() } catch { /* ignore */ }
            }
            sys.tags.__endWaiters = []
          }
        })
      }
      // ファイル処理コールバック・強制停止フラグの初期化
      sys.tags.__fileProcessCallback = null
      sys.tags.__fileProcessStop = false
      sys.tags.readline = (question: string, handler?: (line: string) => void) => {
        sys.tags.__setupStdin()
        if (question) {
          nodeProcess.stdout.write(question)
        }
        // ハンドラー指定時は永続購読として登録
        if (handler !== undefined) {
          sys.tags.__lineHandlers.push(handler)
          return true
        }
        // すでにキューがあれば即返す
        if (sys.tags.__stdinQueue.length > 0) {
          const line = sys.tags.__stdinQueue.shift()
          return line
        }
        // 次の1行を待機
        return new Promise((resolve) => {
          sys.tags.__stdinWaiters.push(resolve)
        })
      }
    }
  },
  // @ファイル入出力
  '開': { // @ファイルFを開く // @ひらく
    type: 'func',
    josi: [['を', 'から']],
    pure: true,
    fn: function(f: string) {
      return fs.readFileSync(f, 'utf-8')
    }
  },
  '読': { // @ファイFSを開く // @よむ
    type: 'func',
    josi: [['を', 'から']],
    pure: true,
    fn: function(f: string) {
      return fs.readFileSync(f, 'utf-8')
    }
  },
  'バイナリ読': { // @ファイルSをバイナリ(Buffer)として開く // @ばいなりよむ
    type: 'func',
    josi: [['を', 'から']],
    pure: true,
    fn: function(s: string, _sys: NakoSystem) {
      return fs.readFileSync(s)
    }
  },
  '保存': { // @データSをファイルFヘ書き込む(文字コードはUTF-8) // @ほぞん
    type: 'func',
    josi: [['を'], ['へ', 'に']],
    pure: true,
    asyncFn: true,
    fn: function(s: any, f: string) {
      return new Promise((resolve, reject) => {
        // 引数sの型によって書き込みオプションを変更する
        const options: any = {}
        if (typeof s === 'string') { options.encoding = 'utf-8' }
        if (s instanceof ArrayBuffer) { s = Buffer.from(s) }
        // データをファイルへ書き込む
        fs.writeFile(f, s, options, (err: any) => {
          if (err) {
            reject(new Error(`ファイル『${f}』に保存できませんでした。理由:${err.message}`))
            return
          }
          resolve(null)
        })
      })
    },
    return_none: true
  },
  'SJISファイル読': { // @SJIS形式のファイルSを読み込む // @SJISふぁいるよむ
    type: 'func',
    josi: [['を', 'から']],
    pure: true,
    fn: function(s: string, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      const buf = fs.readFileSync(s)
      const text = iconv.decode(Buffer.from(buf), 'sjis')
      return text
    }
  },
  'SJISファイル保存': { // @SをSJIS形式でファイルFへ書き込む // @SJISふぁいるほぞん
    type: 'func',
    josi: [['を'], ['へ', 'に']],
    pure: true,
    fn: function(s: string, f: string, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      const buf = iconv.encode(s, 'Shift_JIS')
      fs.writeFileSync(f, buf)
    },
    return_none: true
  },
  'EUCファイル読': { // @euc-jp形式のファイルSを読み込む // @EUCふぁいるよむ
    type: 'func',
    josi: [['を', 'から']],
    pure: true,
    fn: function(s: string, _sys: NakoSystem) {
      const buf = fs.readFileSync(s)
      const text = iconv.decode(Buffer.from(buf), 'euc-jp')
      return text
    }
  },
  'EUCファイル保存': { // @Sをeuc-jp形式でファイルFへ書き込む // @EUCふぁいるほぞん
    type: 'func',
    josi: [['を'], ['へ', 'に']],
    pure: true,
    fn: function(s: string, f: string, _sys: NakoSystem) {
      const buf = iconv.encode(s, 'euc-jp')
      fs.writeFileSync(f, buf)
    },
    return_none: true
  },
  '起動待機': { // @シェルコマンドSを起動し実行終了まで待機する // @きどうたいき
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(s: string) {
      const r = execSync(s)
      return r.toString()
    }
  },
  'コマンド実行': { // @シェルコマンドSを新しいコンソールで実行する(利用できない場合は通常の起動) // @こまんどじっこう
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(s: string, sys: NakoSystem) {
      runCommandInNewConsole(s, sys)
    },
    return_none: true
  },
  'コマンド実行待機': { // @シェルコマンドSを新しいコンソールで実行し終了を待機する(戻り値は終了コード、利用できない場合は通常の待機) // @こまんどじっこうたいき
    type: 'func',
    josi: [['を']],
    pure: true,
    asyncFn: true,
    fn: async function(s: string, sys: NakoSystem) {
      const exitCode = await runCommandInNewConsoleWait(s, sys)
      return exitCode
    }
  },
  '起動': { // @シェルコマンドSを起動 // @きどう
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(s: string) {
      exec(s, (err, stdout, stderr) => {
        if (err) { console.error(stderr) } else {
          if (stdout) { console.log(stdout) }
        }
      })
    }
  },
  'コンソールクリア': { // @コンソール画面をクリアする // @こんそーるくりあ
    type: 'func',
    josi: [],
    pure: true,
    fn: function() {
      console.clear()
      // process が存在しない実行環境でも落ちないように安全に参照する
      const stdout = (globalThis as any).process?.stdout
      if (stdout && (stdout as any).isTTY) {
        stdout.write('\u001b[2J\u001b[0;0H')
      }
    },
    return_none: true
  },
  '起動時': { // @シェルコマンドSを起動 // @きどうしたとき
    type: 'func',
    josi: [['で'], ['を']],
    pure: true,
    fn: function(callback: any, s: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, '起動時') // 文字列指定なら関数に変換
      exec(s, (err, stdout, stderr) => {
        if (err) { throw new Error(stderr) } else { callback(stdout) }
      })
    }
  },
  'ブラウザ起動': { // @ブラウザでURLを起動 // @ぶらうざきどう
    type: 'func',
    josi: [['を', 'で', 'の']],
    pure: true,
    fn: function(url: string) {
      opener(url)
    }
  },
  'エクスプローラー起動': { // @Windowsでエクスプローラー、macOSでFinder、Linuxでxdg-openを使って、fnameを起動する // @えくすぷろーらーきどう
    type: 'func',
    josi: [['を', 'で', 'の']],
    pure: true,
    asyncFn: true,
    fn: function(fname: string, sys: NakoSystem) {
      return new Promise<void>((resolve, reject) => {
        // 起動するコマンドと引数をOSごとに決める (#2491)
        let command = ''
        let args: string[] = []
        if (sys.tags.isWin) {
          // ディレクトリを起動 / ファイルを選択した状態で起動
          command = 'explorer'
          args = isDir(fname) ? [fname] : ['/select,', fname]
        } else if (sys.tags.isMac) {
          command = 'open'
          args = isDir(fname) ? [fname] : ['-R', fname]
        } else if (nodeProcess.platform === 'linux') {
          command = 'xdg-open'
          args = isDir(fname) ? [fname] : [path.dirname(fname)]
        }
        // 対応していないOS
        if (command === '') {
          reject(new Error('対応していないOSです'))
          return
        }
        // 起動コマンドが無い場合はエラーにする (#2491)
        if (!sys.tags.isWin && !commandExists(command)) {
          reject(new Error(`エクスプローラー起動に失敗しました: ${command}が見つかりません`))
          return
        }
        // 起動に失敗した場合のみエラーを報告する (#2491)
        const child = spawn(command, args, { detached: true, stdio: 'ignore' })
        child.on('error', (err) => {
          reject(new Error(`エクスプローラー起動に失敗しました: ${err.message}`))
        })
        child.on('spawn', () => {
          child.unref()
          resolve()
        })
      })
    },
    return_none: true
  },
  'ファイル列挙': { // @パスSのファイル名（フォルダ名）一覧を取得する。ワイルドカード可能。「*.jpg;*.png」など複数の拡張子を指定可能。 // @ふぁいるれっきょ
    type: 'func',
    josi: [['の', 'を', 'で']],
    pure: true,
    fn: function(s: string) {
      if (s.indexOf('*') >= 0) { // ワイルドカードがある場合
        const searchPath = path.dirname(s)
        const maskRE = wildcardToRegExp(path.basename(s))
        const list = fs.readdirSync(searchPath)
        return list.filter((n) => maskRE.test(n))
      } else { return fs.readdirSync(s) }
    }
  },
  '全ファイル列挙': { // @パスS以下の全ファイル名を取得する。ワイルドカード可能。「*.jpg;*.png」のように複数の拡張子を指定可能。 // @ぜんふぁいるれっきょ
    type: 'func',
    josi: [['の', 'を', 'で']],
    pure: true,
    fn: function(s: string) {
      /** @type {string[]} */
      const result: string[] = []
      // ワイルドカードの有無を確認
      let maskRE: RegExp | null = null
      let basepath = s
      if (s.indexOf('*') >= 0) {
        basepath = path.dirname(s)
        maskRE = wildcardToRegExp(path.basename(s))
      }
      basepath = path.resolve(basepath)
      // 再帰関数を定義
      const enumR = (base: any) => {
        const list = fs.readdirSync(base)
        for (const f of list) {
          if (f === '.' || f === '..') { continue }
          const fullpath = path.join(base, f)
          let st: fs.Stats
          try {
            st = fs.statSync(fullpath)

          } catch {
            continue
          }
          if (st.isDirectory()) {
            enumR(fullpath)
            continue
          }
          if (!maskRE || maskRE.test(f)) { result.push(fullpath) }
        }
      }
      // 検索実行
      enumR(basepath)
      return result
    }
  },
  '存在': { // @ファイルPATHが存在するか確認して返す // @そんざい
    type: 'func',
    josi: [['が', 'の']],
    pure: true,
    fn: function(path: string) {
      return fileExists(path)
    }
  },
  'フォルダ存在': { // @ディレクトリPATHが存在するか確認して返す // @ふぉるだそんざい
    type: 'func',
    josi: [['が', 'の']],
    pure: true,
    fn: function(path: string) {
      return isDir(path)
    }
  },
  'フォルダ作成': { // @ディレクトリPATHを作成して返す(再帰的に作成) // @ふぉるださくせい
    type: 'func',
    josi: [['の', 'を', 'に', 'へ']],
    pure: true,
    fn: function(path: string) {
      return fse.mkdirpSync(path)
    }
  },
  'ファイルコピーデフォルト動作': { type: 'var', value: '上書禁止' }, // @ふぁいるこぴーでふぉるとどうさ
  'ファイルコピー': { // @パスAをパスBへファイルコピーする(『ファイルコピーデフォルト動作』が「上書」「上書き」「overwrite」なら上書きコピー、それ以外はコピー先が存在するなら失敗) // @ふぁいるこぴー
    type: 'func',
    josi: [['から', 'を'], ['に', 'へ']],
    pure: true,
    asyncFn: true,
    fn: async function(a: string, b: string, sys: NakoSystem) {
      const mode: string = sys.__getSysVar('ファイルコピーデフォルト動作')
      const overwrite = (mode === '上書き' || mode === '上書' || mode === 'overwrite')
      if (!overwrite && await fse.pathExists(b)) {
        throw new Error(`ファイルコピー先に同名のファイルまたはフォルダが存在します: ${b}`)
      }
      await copyMergeWithProgress(a, b, overwrite, sys)
    },
    return_none: true
  },
  'ファイル上書コピー': { // @パスAをパスBへファイルコピーする(コピー先に内容をマージしてコピー) // @ふぁいるうわがきこぴー
    type: 'func',
    josi: [['から', 'を'], ['に', 'へ']],
    pure: true,
    asyncFn: true,
    fn: async function(a: string, b: string, sys: NakoSystem) {
      // 進捗コールバック付きでマージコピーを実行
      await copyMergeWithProgress(a, b, true, sys)
    },
    return_none: true
  },
  'ファイルコピー時': { // @パスAをパスBへファイルコピーしてcallbackを実行 // @ふぁいるこぴーしたとき
    type: 'func',
    josi: [['で'], ['から', 'を'], ['に', 'へ']],
    pure: true,
    fn: function(callback: any, a: string, b: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'ファイルコピー時') // 文字列指定なら関数に変換
      return fse.copy(a, b, (err: any) => {
        if (err) { throw new Error('ファイルコピー時:' + err) }
        callback()
      })
    },
    return_none: false
  },
  'ファイル移動': { // @パスAをパスBへ移動する(『ファイルコピーデフォルト動作』が「上書」「上書き」「overwrite」なら上書き移動、それ以外は移動先が存在するなら失敗) // @ふぁいるいどう
    type: 'func',
    josi: [['から', 'を'], ['に', 'へ']],
    pure: true,
    asyncFn: true,
    fn: async function(a: string, b: string, sys: NakoSystem) {
      const mode: string = sys.__getSysVar('ファイルコピーデフォルト動作')
      const overwrite = (mode === '上書き' || mode === '上書' || mode === 'overwrite')
      if (!overwrite && await fse.pathExists(b)) {
        throw new Error(`ファイル移動先に同名のファイルまたはフォルダが存在します: ${b}`)
      }
      await copyMergeWithProgress(a, b, overwrite, sys)
      if (!sys.tags.__fileProcessStop) {
        await fse.remove(a)
      }
    },
    return_none: true
  },
  'ファイル上書移動': { // @パスAをパスBへ移動する(移動先に内容をマージしてコピー後、元を削除) // @ふぁいるうわがきいどう
    type: 'func',
    josi: [['から', 'を'], ['に', 'へ']],
    pure: true,
    asyncFn: true,
    fn: async function(a: string, b: string, sys: NakoSystem) {
      // 進捗コールバック付きでマージコピーを実行し、その後ソースを削除
      await copyMergeWithProgress(a, b, true, sys)
      if (!sys.tags.__fileProcessStop) {
        await fse.remove(a)
      }
    },
    return_none: true
  },
  'ファイル処理時': { // @ファイルコピー・移動の処理状況をコールバックFで報告する(変数『対象』に{"件数":N,"現在":M}をセット) // @ふぁいるしょりじ
    type: 'func',
    josi: [['を', 'で']],
    pure: false,
    fn: function(f: any, sys: NakoSystem) {
      // 文字列で指定された関数名をオブジェクトに変換
      f = sys.__findFunc(f, 'ファイル処理時') // 文字列指定なら関数に変換
      sys.tags.__fileProcessCallback = f
      sys.tags.__fileProcessStop = false
    },
    return_none: true
  },
  'ファイル処理強制停止': { // @『ファイルコピー』『ファイル移動』などの処理を強制停止する // @ふぁいるしょりきょうせいていし
    type: 'func',
    josi: [],
    pure: false,
    fn: function(sys: NakoSystem) {
      sys.tags.__fileProcessStop = true
    },
    return_none: true
  },
  'ファイル移動時': { // @パスAをパスBへ移動してcallbackを実行 // @ふぁいるいどうしたとき
    type: 'func',
    josi: [['で'], ['から', 'を'], ['に', 'へ']],
    pure: true,
    fn: function(callback: any, a: string, b: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'ファイル移動時') // 文字列指定なら関数に変換
      fse.move(a, b, (err: any) => {
        if (err) { throw new Error('ファイル移動時:' + err) }
        callback()
      })
    },
    return_none: false
  },
  'ファイル削除': { // @パスPATHを削除する // @ふぁいるさくじょ
    type: 'func',
    josi: [['の', 'を']],
    pure: true,
    fn: function(path: string, _sys: NakoSystem) {
      return fse.removeSync(path)
    }
  },
  'ファイル削除時': { // @パスPATHを削除してcallbackを実行 // @ふぁいるさくじょしたとき
    type: 'func',
    josi: [['で'], ['の', 'を']],
    pure: true,
    fn: function(callback: any, path: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'ファイル削除時') // 文字列指定なら関数に変換
      return fse.remove(path, (err: any) => {
        if (err) { throw new Error('ファイル削除時:' + err) }
        callback()
      })
    },
    return_none: false
  },
  'ファイル情報取得': { // @パスPATHの情報を調べてオブジェクトで返す // @ふぁいるじょうほうしゅとく
    type: 'func',
    josi: [['の', 'から']],
    pure: true,
    fn: function(path: string, _sys: NakoSystem) {
      return fs.statSync(path)
    }
  },
  'ファイルサイズ取得': { // @パスPATHのファイルサイズを調べて返す // @ふぁいるさいずしゅとく
    type: 'func',
    josi: [['の', 'から']],
    pure: true,
    fn: function(path: string, _sys: NakoSystem) {
      const st = fs.statSync(path)
      if (!st) { return -1 }
      return st.size
    }
  },
  // @パス操作
  'ファイル名抽出': { // @フルパスのファイル名Sからファイル名部分を抽出して返す // @ふぁいるめいちゅうしゅつ
    type: 'func',
    josi: [['から', 'の']],
    pure: true,
    fn: function(s: string) {
      return path.basename(s)
    }
  },
  'パス抽出': { // @ファイル名Sからパス部分を抽出して返す // @ぱすちゅうしゅつ
    type: 'func',
    josi: [['から', 'の']],
    pure: true,
    fn: function(s: string) {
      return path.dirname(s)
    }
  },
  '絶対パス変換': { // @相対パスから絶対パスに変換して返す // @ぜったいぱすへんかん
    type: 'func',
    josi: [['を', 'の']],
    pure: true,
    fn: function(a: string) {
      return path.resolve(a)
    }
  },
  '相対パス展開': { // @ファイル名AからパスBを展開して返す // @そうたいぱすてんかい
    type: 'func',
    josi: [['を'], ['で']],
    pure: true,
    fn: function(a: string, b: string) {
      return path.resolve(path.join(a, b))
    }
  },
  // @フォルダ取得
  'カレントディレクトリ取得': { // @カレントディレクトリを返す // @かれんとでぃれくとりしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function() {
      const cwd = nodeProcess.cwd()
      return path.resolve(cwd)
    }
  },
  'カレントディレクトリ変更': { // @カレントディレクトリをDIRに変更する // @かれんとでぃれくとりへんこう
    type: 'func',
    josi: [['に', 'へ']],
    pure: true,
    fn: function(dir: string) {
      nodeProcess.chdir(dir)
    },
    return_none: true
  },
  '作業フォルダ取得': { // @カレントディレクトリを返す // @さぎょうふぉるだしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function() {
      const cwd = nodeProcess.cwd()
      return path.resolve(cwd)
    }
  },
  '作業フォルダ変更': { // @カレントディレクトリをDIRに変更する // @さぎょうふぉるだへんこう
    type: 'func',
    josi: [['に', 'へ']],
    pure: true,
    fn: function(dir: string) {
      nodeProcess.chdir(dir)
    },
    return_none: true
  },
  'ホームディレクトリ取得': { // @ホームディレクトリを取得して返す // @ほーむでぃれくとりしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      return nodeProcess.env[sys.tags.isWin ? 'USERPROFILE' : 'HOME']
    }
  },
  'デスクトップ': { // @デスクトップパスを取得して返す // @ですくとっぷ
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      const home = sys.__exec('ホームディレクトリ取得', [sys])
      return path.join(home, 'Desktop')
    }
  },
  'マイドキュメント': { // @マイドキュメントのパスを取得して返す // @まいどきゅめんと
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      const home = sys.__exec('ホームディレクトリ取得', [sys])
      return path.join(home, 'Documents')
    }
  },
  '母艦パス': { type: 'const', value: '' }, // @ぼかんぱす
  '母艦パス取得': { // @スクリプトのあるディレクトリを返す // @ぼかんぱすしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      return sys.tags.__getBokanPath()
    }
  },
  'テンポラリフォルダ': { // @テンポラリフォルダのパスを取得して返す // @てんぽらりふぉるだ
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      // 環境変数からテンポラリフォルダを取得
      return os.tmpdir()
    }
  },
  '一時フォルダ作成': { // @指定のフォルダ(省略または空白時はOSのテンポラリフォルダ)の配下に作業用の一時フォルダを作成して取得して返す // @いちじふぉるださくせい
    type: 'func',
    josi: [['に', 'へ']],
    pure: true,
    fn: function(dir: string, _sys: NakoSystem) {
      // 空白のみの指定は既定(OSのテンポラリフォルダ)として扱う
      if (typeof dir !== 'string' || dir.trim() === '') {
        dir = os.tmpdir()
      } else {
        dir = dir.trim()
      }
      // fs.mkdtempSyncの引数は「親ディレクトリ」ではなく「作成する名前のprefix」であるため、
      // 指定したフォルダの配下に作成されるようprefixを組み立てる
      return fs.mkdtempSync(path.join(dir, 'nako-'))
    }
  },
  // @環境変数
  '環境変数取得': { // @環境変数Sを返す // @かんきょうへんすうしゅとく
    type: 'func',
    josi: [['の']],
    pure: true,
    fn: function(s: string) {
      return nodeProcess.env[s]
    }
  },
  '環境変数一覧取得': { // @環境変数の一覧を返す // @かんきょうへんすういちらんしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function() {
      return nodeProcess.env
    }
  },
  // @圧縮・解凍
  '圧縮解凍ツールパス': { type: 'const', value: '7z' }, // @あっしゅくかいとうつーるぱす
  '圧縮解凍ツールパス変更': { // @圧縮解凍に使うツールを取得変更する // @あっしゅくかいとうつーるぱすへんこう
    type: 'func',
    josi: [['に', 'へ']],
    pure: true,
    fn: function(v: string, sys: NakoSystem) {
      sys.__setSysVar('圧縮解凍ツールパス', v)
    },
    return_none: true
  },
  '解凍': { // @(v1非互換)ZIPファイルAをBに解凍(実行には7-Zipが必要-https://7-zip.opensource.jp/ ) // @かいとう
    type: 'func',
    josi: [['を', 'から'], ['に', 'へ']],
    pure: true,
    fn: function(a: string, b: string, sys: NakoSystem) {
      const tpath = sys.tags.__quotePath(sys.tags.__getBinPath(sys.__getSysVar('圧縮解凍ツールパス')))
      a = sys.tags.__quotePath(a)
      b = sys.tags.__quotePath(b)
      const cmd = `${tpath} x ${a} -o${b} -y`
      execSync(cmd)
      return true
    }
  },
  '解凍時': { // @解凍処理を行い、処理が完了したときにcallback処理を実行 // @かいとうしたとき
    type: 'func',
    josi: [['で'], ['を', 'から'], ['に', 'へ']],
    pure: true,
    fn: function(callback: any, a: string, b: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, '解凍時') // 文字列指定なら関数に変換
      const tpath = sys.tags.__quotePath(sys.tags.__getBinPath(sys.__getSysVar('圧縮解凍ツールパス')))
      a = sys.tags.__quotePath(a)
      b = sys.tags.__quotePath(b)
      const cmd = `${tpath} x ${a} -o${b} -y`
       
      exec(cmd, (err, stdout, _stderr) => {
        if (err) { throw new Error('[エラー]『解凍時』' + (err as unknown as string)) }
        callback(stdout)
      })
    },
    return_none: false
  },
  '圧縮': { // @(v1非互換)ファイルAをBにZIP圧縮(実行には7-Zipが必要-https://7-zip.opensource.jp/ ) // @あっしゅく
    type: 'func',
    josi: [['を', 'から'], ['に', 'へ']],
    pure: true,
    fn: function(a: string, b: string, sys: NakoSystem) {
      const tpath = sys.tags.__quotePath(sys.tags.__getBinPath(sys.__getSysVar('圧縮解凍ツールパス')))
      a = sys.tags.__quotePath(a)
      b = sys.tags.__quotePath(b)
      const cmd = `${tpath} a -r ${b} ${a} -y`
      execSync(cmd)
      return true
    }
  },
  '圧縮時': { // @圧縮処理を行い完了したときにcallback処理を指定 // @あっしゅくしたとき
    type: 'func',
    josi: [['で'], ['を', 'から'], ['に', 'へ']],
    pure: true,
    fn: function(callback: any, a: string, b: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, '圧縮時') // 文字列指定なら関数に変換
      const tpath = sys.tags.__quotePath(sys.tags.__getBinPath(sys.__getSysVar('圧縮解凍ツールパス')))
      a = sys.tags.__quotePath(a)
      b = sys.tags.__quotePath(b)
      const cmd = `${tpath} a -r ${b} ${a} -y`
       
      exec(cmd, (err, stdout, _stderr) => {
        if (err) { throw new Error('[エラー]『圧縮時』' + (err.message || JSON.stringify(err))) }
        callback(stdout)
      })
    },
    return_none: true
  },
  // @Nodeプロセス
  '終': { // @Nodeでプログラム実行を強制終了する // @おわる
    type: 'func',
    josi: [],
    pure: true,
    fn: function() {
      nodeProcess.exit()
    },
    return_none: true
  },
  'プロセス終': { // @Nodeで終了コードを付けてプログラム実行を強制終了する // @ぷろせすおわる
    type: 'func',
    josi: [['で']],
    pure: true,
    fn: function(code: number) {
      nodeProcess.exit(code)
    },
    return_none: true
  },
  '強制終了時': { // @Nodeでctrl+cでプログラムの実行が終了した時FUNCを実行する。もしFUNCが偽を返すと終了しない。非同期処理のとき動作する(#1010) // @きょうせいしゅうりょうしたとき
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(func: any, sys: NakoSystem) {
      func = sys.__findFunc(func, '強制終了時') // 文字列指定なら関数に変換
       
      nodeProcess.on('SIGINT', (_signal: any) => {
        const flag = func(sys)
        if (flag) { nodeProcess.exit() }
      })
    },
    return_none: true
  },
  '終了': { // @Nodeでプログラム実行を強制終了する // @しゅうりょう
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: NakoSystem) {
      sys.__exec('終', [])
    },
    return_none: true
  },
  'OS取得': { // @OSプラットフォームを返す(darwin/win32/linux) // @OSしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      return nodeProcess.platform
    }
  },
  'OSアーキテクチャ取得': { // @OSアーキテクチャを返す // @OSあーきてくちゃしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      return nodeProcess.arch
    }
  },
  // @コマンドラインと標準入出力
  'コマンドライン': { type: 'const', value: '' }, // @こまんどらいん
  'ナデシコランタイム': { type: 'const', value: '' }, // @なでしこらんたいむ
  'ナデシコランタイムパス': { type: 'const', value: '' }, // @なでしこらんたいむぱす
  '標準入力取得時': { // @標準入力を一行取得した時に、変数『対象』に取得した文字列を代入し、無名関数（あるいは、文字列で関数名を指定）F(s: string)を実行する // @ひょうじゅんにゅうりょくしゅとくしたとき
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(callback: (f: string)=>void, sys: NakoSystem) {
      if (!sys.tags.readline) {
        throw new Error('『標準入力取得時』命令で標準入力が取得できません')
      }
      callback = sys.__findFunc(callback, '標準入力取得時') // 文字列指定なら関数に変換
      sys.tags.readline('', (line: string) => {
        sys.__setSysVar('対象', line)
        callback(line)
      })
    }
  },
  '尋': { // @標準入力を一行取得する // @たずねる
    type: 'func',
    josi: [['と', 'を']],
    pure: true,
    asyncFn: true,
    fn: async function(msg: string, sys: NakoSystem) {
      if (!sys.tags.readline) {
        throw new Error('『尋』命令で標準入力が取得できません')
      }
      const line = await sys.tags.readline(msg)
      const lineAsNumber = Number(line)
      if (isNaN(lineAsNumber)) {
        return line
      } else {
        return lineAsNumber
      }
    }
  },
  '文字尋': { // @標準入力を一行取得する。ただし自動で数値に変換しない // @もじたずねる
    type: 'func',
    josi: [['と', 'を']],
    pure: true,
    asyncFn: true,
    fn: async function(msg: string, sys: NakoSystem) {
      if (!sys.tags.readline) {
        throw new Error('『尋』命令で標準入力が取得できません')
      }
      const line = await sys.tags.readline(msg)
      return line
    }
  },
  '標準入力全取得': { // @標準入力を全部取得して返す // @ひょうじゅんにゅうりょくぜんしゅとく
    type: 'func',
    josi: [],
    pure: true,
    asyncFn: true,
    fn: function(sys: NakoSystem): Promise<string> {
      sys.tags.__setupStdin()
      return new Promise((resolve) => {
        if (sys.tags.__stdinEnded) {
          return resolve(sys.tags.__stdinRaw)
        }
        sys.tags.__endWaiters.push(() => {
          resolve(sys.tags.__stdinRaw)
        })
      })
    }
  },
  // @テスト
  'ASSERT等': { // @ mochaによるテストで、ASSERTでAとBが正しいことを報告する // @ASSERTひとしい
    type: 'func',
    josi: [['と'], ['が']],
    pure: true,
    fn: function(a: any, b: any, _sys: NakoSystem) {
      assert.strictEqual(a, b)
    }
  },
  // @ネットワーク
  '自分IPアドレス取得': { // @ネットワークアダプターからIPアドレス(IPv4)を取得して配列で返す // @じぶんIPあどれすしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      const nif = os.networkInterfaces()
      if (!nif) { throw new Error('『自分IPアドレス取得』でネットワークのインターフェイスが種畜できません。') }
      /**
       * @type {string[]}
       */
      const result: string[] = []
      for (const dev in nif) {
        const n = nif[dev]
        if (!n) { continue }
        n.forEach((detail) => {
          if (detail.family === 'IPv4') { result.push(detail.address) }
        })
      }

      return result
    }
  },
  '自分IPV6アドレス取得': { // @ネットワークアダプターからIPアドレス(IPv6)を取得して配列で返す // @じぶんIPV6あどれすしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      const nif = os.networkInterfaces()
      if (!nif) { throw new Error('『自分IPアドレス取得』でネットワークのインターフェイスが種畜できません。') }
      const result: string[] = []
      for (const dev in nif) {
        const n = nif[dev]
        if (!n) { continue }
        n.forEach((detail) => {
          if (detail.family === 'IPv6') { result.push(detail.address) }
        })
      }

      return result
    }
  },
  // @Ajax
  'AJAX送信時': { // @非同期通信(Ajax)でURLにデータを送信し、成功するとcallbackが実行される。その際『対象』にデータが代入される。 // @AJAXそうしんしたとき
    type: 'func',
    josi: [['の'], ['まで', 'へ', 'に']],
    pure: true,
    fn: function(callback: any, url: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'AJAX送信時') // 文字列指定なら関数に変換
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      fetch(url, options).then((res: any) => {
        return res.text()
      }).then((text: string) => {
        sys.__setSysVar('対象', text)
        callback(text)
      }).catch((err: any) => {
        sys.__getSysVar('AJAX:ONERROR')(err)
      })
    },
    return_none: true
  },
  'AJAX受信時': { // @非同期通信(Ajax)でURLにデータを送信し、成功するとcallbackが実行される。その際『対象』にデータが代入される。 // @AJAXそうしんしたとき
    type: 'func',
    josi: [['で'], ['から', 'を']],
    pure: true,
    fn: function(callback: any, url: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'AJAX受信時') // 文字列指定なら関数に変換
      sys.__exec('AJAX送信時', [callback, url, sys])
    },
    return_none: true
  },
  'GET送信時': { // @非同期通信(Ajax)でURLにデータを送信し、成功するとcallbackが実行される。その際『対象』にデータが代入される。 // @GETそうしんしたとき
    type: 'func',
    josi: [['の'], ['まで', 'へ', 'に']],
    pure: true,
    fn: function(callback: any, url: string, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'GET送信時') // 文字列指定なら関数に変換
      sys.__exec('AJAX送信時', [callback, url, sys])
    },
    return_none: true
  },
  'POST送信時': { // @AjaxでURLにPARAMSをPOST送信し『対象』にデータを設定 // @POSTそうしんしたとき
    type: 'func',
    josi: [['の'], ['まで', 'へ', 'に'], ['を']],
    pure: true,
    fn: function(callback: any, url: string, params: [key: string], sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'POST送信時') // 文字列指定なら関数に変換
      const flist: Array<string> = []
       
      for (const key in params) {
        const v: string = params[key]
        const kv: string = encodeURIComponent(key) + '=' + encodeURIComponent(v)
        flist.push(kv)
      }
      const bodyData = flist.join('&')
      const options = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: bodyData
      }
      fetch(url, options).then((res: any) => {
        return res.text()
      }).then((text: string) => {
        sys.__setSysVar('対象', text)
        callback(text)
      }).catch((err: any) => {
        sys.__getSysVar('AJAX:ONERROR')(err)
      })
    }
  },
  'POSTフォーム送信時': { // @AjaxでURLにPARAMSをフォームとしてPOST送信し『対象』にデータを設定 // @POSTふぉーむそうしんしたとき
    type: 'func',
    josi: [['の'], ['まで', 'へ', 'に'], ['を']],
    pure: true,
    fn: function(callback: any, url: string, params: any, sys: NakoSystem) {
      callback = sys.__findFunc(callback, 'POSTフォーム送信時') // 文字列指定なら関数に変換
      const fd = new FormData()
      for (const key in params) { fd.set(key, params[key]) }

      const options = {
        method: 'POST',
        body: fd
      }
      fetch(url, options).then((res: any) => {
        return res.text()
      }).then((text: string) => {
        sys.__setSysVar('対象', text)
        callback(text)
      }).catch((err: any) => {
        sys.__getSysVar('AJAX:ONERROR')(err)
      })
    }
  },
  'AJAX失敗時': { // @Ajax命令でエラーが起きたとき // @AJAXえらーしっぱいしたとき
    type: 'func',
    josi: [['の']],
    pure: true,
    fn: function(callback: any, sys: NakoSystem) {
      sys.__setSysVar('AJAX:ONERROR', sys.__findFunc(callback, 'AJAX失敗時')) // 文字列指定なら関数に変換
    }
  },
  'AJAXオプション': { type: 'const', value: '' }, // @AJAXおぷしょん
  'AJAXオプション設定': { // @Ajax命令でオプションを設定 // @AJAXおぷしょんせってい
    type: 'func',
    josi: [['に', 'へ', 'と']],
    pure: true,
    fn: function(option: any, sys: NakoSystem) {
      sys.__setSysVar('AJAXオプション', option)
    },
    return_none: true
  },
  'AJAX保障送信': { // @非同期通信(Ajax)でURLにデータの送信を開始する非同期処理オブジェクト(Promise)を作成する。 // @AJAXほしょうそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に']],
    pure: true,
    fn: function(url: string, sys: NakoSystem) {
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      return fetch(url, options)
    },
    return_none: false
  },
  'HTTP保障取得': { // @非同期通信(Ajax)でURLにデータの送信を開始する非同期処理オブジェクト(Promise)を作成する。 // @HTTPほしょうしゅとく
    type: 'func',
    josi: [['の', 'から', 'を']],
    pure: true,
    fn: function(url: string, sys: NakoSystem) {
      return sys.__exec('AJAX保障送信', [url, sys])
    },
    return_none: false
  },
  'GET保障送信': { // @非同期通信(Ajax)でURLにデータの送信を開始する非同期処理オブジェクト(Promise)を作成する。 // @GETほしょうそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に']],
    pure: true,
    fn: function(url: string, sys: NakoSystem) {
      return sys.__exec('AJAX保障送信', [url, sys])
    },
    return_none: false
  },
  'POST保障送信': { // @非同期通信(Ajax)でURLにPARAMSをPOST送信を開始する非同期処理オブジェクト(Promise)を作成する。 // @POSTほしょうそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に'], ['を']],
    pure: true,
    fn: function(url: string, params: [key: string], _sys: NakoSystem) {
      const flist: Array<string> = []
       
      for (const key in params) {
        const v: string = params[key]
        const kv: string = encodeURIComponent(key) + '=' + encodeURIComponent(v)
        flist.push(kv)
      }
      const bodyData = flist.join('&')
      const options = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: bodyData
      }
      return fetch(url, options)
    },
    return_none: false
  },
  'POSTフォーム保障送信': { // @非同期通信(Ajax)でURLにPARAMSをフォームとしてPOST送信を開始する非同期処理オブジェクト(Promise)を作成する。  // @POSTふぉーむほしょうそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に'], ['を']],
    pure: true,
    fn: function(url: string, params: any, _sys: NakoSystem) {
      const fd = new FormData()
      for (const key in params) { fd.set(key, params[key]) }

      const options = {
        method: 'POST',
        body: fd
      }
      return fetch(url, options)
    },
    return_none: false
  },
  'AJAX内容取得': { // @非同期通信(Ajax)の応答から内容を指定した形式で取り出すための非同期処理オブジェクト(Promise)を返す。  // @AJAXないようしゅとく
    type: 'func',
    josi: [['から'], ['で']],
    pure: true,
    fn: function(res: any, type: string, _sys: NakoSystem) {
      type = type.toString().toUpperCase()
      if (type === 'TEXT' || type === 'テキスト') {
        return res.text()
      } else
        if (type === 'JSON') {
          return res.json()
        } else
          if (type === 'BLOB') {
            return res.blob()
          } else
            if (type === 'ARRAY' || type === '配列') {
              return res.arrayBuffer()
            } else
              if (type === 'BODY' || type === '本体') {
                return res.body
              }
      throw new Error(`『AJAX内容取得』で未対応の形式「${type}」が指定されました。TEXT、JSON、BLOB、ARRAY、BODYのいずれかを指定してください。`)
    },
    return_none: false
  },
  'AJAX受信': { // @「!非同期モード」で非同期通信(Ajax)でURLからデータを受信する。『AJAXオプション』を指定できる。結果は変数『対象』に入る// @AJAXじゅしん
    type: 'func',
    josi: [['から', 'を']],
    pure: true,
    fn: function(url: string, sys: NakoSystem) {
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      // fetch 実行
      fetch(url, options).then((res: any) => {
        if (res.ok) { // 成功したとき
          return res.text()
        } else { // 失敗したとき
          throw new Error('status=' + res.status)
        }
      }).then((text: string) => {
        sys.__setSysVar('対象', text)
      }).catch((err: any) => {
        console.error('[AJAX受信のエラー]', err)
      })
    },
    return_none: true
  },
  'POSTデータ生成': { // @辞書形式のデータPARAMSをkey=value&key=value...の形式に変換する // @POSTでーたせいせい
    type: 'func',
    josi: [['の', 'を']],
    pure: true,
    fn: function(params: any, _sys: NakoSystem) {
      const flist: Array<string> = []
      for (const key in params) {
        const v = params[key]
        const kv = encodeURIComponent(key) + '=' + encodeURIComponent(v)
        flist.push(kv)
      }
      return flist.join('&')
    }
  },
  'POST送信': { // @非同期通信(AJAX)でPOSTメソッドにてURLへPARAMS(辞書型)を送信して応答を戻す。 // @POSTそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に'], ['を']],
    pure: true,
    asyncFn: true,
    fn: function(url: any, params: any, sys: NakoSystem) {
      return new Promise((resolve, reject) => {
        const bodyData = sys.__exec('POSTデータ生成', [params, sys])
        const options = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: bodyData
        }
        fetch(url, options).then(res => {
          return res.text()
        }).then(text => {
          resolve(text)
        }).catch(err => {
          reject(new Error(err.message))
        })
      })
    }
  },
  'POSTフォーム送信': { // @非同期通信(AJAX)でURLにPARAMS(辞書型)をフォームとしてPOSTメソッドにてURLへ送信し応答を返す。 // @POSTふぉーむそうしん
    type: 'func',
    josi: [['まで', 'へ', 'に'], ['を']],
    pure: true,
    asyncFn: true,
    fn: function(url: any, params: any, _sys: any) {
      return new Promise((resolve, reject) => {
        const fd = new FormData()
        for (const key in params) { fd.set(key, params[key]) }
        const options = {
          method: 'POST',
          body: fd
        }
        fetch(url, options).then(res => {
          return res.text()
        }).then(text => {
          resolve(text)
        }).catch(err => {
          reject(new Error(err.message))
        })
      })
    }
  },
  // @新AJAX
  'AJAXテキスト取得': { // @AJAXでURLにアクセスしテキスト形式で結果を得る。送信時AJAXオプションの値を参照。 // @AJAXてきすとしゅとく
    type: 'func',
    josi: [['から']],
    pure: true,
    asyncFn: true,
    fn: async function(url: string, sys: NakoSystem) {
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      const res = await fetch(url, options)
      const txt = await res.text()
      return txt
    },
    return_none: false
  },
  'AJAX_JSON取得': { // @AJAXでURLにアクセスしJSONの結果を得て、送信時AJAXオプションの値を参照。 // @AJAX_JSONしゅとく
    type: 'func',
    josi: [['から']],
    pure: true,
    asyncFn: true,
    fn: async function(url: string, sys: NakoSystem) {
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      const res = await fetch(url, options)
      const text = await res.text()
      const status = res.status
      const contentLength = res.headers.get('Content-Length')
      if ((!text || text.trim() === '') &&
        ((status === 204 || status === 205) || contentLength === '0')) {
        return null
      }
      return JSON.parse(text)
    },
    return_none: false
  },
  'AJAXバイナリ取得': { // @AJAXでURLにアクセスしバイナリ(arrayBuffer)形式で結果を得る。送信時AJAXオプションの値を参照。 // @AJAXばいなりしゅとく
    type: 'func',
    josi: [['から']],
    pure: true,
    asyncFn: true,
    fn: async function(url: string, sys: NakoSystem) {
      let options = sys.__getSysVar('AJAXオプション')
      if (options === '') { options = { method: 'GET' } }
      const res = await fetch(url, options)
      const bin = await res.arrayBuffer()
      return bin
    },
    return_none: false
  },
  // DISCORD
  'DISCORD送信': { // @ DISCORDのウェブフックURLにSのメッセージを送信する。宛先のウェブフックを取得しておく必要がある。 // @DISCORDそうしん
    type: 'func',
    josi: [['へ', 'に'], ['を']],
    pure: true,
    asyncFn: true,
    fn: async function(url: string, s: string, _sys: NakoSystem) {
      const payload = { content: s }
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      })
      if (!res.ok) {
        throw new Error('『DISCORD送信』に失敗しました。' + res.statusText)
      }
    },
    return_none: true
  },
  'DISCORDファイル送信': { // @ DISCORDのウェブフックURLにファイルF(パスを指定)とメッセージSを送信する。// @DISCORDふぁいるそうしん
    type: 'func',
    josi: [['へ', 'に'], ['と'], ['を']],
    pure: true,
    asyncFn: true,
    fn: async function(url: string, f: string, s: string, _sys: NakoSystem) {
      const formData = new FormData()
      formData.append('content', s)
      const imageData = fs.readFileSync(f)
      const fname = path.basename(f)
      const uint8 = new Uint8Array(imageData)
      formData.append('file', new Blob([uint8]), fname)
      const options = {
        'method': 'POST',
        'body': formData
      }
      const res = await fetch(url, options)
      if (!res.ok) {
        throw new Error('『DISCORDファイル送信』に失敗しました。' + res.statusText)
      }
    },
    return_none: true
  },
  // @文字コード
  '文字コード変換サポート判定': { // @文字コードCODEをサポートしているか確認 // @もじこーどへんかんさぽーとはんてい
    type: 'func',
    josi: [['の', 'を']],
    pure: true,
    fn: function(code: string, _sys: NakoSystem) {
      return iconv.encodingExists(code)
    }
  },
  'SJIS変換': { // @(v1非互換)文字列をShift_JISのバイナリバッファに変換 // @SJISへんかん
    type: 'func',
    josi: [['に', 'へ', 'を']],
    pure: true,
    fn: function(str: string, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      return iconv.encode(str, 'Shift_JIS')
    }
  },
  'SJIS取得': { // @Shift_JISのバイナリバッファを文字列に変換 // @SJISしゅとく
    type: 'func',
    josi: [['から', 'を', 'で']],
    pure: true,
    fn: function(buf: any, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      return iconv.decode(Buffer.from(buf), 'sjis')
    }
  },
  'エンコーディング変換': { // @文字列SをCODEへ変換してバイナリバッファを返す // @ えんこーでぃんぐへんかん
    type: 'func',
    josi: [['を'], ['へ', 'で']],
    pure: true,
    fn: function(s: string, code: string, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      return iconv.encode(s, code)
    }
  },
  'エンコーディング取得': { // @バイナリバッファBUFをCODEから変換して返す // @えんこーでぃんぐしゅとく
    type: 'func',
    josi: [['を'], ['から', 'で']],
    pure: true,
    fn: function(buf: any, code: string, _sys: NakoSystem) {
      // iconv.skipDecodeWarning = true
      return iconv.decode(Buffer.from(buf), code)
    }
  },
  // @ハッシュ関数
  'ハッシュ関数一覧取得': { // @利用可能なハッシュ関数の一覧を返す // @ はっしゅかんすういちらんしゅとく
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      return crypto.getHashes()
    }
  },
  'ハッシュ値計算': { // @データSをアルゴリズムALG(sha256/sha512/md5)のエンコーディングENC(hex/base64)でハッシュ値を計算して返す // @ はっしゅちけいさん
    type: 'func',
    josi: [['を'], ['の'], ['で']],
    pure: true,
    fn: function(s: any, alg: string, enc: any, _sys: NakoSystem) {
      const hashsum = crypto.createHash(alg)
      hashsum.update(s)
      return hashsum.digest(enc)
    }
  },
  'ランダムUUID生成': { // @ランダムに生成された36文字のv4 UUID(文字列)を返す // @ らんだむUUIDせいせい
    type: 'func',
    josi: [],
    pure: true,
    fn: function(_sys: NakoSystem) {
      const uuid = crypto.randomUUID()
      return uuid
    }
  },
  'ランダム配列生成': { // @暗号強度の強い乱数のバイト配列(Uint8Array)を指定個数返す // @ らんだむはいれつせいせい
    type: 'func',
    josi: [['の']],
    pure: true,
    fn: function(cnt: number, _sys: NakoSystem) {
      const a = new Uint8Array(cnt)
      crypto.getRandomValues(a)
      return a
    }
  }
}
