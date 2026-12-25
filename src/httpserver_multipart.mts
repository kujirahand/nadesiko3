/**
 * 簡易HTTPサーバの multipart/form-data 解析とアップロード保存 (#2739)
 * plugin_httpserver.mts から分離した。サーバの状態には依存しない。
 */
import fs from 'fs'
import path from 'path'
import os from 'os'

export const HTTPSERVER_LOGID = '[簡易HTTPサーバ]'

let uploadDirPromise: Promise<string> | null = null

// RFC 2046 の boundary 文法: 0*69<bchars> bcharsnospace
// bcharsnospace = DIGIT / ALPHA / "'" / "(" / ")" / "+" / "_" / "," / "-" / "." / "/" / ":" / "=" / "?"
// bchars は bcharsnospace に空白を加えたもので、末尾1文字は空白以外(bcharsnospace)でなければならない
export const MULTIPART_BOUNDARY_RE = /^[0-9A-Za-z'()+_,\-./:=? ]{0,69}[0-9A-Za-z'()+_,\-./:=?]$/

/** `;`区切りの `キー=値` パラメータを持つヘッダ値を解析してパラメータ辞書を返す汎用パーサ。
 * Content-Disposition(`form-data; name="upload"; filename="photo.txt"`)や
 * Content-Type(`multipart/form-data; boundary=X`)の解析に使用する。
 * 値がダブルクォート付きの場合は quoted-string として解析し、値中の `;`・`=`・
 * エスケープ(`\"`, `\\`)も処理する。非引用値は RFC 7230 の token として解釈する。
 * キーは大文字小文字を区別しない(小文字化して格納)。`=` 前後の Optional Whitespace は許容する。
 * パラメータの順序に依存せず `name` と `filename` を正しく分離するためのヘルパーとして導入し、
 * Content-Type の boundary 取得にも流用する。(#2494)
 * strict を true にすると、各パラメータが必ず `;` の直後から始まり、値の後が OWS を除いて
 * `;` または末尾であることを検証する。区切りのない断片に遭遇した時点で解析を打ち切り、
 * それ以降のパラメータは採用しない(先頭の型部分は最初の `;` まで読み飛ばす)。
 * Content-Type の boundary 取得のように区切り欠落を受理したくない用途向け。(#2495)
 */
// RFC 7230 の separators を使用。ただし `'` は tchar であると同時に
// RFC 5987 の `charset'language'value` 区切りにも使うため区切り文字として扱わない。
const CD_SEPARATORS = '()<>@,;:\\"/[]?={} \t'

