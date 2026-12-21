# presence

本人専用の概略位置ページ（`/presence/`）のフロントエンドです。
[health](https://github.com/freddiefujiwara/health) と同じ見た目・構成
（Vue 3 + Vite + Pinia、ダーク/ライトテーマ）で、GitHub Pages に置きます。

バックエンドは
[presence-gas](https://github.com/freddiefujiwara/presence-gas)
（Google Apps Script）で、このリポジトリは画面だけを持ちます。
以前 presence-gas が自分で配信していた本人専用ページの機能を移したものです。

## できること

- `/presence/list`：Googleログインしたオーナーと、有効なマジックリンクを持つ人が `events` シートの履歴を新しい順に確認できます。すでに発行済みの有効なリンクでも、座標を含む履歴を開けるため、共有先には注意してください。このページから受付を開いたり位置を再取得したりすることはありません。

- Googleログイン（許可されたアカウントのみ）。ログイン時に
  `exchange_session` で30日有効なセッションに交換し、localStorage に保存します。
- マジックリンク：ログイン中の画面から、ログイン不要で1か月間使えるURLを
  発行・無効化できます。URLの `#share=...` は sessionStorage に保存され、
  アドレスバーからは消えます。期限切れ・無効なリンクでは
  「リンクの有効期限が切れています」画面になります。
  有効なマジックリンクでも通常のPresence機能が使えます。発行・再発行・無効化・サインアウトはGoogleログイン時のみです。
- 受付：この画面で15分（既定）／2時間（外出時）を選んで受付を開きます。
  開いている間は残り時間を表示し、「今すぐ停止」で即時に閉じられます。
  受付を開くだけでは位置取得もメール送信もしません。
- 位置取得の依頼：受付が閉じていても「15分だけ開いて取得」「2時間だけ開いて取得」で、受付を開き起動メールを1通送れます。
  受付中は「現在地を取得」で、残り時間を延長せずに1通送ります。「受付だけ開く」では送信しません。
  ワンタップ取得には GAS の `presence_reception_ensure` が必要です。GAS を先に反映します。
  送信中・返信待ちはボタンを無効にし、時間切れや失敗でも自動再送はしません。
  iPhoneの返信を1.5秒ごとに確認し、概略位置と取得時刻を表示します。受付は依頼で閉じません。
  WebMCPでは、従来どおり下書き取得・明示承認・送信を分けます。
  表示は90秒で自動的に消え、「表示を消す」やページを離れることでも
  消えます。結果受信後と表示消去後は受付状態を再取得します。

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
- `POST {action:"presence_reception_status", session_token|share_token}`
  → 開：`{code:"open",active:true,expiresAt,remainingSec}`／
  閉：`{code:"closed",active:false,remainingSec:0}`／
  その他 `{code:"unavailable"|"disabled"}`
- `POST {action:"presence_reception_open", session_token|share_token, durationMinutes:15|120}`
  → 上と同じ開の形、または `{code:"invalid_duration"|"unavailable"|"disabled"}`
- `POST {action:"presence_reception_close", session_token|share_token}`
  → 上と同じ閉の形、または `{code:"unavailable"|"disabled"}`
- `POST {action:"presence_owner_draft", session_token|share_token}`
  → `{from,to,subject,body}` または `{code}`（受付が閉じているときは
  `{code:"not_armed"}`）
- `POST {action:"presence_owner_start", session_token|share_token, approved:{from,to,subject,body}}`
  → `{code:"waiting",requestId,expiresAt}` または `{code}`
- `POST {action:"presence_owner_result", session_token|share_token, requestId}`
  → `{code:"received",latitude,longitude,capturedAt}` /
  `{code:"waiting"}` / `{code}`
- 認証失敗は `{status:401,error:"unauthorized"}`（403の場合もあります）

presence-gas 側では、owner のメールアドレス許可リストと
`PRESENCE_OWNER_*` などのスクリプトプロパティ
（有効化フラグ、受付ウィンドウ、記録先スプレッドシート、
gmail-gas 経由の送信設定）が設定されていることが前提です。
秘密値はこのリポジトリには置きません。

## License

MIT

Owner-only presence frontend.

## WebMCP（対応ブラウザ）

ログイン済みの Presence 画面で、ブラウザが WebMCP に対応する場合だけ操作を公開します。従来の画面も利用できます。

- `presence_status` で受付状態を確認します。必要な場合だけ `presence_open` で 15 分または 120 分の受付を開きます。既に開いている受付は上書きしません。
- 本人の明示依頼ごとに `presence_prepare` で追加メールを送らずに下書きを取得します。既存画面にも下書きを表示します。
- 承認済みの下書きだけを、対応する `draftId` で `presence_send` に渡します。ブラウザが表示する確認で宛先・本文等が承認された場合のみ 1 通送信します。ID やツール引数は承認の代わりにはなりません。自動再送はしません。
- `presence_result` に同じ `draftId` を渡すと、取得時刻と概略位置を画面に表示されている間だけ確認できます。任意の `waitMs`（最大 45 秒）で既存の返信待ちを待機できます。新しい依頼や追加ポーリングは発生しません。
- `presence_close` は受付の停止です。本人が開いていた受付は、明示的に頼まれていなければ閉じません。

認証方式、端末権限、メール・位置取得・記録の経路は変更しません。WebMCP が短縮するのは主にブラウザ操作であり、メールや iPhone の返信待ちは別です。

### イベント履歴の場所名と地図

- 座標がある履歴には Google Maps リンクが付きます。Google Maps への座標送信はリンクを開いたときだけです。
- 設定された本人の Google アカウント、または有効なマジックリンクで開くと、「よく行く地点を登録」を使えます。履歴行の「この地点を使う」で座標を入力し、名前を付けて登録します。以前からのセッションは一度サインアウトし、Googleで再ログインしてください。
- 登録名を優先表示し、未知のiPhone実測点が別々の日に同じ範囲に記録された場合に限り、丸めた代表点で町字名を補足します。出典は国土地理院です。有効なマジックリンクでも、登録名・登録フォーム・同じ履歴WebMCPが使えます。
- 本人の履歴画面の WebMCP では `presence_history_places` で画面内の場所名と行番号を確認でき、`presence_prepare_place_registration` で登録フォームを下書きできます。保存には画面の「登録する」ボタンが必要です。`presence_focus_map_link` はリンクにフォーカスするだけで、Google Mapsを開きません。

### 取得結果の地名と地図

新しく取得した結果だけに、概略座標（小数点以下3桁）を使った町名の目安と
「Google マップで開く」を表示します。地名の出典は[国土地理院・地理院地図](https://maps.gsi.go.jp/)です。
地名表示のために概略座標だけを地理院地図の逆引きに送ります。認証情報・取得時刻は渡しません。
地理院地図向けの機能のため、提供や形式の継続は保証されません。取得できない場合も座標・地図リンクを表示します。
リンクを開いた場合にのみ、同じ概略座標が Google マップに渡ります。地名や地図はシートに追記しません。

イベント履歴の本人画面では、既存の登録名と町字名を優先します。
本人画面・有効なマジックリンクのどちらでも、閲覧できるiPhone実測点にまだ地名がなければ、
その行の「地名を表示」を押した場合だけ、
概略座標（小数点以下3桁）を国土地理院に送り、町字名を画面に補足します。
この操作で履歴を一括照会したり、取得した地名を保存したりすることはありません。
