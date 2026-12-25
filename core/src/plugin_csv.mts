 
import { CSVOptions, createCSVOptions, parse, stringify } from './nako_csv.mjs'

interface CSVState {
  options: CSVOptions
  delimiterExplicitlySet: boolean // 『CSVオプション設定』で区切り文字を指定したか
}

/** 実行環境(sys)ごとの状態。モジュールで共有すると別インスタンスへ影響する (#2739) */
const states = new WeakMap<object, CSVState>()

function getState(sys: object): CSVState {
  let state = states.get(sys)
  if (!state) {
    state = { options: createCSVOptions(), delimiterExplicitlySet: false }
    states.set(sys, state)
  }
  return state
}

/** 区切り文字の指定がなければ『,』に戻してオプションを返す */
function getCommaOptions(sys: object): CSVOptions {
  const state = getState(sys)
  if (!state.delimiterExplicitlySet) {
    state.options.delimiter = ','
  }
  return state.options
}

const PluginCSV = {
  'meta': {
    type: 'const',
    value: {
      pluginName: 'plugin_csv', // プラグインの名前
      description: 'CSV関連の命令を提供するプラグイン', // プラグインの説明
      pluginVersion: '3.6.0', // プラグインのバージョン
      nakoRuntime: ['wnako', 'cnako', 'phpnako'], // 対象ランタイム
      nakoVersion: '3.6.0' // 要求なでしこバージョン
    }
  },
  '初期化': {
    type: 'func',
    josi: [],
    pure: true,
    fn: function(): void {
      // 基本的に初期化不要
    }
  },
  // @CSV操作
  'CSV取得': { // @CSV形式のデータstrを強制的に二次元配列に変換して返す // @CSVしゅとく
    type: 'func',
    josi: [['を', 'の', 'で']],
    pure: true,
    fn: function(str: string, sys: object): (string | number)[][] {
      return parse(str, undefined, getCommaOptions(sys))
    }
  },
  'TSV取得': { // @TSV形式のデータstrを強制的に二次元配列に変換して返す // @TSVしゅとく
    type: 'func',
    josi: [['を', 'の', 'で']],
    pure: true,
    fn: function(str: string, sys: object): (string|number)[][] {
      return parse(str, '\t', getState(sys).options)
    }
  },
  '表CSV変換': { // @二次元配列AをCSV形式に変換して返す // @ひょうCSVへんかん
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(a: string[][], sys: object): string {
      return stringify(a, undefined, undefined, getCommaOptions(sys))
    }
  },
  'CSV変換': { // @二次元配列AをCSV形式に変換して返す // @CSVへんかん
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(a: string[][], sys: object): string {
      return stringify(a, undefined, undefined, getCommaOptions(sys))
    }
  },
  '表TSV変換': { // @二次元配列AをTSV形式に変換して返す // @ひょうTSVへんかん
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(a: string[][], sys: object): string {
      return stringify(a, '\t', undefined, getState(sys).options)
    }
  },
  'TSV変換': { // @二次元配列AをTSV形式に変換して返す // @TSVへんかん
    type: 'func',
    josi: [['を']],
    pure: true,
    fn: function(a: string[][], sys: object): string {
      return stringify(a, '\t', undefined, getState(sys).options)
    }
  },
  'CSVオプション設定': { // @「CSV取得」「表CSV変換」命令のオプションOBJ{delimiter,eol,auto_convert_number}をオブジェクトで指定 // @CSVおぷしょんせってい
    type: 'func',
    josi: [['を', 'で']],
    pure: true,
    fn: function(obj: { [key: string]: unknown }, sys: object): void {
      const state = getState(sys)
      for (const key in obj) {
        const value: unknown = obj[key]
        if (key === 'delimiter' || key === '区切文字') {
          state.options.delimiter = value as string
          state.delimiterExplicitlySet = true
        } else if (key === 'eol') {
          state.options.eol = value as string
        } else if (key === 'auto_convert_number') {
          state.options.auto_convert_number = value as boolean
        }
      }
    },
    return_none: true
  }
}
export default PluginCSV
