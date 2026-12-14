# TurboWarp Plus Editor Windows

[English](README.md)

TurboWarp Plus Editor のページ内に浮かぶ窓、そのタイトルバー、エディター全体の全画面表示の切り替え。あわせて、アイコンのメニューボタン、ダイアログの操作ボタンの並び、別窓への表示の受け渡し（`./surfaces`）、窓をまたぐコピーの転送（`./transfer`）を持つ。これらの部品は Scratch について何も知らない。窓に何を表示するかはホストが決め、窓の要素に描画する。

## 部品

| export | 役割 |
| --- | --- |
| `WindowDesktop` | 窓が浮かぶ領域。子要素は窓の下に描画する。`layoutMenu` を渡すと各窓にレイアウトメニューが付く |
| `useWindowHost()` | `WindowDesktop` の中で窓を開き、その描画先を返す。外では `undefined` を返す |
| `WindowList` | 開いている窓を一覧し、選んだ窓を前面に出す。すべての窓を見える位置に戻すこともできる |
| `WindowTitleBar` とそのボタン | 別窓で開く・最小化・最大化・ドックのボタンを持つタイトルバー。`presentation="external"` では窓の操作ボタンを隠す |
| `WindowLayoutMenu` | ページ内の窓と別窓の両方で、アンドック・ドック・複製・最大化・最小化・元に戻す |
| `DockablePanel` | 元の位置から窓へ移り、戻ってこられる内容 |
| `EditorFullscreenButton` | body のポータルに描くメニューやダイアログも含めて、文書全体を全画面にする。全画面が使えない環境では何も描画しない |
| `IconMenuButton` | 文字のラベルが入らないツールバー向けに、アイコンのボタンから項目のメニューを開く。矢印キー・Home・End・Escape で操作できる |
| `createPlusDialog(document, options)`・`PlusDialogFrame` | すべての追加機能が使うダイアログの枠。GUI のモーダルと同じ形で、見出し帯（`--ui-modal-header-background`）の中央に見出し、右端に丸い×を置く。×は文字を出さず、翻訳した `closeLabel` を `title` と `aria-label` にする。Esc は×と同じに働き、背景のクリックでは閉じない。`dismissible: false` は×を出さず Esc も無視する。大きさは `small`・`medium`・`large`・`full` |
| `confirmDialog(document, options)` | `window.confirm` の置き換え。同じ枠に本文とキャンセル・確定（`destructive` なら削除）を置き、確定のときだけ `true` で解決する |
| `dialogAction(button, action)`・`dialogActions(document, ...buttons)`・`PlusDialogActions` | ダイアログの下端に操作ボタンを並べる。キャンセルを左、主操作を右に置く。`cancel`・`confirm`・`delete` の種類に合わせてアイコンが付き、枠の中では確定と削除を塗りつぶす。`close` は下端に×を置く古い形で、新しいダイアログでは使わない（閉じる操作は見出し帯の×に置く） |

## 部品を持たない export

| export | 役割 |
| --- | --- |
| `./surfaces` | 内容をドックから別窓などの表示先へ移す遷移（ドック・初期化中・外部表示）。準備ができるまでドックを残し、切断やエラーで戻す。表示先の記録と復旧、未反映の編集の回収も持つ。ブラウザー・Electron・GUI には依存しない。`createBrowserHost(parent, show, page?, detachOpener?, synchronousPageHide?)` は、ブラウザーの別窓・別タブに表示するときの host。チケット付きの受け渡しの後でページに `MessagePort` を渡し、どちらかの窓が閉じる・子が別のページに移ると、その理由とともに切断する |
| `./transfer` | 窓をまたぐコピーの転送参照を作り、型・版・セッション・転送ID・期限を照合して、一度だけ適用する。参照にはデータ本体や読み込みURLを入れない |
| `./opener-document` | `connectOpenerDocument(child, {opener, mirrorNewStyles})` は、別窓の document を、そこへ描画するエディターの document に結ぶ。別窓でのマウス・タッチの入力をエディターの document でも発生させ、React 16 が別窓ですべてのイベントを受けるようにし、別窓で開いたコンテキストメニューを開いている間だけ別窓に表示する。別窓で作ったキャンバスをエディターの `instanceof HTMLCanvasElement` に通し、指定すれば後からエディターに加わったスタイルを写す。戻り値の関数で切り離す |

