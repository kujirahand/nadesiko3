/** 簡易HTTPサーバ */
import fs from 'fs'
import http from 'http'
import path from 'path'
import { AsyncLocalStorage } from 'async_hooks'
import { parseQueryString } from '../core/src/url_util.mjs'
import { HTTPSERVER_LOGID, MULTIPART_BOUNDARY_RE, parseContentDisposition, parseMultipart } from './httpserver_multipart.mjs'

// 定数
const ERR_NOHTTPSERVER = '最初に『簡易HTTPサーバ起動時』を実行してサーバを起動する必要があります。'
const MAX_BODY_SIZE_POST = 10 * 1024 * 1024 // 10MB
const DEFAULT_HTTP_HOST = '127.0.0.1'
const DEFAULT_UPLOAD_MAX_SIZE = MAX_BODY_SIZE_POST

/** 待受ホストを環境変数から解決する。NAKO3_HTTP_HOST を優先し、未設定なら
 * nako3server/nako3edit が使うツール別環境変数にフォールバックする
 * (Dockerfile が NAKO3SERVER_HOST/NAKO3EDIT_HOST=0.0.0.0 を設定しているため)。
 * どれも未設定なら 127.0.0.1 のみで待ち受ける。 */
function resolveHttpHost(): string {
  const hostNames = ['NAKO3_HTTP_HOST', 'NAKO3SERVER_HOST', 'NAKO3EDIT_HOST']
  for (const hostName of hostNames) {
    const host = (process.env[hostName] || '').trim()
    if (host !== '') {
      return host
    }
  }
  return DEFAULT_HTTP_HOST
}
/** 1リクエスト分の出力・状態 (並列リクエストで共有しない) */
type HttpReqCtx = {
  req: any
  res: any
  isEnd: boolean
  usedHeader: boolean
  method: string
  getData: any
  postData: any
  filesData: any
}
const httpReqStore = new AsyncLocalStorage<HttpReqCtx>()

/** リクエストごとに分離するシステム変数名 */
const REQ_SCOPED_VARS = new Set(['HTTPメソッド', 'GETデータ', 'POSTデータ', 'FILESデータ'])

/** ラッパーを適用済みの Map (sys ではなく Map 自体をキーにして二重ラップを防ぐ) */
const reqScopedPatchedMaps = new WeakSet<object>()

function getHttpReqCtx (): HttpReqCtx {
  const ctx = httpReqStore.getStore()
  if (!ctx || !ctx.res) {
    throw new Error('『簡易HTTPサーバ受信時』のみ出力が可能です。')
  }
  return ctx
}

/**
 * __v0 / __varslist[0] の get/set/has/delete を ALS 経由にする。
 * 生成コードは __v0.get('GETデータ') を使うため、__setSysVar だけでは
 * 非同期交差時に共有 Map が混ざる。
 * パッチ不能時は throw（fail-closed）。REQ_SCOPED_VARS は ALS 外で共有 Map に落とさない。
 * 適用済み判定は Map 自体をキーにする (複数の sys が同じ Map を共有しても
 * 二重ラップにならず、Map が差し替わった場合は新しい Map に適用できる)。
 * なお clear やイテレーション等のその他の Map 操作は対象外とする
 * (生成コードはリクエスト変数の読み書きに get/set しか使わない)。
 */
