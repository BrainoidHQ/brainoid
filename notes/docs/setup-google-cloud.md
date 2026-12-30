# Google Cloudの準備

環境は `dev`、`staging`、`prod` の3つで、環境ごとにGoogle Cloudのプロジェクトを1つ使います。

プロジェクトは、ほかのbrainoidの製品と共用できます。Notesが作るものの名前は、すべて `brainoid-notes` で始まります。配備とデータベースの権限も、Notesのものだけに絞ってあります。共用になるのは、次の2つです。

- **ログイン**：利用者の一覧と、ログインの画面に出るアプリ名。使ってよい人かどうかは、Notesが自分で確かめる。Notesを退会した人も、ほかの製品で使っているかもしれないので、一覧には残る
- **AIのモデルの割り当て**：ほかの製品がたくさん呼ぶと、Notesの返事が待たされることがある

データベースは、製品と環境ごとに1つずつ作ります。環境を増やすと、その分の費用も増えます。まず1〜4で `dev` だけを作り、動くことを確かめてから、5で `staging` と `prod` を足すのがおすすめです。使う人が少ない間は、`staging` を作らず、`dev` から `prod` へ直接進めても構いません。

必要なもの：

- `gcloud`、Terraform 1.11以上
- 課金を有効にしたGoogle Cloudのプロジェクトと、そのオーナー権限
- コードを入れるGitHubのリポジトリ。`terraform.tfvars` に書く番号は、`gh api repos/<持ち主>/brainoid --jq .id` で分かる
- リポジトリが非公開なら、GitHubの有料プラン（個人ならPro、組織ならTeam以上）。無料プランの非公開リポジトリでは、4で使う「環境」が作れない（[公式の説明](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment)）

## 1. 構成を作る

コマンドは、`notes/` に入ってから動かします。

```sh
gcloud auth login
gcloud auth application-default login
infra/bootstrap.sh <プロジェクトID>

cd infra/terraform/environments/dev
cp terraform.tfvars.example terraform.tfvars   # 値を自分のものに直す
terraform init -backend-config="bucket=<プロジェクトID>-tfstate"
terraform apply
```

最初の `terraform apply` は、データベースを作るので時間がかかります。「API has not been used」や「it is disabled」と出て止まったら、APIが使えるようになるのを数分待って、もう一度 `terraform apply` してください。

作られた `.terraform.lock.hcl` はコミットしてください。`terraform.tfvars` はメールアドレスを含むので、Gitに入りません。

## 2. Googleログインを有効にする

ここは画面で行います。ログインの設定はプロジェクトに1つしかなく、ほかの製品と共用するためです。もう済んでいる手順は飛ばしてください。**すでにあるドメインやクライアントは、ほかの製品が使っているので、消さないでください。**

1. Google Cloudの「Google Auth Platform」で、アプリ名と連絡先を登録する。アプリ名は、どの製品のログインにも出るので「Brainoid」のようにする。公開範囲が「テスト」の間は、登録したテストユーザーしかログインできないので、使う人が決まったら「本番」にする
2. 「クライアント」で、種類が「ウェブ アプリケーション」のクライアントを作る。承認済みのリダイレクトURIは `https://<プロジェクトID>.firebaseapp.com/__/auth/handler`
3. 「Identity Platform」を開き、まだなら有効にする。「プロバイダ」でGoogleを追加し、2のクライアントIDとシークレットを入れる
4. 「Identity Platform」の「設定」→「セキュリティ」の「承認済みドメイン」に、Notesのドメインを足す。`terraform output app_url` に出るURLから `https://` を除いたもの
5. 「プロバイダ」の画面の「アプリケーション設定の詳細」に出る `authDomain` が、`<プロジェクトID>.firebaseapp.com` と同じか確かめる。違っていたら、`infra/terraform/modules/environment/main.tf` の `auth_domain` と、2のURIをその値に合わせる

## 3. AIのモデルを有効にする

ここも画面で行います。利用規約への同意が要るためです。

