/**
 * httpserver_multipart の直接テスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import fs from 'node:fs'
import { MULTIPART_BOUNDARY_RE, parseContentDisposition, parseMultipart } from '../../src/httpserver_multipart.mjs'

const makeBody = (parts) => Buffer.from(parts.map((p) => `--XX\r\n${p}\r\n`).join('') + '--XX--\r\n')

describe('httpserver_multipart_test', () => {
  it('boundary の文法を検査する', () => {
    assert.ok(MULTIPART_BOUNDARY_RE.test('----abc123'))
    assert.ok(!MULTIPART_BOUNDARY_RE.test(''))
    assert.ok(!MULTIPART_BOUNDARY_RE.test('abc '))
  })

  it('パラメータを解析する。strict では区切りのない断片以降を無視する', () => {
    assert.strictEqual(parseContentDisposition('form-data; name="a;b"').name, 'a;b')
    assert.strictEqual(parseContentDisposition('multipart/form-data; x="1" boundary=XX', true).boundary, undefined)
  })

  it('テキスト項目とファイルを分けて返す', async () => {
    const body = makeBody([
      'Content-Disposition: form-data; name="title"\r\n\r\nこんにちは',
      'Content-Disposition: form-data; name="up"; filename="../a.txt"\r\n\r\nDATA'
    ])
    const { fields, files } = await parseMultipart(body, 'XX', 100)
    try {
      assert.strictEqual(fields.title, 'こんにちは')
      assert.strictEqual(files.length, 1)
      assert.strictEqual(files[0].fieldName, 'up')
      assert.ok(files[0].path.endsWith('_a.txt'))
      assert.strictEqual(fs.readFileSync(files[0].path, 'utf-8'), 'DATA')
    } finally {
      for (const f of files) { fs.rmSync(f.path, { force: true }) }
    }
  })

  it('上限を超えるファイルはエラーになる', async () => {
    const body = makeBody(['Content-Disposition: form-data; name="up"; filename="a.txt"\r\n\r\nDATA'])
    await assert.rejects(parseMultipart(body, 'XX', 3), { code: 'NAKO3_UPLOAD_TOO_LARGE' })
  })
})