function installReqScopedVarMap (sys: any): void {
  const v0: Map<string, any> | undefined = sys.__varslist?.[0] ?? sys.__v0
  if (!v0 || typeof v0.get !== 'function' || typeof v0.set !== 'function') {
    throw new Error('簡易HTTPサーバ: リクエスト変数の分離を初期化できません。')
  }
  if (reqScopedPatchedMaps.has(v0)) {
    sys.__httpserverReqScopedInstalled = true
    return
  }
  const origGet = v0.get.bind(v0)
  const origSet = v0.set.bind(v0)
  const origHas = v0.has.bind(v0)
  const origDelete = v0.delete.bind(v0)
  // 復元用に、適用前の自前プロパティの descriptor を記録しておく
  // (通常の Map には無いが、既に自前プロパティがある場合はそれを正確に戻すため)
  const ownDescriptors: { [key: string]: PropertyDescriptor | undefined } = {}
  for (const name of ['get', 'set', 'has', 'delete']) {
    ownDescriptors[name] = Object.getOwnPropertyDescriptor(v0, name)
  }
  const restoreProp = (name: string) => {
    const desc = ownDescriptors[name]
    try {
      if (desc) {
        Object.defineProperty(v0, name, desc)
      } else {
        delete (v0 as any)[name]
      }
    } catch { /* 復元不能でもフラグは立てない */ }
  }
  const emptyFor = (key: string): any => {
    switch (key) {
      case 'HTTPメソッド': return ''
      case 'GETデータ': return {}
      case 'POSTデータ': return {}
      case 'FILESデータ': return []
      default: return undefined
    }
  }
  const wrappedGet = (key: any) => {
    const k = String(key)
    if (REQ_SCOPED_VARS.has(k)) {
      const ctx = httpReqStore.getStore()
      if (!ctx) {
        // ALS 外: 共有 Map を読まず空を返す（他リクエスト値の漏洩防止）
        return emptyFor(k)
      }
      switch (k) {
        case 'HTTPメソッド': return ctx.method
        case 'GETデータ': return ctx.getData
        case 'POSTデータ': return ctx.postData
        case 'FILESデータ': return ctx.filesData
      }
    }
    return origGet(key)
  }
  const wrappedSet = (key: any, value: any) => {
    const k = String(key)
    if (REQ_SCOPED_VARS.has(k)) {
      const ctx = httpReqStore.getStore()
      if (!ctx) {
        // ALS 外: 共有 Map に書かない（fail-closed）
        return v0
      }
      switch (k) {
        case 'HTTPメソッド': ctx.method = value; break
        case 'GETデータ': ctx.getData = value; break
        case 'POSTデータ': ctx.postData = value; break
        case 'FILESデータ': ctx.filesData = value; break
      }
      return v0
    }
    return origSet(key, value)
  }
  const wrappedHas = (key: any) => {
    const k = String(key)
    if (REQ_SCOPED_VARS.has(k)) {
      // get/set と同じ方針: リクエスト処理中だけ存在するものとして扱い、
      // ALS 外では共有 Map の残留値を見せない。
      // なお delete の後も true のままになる (delete はフィールドを空相当へ
      // 戻すだけで、変数自体はリクエスト処理中は常に存在するものとして扱う)
      return httpReqStore.getStore() !== undefined
    }
    return origHas(key)
  }
  const wrappedDelete = (key: any) => {
    const k = String(key)
    if (REQ_SCOPED_VARS.has(k)) {
      const ctx = httpReqStore.getStore()
      if (!ctx) {
        // ALS 外: 共有 Map からは消さない（fail-closed）
        return false
      }
      switch (k) {
        case 'HTTPメソッド': ctx.method = ''; break
        case 'GETデータ': ctx.getData = {}; break
        case 'POSTデータ': ctx.postData = {}; break
        case 'FILESデータ': ctx.filesData = []; break
      }
      return true
    }
    return origDelete(key)
  }
  // 全てのラッパーが載ってからインストール済みにする。途中失敗で再試行不能にしない。
  // 復元は適用前の状態へ戻す (自前プロパティが元々あれば descriptor で復元し、
  // 無ければ delete で除去してプロトタイプメソッドだけの状態に戻す)。
  try {
    v0.get = wrappedGet
    v0.set = wrappedSet
    v0.has = wrappedHas
    v0.delete = wrappedDelete
  } catch (e) {
    restoreProp('get')
    restoreProp('set')
    restoreProp('has')
    restoreProp('delete')
    throw e
  }
  reqScopedPatchedMaps.add(v0)
  // 適用済み判定の正は reqScopedPatchedMaps 側。sys 側フラグは状態確認用に併せて立てる
  sys.__httpserverReqScopedInstalled = true
}

// オブジェクト
type EasyURLActionType = 'static' | 'callback'
type EasyURLCallback = (req: any, res: any) => void
type EasyHTTPOnStart = (sys: any) => void