表示は英語で、`locale` が `ja` で始まるときは日本語。`@kubohiroya/turbowarp-plus-editor-windows/styles.css` をグローバルなスタイルシートとして読み込む。

このスタイルシートは、GUI のダイアログの背後（`--ui-modal-overlay`）も、GUI のライトテーマのアクセント色の塗りに代えて、半透明の暗色 `rgba(0, 0, 0, 0.4)` にする。別の色にするときは `:root` に `--tw-modal-overlay` を指定する。

Editor は GUI の React 16 にこれらを描画するので、React 16.14 以降に対応する。

## `./surfaces`・`./transfer`・ダイアログの関数

| export | 役割 |
| --- | --- |
| `createSurface(host, onState)` | 1つの表示先を `docked`・`opening`・`external` の状態で動かし、状態の変化を `onState` に伝える。`{undock, dock}` を返す。ブラウザーは利用者の操作の中でしか窓を開けないので、`undock(request)` はその操作の中で同期的に呼ぶ |
| `disconnectCause(signal)` | 表示先の `disconnected` シグナルから切断の理由（`child-closed`・`parent-closed`・`navigated`・`peer-disconnected`）を読む。利用者が閉じた窓と、エディターの終了で消えた窓を区別できる |
| `createPendingEdits()`・`pendingSurfaceEdits`・`flushPendingSurfaceEdits({timeoutMs})` | 本体の document の外に編集を持つビューは、`register(source)` で回収用の関数を登録する。保存・通常レイアウトへの復帰・終了の前に `flush` を呼ぶ（既定の待ちは5秒）。失敗または時間切れの関数は登録されたままで、`flush` は `AggregateError` を投げるので、編集は失われない |
| `createSurfaceRecovery(storage, options?)`・`recordSurface(recovery, id, state, external)` | エディターを閉じたときに別窓で開いていたパネルを覚え（`storage` の `tw-plus:external-surfaces` に保存）、再起動後に1つずつ開き直せるようにする。`lost()`・`isLost(id)`・`subscribe()`・`dismiss(id)` でその記録を読み、消す |
| `createTransferSession(session, {lifetimeMs?, now?})` | 窓をまたぐコピー転送の送り側（参照の寿命は既定で60秒）。`offer(kind, read)` が、`dataTransfer` に `transferMime`（`application/x-turbowarp-editor-transfer`）で載せる参照を返す。`receive(raw, {session, id}, apply)` は `applied`・`rejected`・`cancelled`・`failed` のどれかで完了する。`cancel(id)`・`discard(id)`・`close()`・`retire()`・`settled()` で提供を終える。`retire()` は新しい提供を止めるが、すでに受け付けたドロップは完了させる |
| `readReference(raw)` | 参照の文字列を解析する。版1のコピー参照として正しくなければ `null` |
| `createPlusDialog(document, options)` | `options` は `title`、`closeLabel`（閉じられるダイアログでは必須）、`size`、`dismissible`、`className`、`onRequestClose`。`onRequestClose` は × と Esc ですぐに閉じる代わりに呼ばれ、作業を捨てる前に確認できる。戻り値は `{dialog, title, body, actions(...buttons), showModal(), close()}` |

## 検証

`npm test` でビルドし、React 16.14 より新しい API を使っていないことと、各部品が描画できることを確かめる。

## ライセンス

MPL-2.0。窓とタイトルバーの部品は、`@kubohiroya/turbowarp-plus-editor-layout` から切り出したもので、その履歴をこのリポジトリに残している。もとは Editor の以前のリリースアーカイブ `b0390c3` のソースで、GPL のコードを含まず、GPL のモジュールも import しない。

`IconMenuButton`・`dialogAction`・`dialogActions`・`./surfaces`・`./transfer` は、turbowarp-plus-editor の `packages/editor-ui`・`packages/editor-surfaces`・`packages/editor-transfer` から移した。どれも同じ作者が書いたもので、GPL-3.0 から MPL-2.0 にした。由来の監査は [turbowarp-plus-packages の移行計画](https://github.com/kubohiroya/turbowarp-plus-packages/blob/main/docs/editor-migration-plan.ja.md)の「由来の監査（7b）」にある。
