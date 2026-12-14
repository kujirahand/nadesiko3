#!/usr/bin/env node
/**
 * コマンドライン版のなでしこ3
 */
import { CNako3 } from './cnako3mod.mjs'

// メイン
(async() => {
  const cnako3: CNako3 = new CNako3()
  try {
    await cnako3.execCommand()
  } catch (err: unknown) {
    // 何かしらのエラーがあればコンソールに返す
    // ここで出るエラーは致命的なエラー
    console.error('[cnako3のエラー]', err)
    // 終了コードを非0にする #2499
    process.exitCode = 1
  }
})()
