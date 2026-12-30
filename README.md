# brainoid

brainoidシリーズの製品を、1つのリポジトリにまとめています。

| フォルダ          | 製品                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| [`notes`](notes/) | Brainoid Notes：Scrapboxの軽さのまま、文章が消えず、AIも同じノートで一緒に書ける知識管理ツール |

製品ごとに、フォルダの中だけで動かし、確かめ、配備できるようにします。使う道具や依存の版も、製品ごとに決めます。始め方は、それぞれの `README.md` にあります。

## 製品を足すとき

GitHubの設定はリポジトリ全体で共有されるので、名前の頭に製品の名前を付けて分けます。

| 何を                             | どう置くか                                    | Notesの例              |
| -------------------------------- | --------------------------------------------- | ---------------------- |
| コード、依存、手順書             | 製品のフォルダの中                            | `notes/`               |
| GitHub Actions                   | `.github/workflows/<製品>-*.yml`              | `notes-ci.yml`         |
| Dependabotの項目                 | `.github/dependabot.yml` に、製品ごとに書く   | `directory: /notes`    |
| 必須にする確かめ（jobの `name`） | `<製品>-*`                                    | `notes-check`          |
| GitHubの環境                     | `<製品>-dev`、`<製品>-staging`、`<製品>-prod` | `notes-dev`            |
| GitHubの、共有の変数             | `<製品>_*`                                    | `NOTES_DEPLOY_ENABLED` |
| Google Cloudのプロジェクト       | 環境ごとに1つ。製品では分けない               | `my-brainoid-dev`      |
| Google Cloudの中の名前           | `brainoid-<製品>` で始める                    | `brainoid-notes-sync`  |

Google Cloudのプロジェクトは、製品で共用します。ほかの製品を壊さないように、次の3つを守ります。

- プロジェクトに1つしかない設定（ログインなど）は、Terraformに書かず、画面から足す。書くと、ほかの製品の設定を消してしまう
- 権限は、その製品のサービスとデータベースだけに絞る。AIを呼ぶ権限のように絞れないものだけ、プロジェクト全体に付ける
- ログインは共通なので、ログインできた人でも、その製品を使ってよいかは製品ごとに確かめる

構成を反映するための、承認の要る環境は、後ろに `-terraform` を付けます（`notes-dev-terraform`）。

GitHub Actionsを動かすのは、その製品が変わったときだけにします。`notes-ci.yml`、`notes-terraform.yml`、`notes-deploy.yml`、`notes-promote.yml` をまねてください。pull requestの確かめを `on.pull_request.paths` で絞ると、ほかの製品だけを変えたときに「待ち」のまま残り、マージできなくなります。

## ライセンス

[AGPL-3.0](LICENSE)です。改造したものをサービスとして公開するときは、使う人がそのコードを受け取れるようにしてください。

Copyright (C) 2026 The Brainoid Authors

脆弱性の知らせ方は [SECURITY.md](SECURITY.md) にあります。