class EasyURLItem {
  url: string
  action: EasyURLActionType
  path: string
  callback: EasyURLCallback
  constructor(action: EasyURLActionType) {
    this.action = action
    this.url = ''
    this.path = ''
    this.callback = (_req, _res) => {}
  }
}
class EasyURLDispather {
  server: any
  sys: any
  items: EasyURLItem[]
  host: string
  maxUploadSize: number

  constructor(sys: any) {
    this.server = null
    this.items = []
    this.sys = sys
    this.host = DEFAULT_HTTP_HOST
    const maxUploadSize = Number(process.env.NAKO3_HTTP_UPLOAD_MAX_SIZE)
    this.maxUploadSize = Number.isSafeInteger(maxUploadSize) && maxUploadSize > 0 ? maxUploadSize : DEFAULT_UPLOAD_MAX_SIZE
    installReqScopedVarMap(sys)
  }

  doRequest(req: any, res: any) {
    const ctx: HttpReqCtx = {
      req,
      res,
      isEnd: false,
      usedHeader: false,
      method: '',
      getData: {},
      postData: {},
      filesData: []
    }
    // イベントコールバックは ALS を継承しないことがあるため、各入口で run し直す
    const enter = (fn: () => void) => { httpReqStore.run(ctx, fn) }

    enter(() => {
      const method = String(req.method || '').toUpperCase()
      ctx.method = method
      // ALS 経由 Map 経由で反映（共有 Map には書かない）
      this.sys.__setSysVar('HTTPメソッド', method)
      console.error(`${HTTPSERVER_LOGID} 要求あり METHOD=${method} URL=` + req.url)
      const params = this.parseURL(req.url)
      const url = params['?URL']
      ctx.getData = params
      this.sys.__setSysVar('GETデータ', params)

      const runDispatcher = (postData: any) => {
        try {
          ctx.postData = postData
          this.sys.__setSysVar('POSTデータ', postData)
          this.sys.__setSysVar('FILESデータ', ctx.filesData)
          const filtered = this.items.filter(v => url.startsWith(v.url)).sort((a, b) => { return b.url.length - a.url.length })
          let matched = false
          for (const it of filtered) {
            let isBreak = false
            if (it.action === 'static') {
              isBreak = this.doRequestStatic(req, res, it)
            } else if (it.action === 'callback') {
              isBreak = this.doRequestCallback(req, res, it)
            }
            if (isBreak) {
              matched = true
              break
            }
          }
          if (!matched) {
            this.return404(res)
          }
        } catch (err: any) {
          this.returnError(res, err)
        }
      }

      if (method === 'POST') {
        let bodySize = 0
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => {
          bodySize += chunk.length
          if (bodySize > MAX_BODY_SIZE_POST) {
            res.statusCode = 413
            res.end('Request entity too large.')
            req.destroy()
            return
          }
          chunks.push(chunk)
        })
        req.on('end', () => {
          enter(() => {
            void (async () => {
              const bodyBuffer = Buffer.concat(chunks)
              let postData: any = {}
              let filesData: any[] = []
              const contentType = req.headers['content-type'] || ''
              try {
                const mediaType = contentType.split(';', 1)[0].trim().toLowerCase()
                if (mediaType === 'multipart/form-data') {
                  const boundary = parseContentDisposition(contentType, true)['boundary'] ?? ''
                  if (!MULTIPART_BOUNDARY_RE.test(boundary)) {
                    console.error(`${HTTPSERVER_LOGID} multipart/form-data 要求の boundary が取得できないか文法上不正です`)
                    res.statusCode = 400
                    res.end('Bad Request.')
                    return
                  }
                  const parsed = await parseMultipart(bodyBuffer, boundary, this.maxUploadSize)
                  postData = parsed.fields
                  filesData = parsed.files
                } else if (mediaType === 'application/json' || mediaType.startsWith('application/json-') || mediaType.endsWith('+json')) {
                  const bodyStr = bodyBuffer.toString('utf-8')
                  try {
                    postData = JSON.parse(bodyStr)
                  } catch {
                    postData = bodyStr
                  }
                } else if (mediaType === 'application/x-www-form-urlencoded') {
                  const bodyStr = bodyBuffer.toString('utf-8')
                  postData = parseQueryString(bodyStr)
                } else {
                  postData = bodyBuffer.toString('utf-8')
                }
              } catch (err: any) {
                console.error(`${HTTPSERVER_LOGID} アップロード保存エラー: ${err.message}`)
                if (err.code === 'NAKO3_UPLOAD_TOO_LARGE') {
                  res.statusCode = 413
                  res.end('Request entity too large.')
                } else {
                  res.statusCode = 500
                  res.end('Failed to save upload file.')
                }
                return
              }
              try {
                ctx.filesData = filesData
                this.sys.__setSysVar('FILESデータ', filesData)
              } catch (err: any) {
                this.returnError(res, err)
                return
              }
              runDispatcher(postData)
            })()
          })
        })
      } else {
        ctx.filesData = []
        this.sys.__setSysVar('FILESデータ', [])
        runDispatcher({})
      }
    })
  }

  /** リクエスト処理中に発生した例外を500として返す。
   * 非同期のイベントハンドラ内で例外を投げるとプロセスごと停止してしまうため、必ずここで捕まえる。 */
  returnError(res: any, err: any) {
    const msg = (err && err.message) ? err.message : String(err)
    console.error(`${HTTPSERVER_LOGID} 実行エラー: ${msg}`)
    try {
      if (!res.writableEnded) {
        res.statusCode = 500
        res.end('Internal Server Error.')
      }
    } catch {
      // 応答済みなどで書き込めない場合は何もしない
    }
  }

  return404(res: any) {
    console.error(HTTPSERVER_LOGID, 404, '見当たりません。')
    try {
      if (!res.writableEnded) {
        res.statusCode = 404
        res.end('<html><meta charset="utf-8"><body><h1>404 見当たりません。</h1></body></html>')
      }
    } catch {
      // 応答済みなどで書き込めない場合は何もしない
    }
  }

  doRequestStatic(req: any, res: any, it: EasyURLItem): boolean {
    const params = this.parseURL(req.url)
    const rawUrl = params['?URL'] || ''
    let url: string = ('' + rawUrl).replace(/\.\./g, '') // URLの..を許可しない
    url = url.substring(it.url.length)
    let fpath = path.join(it.path, url)
    console.error(`${HTTPSERVER_LOGID} FILE=${fpath}`)
    if (!fs.existsSync(fpath)) {
      this.return404(res)
      return true
    }
    // ディレクトリなら index.html を確認
    if (isDir(fpath)) {
      fpath = path.join(fpath, 'index.html')
      console.error(`${HTTPSERVER_LOGID} FILE(DIR)=${fpath}`)
      if (!fs.existsSync(fpath)) {
        this.return404(res)
        return true
      }
    }
    // ファイルを読んで返す
    fs.readFile(fpath, (err, data) => {
      if (err) {
        res.statusCode = 500
        res.end('Failed to read file.')
        console.warn(HTTPSERVER_LOGID, 'read error file=', fpath)
        return true
      }
      const mime = getMIMEType(fpath)
      res.writeHead(200, { 'Content-Type': mime })
      res.end(data)
      return true
    })
    return true
  }

  doRequestCallback(req: any, res: any, it: EasyURLItem): boolean {
    const ctx = getHttpReqCtx()
    ctx.isEnd = false
    ctx.usedHeader = false
    // ALS 経由でこのリクエストの値を公開（共有 Map には書かない）
    this.sys.__setSysVar('HTTPメソッド', ctx.method)
    this.sys.__setSysVar('GETデータ', ctx.getData)
    this.sys.__setSysVar('POSTデータ', ctx.postData)
    this.sys.__setSysVar('FILESデータ', ctx.filesData)
    const ret: any = it.callback(req, res)
    // コールバックが非同期関数だった場合、拒否をここで捕まえる
    if (ret && typeof ret.then === 'function') {
      ret.then(undefined, (err: any) => { this.returnError(res, err) })
    }
    if (!ctx.isEnd) {
      return true
    }
    return true
  }

  addItem(it: EasyURLItem) {
    this.items.push(it)
  }

  parseURL(uri: string): { [key: string]: string } {
    // #以降はフラグメントとして扱うため、#より前に?がある場合のみクエリとして解析する
    const hashIdx = uri.indexOf('#')
    const base = hashIdx >= 0 ? uri.substring(0, hashIdx) : uri
    const qi = base.indexOf('?')
    const rawPath = qi >= 0 ? base.substring(0, qi) : base
    const query = qi >= 0 ? base.substring(qi + 1) : ''
    const params = parseQueryString(query)
    // ?URL はクエリパラメータで上書きされないよう最後に設定する
    params['?URL'] = rawPath
    return params
  }
}
// MIMEタイプ
const MimeTypes: any = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.nako3': 'text/nadesiko3',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'svg+xml'
}
function getMIMEType(url: string) {
  let ext = '.txt'
  const m = url.match(/(\.[a-z0-9_]+)$/)
  if (m) { ext = m[1] }
  if (MimeTypes[ext]) { return MimeTypes[ext] }
  return 'text/plain'
}
// ディレクトリか判定
function isDir(pathName: string) {
  try {
    // node v12以下ではエラーがあると例外を返す
    const stats = fs.statSync(pathName)
    if (stats && stats.isDirectory()) {
      return true
    }
  } catch {
    return false
  }
}

