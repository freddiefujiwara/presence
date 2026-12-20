# presence

本人専用の位置共有1回ページ（`/presence/`）のフロントエンドです。
[health](https://github.com/freddiefujiwara/health) と同じ見た目・構成
（Vue 3 + Vite + Pinia、ダーク/ライトテーマ）で、GitHub Pages に置きます。

バックエンドは
[presence-gas](https://github.com/freddiefujiwara/presence-gas)
（Google Apps Script）で、このリポジトリは画面だけを持ちます。
以前 presence-gas が自分で配信していた本人専用ページの機能を移したものです。

## できること

- Googleログイン（許可されたアカウントのみ）。ログイン時に
  `exchange_session` で30日有効なセッションに交換し、localStorage に保存します。
- マジックリンク：ログイン中の画面から、ログイン不要で1か月間使えるURLを
  発行・無効化できます。URLの `#share=...` は sessionStorage に保存され、
  アドレスバーからは消えます。期限切れ・無効なリンクでは
  「リンクの有効期限が切れています」画面になります。
  マジックリンクで開いた画面では発行カードは出ません。
- 位置取得の依頼：準備状態（無効／1回分の許可待ち／共有モードオフ／
  処理中／接続不可など）を表示し、「取得を依頼」でメールの下書きを
  ダイアログで確認してから1通だけ送信します。iPhoneの返信を1.5秒ごとに
  確認し、概略位置と取得時刻を表示します。表示は90秒で自動的に消え、
  「表示を消す」やページを離れることでも消えます。

## 開発

```bash
npm install
npm run dev          # ローカル開発サーバー
npm test             # Vitest（domain と stores はカバレッジ100%必須）
npm run build        # 本番ビルド（base /presence/、dist/ へ）
npm run build:staging # ステージングビルド（base /presence/staging/、dist-staging/ へ）
```

環境変数（ビルド時）:

- `VITE_GOOGLE_CLIENT_ID`：Googleログイン用のクライアントID。
  未設定だとログインゲートにエラー表示が出ます。
- `VITE_GAS_ENDPOINT`：presence-gas の `/exec` URLの上書き。
  未設定の本番ビルドはコードに埋め込んだ本番URLを使います。
  ステージングビルド（`VITE_STAGING=1`）で未設定の場合は、
  本番APIを叩かずエラー表示になります（fail closed）。

## デプロイ

GitHub Pages（`gh-pages` ブランチ）へデプロイします。
サイト: https://freddiefujiwara.com/presence/

- `main` への push：`.github/workflows/node.js.yml` がテストと
  本番＋ステージングのビルドを行い、Pages へデプロイします
  （ステージングは `/presence/staging/`）。
- Pull Request：`.github/workflows/staging.yml` がステージングを
  デプロイし、Playwright で `/presence/staging/` が開いて
  ログインゲートが見えることを確認します（`e2e` ジョブ）。

リポジトリに必要な設定:

- Actions variables:
  - `VITE_GOOGLE_CLIENT_ID`（Googleログイン用クライアントID。
    承認済み JavaScript 生成元に `https://freddiefujiwara.com` が必要）
  - `VITE_GAS_ENDPOINT_STAGING`（presence-gas ステージングデプロイの `/exec` URL）
- Pages: `gh-pages` ブランチから公開。
- ブランチ保護: `main` は Pull Request 経由とし、
  `e2e`（と Node.js CI の `build`）を必須ステータスチェックにする。

## presence-gas 側の前提

フロントは presence-gas の次のAPI契約を使います（値はすべてダミー例）:

- `GET ?action=exchange_session&id_token=...`
  → `{session_token, expires_at, ttl_seconds}`
- `GET ?action=issue_share&session_token=...`
  → `{share_token, expires_at, ttl_seconds}`（owner session のみ）
- `GET ?action=revoke_share&session_token=...` → `{revoked:true}`
- `GET ?action=revoke_session&session_token=...` → `{revoked:true}`
- `POST {action:"presence_owner_draft", session_token|share_token}`
  → `{from,to,subject,body}` または `{code}`
- `POST {action:"presence_owner_start", session_token|share_token, approved:{from,to,subject,body}}`
  → `{code:"waiting",requestId,expiresAt}` または `{code}`
- `POST {action:"presence_owner_result", session_token|share_token, requestId}`
  → `{code:"received",latitude,longitude,capturedAt}` /
  `{code:"waiting"}` / `{code}`
- 認証失敗は `{status:401,error:"unauthorized"}`

presence-gas 側では、owner のメールアドレス許可リストと
`PRESENCE_OWNER_*` などのスクリプトプロパティ
（有効化フラグ、1回分の許可ウィンドウ、記録先スプレッドシート、
gmail-gas 経由の送信設定）が設定されていることが前提です。
秘密値はこのリポジトリには置きません。

## License

MIT

Owner-only presence frontend.