1. Google CloudのModel Gardenで「Claude Sonnet 5.6」を開き、「有効にする」を押す。手順は[公式の説明](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude)にある
2. 「割り当て」で、このモデルを呼べる回数が0になっていないか確かめる。0なら、増やすように申し込む
3. プロジェクトがGoogle Cloudの「組織」に入っているときだけ：`@AI` とエージェントが使うWeb検索は、最初は組織の決まりで止められている（止められている間は、検索せずにノートの中だけで答える）。組織のポリシー管理者に、`constraints/vertexai.allowedPartnerModelFeatures` に `publishers/anthropic:web_search` を足してもらう（[公式の説明](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/web-search)）。個人のアカウントで作ったプロジェクトなら、何もしなくてよい

モデルをOpus 5.6に替えるときは、同じ画面で、入力と出力のデータ共有への同意も求められます。同意するまでは403で断られます（[公式の説明](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)）。

費用は `ai_limits_usd` で止まります。最初の値は次のとおりです。

| 何の上限か                               | 名前               | 最初の値                                            |
| ---------------------------------------- | ------------------ | --------------------------------------------------- |
| 返事1つ                                  | `reply`            | 0.3ドル                                             |
| エージェントの1回                        | `agent_run`        | 0.5ドル                                             |
| 1人が1か月に使える分（無料プラン）       | `free_month`       | 0.5ドル                                             |
| 1人が1か月に使える分（AIプラン）         | `plan_month`       | 5ドル                                               |
| 1人が承認したエージェントを合わせた、1日 | `agent_day`        | 1ドル（上の月の分に含まれる）                       |
| すべての人を合わせた月                   | `total_month`      | `dev` は10ドル、`staging` は20ドル、`prod` は50ドル |
| そのうち、無料プランの全員を合わせた月   | `free_total_month` | `total_month` の4割（`prod` なら20ドル）            |

`total_month` に達すると、AIプランの人もAIを使えなくなります。クーポンを渡す人が増えたら、人数 × `plan_month` を目安に見直してください。`free_total_month` に達すると、無料プランの人だけがAIを使えなくなります。

毎朝ニュースを調べるエージェント1つで、1回におよそ0.2ドル、月に6ドルほどの見込みです（検索3回と、その結果を読む分。実際の額は、調べる量で変わります）。Web検索は1,000回ごとに10ドルで、上の上限に含めて数えます。念のため、Google Cloudの請求の画面でも、予算のアラートを付けておいてください。ほかの製品と費用を分けて見るには、ラベルの `product` を `brainoid-notes` で絞ります。

**`@AI` やエージェントがWebを調べると、検索の言葉は、Anthropicが選んだ外の検索サービスに送られます。** 下の地域の指定は、検索の言葉には及びません。使わせたくないときは、エージェントを承認するときに「Webも調べる」を外します。`@AI` は、設定の画面でAIごと使わないようにします。

**質問に使う文章は、日本の外でも処理されます。** いまのClaudeは東京だけで動かす選び方がなく、最初の設定（`ai_location = "global"`）では、空いている地域で動きます。`us` か `eu` にすると、その地域の中に限れます（料金は1割増し）。

### 記事も丸ごと読めるようにする

上の手順でつながるのは、Google CloudのClaudeです。Webは検索でき、結果の抜き出しまでは読めますが、記事を丸ごと読むことはできません。**Anthropicに直接つなぐ**と、`@AI` もエージェントも、検索で見つけた記事と、ノートにリンクのある記事を、丸ごと読めるようになります。急がなければ、あとからでも替えられます。

替わるのは次の3つです。

- **質問に使う文章は、Anthropicに直接送られます。** Google Cloudの中では処理されません
- **AIの請求は、Google Cloudとは別になります。** Claude Consoleで、先にクレジットを買います
- **動く場所は `global` か `us` だけです。** `eu` は選べません

