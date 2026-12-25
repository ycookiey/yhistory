# yhistory

ブラウザの履歴を、`https://history.ycookiey.com`の画面で表示する。履歴は`extension/`の拡張機能が読み、`site/`の画面へ渡す。`site/`を変えても、拡張機能の更新は不要。

## 入れ方

使うPCごとに1回だけ行う。

1. repoをcloneする。
2. 拡張機能の画面を開く。Vivaldiでは`vivaldi://extensions`、Chromeでは`chrome://extensions`にある。
3. 「デベロッパー モード」をオンにし、`extension`フォルダを読み込む。読み込むボタンは、Vivaldiでは「非パッケージ拡張機能を読み込む」、Chromeでは「パッケージ化されていない拡張機能を読み込む」。
4. 読み込んだ拡張機能のIDが`dblkgmlkmbaiicnpnidmenmdpgkilmoc`になっていることを確かめる。IDは`manifest.json`の`key`で決まり、どのPCでも同じになる。
5. `https://history.ycookiey.com`を開く。

拡張機能は、最近閉じたタブの題名とURLを読むためにタブの権限を使う。開いているタブの題名とURLも読める。

## Ctrl+Hで開く

- Chrome: 拡張機能を入れると、Ctrl+Hで`https://history.ycookiey.com`が開く。
- Vivaldi: 拡張機能が履歴のページを置き換えることを、Vivaldiは受け付けない。代わりに、設定の「クイックコマンド」でコマンドチェインを新しく作る。コマンドチェインのコマンドに「新しいタブでリンクを開く」を選び、開くURLに`https://history.ycookiey.com/`を書く。設定の「キーボード」で、作ったコマンドチェインにCtrl+Hを割り当てる。Ctrl+Hは初めから履歴を開く操作に割り当てられていて、外して付け替えられるかはまだ確かめていない。

## 拡張機能の更新が必要なとき

`extension/`の中のファイルを変えたときだけ必要。各PCで`git pull`し、拡張機能の画面で、yhistoryの丸い矢印の再読み込みボタンを押す。

サイトと拡張機能がやり取りするメッセージの形は、`extension/bridge.js`に書いてある。

## 開発

Node.js 22以上が必要。

```bash
npm run dev   # 開発用の拡張機能をextension-dev/に作り、site/をhttp://localhost:8790で配信する
npm test
```

開発用の拡張機能は、`extension-dev`フォルダを最初の1回だけ拡張機能の画面で読み込む。`extension/`を変えたら、`npm run dev`を実行し直してから再読み込みボタンを押す。

`http://localhost:8790/diag.html`は、拡張機能との接続を調べて結果を記録するページ。faviconと最近閉じたタブを読めるか、接続が切れるまでの時間、新しい訪問の通知の取りこぼしを調べる。

## License

MIT。同梱のフォントとライブラリのライセンスは`THIRD_PARTY_NOTICES.md`にある。
