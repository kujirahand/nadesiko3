# gonako --- なでしこ3 Go言語版 設計メモ

なぜ作るのか、何を作らないのかは **Issue [#2448](https://github.com/kujirahand/nadesiko3/issues/2448)** に書いてあります。
実装は別リポジトリ **[kujirahand/nadesiko3go](https://github.com/kujirahand/nadesiko3go)** で進めています。
このドキュメントは、両リポジトリにまたがる**ファイル構成・データ形式・設計判断**を扱う総覧です。

> **現在の状況（2026-12-01時点）**
> 当初は設計メモでしたが、Go版はすでに実用段階に入っています。
> `nadesiko3go` のバージョンは **3.8.13**（なでしこ言語バージョン 3.8.2、`internal/version/version.go` が定義元）で、
> 後述の段階0〜10はすべて実装済みです。CUI版・GUI版・単一ファイル梱包・Goコード生成に加え、
> 当初の計画になかった軽量CUI版（`gonako-cui`）と WebAssembly版（`gonako-wasm`）も追加されています。
> 個別の設計・運用の最新情報は Go側リポジトリのドキュメントが正です。本書と食い違う場合は Go側を優先してください。
>
> - Go側の構成・作業ルール: `nadesiko3go/AGENTS.md`
> - 互換性・文字列・fixture: `nadesiko3go/docs/compat.md`
> - 本家との差異一覧: `nadesiko3go/docs/differences.md`
> - GUI版: `nadesiko3go/docs/gonako-gui.md` / `docs/gonako-gui-editor.md`
> - Goコード生成: `nadesiko3go/docs/gogen.md`
> - 単一ファイル梱包: `nadesiko3go/docs/package.md` / `docs/bundle-resources.md`
> - WebAssembly版: `nadesiko3go/docs/wasm.md`
> - 値モデル・Host API: `nadesiko3go/docs/value.md`
> - AST・IR・VM: `nadesiko3go/docs/parser.md` / `docs/vm.md`

前提だけ再掲します。

- 目的は速度ではなく**配布性**。インストール不要のCUI版・GUI版を得る
- **現行のTypeScript版が公式実装**。Go版は置き換えではなく追加のバックエンド
- ブラウザ版（`wnako3`）は本家では altJS 方式を継続する。Go版でも追加で
  コア機能だけの WebAssembly版（`gonako-wasm`）を用意するが、`wnako3` の置き換えではない（→ 11節・16節）
- **互換性を保証する範囲は `plugin_system` のみ**
- **文字列はGoネイティブ（UTF-8 / rune基準）**。UTF-16互換層は作らない（→ 5節）
- **プログラムとリソースを1ファイルに梱包して配布できる**

---

## 1. 差分fixture

コードより先に「何が同じなら正しいのか」を固定します。これは**本リポジトリ側に実装済み**です。

```text
core/test/fixtures/compat/
  SPEC.md              データ形式の仕様（言語非依存）
  cases/*.json         ケース定義（人が書く）。01_literal 〜 11_regexp の11グループ
  expected/*.json      期待値。TypeScript版から自動生成
  compat_case.mjs      読み込み・実行・値の正規化
  make_compat_golden.mjs   期待値を生成する
  check_compat.mjs     別実装の結果と突き合わせ、通過率を出す
core/test/compat_fixture_test.mjs   期待値が勝手に変わらないことを守る回帰テスト
```

Go版から見た使い方は次のとおりです。

```bash
# 1. ケースを読み、1件ずつ実行して SPEC.md の形式でJSONに書き出す（Go側の仕事）
gonako compat run --cases ./testdata/compat/cases --out ./out

# 2. 通過率を見る（なでしこ3リポジトリ側のツール）
(cd nadesiko3 && npm run compat:check -- /path/to/out)
```

分母は、ケース総数から `unsupported` と `intentionalDiff` を引いた集計対象の件数です。
ケースを足せばこの数は動きます。通過率の具体的な数字は時点によって変わるため、
ここには固定値を書きません。最新の内訳は Go側で `compat run` を実行して確認してください。

**この通過率が、開発中の進捗指標になりました。** 実装 → 実行 → 通過率、
という短いループが回るので、コーディングエージェントに任せられる形になります。

あわせて、命令の実装漏れは次のコマンドで確認できます。

```bash
# 本家の command_list.json と Go版のレジストリを命令名で比較する
gonako compat commands
```

2026-11-30時点では、`plugin_system` の未実装は見かけ上の1件（`終`。実体は `nodelib` で実装済み）だけでした。
詳細は `nadesiko3go/docs/differences.md` の6節を参照してください。

### fixtureをGo側リポジトリへ持っていく方法

`cases/` と `expected/` は、Go側の `scripts/sync-compat-fixtures.sh` でコピーし、
コピー元のコミットハッシュを `testdata/compat/SOURCE` に記録します。
`cases/` と `expected/` の片方だけを手作業で更新してはいけません。

なでしこ3側で期待値を作り直したら、Go側で同期し直して通過率の変化を見ます。

---

## 2. リポジトリ構成

Go版は **[kujirahand/nadesiko3go](https://github.com/kujirahand/nadesiko3go)** で管理します。
別リポジトリにする理由は次の3つです。

- Goモジュールのバージョンとnpmパッケージのバージョンは別々に進む
- CIのマトリクス（OS × Goバージョン）が本リポジトリのCIと混ざらない
- リリース成果物（各OS向けバイナリ）の配布経路が違う

ただし**差分fixtureは本リポジトリを正**とし、Go側は同期したコピーと
コピー元コミットを持ちます。

Go側の配布は、ワンライナーインストーラー（`https://nadesi.com/install/gonako`）と
Homebrew（`brew tap kujirahand/nadesiko3`、`gonako` / `--cask gonako-gui`）でも行っています。
手順は Go側 `README.md` を参照してください。

---

## 3. パッケージ構成

現在の構成は次のとおりです。最新の正は Go側 `AGENTS.md` の「リポジトリのプロジェクト構成」です。

```text
nadesiko3go/
├── go.mod                 Go 1.26 系。GUIは third_party/webview_go への replace あり
├── cmd/
│   ├── gonako/            CUI本体（フル機能）。実行・build・gengo・doc・doctest・lint・format・compat・install 等のサブコマンド
│   ├── gonako-cui/        軽量CUI版。標準コア＋SQLiteのみに絞った別バイナリ（8MB台）
│   ├── gonako-wasm/       ブラウザ向けWebAssembly版（コア機能のみ）。→ docs/wasm.md
│   └── gonako-gui/        GUI版（webview_go）。→ 11節
│       └── ui/            埋め込みUI（//go:embed）
│           ├── bundled/   梱包アプリの実行画面（HTML/CSS/JS）
│           └── wnako3/    本家ブラウザ版（wnako3.js等）。scripts/copy-nadesiko3.sh で取り込む
├── internal/
│   ├── prepare/           前処理（全角記号の正規化など。nako_prepare 相当）
│   ├── lexer/             字句解析（nako_lexer 相当）
│   │   └── josi/          助詞リスト（nako_josi_list 相当）
│   ├── indent/            インデント構文の変換（nako_indent 相当）
│   ├── dncl/              DNCL変換（nako_from_dncl 相当）
│   ├── parser/            構文解析。ASTを作る（nako_parser3 相当）
│   ├── ast/               AST定義
│   ├── ir/                直列化可能IR。バージョン付き。★境界（現行バージョンは8）
│   ├── compiler/          AST → IR。定数畳み込み・peephole最適化を含む
│   ├── vm/                IR（バイトコード） → 実行
│   ├── value/             値モデル。★言語の心臓部
│   │   └── text/          文字列のrune基準ヘルパ
│   ├── ops/               VMから切り出した演算子処理
│   ├── re/                正規表現エンジンの抽象（現行は標準 regexp / RE2）
│   ├── event/             イベントキュー。非同期の実行順を決定的にする
│   ├── errs/              エラー型・文面・ソース位置
│   ├── host/              Host API定義。VMと標準命令の境界
│   ├── stdlib/            plugin_system 相当。★互換保証の対象
│   │                      （system.go / string.go / array.go / dict.go / math.go /
│   │                        datetime.go / json.go / regexp.go など、ファイル分割）
│   ├── nodelib/           plugin_node 相当。ファイル・OS・プロセス・ネットワーク・ZIP・暗号化・クリップボード等
│   ├── csvlib/            plugin_csv 相当
│   ├── mathlib/           plugin_math 相当
│   ├── inilib/            INIファイル処理
│   ├── tomllib/           TOML処理
│   ├── sqlitelib/         SQLite命令（modernc.org/sqlite、pure Go）。整数ハンドルで管理
│   ├── officelib/         表計算（Excelブック等）作成（xuri/excelize）。段階9
│   ├── pdflib/            PDF作成（go-pdf/fpdf）。段階9
│   ├── imagelib/          ラスタ画像生成・スクリーンショット。段階9
│   ├── guilib/            GUI版向け。WebViewウィンドウ・キャンバス・ダイアログ等の命令
│   ├── bundle/            単一ファイル梱包。リソースの仮想ファイルシステム
│   ├── gogen/             Goソース生成バックエンド（段階10）。実装済み。→ 12節
│   ├── format/            コード整形（gonako format / GUIの自動整形）
│   ├── editorlint/        エディタ向け構文チェック
│   ├── commanddoc/        命令一覧の埋め込みと検索（gonako doc）
│   ├── commanddiff/       本家との命令差分（compat commands）
│   ├── compat/            差分fixtureの実行と結果出力
│   ├── doctest/           マニュアルのDocTest実行
│   ├── wasmrt/            WebAssembly版のHost実装と命令の組み合わせ
│   ├── safepath/ deskutil/ cliopt/ version/ ほか補助パッケージ
├── pkg/
│   ├── runtime/           gogenが生成したGoソースの唯一の依存先（公開ファサード）。→ 12節
│   └── nako3package/      ランタイムへ埋め込むなでしこパッケージ（go:embed）。→ 16節
├── third_party/
│   └── webview_go/        GUIで使う webview_go のフォーク（go.mod の replace 先）
├── testdata/
│   └── compat/            本リポジトリから同期した cases/、expected/、SOURCE
├── scripts/
│   ├── sync-compat-fixtures.sh
│   └── copy-nadesiko3.sh  本家の release/*.js（無ければ jsDelivr）を gonako-gui へ取り込む
└── docs/                  compat / differences / gonako-gui / gogen / package / wasm 等
```

`internal/` に置くのは、外部から不用意に依存されないようにするためです。
公開APIが必要な部分だけ `pkg/` へ昇格させています（現行は `pkg/runtime` と `pkg/nako3package`）。

**`stdlib/` と `nodelib/` を分けているのが要点**です。前者だけが互換保証の対象で、
後者はGoらしく再設計してよい領域です。混ぜると保証範囲が曖昧になります。
`sqlitelib/` も外部プラグイン相当なので互換保証の対象外ですが、命令名・助詞・
戻り値は `nadesiko3-sqlite3` に合わせます。

`re/` と `stdlib/regexp.go` も役割が違います。`re/` は正規表現エンジンの抽象、
`stdlib/regexp.go` は `正規表現マッチ` などのなでしこ命令を実装します。
前者は互換保証の対象外、後者は対象です。

---

## 4. 値モデル

なでしこの値はJavaScriptの値です。ここを最初に決めないと全部が揺れます。
詳細は Go側 `docs/value.md` が正です。

```go
// internal/value
type Kind uint8

const (
    KindUndefined Kind = iota
    KindNull            // なでしこの「空」
    KindBool
    KindNumber          // float64。JSのnumberと同じ
    KindString          // Goネイティブの文字列(UTF-8)
    KindArray
    KindDict            // 挿入順を保持する
    KindFunc
)

type Value struct {
    data unsafe.Pointer // 文字列・配列・辞書・関数で共用。GC追跡対象
    num  float64        // 数値・真偽値
    aux  uintptr        // 文字列のUTF-8バイト長
    kind Kind
}
```

64bit環境では32バイトです。文字列は `data` にバッキング配列へのポインタ、
`aux` にバイト長を持たせ、`unsafe.String` で再構築します。
`data` を `uintptr` にしてはいけません。`unsafe.Pointer` のまま保持することで
参照先がGCの追跡対象になります。当初の案（`str string` / `arr *Array` 等を別々に持つ形）からは変わっています。

決めておくこと。

- **数値は `float64` 一本**。整数型を別に持つとJSとの差が出る。
  `9007199254740993` が `9007199254740992` になるのも含めて互換。
  ただし非半整数指数のべき乗（`x^3.14` など）ではJSと1ulp差が出る場合があり、
  意図的差異として許容しています（整数・半整数指数は `math/big` で完全一致させています。
  詳細は Go側 `docs/differences.md` の2節）
- **文字列はGoネイティブ（UTF-8）**。UTF-16互換層は作らない（→ 5節）
- **辞書は挿入順を保持**する。Goの `map` は順序を保証しないので、
  `map[string]*Value` に加えてキーの順序を保つスライスを持つ
- 配列は**疎（穴あき）になりうる**。`A=[1]` に `A[3]=9` を代入したときの
  中間要素は `undefined` であって `null` ではない
- **添字アクセス**は本家 #2590 / #2599 に合わせます。文字列 `S[0]` はrune単位で1文字、
  負の位置は末尾から数え、範囲外は `undefined`。範囲オブジェクトを添字にすると
  末尾を含まないスライスを返します（→ Go側 `docs/value.md`）
- 暗黙の型変換（`0` と `"0"` の比較、`+` が加算か連結か）は
  **JSの規則をそのまま移植**する。ここは自分で考えず、差分fixtureに従う
- **日時に専用の値型を作らない**。`plugin_system_datetime` は日時を文字列、
  `システム時間` をUNIX秒の数値として扱うため、`stdlib/datetime.go` は文字列と
  数値の変換として実装する
- **多倍長整数はサポートしない**。必要になった時点で `KindBigInt` を追加する（→ 15節）

クロージャは値のコピーではなく共有セル（`internal/value` の `Cell`）を捕捉します。
外側の変数を無名関数が更新すると、次回呼び出しにも残ります。

---

## 5. 文字列 --- Goネイティブ（UTF-8 / rune基準）

**Go版の文字列はGoの `string`（UTF-8）をそのまま使い、UTF-16互換層は作りません。**

当初はUTF-16互換層が必要だと考えていましたが、現行のTypeScript版を調べたところ、
`core/src/plugin_system_string.mts` の主な文字列命令は `Array.from`、
`String.fromCodePoint`、`codePointAt` などを使い、サロゲートペアを考慮しています。
さらに #2449 で残っていた長さ・桁数の不整合も修正され、Goのrune基準と一致しました。

実測で確認した対応状況です（`"𩸽あ"` などで検証）。

| 命令 | TS版 | Go版(rune基準) | |
|---|---|---|---|
| `文字数` / `文字抜出` / `文字左部分` / `文字右部分` | コードポイント単位 | 同じ | ○ 一致 |
| `文字検索` / `何文字目` / `文字挿入` / `文字削除` | コードポイント単位 | 同じ | ○ 一致 |
| `文字列分解` | コードポイント単位 | 同じ | ○ 一致 |
| `置換` / `単置換` / `出現回数` | 部分文字列単位 | 同じ | ○ 一致 |
| `ASC` / `CHR` | コードポイント値 | 同じ | ○ 一致 |
| `配列要素数` / `要素数` / `LEN` | コードポイント単位 | 同じ | ○ 一致（#2449） |
| `ゼロ埋` / `空白埋` | コードポイント単位 | 同じ | ○ 一致（#2449） |
| ZWJ絵文字 `"👨‍👩‍👦"` の `文字数` | 5 | 5 | ○ 一致 |

### 一致しない1点

現時点で確認済みの意図的差異は、**次の1つだけ**です。
差分fixtureで `intentionalDiff` を付けて集計から外してあります。

| 箇所 | TS版 | Go版 | 備考 |
|---|---|---|---|
| 正規表現の `.` など | サロゲートを2文字扱い | 1文字扱い | JSは `u` フラグなしのため |

これは**サロゲートペア（BMP外の文字）を含む文字列に限った話**で、
日本語の常用範囲・絵文字の`文字数`では差が出ません。

かつて意図的差異だった**文字列の添字アクセス `A[0]`** は、本家 #2590 で
コードポイント単位に揃い、現在は一致します。そのため意図的差異は当初の2点から1点に減りました。

> **「1つ」は現時点の調査結果であり、証明ではありません。**
> TS版には `.length` / `split('')` などUTF-16依存が残っていることがあります。
> 新しい依存が見つかったら、まず本家側を修正してサロゲートペアのケースを
> fixtureに足し、Go版はrune基準のまま追随します。`intentionalDiff` を増やすのは最後の手段です。

> **文字コード変換（`ASC`/`CHR`）で差が出るのでは、という懸念について。**
> ここは逆に**既に一致しています。** TS版が `codePointAt` / `fromCodePoint` を
> 使っているため、`("𩸽"のASC)` は `171581`（コードポイント値）を返します。
> UTF-16のコードユニット値（`0xD867`）ではありません。

### 実装上の注意

Goの `string` は**UTF-8バイト列**なので、`len(s)` はバイト数、
`s[i]` はバイトを返します。なでしこの命令では `internal/value/text` の
rune基準ヘルパを使ってください。

**`len()` と `s[i]` を直接使わない**ことを、コードレビューの観点に入れてください。
ここを間違えると、日本語を含むほぼ全ての文字列でバグります。

詳細は Go側 `docs/compat.md` の2節と `docs/differences.md` の3節を参照してください。

## 6. IR --- 最重要の設計境界

現行のASTは `meta` に実際のJS関数（`FuncListItem.fn`）を持つため直列化できません。
Go版では**バージョン付きの直列化可能IR**を新規に定義しました。
詳細は Go側 `docs/parser.md` と `docs/vm.md` が正です。

```go
// internal/ir（現行・抜粋）
const CurrentVersion = 8  // v2でスーパー命令、v3でInstをint32化、以降も拡張

type Program struct {
    Version      int          // IRのバージョン
    Consts       []Const      // 定数プール
    Funcs        []Func       // 関数（無名関数を含む）
    Main         int          // エントリのFuncインデックス
    Globals      []string     // グローバルスロットの名前
    ConstGlobals []int        // 定数のグローバルスロット
    Sources      []SourceFile // ソースファイル
    Positions    []SourcePos  // 命令から参照するソース位置
}

type Func struct {
    Name        string
    Params      []Param    // 助詞を含む。引数のスロット番号も持つ
    NumVars     int
    ConstVars   []int      // 定数のローカルスロット
    Captures    []Capture  // 外側の変数の捕捉（クロージャ）
    MaxStack    int        // 検証時に再計算して一致を確認する
    Code        []Inst
    Async       bool       // 効果情報
    Pure        bool
}

type Inst struct {
    Op      Op
    A, B, C int32  // Cはpeepholeの融合命令（スーパー命令）専用
    Pos     int32  // Positionsのインデックス
}
```

当初の案（`Inst{A, B int}`、`Program` に Globals / Captures 等がない形）からは拡張されています。
`Inst` は int32 化で20バイトになり、キャッシュ効率も上がっています。

VMは**値スタック方式**とし、ローカル変数は `Func.NumVars` 個のスロット配列で
持ちます。可変長のオペランドは、個数を `B`、実体をスタックに積む規約にします。

守ること。

- **命令は名前ではなくIDで参照**する（`stdlib` の関数テーブルの添字）。
  そのため gogen では、コンパイル時と実行時のレジストリ構成が完全に一致することが絶対条件です（→ 12節）
- `Async` / `Pure` などの**効果情報をIRに持たせる**。VMもGoコード生成も両方使う
- **ソース位置を必ず持つ。** `Inst.Pos` から `SourcePos`、さらに `SourceFile` を
  参照してファイル名と行を復元する。エラー文面の行番号が互換対象なので落とせない
- IRのバージョンを上げたら、古いバイトコードは読めないと明示的に拒否する

**IRからGoソースを生成できる粒度に保つ**ことを、設計レビューの観点に入れます（→ 12節）。
peephole最適化で `Load+Load+Binary` を `OpBinaryAt` 等のスーパー命令に融合していますが、
VM・検証器・gogen の3か所に同じ命令を揃えることが条件です。

---

## 7. Host API

VMと外界の境界です。**Goのポインタやmapを直接公開しません。**

```go
// internal/host
type Host interface {
    Print(s string)                       // 『表示』の出力先
    Now() time.Time                       // 日時（テストで固定できるように）
    Env() Env                             // ファイル・OS・プロセス・ネットワーク
    Timer() Timer                         // イベントキューへの登録
}
```

CUI版は `os` / `net` / `io` を、GUI版はWebViewへの橋渡しを、
差分fixture実行時は**出力を集めるだけの実装**を、WebAssembly版は
`internal/wasmrt` のHost実装を差します。
外部境界では整数handleと明示的なValue APIを使い、GC境界を跨がせません。

---

## 8. 非同期とイベントキュー

**goroutineの実行順を仕様にしません。** 専用のイベントキューを1本持ち、
そこに積まれた順・時刻順にシングルスレッドで回します。詳細は Go側 `docs/event-que.md` が正です。

```go
// internal/event
type Loop struct { ... }
func (l *Loop) Post(at time.Time, fn func()) TimerID  // 秒後・秒毎
func (l *Loop) Cancel(id TimerID)                     // タイマー停止
func (l *Loop) Run()                                  // 空になるまで回す
```

`Run()` は実時間を待たず、キュー内で最も早い時刻まで**仮想時刻を進めて**
コールバックを実行します。同じ時刻なら `Post` した順に実行します。
`Host.Now()` もこの仮想時刻を返すことで、非同期fixtureを高速かつ決定的にします。
CUI実行時は実時刻で初期化されますが、待ちの進め方は同じ仕組みです。

差分fixtureの `10_async` グループが、この実行順を固定しています
（`秒後` のコールバックが本体より後に動く、待ち時間の短いものが先に動く、など）。
goroutineを使ってもよいのは、**観測可能な順序に影響しない範囲**だけです。

`強制終了時`（SIGINT）も、受信チャネルで保持し `PostExternal` の外部イベントとして
VMの基本ブロック境界で確認する形で、このキューに統合されています。

システム特殊変数（`対象`・`対象キー`・`回数`）は、当初のローカル管理案ではなく、
本家の挙動に合わせて**プログラム全体（グローバル）で共有**する仕様に統一しました。

---

## 9. エラー

エラーの**種類・行番号・文面**が互換対象です。

```go
// internal/errs
type Kind int   // Lexer / Syntax / Runtime

type NakoError struct {
    Kind Kind
    File string
    Line int      // 0起点。文面では +1 して「N行目」と出す
    Msg  string
}

func (e *NakoError) Error() string   // "[実行時エラー]main.nako3(1行目): ..."
```

`compat run` の `error.type` はTypeScript版のクラス名に合わせます。

| `Kind` | `error.type` | `Error()` の接頭辞 |
|---|---|---|
| `Lexer` | `NakoLexerError` | `[字句解析エラー]` |
| `Syntax` | `NakoSyntaxError` | `[文法エラー]` |
| `Runtime` | `NakoRuntimeError` | `[実行時エラー]` |

`Msg` は複数行になりうるため、1行に限定しません。

差分fixtureの `09_error` グループが、この文面をそのまま固定しています。
文面の日本語は現行TS版からの**逐語移植**であり、Go版で言い回しを改善しないでください。

---

## 10. 単一ファイル梱包

なでしこ1で好評だった「作ったものをそのまま渡せる」を取り戻す部分です。**実装済み**です。
運用手順は Go側 `docs/bundle-resources.md`、設計は `docs/package.md` が正です。

```bash
gonako build かんたんゲーム.nako3 --resource ./images --out かんたんゲーム
# 主なオプション: --out / --resource DIR / --runtime PATH / --list / --include-symlink
gonako build --list かんたんゲーム   # 同梱リソースの確認
```

構成はシンプルに、**ランタイム本体の末尾にペイロードを追記**する方式です。

```text
[ gonako ランタイム本体 (通常のGoバイナリ) ][ ペイロード (ZIP) ][ フッタ (マジック GONAKOBUNDLE1 + 長さ) ]
```

- ペイロードは `IR（program.ir.json） + リソース` をまとめたzip。
  `manifest.json` でアプリの種類（`nako3` / `html`）を持ち、GUI版で固めたHTMLアプリも扱える
- 起動時に自分自身（`os.Executable()`）の末尾を読み、フッタがあれば同梱モードで動く
- リソースは `internal/bundle` の仮想ファイルシステム越しに見せ、
  **なでしこ側からは通常のファイル読み込み命令と同じ書き方**でアクセスできる。
  書き込み命令は同梱側ではなく実ファイルシステムへ書く
- 開発中（同梱なし）は実ファイルを読むので、書き換えなしで同じコードが動く
- リソースフォルダの外を指すシンボリックリンクは、既定ではエラーで拒否する。
  意図的に取り込むときだけ `--include-symlink` を指定する

クロスコンパイルは `GOOS` / `GOARCH` を指定してランタイム本体を用意しておき、
`--runtime` で土台を指定してペイロードを追記するだけなので、**固める側にGoツールチェインが要りません**。

> **署名についての注意（当初の記述を訂正します）**
> 実機で確認した結果、**末尾追記しても macOS の ad-hoc 署名は壊れません**。
> 署名が守る範囲は CodeDirectory の `codeLimit` までで、その後ろは対象外です。
> 逆に、追記済みのファイルを `codesign --force --sign -` し直すと
> `main executable failed strict validation` で拒否され、起動できなくなります。
> **署名には触らない**のが正解です。Windowsも同様に、PEローダは末尾の余分なデータを見ません。
> 詳細は Go側 `docs/package.md` の「署名まわり」を参照してください。

GUI版（`gonako-gui build`）で固めた場合は、土台が GUI ランタイムになるため
成果物はGUIアプリとして起動します（→ 11節）。

---

## 11. GUI版（webview_go）--- Wailsは使っていない

**結論: Wailsは採用しませんでした。** 当初は「OSのWebViewを使う」という理由で
Wailsを候補にしましたが、実際に採用したのは軽量な **`webview_go`** です。

日本語入力（IME）が死活問題なので、OSネイティブのWebViewを使う点は当初どおりです。

| OS | WebView |
|---|---|
| macOS | WKWebView |
| Windows | WebView2 |
| Linux | WebKitGTK 4.0 または 4.1（ビルド時に自動選択。`scripts/webkit-gtk-tag.sh` / `scripts/go-gui.sh`） |

- ライブラリは `github.com/webview/webview_go` の**フォークを `third_party/webview_go/` に同梱**し、
  `go.mod` の `replace` でそちらを使います。Wailsのようなフレームワークや Electron / Node.js への依存はありません
- cgoでOSのWebViewをリンクするため、GUI版だけ追加の開発ライブラリが要ります
  （Linux: GCC・pkg-config・GTK 3・WebKitGTK、macOS: Xcodeコマンドラインツール、
  Windows: MSYS2のGCC。詳細は Go側 `docs/build-gonako-gui.md`）
- 言語本体（`internal/vm`・`internal/host` など）はCUI版と共有します。
  GUI固有の命令は `internal/guilib`（ウィンドウ・キャンバス・ダイアログ等）に分けています

### gonako-gui の2つの役割

詳細は Go側 `docs/gonako-gui.md` と `docs/gonako-gui-editor.md` が正です。

1. **内蔵Webエディタ（開発環境）**
   引数なしで `gonako-gui` を起動すると、`cmd/gonako-gui/ui/` を `//go:embed` で
   埋め込んだWebエディタが開きます。プログラムの編集・実行、命令一覧・ひな形の検索、
   ファイル管理、シンタックスハイライト（IME変換中は色分けを止める等の配慮を含む）、
   テーマ切替（ライト／ダーク／自動）、自動整形、「フォルダを実行ファイルに変換」、
   「Go言語でビルド」（gogen連携、→ 12節）ができます。
   設定は `~/.config/gonako-gui/settings.json` に保存します。

2. **WebViewアプリケーション実行ランタイム**
   HTMLフォルダ／HTMLファイル／URLを直接開くほか、同梱（バンドル）された
   HTMLアプリやなでしこプログラムの実行基盤にもなります（→ 10節）。
   主な引数は `-dir` / `-url` / `-title` / `-width` / `-height` / `-theme` / `-debug` です。
   GUIプログラムをエディタを開かずに動かすときは `gonako-gui run <ファイル>` を使います。

CUI版と共通のサブコマンド（`run` / `edit` / `doc` / `doctest` / `lint` / `format` /
`build` / `gengo` / `install` / `compat` / `version` 等）も `gonako-gui` から使えます。

### wnako3との連携

本家のブラウザ版（`wnako3.js`・タートルグラフィックス等）を `cmd/gonako-gui/ui/wnako3/` に同梱し、
WebViewの Bind 経由で wnako3 から Go側の命令を呼べるようにしています（`docs/wnako3-bridge.md`）。
`ui/wnako3/` は `just copy-nadesiko3`（`scripts/copy-nadesiko3.sh`）で本家から取り込んで更新します。
つまり「UIはブラウザ版の資産を流用できる」という当初の見込みは、フレームワーク経由ではなく
この同梱＋ブリッジという形で実現しました。

サンプルも同梱されています（`cmd/gonako-gui/ui/samples/`。入門・Excel・PDF・画像・
GUIフォーム・ダイアログ・DOM・キャンバス・ゲーム4本など）。

---

## 12. Goコード生成バックエンド（gogen）

速度が必要な場面のための追加バックエンドです（#2448 参照）。**実装済み**です。
使い方は Go側 `docs/gogen.md` が正です。

```text
IR ──► internal/gogen ──► Goソース ──► go build ──► ネイティブ実行ファイル

# 使い方
gonako gengo hello.nako3 --out hello.go   # GUIエディタの「Go言語でビルド」からも実行できる
```

JS生成と違い、**標準命令の実装を二重に持つ必要がありません。**
`internal/gogen` が生成するのは制御フローだけで、値の演算・添字アクセス・命令呼び出しなどの
意味論は `internal/vm` に委譲します。型推論による非ボックス化や大域変数の昇格といった最適化も入っています。

ただしリポジトリ外に生成したGoコードは、Goの可視性規則により
`internal/stdlib` を直接 `import` できません。最小限の公開ファサードを
`pkg/runtime` に設け、生成コードはそこだけに依存します。

- Goツールチェインが要るのは**作る側だけ**。受け取る側は実行ファイルを動かすだけ
- プラグイン構成は `--plugins` で指定します（既定は
  `nodelib,csvlib,mathlib,tomllib,sqlitelib,officelib,pdflib,imagelib`）。
  **コンパイル時のレジストリと生成コードが実行時に組み立てるレジストリが一致しないと、
  別の命令が黙って呼ばれます。** 構成を変えるときは生成し直してください
- **対応していないもの: 非同期関数**。検出すると理由付きのエラーで変換を止めます。
  そのプログラムはVMバックエンド（`gonako run` 等）で実行してください
- 差分fixtureを「TS版 / Go VM / Go生成コード」で回し、結果の一致を確認する方針は維持しています

---

## 13. 実装手順と現在の進捗

各段階の完了条件を**差分fixtureの通過率**で定義しました。**段階0〜10はすべて完了しています。**

| 段階 | 内容 | 状態 |
|---|---|---|
| 0 | fixtureのGo側同期、`value` / `text` / `ir` / `host` の定義、`compat run` の器 | ✅ 完了 |
| 1 | `prepare` / `lexer` / `parser`。ASTまで | ✅ 完了 |
| 2 | `compiler`（AST→IR）と `vm`。`stdlib` の中核（表示・演算・変数・制御構文） | ✅ 完了 |
| 3 | `stdlib` の残り（文字列・配列・辞書・数学・日時・JSON）と `errs` | ✅ 完了 |
| 4 | `re` / `stdlib/regexp.go`（RE2の範囲） | ✅ 完了（後方参照・先読みは非対応のまま。→ 15節） |
| 5 | `event` と非同期命令 | ✅ 完了 |
| 6 | `nodelib`。CUI版の完成 | ✅ 完了 |
| 7 | `bundle`。プログラムとリソースの単一ファイル梱包 | ✅ 完了（→ 10節） |
| 8 | GUI版 | ✅ 完了。**Wailsではなく webview_go で実装**（→ 11節） |
| 9 | オフィス処理・PDF作成・画像生成 | ✅ 完了。`officelib`（Excel）・`pdflib`（PDF）・`imagelib`（画像）に加え `sqlitelib`（SQLite）も実装 |
| 10 | `gogen`。Goコード生成バックエンド | ✅ 完了（非同期関数は対象外。→ 12節） |

**段階6で単体の価値が出て**（インストール不要のCUI版）、
**段階7で当初の目的が達成されました**（作ったものをそのまま渡せる）。

### 当初の計画になかった追加

- **軽量CUI版 `gonako-cui`**: 標準コア＋SQLiteのみに絞った別バイナリ（8MB台）。`doc` 等の一部サブコマンドは持たない
- **WebAssembly版 `gonako-wasm`**: → 16節
- **サブコマンドの拡充**: `gonako` / `gonako-gui` 共通で `doc`（命令・マニュアル検索、オフライン可）・
  `doctest`・`lint`・`format`（自動整形、コロン記法化を含む）・`install` が使える
- **なでしこパッケージ（gonako-package）**: → 16節
- **動的実行・デバッグ命令**: 『ナデシコ』『ナデシコ続』『__DEBUG』等を実装（本家との細かな差異は Go側 `docs/differences.md` の6節）

### 進め方（開発時の記録）

1. まず落ちているケースを1つ選ぶ
2. 通すために必要な最小の実装を書く
3. `compat run` して通過率を見る
4. 下がっていないことを確認して次へ

順番に迷ったら、**グループ番号の小さい順**に潰すのが安全です。
`01_literal` → `02_operator` → `03_type_convert` の順に、
言語の土台から固まっていくように並べてあります。

---

## 14. 本リポジトリ（TypeScript版）側でやること

- 差分fixtureを**育てる**。互換で困ったケースが見つかるたびに `cases/` へ足す
- UTF-16依存が見つかったら、まずTypeScript版を修正し、サロゲートペアの
  回帰ケースを追加する。Go側は同期スクリプトでfixtureと `SOURCE` を更新する
- 期待値を変える変更（挙動の変更）は、**変えた理由をコミットメッセージに残す**。
  Go側は理由が分からないと追随できません
- `plugin_system` に命令を足したら、対応するケースも足す

差分fixtureは、**Go版の計画が途中で止まってもTS版の回帰テストとして残る資産**です。

---

## 15. 未決事項・既知の差異

決め打ちせず、実装しながら判断する項目と、意図的に残した差異です。
差異の正式な一覧は Go側 `docs/differences.md` が正です。

- **多倍長整数**: 対象外のままです。必要になった時点で `math/big` と
  `KindBigInt` の追加を検討します
- **正規表現エンジン**: 標準 `regexp`（RE2）のみで運用しています。
  そのため**後方参照・先読み・否定先読みは非対応**で、差分fixtureでは `unsupported` です。
  `dlclark/regexp2` の後付けは**まだ行っていません**。必要になったら `internal/re` の
  抽象を通して、失敗したものだけ流す二段構えにします（#2448）
- **べき乗の1ulp差**: 非半整数指数ではJSと最下位ビットがずれる場合があり、
  意図的差異として許容しています（→ 4節）
- **`plugin_node` の命令名**: TS版に寄せる範囲をどこまでにするかは引き続き検討中です。
  Go側の検討メモは `nadesiko3go/docs/todo-plugin_node.md` を参照してください
- **オフィス処理などのライブラリ選定**: 選定は済んでいます。
  Excelは `xuri/excelize`、PDFは `go-pdf/fpdf`、SQLiteは `modernc.org/sqlite`（pure Go）を採用しました。
  引き続きライセンス（MIT/BSD系を優先）と日本語の扱いを基準に選びます

---

## 16. 追加の実行形態とパッケージ

当初の計画の後で追加された、総覧に残しておくべき2点です。

### WebAssembly版（gonako-wasm）

コア機能（`stdlib` / `mathlib` / `csvlib`）だけを、標準Goの `GOOS=js GOARCH=wasm` で
ブラウザ（やNode.js）で動かせるようにしたものです。詳細は Go側 `docs/wasm.md` が正です。

- 構成: `cmd/gonako-wasm/main.go`（`syscall/js` で `gonako.run(code, options)` 等のJS APIを公開）＋
  `internal/wasmrt`（Host実装と命令の組み合わせ）
- 含まないもの: `nodelib`・`bundle`・`sqlitelib`・`officelib`・`pdflib`・`imagelib`・`guilib`
- サイズは無圧縮で約7MB、brotli圧縮で約1.3MB。配布時は事前圧縮ファイルと一緒に置く運用です
- **TinyGoは見送り**です。TinyGoのwasmターゲットは `recover()` をサポートしておらず、
  パニック／リカバリに頼る gonako のエラー伝達がそのままでは動きません

これは本家の `wnako3`（altJS）を置き換えるものではありません。

### なでしこパッケージ（gonako-package）

なでしこで書いたライブラリの取り込み仕組みです。詳細は Go側 `docs/gonako-package.md` が正です。

- ライブラリは `gonako-package/<package-name>.nako3` に置き、`!「xxx.nako3」を取り込む` で使う
- 探索順は、取込元と同じフォルダ → 環境変数 `GONAKO_PACKAGE_PATH` →
  ランタイム横／1つ上の `gonako-package/` → ビルド時に埋め込まれたパッケージ
  （リポジトリの `pkg/nako3package/`、`go:embed`）の順
- `貯蔵庫:xxx.nako3` や `https://...` のURLからの取り込みにも対応します
  （URL取得は15秒タイムアウト・8MiB上限）