鍵は作りません。AIのサーバーが、Google Cloudのサービスアカウントとして名乗り、そのたびに短い時間だけ使える通行証を受け取ります（[公式の説明](https://platform.claude.com/docs/en/manage-claude/wif-providers/gcp)）。環境ごとに、次の手順を行います。

1. 名乗るときの番号を調べる

   ```sh
   gcloud iam service-accounts describe \
     brainoid-notes-worker@<プロジェクトID>.iam.gserviceaccount.com \
     --project=<プロジェクトID> --format='value(uniqueId)'
   ```

2. [Claude Console](https://platform.claude.com/)で組織を作り、「Billing」でクレジットを買う。環境ごとにワークスペースを作り、月の上限も付けておく
3. 「Settings」→「Capabilities」で、Web検索（web search）と記事を読む機能（web fetch）が止められていないか確かめる
4. [Workload identityの画面](https://platform.claude.com/keys/workload-identity)で「Connect workload」を押し、「Google Cloud」を選ぶ。次の値を入れ、2のワークスペースにつなぐ

   | 項目                | 値                                                               |
   | ------------------- | ---------------------------------------------------------------- |
   | 発行元（issuer）    | `https://accounts.google.com`                                    |
   | あて先（audience）  | `https://api.anthropic.com`                                      |
   | `sub`               | 1で調べた番号                                                    |
   | `email`             | `brainoid-notes-worker@<プロジェクトID>.iam.gserviceaccount.com` |
   | 権限（OAuth scope） | `workspace:developer`                                            |

5. この機能の入った版が、その環境に配備されていることを確かめてから、`terraform.tfvars` に4つのIDを書いて `terraform apply` する。組織のIDは「Settings」→「Organization」にある

   ```hcl
   ai_anthropic = {
     organization_id    = "00000000-0000-0000-0000-000000000000"
     federation_rule_id = "fdrl_..."
     service_account_id = "svac_..."
     workspace_id       = "wrkspc_..."
   }
   ```

戻すときは、`ai_anthropic` を消して、もう一度 `terraform apply` します。記事を読む料金は、読んだ長さの分だけです。長い記事は2万トークン（およそ0.05ドル）で切りますが、PDFは切れないので、1回の上限を超えることがあります。

### AIを使わない

AIを使わないなら、`environments/` にある、その環境の `main.tf` のmoduleに `ai_enabled = false` と書きます。AIに関わるものは、画面に何も出ません。

## 4. GitHubとつなぐ

鍵ファイルは作りません。GitHubの身分証明を、そのまま使います。

1. リポジトリの Settings → Environments で `notes-dev` を作る。環境はリポジトリ全体で1つの一覧なので、頭に製品の名前を付ける
2. `terraform output github_variables` の7つの値を、その環境の Variables に登録する
3. リポジトリの Variables に `NOTES_DEPLOY_ENABLED` = `true` を登録する
4. mainへの直接のpushを止め、CIが通ったpull requestだけを入れられるようにする。必須の確かめには `notes-changes`、`notes-check`、`notes-e2e`、`notes-image`、`notes-terraform` の5つを選ぶ。`notes/` を変えないpull requestでは、`notes-changes` のほかは飛ばされ、通ったものとして扱われる

最初の1回は、GitHubのActionsで「Notes: devへ配備」を選び、mainで動かします。そのあとは、`notes/` の変更がmainに入るたびに、自動で `dev` に出ます。

`terraform output app_url` のURLを開き、`allowed_emails` か `admin_emails` に書いたアカウントでログインしてください。

## 5. stagingとprodを足す

環境ごとに、1〜3と、4の手順1・2を繰り返します。フォルダは `environments/staging` と `environments/prod`、GitHubの環境は `notes-staging` と `notes-prod` です。4の手順3・4は、もう済んでいます。

`prod` は独自ドメインで動かすので、1の `terraform apply` の前に、下の「prodのドメインを用意する」を読んでください。

そのあと、1つ前の環境から版を受け取れるようにします。`staging` の1つ前は `dev`、`prod` の1つ前は `staging` です。`staging` を作らないなら、`prod` の1つ前は `dev` です。

1. 足した環境で `terraform output deployer` を見る。その値を、1つ前の環境の `terraform.tfvars` に `next_deployer` として書き、1つ前の環境で `terraform apply` する
2. 足した環境の、GitHubの Variables に、次の2つを足す

| 名前                      | 値                                        |
| ------------------------- | ----------------------------------------- |
| `SOURCE_APP_URL`          | 1つ前の環境の `APP_URL` と同じ値          |
| `SOURCE_IMAGE_REPOSITORY` | 1つ前の環境の `IMAGE_REPOSITORY` と同じ値 |

`staging` をあとから間に足すときは、`staging` で上の1と2を行ってから、`prod` でも、`staging` を1つ前として、もう一度行います。

### prodのドメインを用意する

`prod` は、最初から独自ドメインで動かします。ドメインは、配ったリンクや公開ノートのURLに残り、**使い始めてから変えると、どれも開けなくなる**ためです。

1. `prod` の `terraform.tfvars` の `domain` に、使うドメインを書いて `terraform apply` する

   ```hcl
   domain = "notes.example.com"
   ```

2. `terraform output domain_ip_address` に出るIPアドレスを、DNSに、そのドメインのAレコードとして登録する
3. ブラウザで `https://<ドメイン>` を開く。証明書のエラーが消えて、Cloud Runの見本の画面が出たら、用意ができている。証明書ができるまで、数十分かかることがある
4. 2の手順4の「承認済みドメイン」に、このドメインを足す。GitHubの Variables には、`terraform output github_variables` の値を、そのまま登録する

**最初に版を進めるのは、3で見本の画面が出てからにしてください。** その前に進めると、応答を確かめられず、配備が失敗します。

ドメインの手前に置くロードバランサーは、使われなくても、月に18ドルほどかかります（おおよその見込み）。

## 6. 構成の変更も、GitHub Actionsで反映する

ここまでで、アプリの配備はGitHub Actionsに任せられます。構成（`infra/terraform`）と値（`terraform.tfvars`）の変更も任せると、だれがいつ何を変えたかが残り、`terraform.tfvars` のあるPCに頼らずに済みます。

反映は、次の順に進みます。変更がなければ、1で終わります。

1. **調べる**：変更の一覧を出す。ここで使うのは、読むだけの権限
2. **承認を待つ**：GitHubの画面で、承認する人が「Approve」を押すまで止まる
3. **反映する**：もう一度調べて、承認した内容と同じときだけ反映する

**反映する側には、Google Cloudの構成をほぼ何でも変えられる、強い権限を渡します。** そのため、使えるのを、このリポジトリのmainにある `notes-terraform.yml` の、承認を通った処理だけに絞ります。フォークやpull request、ほかのブランチからは使えません。それでも、mainに書き込める人と承認する人は、信頼できる人だけにしてください。

リポジトリが公開なら、GitHub Actionsのログもだれでも読めます。ログに出すのは、変わるものの種類と名前だけです。メールアドレスなどの値やエラーのくわしい内容は、Google Cloudのプロジェクトを見られる人だけが開ける場所に置き、90日で消します。

### 準備

環境ごとに行います。4は、1回だけです。

1. PCで、その環境の `terraform plan` が「No changes」になることを確かめる。変更が残っていたら、`terraform apply` を済ませる
2. PCで、`notes/` に入って次を動かす。GitHub Actions用の権限を作り、手元の `terraform.tfvars` をSecret Managerに預ける

   ```sh
   infra/bootstrap-actions.sh dev
   ```

3. リポジトリの Settings → Environments で、次の2つを設定する
   - `notes-dev`：2の最後に出た2つの値を、Variables に登録する。`GCP_PROJECT_ID` は、4の手順2で登録したものと同じ
   - `notes-dev-terraform`：新しく作る。「Required reviewers」に承認する人を入れ、「Deployment branches and tags」を「Selected branches and tags」にして `main` だけを足す。1人で使うなら、「Prevent self-review」は外しておく
4. リポジトリの Variables に `NOTES_TERRAFORM_ENABLED` = `true` を登録する
5. GitHubのActionsで「Notes: 構成を反映する」を選び、mainで、環境を選んで動かす。「変更はありません」と出たら、移し終わり
6. PCの `terraform.tfvars` を消す。残しておくと、預けた値と食い違ったときに、どちらが正しいか分からなくなる

このあとは、PCから `terraform apply` をしないでください。

### 値や構成を変える

この手順書の「`terraform.tfvars` に書いて `terraform apply` する」は、次のように読み替えます。

1. Google Cloudの「Secret Manager」で `brainoid-notes-tfvars` を開き、いまの値を写して、直したものを「新しいバージョン」として足す。コマンドなら次のとおり

   ```sh
   cd infra/terraform/environments/dev
   gcloud secrets versions access latest --secret=brainoid-notes-tfvars --project=<プロジェクトID> --out-file=terraform.tfvars
   # terraform.tfvars を直す
   gcloud secrets versions add brainoid-notes-tfvars --project=<プロジェクトID> --data-file=terraform.tfvars
   rm terraform.tfvars
   ```

2. GitHubのActionsで「Notes: 構成を反映する」を動かす
3. 「くわしい内容」を開いて読み、よければ「Review deployments」から承認する。**「消す」と「作り直す」があるときは、とくに注意する**

`infra/terraform` を変えたときは、mainに入れると、`dev` には配備の前に自動で同じ処理が動きます。`staging` と `prod` は、版を進める前に手で動かします。

承認を待つ間は、同じ環境への配備も待ちます。反映しないなら、「Reject」で断ってください。預けた値や `infra/terraform` が変わったままだと、次の配備でもう一度承認を求められます。

## 知らせをSlackで受け取る

サーバーが応答しないときや、エラーが出たときは、`alert_email` に書いたメールアドレスに知らせが届きます。`alert_slack` を書くと、Slackにも届きます。片方だけでも構いません。

Slackは、Google Cloudの画面でつなぎます。Slackの鍵はGoogle Cloudが預かるので、`terraform.tfvars` にも、Terraformの記録（state）にも入りません。つなぐには、Slackのワークスペースのオーナーか管理者の権限が要ります（[公式の説明](https://docs.cloud.google.com/monitoring/support/notification-options)）。

「1. 構成を作る」を済ませてから、環境ごとに行います。

1. Slackに、知らせを受け取るチャンネルを作る
2. Google Cloudの「Monitoring」の「アラート」で「Edit notification channels」を開き、「Slack」の「新しく追加」を押す。ワークスペースを選んで「許可」を押す
3. 戻った画面で、1のチャンネル名と、表示名（Cloud Alerting Display Name）を入れる。表示名は、同じプロジェクトのほかのSlackの知らせ先と重ならないものにする
4. チャンネルが非公開なら、Slackのそのチャンネルで `/invite @Google Cloud Monitoring` を送る。「テスト通知を送信」を押し、届いたら保存する
5. `terraform.tfvars` に、3の表示名を足して反映する。`alert_email` は、まだ消さない

   ```hcl
   alert_slack = "Brainoid Notes"
   ```

6. メールをやめるなら、`alert_email` を消して、もう一度反映する

5と6は、分けて反映してください。`alert_slack` のなかった版で作った環境では、一度に替えると、使っている途中のメールの知らせ先を消そうとして、反映が止まります。止まったときは、`alert_email` を元に戻して5からやり直します。それまでの知らせは、メールに届き続けます。

## 友達に使ってもらう

環境ごとに、利用者もプロジェクトも別です。`dev` で作ったものは `prod` に移らないので、**友達には、最初から `prod` のクーポンを渡してください。** 5までを済ませ、`prod` に版が進んでいることが前提です。

1. `prod` の `terraform.tfvars` の `admin_emails` に、自分のメールアドレスを書いて反映する。書いた人だけが、クーポンを作れて、使いすぎる人の利用と、ノートの一般公開を止められる

   ```hcl
   admin_emails = ["you@example.com"]
   ```

   ノートを一般公開して使うなら、問題を知らせてもらう窓口も、`contact_email` に書く。公開ノートの下に出て、だれにでも見えるので、受け取れるか先に確かめておく

   利用規約とプライバシーポリシーに同意してもらうなら、`terms` も書く（下の「規約に同意してもらう」）

2. 2の手順1の公開範囲が「本番」になっているか確かめる。「テスト」のままだと、友達はGoogleのログインで断られる
3. `prod` のNotesのURLの後ろに `/admin` を付けて管理画面を開き、「クーポンを開く」で、期間と人数を選んで作る。出てきたリンクを友達に送る。リンクを見られるのは、このときだけ
4. 友達がリンクを開いてログインし、「クーポンを使う」を押すと、登録が済み、自分のプロジェクトを作れる

運営する人にも、AIプランは自動では付きません。自分の分も、クーポンを作って自分で使ってください。`dev` も同じです。

リンクを違う人に送ってしまったら、同じ画面で「取り消す」を押します。

### 規約に同意してもらう

利用規約とプライバシーポリシーを、ログインしなくても読める場所に置き、`terraform.tfvars` の `terms` に書いて反映します。登録する前に同意を求め、だれが、いつ、どの版に同意したかを残します。

```hcl
terms = [
  {
    version     = "2027-01-15"
    url         = "https://example.com/terms"
    privacy_url = "https://example.com/privacy"
    points = [
      "18歳以上の人だけが使えます",
      "AIを使うと、答えに必要な文章が、アメリカの会社のAnthropic, PBCに送られます",
    ]
  },
]
```

- `version` は、効力が生じる日
- `points` は、同意のボタンのそばに出す要点。文書を開かない人にも伝えたいことを書く。使える年齢と、AIの文章を外国の会社に送ることは、忘れずに書く。送り先は、3で選んだつなぎ方で変わる

規約を変えるときは、いまの版を残したまま、下に足して反映します。

```hcl
  {
    version     = "2027-06-01"
    url         = "https://example.com/terms/2027-06-01"
    privacy_url = "https://example.com/privacy"
    points      = ["18歳以上の人だけが使えます"]
    changes     = "AIプランの料金を変えます"
  },
```

反映するとすぐに、使っている人の画面の上に、変わる日、`changes` の文、新しい文書へのリンクが出ます。その日（日本時間）になると、新しい版に替わり、全員にもう一度同意を求めます。何日前に知らせるかは、規約の決まりに合わせてください。前の版の文書は、その日まで、もとのURLで読めるようにしておきます。

同意しない人も、プロジェクトの設定と、アカウントの画面だけは開けます。ノートを書き出してから、退会できます。

## 次の環境へ進める

GitHubのActionsで「Notes: stagingかprodへ進める」を選び、mainで、行き先を選んで動かします。

進むのは、1つ前の環境でいま動いている版です。作り直さず、確かめたものと同じイメージを使います。1つ前の環境で配備が最後まで通っていない版は、進めません。同じ版をもう一度進めても、困ることは起きません。

版は、`notes/` を最後に変えたコミットです。ほかの製品の変更がmainに入っても、版は変わりません。

## prodを大きくする

`prod` は、`dev` と同じ小さい構成で始まります。データベースはいちばん小さいもの（`db-f1-micro`）で、サーバーは、使われていない間は止まります。止まっていたあとの最初の1回は、少し待ちます。

**`db-f1-micro` は試すためのもので、Google Cloudの稼働の保証（SLA）に入りません**（[公式の説明](https://docs.cloud.google.com/sql/docs/postgres/instance-settings)）。知り合いのほかにも使ってもらう前か、遅いと感じるようになったら、大きくしてください。

1. `infra/terraform/environments/prod/main.tf` の、`database_tier` から `database_pool` までを、次の2行に替える。書かなかったものは、`modules/environment/variables.tf` の値になる

   ```hcl
   database_tier = "db-custom-1-3840"
   min_instances = 1
   ```

2. 使う人の少ない時間に、mainに入れて、「Notes: 構成を反映する」を `prod` で動かす。6を済ませていなければ、`terraform apply` する。データベースは作り直されず、中身は残るが、1分ほどつながらなくなる

使われなくても、月に100ドルを超える費用がかかるようになります（おおよその見込み）。`min_instances` を1にすると、同期サーバーが応答するかの見張りも始まります。小さい構成では、見張りが同期サーバーを起こし続けて費用がかかるので、行いません。台数や接続の数だけを変えるときは、`variables.tf` の `database_pool` の説明にある上限に収めてください。

## だれでも登録できるようにする

最初は、招待かクーポンのある人だけが登録できます。だれでも登録できるようにする前に、次を済ませてください。

1. 「prodを大きくする」を済ませる。小さい構成のままだと、人が増えただけで、つながらなくなる
2. `alert_email` か `alert_slack` を入れる。使いすぎや、大量のアクセスを受けたときに、知らせが届く
3. Google Cloudの請求の画面で、予算のアラートを付ける。アラートは知らせるだけで、費用を止めはしない
4. `ai_limits_usd` の `free_total_month` と `total_month` を、払ってよい額にする
5. `infra/terraform/environments/prod/main.tf` の `module` の中に、次の1行を足して反映する

   ```hcl
   signup_mode = "open"
   ```

閉じるときは、この1行を消して反映します。もう登録した人は、そのまま使えます。

相手ごとの上限は、最初から働いています（READMEの「大量アクセスの制限」）。ただし、多くの回線から一度に押し寄せるものは、断るだけでも、届いた数に応じた費用がかかります（100万回で0.4ドルほど。[Cloud Runの料金](https://cloud.google.com/run/pricing)）。そこまで備えるなら、ロードバランサーにCloud Armorを付けて、Cloud Runに届く前に断ります。使われなくても、ロードバランサーと合わせて月に25ドルほどかかるようになります（おおよその見込み）。

## 構成が増えた版に上げる

新しい版の説明に「構成が増えた」とあったら、その版が入る前に、その環境で `terraform apply` をしてください。`dev` はmainに入れる前、`staging` と `prod` は進める前です。先に配備すると、まだないサーバーに出そうとして失敗します。

6を済ませていれば、`dev` は何もしなくて構いません。mainに入れると、構成の反映、配備の順に進みます。`staging` と `prod` は、進める前に「Notes: 構成を反映する」を動かします。

## devやstagingも独自ドメインにする

`dev` と `staging` は、`run.app` のURLで十分です。独自ドメインにするなら、5の「prodのドメインを用意する」と同じ手順で行います。`APP_URL` と `SYNC_URL` が変わるので、GitHubの Variables を直し、次の環境の `SOURCE_APP_URL` も同じ値にします。環境ごとに、ロードバランサーの費用がかかります。

## 困ったとき

- **配備に失敗した**：API、同期、AIのサーバーは、自動で前の版に戻ります。データベースの表は戻りません。
- **「mainの中に見つかりません」と出て進めない**：1つ前の環境が応答していないか、`SOURCE_APP_URL` が違います。`<SOURCE_APP_URL>/api/ready` を開き、`version` が出るか確かめます。
- **「イメージを写す」で止まる**：`not found` なら、1つ前の環境の配備が最後まで通っていません。そちらをやり直します。権限の失敗なら、5の手順1の `next_deployer` を確かめます。
- **ログインの小窓が開いてすぐ「ログインできませんでした」と出る**：2の手順4の「承認済みドメイン」に、Notesのドメインが入っているか確かめます。
- **手で前の版に戻す**：`gcloud run services update-traffic brainoid-notes --region asia-northeast1 --to-revisions <版の名前>=100`。同期サーバーなら `brainoid-notes` を `brainoid-notes-sync` に変えます。次の配備で、最新の版に切り替わります。本文の形式を変えた版（READMEの「本文の形式を変えるとき」）から戻すと、戻すまでに開いたノートは、新しい版を配備し直すまで開けません。
- **「オフラインです」と出続ける**：`<SYNC_URL>/health` を開いて応答するか確かめ、Cloud Runの `brainoid-notes-sync` のログを見ます。書いた分は、書いた人のブラウザに残っているので、直ると送られます。
- **多くの人に「短い間に多くの操作がありました」と出る**：Cloud Runの `brainoid-notes` のログで「使いすぎている人を断りました」を探し、同じ `uid` が続いていないか見ます。続いていれば、アカウントの画面の「利用者を開く」で `uid` の値を探すと、だれかがわかり、利用を止められます。だれも多く使っていないのに出るなら、相手のIPアドレスを見分けられず、全員をまとめて数えています。Cloud Runの手前に別の装置を足していないか確かめ、足したなら `CLIENT_IP_HEADER` を合わせます。
- **AIが「つながりません」と言う**：Cloud Runの `brainoid-notes-worker` のログを見ます。403か404なら、モデルがまだ有効になっていません。`ai_anthropic` を入れたあとで `Token exchange failed` とあれば、Claude Consoleの「Workload identity」の履歴に、断られた理由が出ています。3の「記事も丸ごと読めるようにする」の手順4の値と見比べます。クレジットが切れていないかも確かめます。
- **AIが記事を読めないと言う**：会員だけが読める記事や、読み取りを断っているサイト、画面を開いてから中身が出るサイトは読めません。ノートのURLが、コードの中ではなく、リンクになっているかも確かめます。
- **`@AI` やエージェントが、Webを検索しない**：`brainoid-notes-worker` のログに「Webの道具を断られたので、Webなしで続けました」と `FAILED_PRECONDITION` があれば、組織の決まりでWeb検索が止められています。3の手順3を見てください。`ai_anthropic` を入れたあとなら、Claude Consoleの「Capabilities」を確かめます。
- **エージェントが時刻に働かない**：エージェントのノートの下に、停止している理由が出ていないか見ます。何も出ていなければ、Cloud Schedulerの `brainoid-notes-agents` が動いているか、`brainoid-notes-worker` のログに `/tick` があるかを見ます。同じ時刻に多くのエージェントが重なると、4つずつ順に働くので、遅れることがあります。
- **AIが「混み合っていて」と言い続ける**：Model Gardenの割り当てを使い切っています。増やすように申し込みます。`ai_anthropic` を入れたあとなら、Claude Consoleの「Limits」で、いまの上限を確かめます。
- **「remaining connection slots are reserved」と出る**：データベースの接続が足りません。`variables.tf` の `database_pool` の説明を見て、台数か接続の数を減らすか、データベースを大きくします。
- **データを過去の時刻に戻す**：Cloud SQLの「特定の時点に復元」で、7日以内の時刻を選び、別のインスタンスとして作ります。元のものを上書きしないので、中身を確かめてから切り替えられます。
- **「承認する人を登録してください」と出て止まる**：6の準備の手順3の、`note-<環境>-terraform` に「Required reviewers」が入っていません。環境の名前も確かめます。
- **「くわしい内容」が開けない**：Google Cloudのプロジェクトを見られるアカウントで開いているか確かめます。複数のアカウントでログインしているなら、URLの最後に `?authuser=1`（2つ目のアカウント）を付けます。
- **「承認を待つ間に変更の内容が変わった」と出る**：何も反映していません。「Re-run all jobs」で調べ直し、新しい内容を承認します。
- **構成の反映が、権限が足りないと言って止まる**：Terraformに新しい種類のものや権限を足したときは、`infra/bootstrap-actions.sh` の役割の一覧にも足し、オーナーがもう一度動かします。`terraform.tfvars` が要るので、先に取り出しておきます。
- **「No NotificationChannel found」と出て、構成の反映が止まる**：`alert_slack` と同じ表示名のSlackが、Google Cloudの「通知チャンネル」の画面にありません。表示名を合わせるか、「知らせをSlackで受け取る」の手順2からつなぎ直します。
- **「Error acquiring the state lock」と出る**：反映の途中で処理が止まり、鍵が残っています。ほかに動いている反映がないことを確かめ、PCのその環境のフォルダで `terraform force-unlock <表示されたID>` を動かします。
- **構成を消す**：データベースは、設定の画面とTerraformの両方で守られています。`database.tf` の2つの `deletion_protection` を `false` にして適用してから、消してください。