// Content-Disposition のキーとして有効な RFC 7230 token 文字
const CD_KEY_RE = /^[0-9a-zA-Z!#$%&'*+.^_`|~-]+$/

/** Content-Disposition の `キー=値` の値部分を解析して返す。
 * start には `=` 後の Optional Whitespace をスキップした位置を渡すこと。
 */
function parseCDValue(headerValue: string, start: number): { value: string, next: number, valid: boolean } {
  let i = start
  let val = ''
  let valid = true
  if (i < headerValue.length && headerValue[i] === '"') {
    i++ // opening DQUOTE
    let closed = false
    while (i < headerValue.length) {
      if (headerValue[i] === '\\') {
        if (i + 1 < headerValue.length) {
          // RFC 2616 / RFC 7230 の quoted-pair では \ に続く1文字がエスケープされる。
          // 追加するのは HTAB/SP/VCHAR(0x21-0x7E)/obs-text のみに制限する
          const nc = headerValue.charCodeAt(i + 1)
          if (nc === 0x09 || (nc >= 0x20 && nc <= 0x7e) || nc >= 0x80) {
            val += headerValue[i + 1]
          }
          i += 2
          continue
        }
        // quoted-pair を形成しない末尾の `\` は不正な quoted-string
        valid = false
        i++
        break
      }
      if (headerValue[i] === '"') {
        i++ // closing DQUOTE
        closed = true
        break
      }
      // quoted-string内の制御文字(HTABとSP以外)はスキップする。
      // なお `"` は閉じクォートとして扱われるため値には含まれない
      const c = headerValue.charCodeAt(i)
      if (c === 0x09 || (c >= 0x20 && c <= 0x7e) || c >= 0x80) {
        val += headerValue[i]
      }
      i++
    }
    // 閉じ引用符なしで末尾へ到達した quoted-string は不正
    if (!closed) { valid = false }
  } else {
    // 非引用値はRFC 7230のtoken。区切り文字・空白・制御文字(0x00-0x1F, 0x7F)・非ASCIIで停止する。
    // そのため非引用の非ASCII値(例: filename=画像.txt)は空になり、実ブラウザは非引用値を送らないため実害はない
    const valStart = i
    while (i < headerValue.length && CD_SEPARATORS.indexOf(headerValue[i]) < 0 &&
           headerValue.charCodeAt(i) >= 0x21 && headerValue.charCodeAt(i) <= 0x7e) { i++ }
    val = headerValue.substring(valStart, i)
  }
  return { value: val, next: i, valid }
}

export function parseContentDisposition(headerValue: string, strict = false): { [key: string]: string } {
  // obs-fold (CRLF 1*(SP/HTAB)) を単一 SP に正規化してから解析する
  const normalized = headerValue.replace(/\r\n[ \t]+/g, ' ')
  // Object.create(null)により __proto__ 等のキーでもプロトタイプ汚染せず、自前プロパティとして扱える
  const params: { [key: string]: string } = Object.create(null)
  let i = 0

  if (strict) {
    // strict モードでは先頭の型部分を読み飛ばし、最初の ';' 以降をパラメータ部とする
    const semiIdx = normalized.indexOf(';')
    i = semiIdx >= 0 ? semiIdx + 1 : normalized.length
  } else {
    // 先頭の disposition-type (form-data/inline/attachment 等) を token として読み、
    // その後の OWS と `;` を正しくスキップする。
    // `name="foo"` のように type がない場合(= が先に現れる場合)はスキップせず
    // その位置からパラメータ解析を始める
    let j = 0
    while (j < normalized.length && CD_SEPARATORS.indexOf(normalized[j]) < 0 &&
           normalized.charCodeAt(j) >= 0x21 && normalized.charCodeAt(j) <= 0x7e) { j++ }
    while (j < normalized.length && (normalized[j] === ' ' || normalized[j] === '\t')) { j++ }
    if (j < normalized.length && normalized[j] === ';') {
      i = j + 1
    } else if (j < normalized.length && normalized[j] === '=') {
      // type がなく最初のパラメータから始まる
      i = 0
    } else {
      // disposition-type の後に ; も = もない場合は、その位置からパラメータ解析を再開する
      i = j
    }
  }

  while (i < normalized.length) {
    if (strict) {
      // strict モードでは ';' は直前の値の後に消費済みなので OWS のみスキップする。
      // ここで OWS 以外が続く場合は区切りのない断片であり、後続の解析を打ち切る
      while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) { i++ }
    } else {
      // セパレータと空白をスキップ
      while (i < normalized.length && (normalized[i] === ';' || normalized[i] === ' ' || normalized[i] === '\t')) { i++ }
    }
    if (i >= normalized.length) { break }

    const iterStart = i
    // キー
    const keyStart = i
    while (i < normalized.length && CD_SEPARATORS.indexOf(normalized[i]) < 0 &&
           normalized.charCodeAt(i) >= 0x21 && normalized.charCodeAt(i) <= 0x7e) { i++ }
    const key = normalized.substring(keyStart, i).toLowerCase()
    // = 前の Optional Whitespace をスキップする
    while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) { i++ }
    if (i >= normalized.length || normalized[i] !== '=') {
      // strict モードでは '=' を伴わない不正な断片(空パラメータやベアトークン等)は打ち切る。
      // 非 strict では不正な断片で i が進まないと無限ループになるため、最低1文字進める
      if (strict) { break }
      if (i <= iterStart) { i++ }
      continue
    }
    i++ // '='

    // 値(先頭の空白をスキップ)
    while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) { i++ }
    const parsed = parseCDValue(normalized, i)
    i = parsed.next
    if (i <= iterStart) { i++ }

    if (strict) {
      // 閉じ引用符の欠落や未完了の quoted-pair は不正な値として採用しない
      if (!parsed.valid) { break }
      // strict モードでは値の後が OWS を除いて ';' または末尾でなければならない。
      // 区切り欠落ならこの値自体も採用せず打ち切る
      while (i < normalized.length && (normalized[i] === ' ' || normalized[i] === '\t')) { i++ }
      if (i < normalized.length && normalized[i] !== ';') { break }
      if (i < normalized.length) { i++ }
    }

    // RFC 7230 の token 文字のみをキーとして有効にする(空キーや不正な文字は無視)
    if (!CD_KEY_RE.test(key)) { continue }
    // 重複するキーは最後の値で上書きする(後勝ち)
    params[key] = parsed.value
  }

  return params
}
/** RFC 5987 形式(`UTF-8''%E3%81%82...`)の値をデコードして返す。
 * 対応しているのは UTF-8 のみ。UTF-8以外の文字セットや不正な値の場合は null を返す。
 * デコード結果から制御文字(0x00-0x1F, 0x7F)を除去する。(#2494)
 */
