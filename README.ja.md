# モデル別指示ファイル (`dsh-model-agents`)

[English](README.md) | 日本語

モデルごとに別々の追加指示ファイルを持ち、共通の `AGENTS.md` 指示に繋げて読み込ませる DeepSeek Harness (DSH) 用バンドルです。

各エージェントの現在モデル (`provider/model`) に合わせて、1つの追加指示ファイルが読み込まれてプロンプトに含まれます。

- 場所: `modelsDir`（既定は `models` を DSH ホーム `~/.dsh` に対して解決、つまり `~/.dsh/models/`）— ユーザー全体の `AGENTS.md` と同じ場所にある `models/` ディレクトリ。
- 正規のファイル名: `<provider>__<model>.md`（`/` はすべて潰す）。例: `meta__muse-ember-1.1.md`
- フォールバック（存在すれば読むが、生成はしない）: `<provider>/<model>.md`、次に `<model>.md`
- ないファイルは、そのモデルをセッションで初めて使うときに空（0 byte）で自動生成されます（`autoCreate: false` で無効化可）。既存ファイルが上書き・切り捨てられることはありません。中身はユーザーが書いて編集します。
- ファイルの内容は AGENTS.md ファイルと全く同じ形式（標準の前文と `Instructions from:` 見出しを持つ `<system-reminder>` 指示メッセージ）で、AGENTS.md ベースラインの直前 — 指示チェーンの最上部に注入されます。注入はルートと内容ごとに1回で、ファイルを編集したりモデルを切り替えたりすると、AGENTS.md のリフレッシュと同じように新しいコピーが後のステップで注入されます。内容は `maxBytes`（既定 65536）で上限が切られます。

## 一括生成ツール: `model_agents`

どのセッションでも、エージェントに `model_agents` ツールの呼び出しを頼めます。

- `action: "status"` — 既存ファイルの一覧と、呼び出し元エージェント自身のファイルを表示。
- `action: "ensure"` — `model`（`provider/model` またはモデルIDのみ）用、省略時は呼び出し元エージェントの現在モデル用のファイルを作成。
- `action: "ensure_models"` — `models` の全エントリ分のファイルを作成。
- `action: "ensure_all"` — 登録済み LLM プロバイダが広告する全モデルのファイルを作成。`provider` を渡せば1ルートに限定。

## インストール

DSH のプラグインマネージャで、このディレクトリをローカルバンドルとしてインストールします（**Plugins > Add plugin**、または `install_bundle` の対象にこのディレクトリを指定）。依存パッケージはありません（Node.js 標準機能のみ）。

## 設定

```yaml
- id: model-agents
  name: 'dsh-model-agents'
  config:
    modelsDir: models      # ~/.dsh からの相対パス。絶対パスも指定可
    autoCreate: true
    maxBytes: 65536
```

## 制限事項

- ファイルはローカルファイルシステム経由で読みます（`node:fs`）。リモート／providerless なファイルシステムのプロファイルではモデルファイルは読み込まれません。
- インストール後に開始したセッションから有効になります。既存セッションは開始時のプラグイン版のままです。
- `ensure_all` は実行中の `llm` サービス（`listProviders` / `listModels`）でモデルを列挙します。一覧を取得できないプロバイダは `errors` に報告してスキップされます。

## テスト

```sh
node test/model-agents.test.mjs
```

## ライセンス

MIT — [LICENSE](LICENSE) を参照。