const PluginHttpServer = {
  'meta': {
    type: 'const',
    value: {
      pluginName: 'plugin_httpserver', // プラグインの名前
      description: 'HTTPサーバプラグイン', // プラグインの説明
      pluginVersion: '3.6.0', // プラグインのバージョン
      nakoRuntime: ['cnako'], // 対象ランタイム
      nakoVersion: '3.6.0' // 要求なでしこバージョン
    }
  },
  '初期化': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function(sys: any) {
      sys.__httpserver = null
    }
  },
  // @簡易HTTPサーバ
  'HTTPメソッド': { type: 'const', value: '' }, // @HTTPめそっど
  'GETデータ': { type: 'const', value: '' }, // @GETでーた
  'POSTデータ': { type: 'const', value: '' }, // @POSTでーた
  'FILESデータ': { type: 'const', value: '' }, // @FILESでーた
  '簡易HTTPサーバ起動時': { // @ポート番号PORTを指定して簡易HTTPサーバを起動して、CALLBACKを実行する。既定では127.0.0.1(このマシンからだけ接続可能)に待受けする。他のマシンから接続させたい場合は環境変数NAKO3_HTTP_HOSTに0.0.0.0を指定する。NAKO3_HTTP_HOSTが未設定の場合はNAKO3SERVER_HOST/NAKO3EDIT_HOSTも参照する。 // @かんいHTTPさーばきどうしたとき
    type: 'func',
    josi: [['を'], ['の', 'で']],
    pure: true,
    fn: function(callback: EasyHTTPOnStart, port: number, sys: any) {
      callback = sys.__findFunc(callback, '簡易HTTPサーバ起動時') // 文字列指定なら関数に変換
      // 管理オブジェクトを作成する
      const dp = sys.__httpserver = new EasyURLDispather(sys)
      const host = resolveHttpHost()
      dp.host = host
      // サーバオブジェクトを生成
      dp.server = http.createServer((req: any, res: any) => {
        try {
          dp.doRequest(req, res)
        } catch (err: any) {
          // ここで捕まえないとサーバのプロセスごと落ちてしまう
          dp.returnError(res, err)
        }
      })
      dp.server.on('error', (err: any) => {
        console.error(`${HTTPSERVER_LOGID} エラー: ${err.message}`)
      })
      // サーバ起動
      dp.server.listen(port, host, () => {
        console.error(`${HTTPSERVER_LOGID} ${host}:${port} で監視開始`)
        callback(sys)
      })
    }
  },
  '簡易HTTPサーバアップロード最大サイズ設定': { // @アップロードファイル1件の最大サイズSIZE(バイト)を設定する。 // @かんいHTTPさーばあっぷろーどさいだいさいずせってい
    type: 'func',
    josi: [['を', 'に']],
    pure: true,
    fn: function(size: number, sys: any) {
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const maxUploadSize = Number(size)
      if (!Number.isSafeInteger(maxUploadSize) || maxUploadSize <= 0) {
        throw new Error('簡易HTTPサーバアップロード最大サイズ設定: サイズは正の整数(バイト)で指定してください。')
      }
      const dp: EasyURLDispather = sys.__httpserver
      dp.maxUploadSize = maxUploadSize
    }
  },
  '簡易HTTPサーバ静的パス指定': { // @静的コンテンツのパスを指定。URLをPATHへマップする。 // @かんいHTTPさーばせいてきぱすしてい
    type: 'func',
    josi: [['を'], ['に', 'へ']],
    pure: true,
    fn: function(url: string, path: string, sys: any) {
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const dp: EasyURLDispather = sys.__httpserver
      const it: EasyURLItem = new EasyURLItem('static')
      it.url = url
      it.path = path
      dp.addItem(it)
    }
  },
  '簡易HTTPサーバ受信時': { // @URLを指定して合致するリクエストが来たら処理を実行する。 // @かんいHTTPさーばじゅしんしたとき
    type: 'func',
    josi: [['を'], ['に', 'へ', 'で']],
    pure: true,
    fn: function(callback: EasyURLCallback, url: string, sys: any) {
      callback = sys.__findFunc(callback, '簡易HTTPサーバ受信時') // 文字列指定なら関数に変換
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const dp: EasyURLDispather = sys.__httpserver
      const it: EasyURLItem = new EasyURLItem('callback')
      if (url === '') { url = '/' }
      if (url.charAt(0) !== '/') { url = '/' + url }
      it.url = url
      it.callback = callback
      dp.addItem(it)
    }
  },
  '簡易HTTPサーバ出力': { // @受信時に、データSを出力する。 // @かんいHTTPさーばしゅつりょく
    type: 'func',
    josi: [['を', 'と', 'の']],
    pure: true,
    fn: function(s: string, sys: any) {
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const ctx = getHttpReqCtx()
      if (!ctx.usedHeader) {
        ctx.usedHeader = true
        ctx.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      }
      ctx.res.end(s)
      ctx.isEnd = true
    }
  },
  '簡易HTTPサーバヘッダ出力': { // @受信時にステータスコードNOで、ヘッダHEAD(辞書形式)を出力する。 // @かんいHTTPさーばへっだしゅつりょく
    type: 'func',
    josi: [['で'], ['を', 'の', 'と']],
    pure: true,
    fn: function(no: number, head: string, sys: any) {
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const ctx = getHttpReqCtx()
      ctx.res.writeHead(no, head)
      ctx.isEnd = true
      ctx.usedHeader = true
    }
  },
  '簡易HTTPサーバ移動': { // @受信時にヘッダ302(リダイレクト)を出力してURLへページを移動力する。 // @かんいHTTPさーばいどう
    type: 'func',
    josi: [['へ', 'に']],
    pure: true,
    fn: function(url: string, sys: any) {
      if (sys.__httpserver === null) {
        throw new Error(ERR_NOHTTPSERVER)
      }
      const ctx = getHttpReqCtx()
      const raw = String(url ?? '')
      // C0/DEL と前後空白を正規化。タブ混入 javascript: 等のスキームすり抜けを防ぐ。
      // eslint-disable-next-line no-control-regex -- 制御文字を含むURLを拒否するため
      if (/[\u0000-\u001F\u007F]/.test(raw)) {
        throw new Error('リダイレクト先URLが不正です。')
      }
      const loc = raw.trim()
      if (loc === '') {
        throw new Error('リダイレクト先URLが不正です。')
      }
      // 先頭スキームのみ検査（クエリ内コロンは許可）。http(s) 以外のスキームは拒否。
      const schemeM = loc.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/)
      if (schemeM) {
        const scheme = schemeM[1].toLowerCase()
        if (scheme !== 'http' && scheme !== 'https') {
          throw new Error('リダイレクト先URLが不正です。')
        }
      }
      const safeHref = loc
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
      console.error(`${HTTPSERVER_LOGID} 移動=${loc}`)
      ctx.res.writeHead(302, { 'Location': loc })
      ctx.res.end(`<html><body><a href="${safeHref}">JUMP</a></body></html>`)
      ctx.isEnd = true
    }
  }
}

export default PluginHttpServer