function decodeRFC5987(value: string): string | null {
  const m = value.match(/^([^']*)'([^']*)'(.*)$/)
  if (!m) { return null }
  const charset = m[1].toLowerCase()
  if (charset !== 'utf-8') { return null }
  try {
    // eslint-disable-next-line no-control-regex -- デコード後の制御文字を除去するため
    return decodeURIComponent(m[3]).replace(/[\x00-\x1f\x7f]+/g, '')
  } catch {
    return null
  }
}
/** 辞書にキーを安全に設定する。
 * __proto__等のprototype由来のキーでObject.prototypeを汚染しないようdefinePropertyを使う。
 * 対象はなでしこ3へ渡す辞書(POSTデータ等)のためObject.create(null)は使わない:
 * なでしこ3の辞書操作が instanceof Object を前提にしている。内部限りの params 等は
 * Object.create(null)を使う(parseContentDisposition参照)。(#2494)
 */
function setDictValue(obj: any, key: string, value: any) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/** アップロード一時ディレクトリとして安全に使えるかを検証する。
 * シンボリックリンクへの置き換えや権限の緩和を検出するため、再利用時にも毎回確認する。 */
async function isSafeUploadDir(dir: string): Promise<boolean> {
  try {
    const stats = await fs.promises.lstat(dir)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      return false
    }
    return process.platform === 'win32' || (stats.mode & 0o777) === 0o700
  } catch {
    return false
  }
}

async function getUploadDir(): Promise<string> {
  if (uploadDirPromise !== null) {
    const uploadDir = await uploadDirPromise
    // 一時ディレクトリが外部から変更・削除されていたら作り直す
    // (条件を満たさないパス自体は他者のものの可能性があるため削除しない)
    if (await isSafeUploadDir(uploadDir)) {
      return uploadDir
    }
    uploadDirPromise = null
  }
  let uploadDir = ''
  uploadDirPromise = (async () => {
    try {
      uploadDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nako3-plugin_httpserver_upload-'))
      if (process.platform !== 'win32') {
        await fs.promises.chmod(uploadDir, 0o700)
      }
      if (!(await isSafeUploadDir(uploadDir))) {
        throw new Error('アップロード一時ディレクトリを安全に設定できません。')
      }
      return uploadDir
    } catch (err) {
      uploadDirPromise = null
      if (uploadDir !== '') {
        try { await fs.promises.rm(uploadDir, { recursive: true, force: true }) } catch {}
      }
      throw err
    }
  })()
  return await uploadDirPromise
}

export async function parseMultipart(body: Buffer, boundary: string, maxFileSize: number): Promise<{ files: any[], fields: any }> {
  const fields: any = {}
  const files: any[] = []
  const savedFilepaths: string[] = []

  try {
  const boundaryBuffer = Buffer.from('--' + boundary)
  let pos = 0
  const parts: Buffer[] = []

  while (true) {
    const nextIdx = body.indexOf(boundaryBuffer, pos)
    if (nextIdx === -1) { break }
    if (pos > 0) {
      let endPos = nextIdx
      if (body[nextIdx - 2] === 13 && body[nextIdx - 1] === 10) {
        endPos -= 2
      } else if (body[nextIdx - 1] === 10) {
        endPos -= 1
      }
      parts.push(body.subarray(pos, endPos))
    }
    pos = nextIdx + boundaryBuffer.length
  }

  for (const part of parts) {
    if (part.length === 0) { continue }
    let start = 0
    if (part[0] === 13 && part[1] === 10) { start = 2 }
    else if (part[0] === 10) { start = 1 }

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'), start)
    let bodyStart = 0
    let headerStr = ''
    if (headerEnd !== -1) {
      headerStr = part.toString('utf-8', start, headerEnd)
      bodyStart = headerEnd + 4
    } else {
      const headerEndLf = part.indexOf(Buffer.from('\n\n'), start)
      if (headerEndLf !== -1) {
        headerStr = part.toString('utf-8', start, headerEndLf)
        bodyStart = headerEndLf + 2
      }
    }

    if (bodyStart === 0) { continue }

    const partBody = part.subarray(bodyStart)
    const headers: any = Object.create(null)
    // MIMEパートヘッダの obs-fold (CRLF 1*(SP/HTAB)) を単一SPに戻してから行分割する
    const unfolded = headerStr.replace(/\r\n[ \t]+/g, ' ').replace(/\n[ \t]+/g, ' ')
    const lines = unfolded.split(/\r?\n/)
    for (const line of lines) {
      const idx = line.indexOf(':')
      if (idx !== -1) {
        const key = line.substring(0, idx).trim().toLowerCase()
        const val = line.substring(idx + 1).trim()
        headers[key] = val
      }
    }

    const contentDisposition = headers['content-disposition'] || ''
    const cdParams = parseContentDisposition(contentDisposition)
    // name* (RFC 5987) があれば優先してUTF-8デコードし、なければ name を使う。
    // quoted-string の先頭・末尾空白は値の一部なので trim しない
    let name: string | undefined
    if (cdParams['name*'] !== undefined) {
      const decoded = decodeRFC5987(cdParams['name*'])
      name = decoded !== null ? decoded : cdParams['name']
    } else {
      name = cdParams['name']
    }
    if (name !== undefined) {
      // eslint-disable-next-line no-control-regex -- fieldNameから制御文字を除去するため
      name = name.replace(/[\x00-\x1f\x7f]+/g, '')
    }
    // filename* (RFC 5987) があれば優先してUTF-8デコードする。
    // デコードできない場合は filename にフォールバックし、それもなければ空文字にする
    let filename: string
    if (cdParams['filename*'] !== undefined) {
      const decoded = decodeRFC5987(cdParams['filename*'])
      // RFC 5987として解析できたが空のときは filename へフォールバックする
      filename = (decoded !== null && decoded !== '') ? decoded : (cdParams['filename'] ?? '')
    } else {
      filename = cdParams['filename'] ?? ''
    }
    // eslint-disable-next-line no-control-regex -- 表示名から制御文字を除去するため
    filename = filename.replace(/[\x00-\x1f\x7f]+/g, '')
    // 空の filename はファイル扱いにしない(不要な一時ファイルを作らない)
    const hasFilename = filename !== ''

    if (name !== undefined) {
      if (hasFilename) {
        // 保存ファイル名は、OS非依存で / と \ の両方を区切りと見なした basename に限定する。
        // さらに Windows 禁止文字( : * ? " < > | )と制御文字を除去する(/ と \ は basename 化で消える)。
        // シェルメタ文字は fs.promises.writeFile に直接渡すため除去しない(ファイル名中の記号を可能な限り保持する)。(#2494)
        const baseName = filename.replace(/\\/g, '/').split('/').pop() || ''
        let safeFilename = baseName.replace(/[:*?"<>|]+/g, '_')
        // eslint-disable-next-line no-control-regex -- ファイル名から制御文字を除去するため
        safeFilename = safeFilename.replace(/[\x00-\x1f\x7f]+/g, '')
        // 先頭の空白と末尾の空白・ドットを除去する(先頭のドットは後続の判定で無効化する)
        safeFilename = safeFilename.replace(/^\s+/, '').replace(/[\s.]+$/, '')
        // ENAMETOOLONGを避けるためUTF-8で200バイトに制限する。拡張子は残して本体側を詰める
        if (Buffer.byteLength(safeFilename, 'utf8') > 200) {
          // ENAMETOOLONGを避けるため拡張子は残し、本体側をUTF-8で200バイト以内に詰める
          const dotIdx = safeFilename.lastIndexOf('.')
          const hasExt = dotIdx > 0
          const ext = hasExt ? safeFilename.substring(dotIdx) : ''
          const stem = hasExt ? safeFilename.substring(0, dotIdx) : safeFilename
          const maxStemBytes = 200 - Buffer.byteLength(ext, 'utf8')
          if (maxStemBytes > 0) {
            let newStem = Buffer.from(stem, 'utf8').subarray(0, maxStemBytes).toString('utf8')
            newStem = newStem.replace(/\uFFFD+$/, '')
            safeFilename = newStem + ext
          } else {
            // 拡張子だけで200バイトを超える場合は拡張子も含めて切り詰める
            safeFilename = Buffer.from(safeFilename, 'utf8').subarray(0, 200).toString('utf8')
            safeFilename = safeFilename.replace(/\uFFFD+$/, '')
          }
          // 切り詰めで末尾に空白・ドットが残る場合に備えて再除去する
          safeFilename = safeFilename.replace(/[\s.]+$/, '')
        }
        // 空のときだけプレースホルダにする。ドット始まり(.gitignore等)は
        // uniqueName の接頭辞があるため '.' / '..' にはならないのでそのまま残す
        if (safeFilename === '') {
          safeFilename = '_'
        }
        const contentType = headers['content-type'] || 'application/octet-stream'

        if (partBody.length > maxFileSize) {
          const err: any = new Error(`アップロードファイルのサイズ(${partBody.length}バイト)が上限(${maxFileSize}バイト)を超えています。`)
          err.code = 'NAKO3_UPLOAD_TOO_LARGE'
          throw err
        }
        const uploadDir = await getUploadDir()
        const uniqueName = Date.now() + '_' + Math.random().toString(36).substring(2, 8) + '_' + safeFilename
        const filepath = path.join(uploadDir, uniqueName)
        try {
          await fs.promises.writeFile(filepath, partBody, { mode: 0o600, flag: 'wx' })
          if (process.platform !== 'win32') {
            await fs.promises.chmod(filepath, 0o600)
            const stats = await fs.promises.stat(filepath)
            if ((stats.mode & 0o777) !== 0o600) {
              throw new Error('アップロードファイルの権限を安全に設定できません。')
            }
          }
        } catch (err) {
          try { await fs.promises.unlink(filepath) } catch {}
          throw err
        }
        savedFilepaths.push(filepath)

        files.push({
          fieldName: name,
          name: filename,
          path: filepath,
          size: partBody.length,
          type: contentType
        })
      } else {
        // nameが空の場合はフィールド登録しない
        if (name !== '') {
          setDictValue(fields, name, partBody.toString('utf-8'))
        } else {
          // eslint-disable-next-line no-control-regex -- ログを壊さないよう制御文字を除去してから200文字に切り詰める
          const cdLog = contentDisposition.replace(/[\x00-\x1f\x7f]+/g, '').substring(0, 200)
          console.warn(`${HTTPSERVER_LOGID} Content-Disposition の name が空のためパートを無視しました: ${cdLog}`)
        }
      }
    } else {
      // name を解決できないパート(name が無い、name* デコード失敗等)は無視するが、利用者に分かるよう警告する
      // eslint-disable-next-line no-control-regex -- ログを壊さないよう制御文字を除去してから200文字に切り詰める
      const cdLog = contentDisposition.replace(/[\x00-\x1f\x7f]+/g, '').substring(0, 200)
      console.warn(`${HTTPSERVER_LOGID} Content-Disposition に name を解決できないパートを無視しました: ${cdLog}`)
    }
  }

  return { files, fields }
  } catch (err) {
    for (const filepath of savedFilepaths) {
      try {
        await fs.promises.unlink(filepath)
      } catch {}
    }
    throw err
  }
}
