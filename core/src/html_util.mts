/**
 * HTMLエスケープの共通処理 (#2739)
 */

/** テキスト部分向け。『&』『<』『>』だけを置き換える。 */
export function escapeHTMLText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * 属性値にも使える形。引用符も置き換える。
 * 引用符の実体参照は呼び出し元ごとに異なる表記を使っていたので、指定できるようにしている。
 * @param text 対象の文字列
 * @param quot 『"』の置き換え先
 * @param apos 『'』の置き換え先
 */
export function escapeHTML(text: string, quot = '&quot;', apos = '&#039;'): string {
  return escapeHTMLText(text)
    .replace(/"/g, quot)
    .replace(/'/g, apos)
}
