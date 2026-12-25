/**
 * html_util のテスト (#2739)
 */
import { describe, it } from 'node:test'
import assert from 'assert'
import { escapeHTML, escapeHTMLText } from '../src/html_util.mjs'

describe('html_util_test', () => {
  it('テキスト向けは引用符を置き換えない', () => {
    assert.strictEqual(escapeHTMLText('<a b="1" c=\'&\'>'), '&lt;a b="1" c=\'&amp;\'&gt;')
  })

  it('引用符も置き換える', () => {
    assert.strictEqual(escapeHTML('<"\'&>'), '&lt;&quot;&#039;&amp;&gt;')
  })

  it('引用符の置き換え先を指定できる', () => {
    assert.strictEqual(escapeHTML('"\'', '&#34;', '&#39;'), '&#34;&#39;')
  })
})
