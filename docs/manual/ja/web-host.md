# Web ホスト

> English: [en/web-host.md](../en/web-host.md)

Web ホストは、Pi Studio のチャットを VS Code なしで同じ PC のブラウザから使えるようにする、独立したプロセスです。Pi Studio の拡張には含まれなくなりました。`pi-studio` リポジトリのチェックアウトと並べて使う、別リポジトリ [`gigamori/pi-studio-web-host`](https://github.com/gigamori/pi-studio-web-host) に移しました。そのページの README に、build の方法、起動の方法（ワークスペースのフォルダと、従う VS Code の `settings.json` は必須の引数です）、停止の方法、使える機能、チャットの守り方、VS Code や pi CLI と並べて使うときのルールを書いています。

別プロセスの Web ホストが配信するのは、あなただけです。自分以外の人にチャットを使ってもらうには、Browser Access の Restricted access（[browser-access.md](browser-access.md#restricted-access)）を使います。拡張が起動するプロセスが、あなたの Caddy とあなたのサインインを通して配信し、別プロセスの Web ホストにはない sandbox と監査が付きます。

拡張側の変更:

- コマンド **Pi: Open Web Host**、`pnpm web`、`dist/web-host.cjs` はなくなりました。
- VS Code の中から、VS Code のチャットのセッションをブラウザで見るには、Browser Access（[browser-access.md](browser-access.md)）を使います。

Web ホストの起動に、スイッチは要りません。実行することが、起動の許可です。

Web ホストは、起動すると、標準出力に 1 回限りの URL を出し（`Open this URL in a browser on this PC (it works once)`）、その URL を開くとチャットが開きます。60 秒だけ使える [Browser Access](browser-access.md#チャットをブラウザで開く) の 1 回限りの URL と違い、この URL に期限はありません。ホストが動いている限り、最初のブラウザが開くまで有効で、開いた時点で使い切りになります。別のブラウザでチャットを開くには、ホストを起動し直します。Web ホストの README にも同じことが書かれています。

Web ホストはワークスペースフォルダの[アクセス規則](security.md#アクセス規則)（`.pi/access-rules.yaml`）を適用しますが、その変更を承認できず、読んだものを終了後に残しません。最初に読んだ規則が効き続け、その後の変更はホストを起動し直すまで待ちます。ファイルをいつ読むかと、何を示すかは、その README にあります。
