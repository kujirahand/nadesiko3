/**
 * AST の子ノードをたどるための共通処理 (#2739)
 */
import { Ast } from './nako_ast.mjs'

/** ノードの一覧から、オブジェクトでない要素を除く */
function onlyNodes (list: unknown): Ast[] {
  if (!Array.isArray(list)) { return [] }
  return list.filter((b) => b && typeof b === 'object') as Ast[]
}

/** blocks 直下の子ノードを返す */
export function getBlocks (node: Ast): Ast[] {
  return onlyNodes((node as any).blocks)
}

/**
 * blocks・index・name に含まれる子ノードをすべて返す。
 * ref_prop / let_prop の index はプロパティ名 (リテラルのキー) なので含めない。
 */
export function getChildren (node: Ast): Ast[] {
  const res = getBlocks(node)
  const n = node as any
  if (node.type !== 'ref_prop' && node.type !== 'let_prop') { res.push(...onlyNodes(n.index)) }
  if (n.name && typeof n.name === 'object') { res.push(n.name as Ast) }
  return res
}
