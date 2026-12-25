 
/**
 * よく使う処理をまとめたもの
 */
import { Token, NewEmptyToken } from './nako_types.mjs'
import { TokenType } from './nako_token.mjs'

/**
 * トークンの内容をデバッグ出力する関数
 * @param tokens トークンの一覧
 * @returns 文字列
 */
export function debugTokens(tokens: Token[]) {
  const result = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    const ftype = t.type
    const fvalue = t.value
    let s = `[${ftype}:${fvalue}]`
    if (ftype === fvalue) { s = ftype }
    if (ftype === 'comma') { s = ',' }
    if (ftype === 'string') { s = `"${fvalue}"` }
    if (ftype === 'number') { s = `(${fvalue})` }
    if (ftype === 'word') { s = `[word:${fvalue}]` }
    if (!result[t.line]) {
      result[t.line] = makeIndent(t.indent)
    }
    result[t.line] += s + t.josi + '|'
  }
  return result.join('\n')
}

export function makeIndent(n: number): string {
  let s = ''
  for (let i = 0; i < n; i++) {
    s += ' '
  }
  return s
}

/** templateToken の位置情報を引き継いで、新しいトークンを作る */
export function newToken(type: TokenType, value: any, templateToken: Token): Token {
  return NewEmptyToken(type, value, templateToken.indent, templateToken.line, templateToken.file)
}
