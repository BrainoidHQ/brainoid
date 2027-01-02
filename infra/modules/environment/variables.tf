variable "environment" {
  description = "dev、staging、prodのどれか。GitHubのEnvironmentも、同じ名前"
  type        = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "dev、staging、prodのどれかにしてください。"
  }
}

variable "project_id" {
  description = "Google CloudのプロジェクトID。環境ごとに分ける"
  type        = string
}

variable "region" {
  type    = string
  default = "asia-northeast1"
}

variable "github_repository_id" {
  description = "デプロイを許可するリポジトリの番号。名前は、手放すと他人が取得できるので使わない"
  type        = string
  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.github_repository_id))
    error_message = "名前ではなく、gh api repos/<持ち主>/<リポジトリ> --jq .id で表示される番号を書いてください。"
  }
}

variable "allowed_emails" {
  description = "招待なしで登録できる人。最初の1人は必ず書く"
  type        = list(string)
}

variable "admin_emails" {
  description = "このサービスを運営する人のGoogleアカウント。招待なしで登録でき、管理画面（Brainoid Admin）を使える"
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for email in var.admin_emails : can(regex("^[^@[:space:],:]+@[^@[:space:],:]+[.][^@[:space:],:]+$", email))])
    error_message = "admin_emailsには、メールアドレスだけを、1つずつ分けて書いてください。"
  }
}

variable "contact_email" {
  description = "公開ノートなどの問題を、外部の人が報告する窓口。だれにでも表示される。空なら、案内を表示しない"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^([^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+)?$", var.contact_email))
    error_message = "メールアドレスを1つだけ書いてください。"
  }
}

variable "sign_in_providers" {
  description = "ログインに使えるサービス。先に、Identity Platformの画面で設定しておく（docs/setup-google-cloud.md の「Add GitHub sign-in」）"
  type        = list(string)
  default     = ["google"]
  validation {
    condition = length(var.sign_in_providers) > 0 && alltrue([
      for provider in var.sign_in_providers : contains(["google", "github"], provider)
    ])
    error_message = "googleとgithubから、1つ以上を選んでください。"
  }
}

variable "terms" {
  description = "利用者に同意してもらう、利用規約とプライバシーポリシーの版の一覧。古い順に書く。versionは施行日。pointsは、同意の画面に表示する要点。changesは、前の版からの変更点。空なら、同意を求めない"
  type = list(object({
    version     = string
    url         = string
    privacy_url = string
    points      = optional(list(string), [])
    changes     = optional(string)
  }))
  default = []
  validation {
    condition = alltrue([for terms in var.terms :
      startswith(terms.url, "https://") && startswith(terms.privacy_url, "https://") &&
      can(regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}$", terms.version))
    ])
    error_message = "urlとprivacy_urlは https:// で始まるURL、versionは 2027-01-15 のような日付にしてください。"
  }
  validation {
    condition     = join(" ", var.terms[*].version) == join(" ", sort(distinct(var.terms[*].version)))
    error_message = "termsは、versionの古い順に並べてください。同じ日付は使えません。"
  }
  validation {
    condition     = alltrue([for n, terms in var.terms : n == 0 || try(length(trimspace(terms.changes)) > 0, false)])
    error_message = "termsの2つ目からは、前の版からの変更点を、changesに書いてください。"
  }
}

variable "signup_mode" {
  description = "invite：招待された人だけ。open：だれでも"
  type        = string
  default     = "invite"
}

variable "notes_domain" {
  description = "Notesのドメイン。指定すると、ロードバランサーとCDNを前段に置く。nullならrun.appのURLで使う"
  type        = string
  default     = null
  validation {
    condition     = var.notes_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$", var.notes_domain))
    error_message = "notes.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
}

variable "account_domain" {
  description = "ログインとアカウントの画面（Brainoid Account）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く。同じサーバーが、ドメインによって応答を切り替える"
  type        = string
  default     = null
  validation {
    condition     = var.account_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$", var.account_domain))
    error_message = "account.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
  validation {
    condition     = (var.account_domain == null) == (var.notes_domain == null) && (var.notes_domain == null || var.account_domain != var.notes_domain)
    error_message = "notes_domainとaccount_domainは、両方を、別々の名前で書いてください。片方だけでは動きません。"
  }
}

variable "drive_domain" {
  description = "画像と録音を管理する画面（Brainoid Drive）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く。これも、同じサーバーが応答する"
  type        = string
  default     = null
  validation {
    condition     = var.drive_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$", var.drive_domain))
    error_message = "drive.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
  validation {
    condition     = (var.drive_domain == null) == (var.notes_domain == null) && (var.notes_domain == null || !contains(compact([var.notes_domain, var.account_domain]), coalesce(var.drive_domain, "-")))
    error_message = "drive_domainは、notes_domainとaccount_domainと一緒に、別の名前で書いてください。"
  }
}

variable "admin_domain" {
  description = "運営者の管理画面（Brainoid Admin）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く"
  type        = string
  default     = null
  validation {
    condition     = var.admin_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$", var.admin_domain))
    error_message = "admin.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
  validation {
    condition     = (var.admin_domain == null) == (var.notes_domain == null) && (var.notes_domain == null || !contains(compact([var.notes_domain, var.account_domain, var.drive_domain]), coalesce(var.admin_domain, "-")))
    error_message = "admin_domainは、notes_domain、account_domain、drive_domainと一緒に、別の名前で書いてください。"
  }
}

variable "database_tier" {
  type = string
}

variable "database_high_availability" {
  description = "trueにすると、別のゾーンに予備を置く。費用はおよそ2倍"
  type        = bool
  default     = false
}

variable "min_instances" {
  description = "0なら、使われていない間は費用がかからない。その代わり、最初のアクセスが遅く、同期サーバーの応答は監視しない"
  type        = number
  default     = 0
}

variable "max_instances" {
  description = "想定外の費用を防ぐ上限"
  type        = number
  default     = 4
}

variable "max_sync_instances" {
  description = "同期サーバーの上限。1台で1000人まで接続できる"
  type        = number
  default     = 2
}

variable "database_pool" {
  description = <<-EOT
    1台のサーバーが使うデータベース接続の数。
    デプロイ中は新旧の版が並ぶので、(max_instances + max_sync_instances + max_worker_instances + 管理画面の1) × この数 × 2 が、
    データベースの上限（db-f1-microは25、3.75GBのメモリなら100）に収まるようにする
  EOT
  type        = number
  default     = 5
}

variable "max_worker_instances" {
  description = "AIのサーバーの上限。1台で、返事とエージェントを合わせて8つを同時に受け持つ"
  type        = number
  default     = 2
  validation {
    condition     = var.max_worker_instances >= 1
    error_message = "AIを使わないときは、これを0にせず、ai_enabled を false にしてください。"
  }
}

variable "ai_enabled" {
  description = "falseにすると、AIに関するものを画面に表示しない"
  type        = bool
  default     = true
}

variable "ai_tidying" {
  description = <<-EOT
    trueにすると、「ノートの自動整理」のスイッチが、プロジェクトの設定に表示される
    オンにしたプロジェクトでは、書いた文章を、依頼がなくてもAIに送信する。正しく整理できるかを評価してから有効にする（docs/development.md）
  EOT
  type        = bool
  default     = false
}

variable "ai_model" {
  description = "使うClaudeのモデル。料金を notes/core/src/ai/pricing.ts に書いてあるものだけが使える"
  type        = string
  default     = "claude-sonnet-5-6"
}

variable "ai_location" {
  description = "モデルを動かす場所。global：世界のどこか。us、eu：その地域の中（料金は1割増し）"
  type        = string
  default     = "global"
  validation {
    condition     = contains(["global", "us", "eu"], var.ai_location)
    error_message = "現在、Claudeを動かせる場所は、global、us、euのいずれかです。"
  }
}

variable "ai_anthropic" {
  description = <<-EOT
    Anthropicと直接契約したClaudeに接続するための、4つのID。Claude Consoleで作る（docs/setup-google-cloud.md）
    指定すると、AIの接続先がそちらに切り替わり、Webの記事を全文読めるようになる
    nullなら、GoogleのModel GardenにあるClaudeを使う
    どれも鍵ではなく、これだけでは接続できない。それでも、リポジトリには入れず、terraform.tfvars に書く
  EOT
  type = object({
    organization_id    = string
    federation_rule_id = string
    service_account_id = string
    workspace_id       = string
  })
  default = null
  validation {
    condition = var.ai_anthropic == null || alltrue([
      can(regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", var.ai_anthropic.organization_id)),
      can(regex("^fdrl_[0-9A-Za-z]+$", var.ai_anthropic.federation_rule_id)),
      can(regex("^svac_[0-9A-Za-z]+$", var.ai_anthropic.service_account_id)),
      can(regex("^wrkspc_[0-9A-Za-z]+$", var.ai_anthropic.workspace_id)),
    ])
    error_message = "organization_id はUUID、federation_rule_id は fdrl_、service_account_id は svac_、workspace_id は wrkspc_ で始まる文字です。"
  }
  validation {
    condition     = var.ai_anthropic == null || var.ai_location != "eu"
    error_message = "Anthropicに直接接続するときは、処理する場所をヨーロッパに限定できません。ai_location は global か us にしてください。"
  }
}

variable "ai_balance" {
  description = <<-EOT
    AIの費用を、1人ごとの残高から、使った分だけ差し引く。nullなら残高を使わず、1人ごとの月の上限（ai_limits_usd の person_month）だけを決める
    yen_per_usd：AIの定価1ドル分を、残高から何円差し引くか。変更しても、すでに差し引いた分は変わらない
    trial_yen：登録した人に、1回だけ付与する残高（円）
  EOT
  type = object({
    yen_per_usd = number
    trial_yen   = optional(number, 300)
  })
  default = null
  validation {
    condition = var.ai_balance == null || try(
      var.ai_balance.yen_per_usd >= 1 && floor(var.ai_balance.yen_per_usd) == var.ai_balance.yen_per_usd &&
      var.ai_balance.trial_yen >= 0 && floor(var.ai_balance.trial_yen) == var.ai_balance.trial_yen, false
    )
    error_message = "yen_per_usdは1以上、trial_yenは0以上の整数にしてください。"
  }
}

variable "ai_limits_usd" {
  description = <<-EOT
    AIの費用の上限（ドル）。省略したものは、下の値になる
    reply：返事1つ、agent_run：エージェントの1回
    person_month：残高を使わないときに、1人が1か月に使える分
    tidy_run：ノートの自動整理1回
    agent_day：エージェントの自動実行とノートの自動整理を合わせた、1人の1日分
    total_month：全員を合わせた1か月分。達しても、購入した残高は使える
    trial_total_month：そのうち、登録時に付与するお試し分の、全員の合計。省略すると、total_month の4割
  EOT
  type = object({
    reply             = optional(number, 0.3)
    agent_run         = optional(number, 0.5)
    tidy_run          = optional(number, 0.02)
    person_month      = optional(number, 5)
    agent_day         = optional(number, 1)
    total_month       = optional(number, 50)
    trial_total_month = optional(number)
  })
  default = {}
}

variable "alert_email" {
  description = "停止やエラーの発生を、メールで通知する先。alert_slack と両方nullなら、監視しない"
  type        = string
  default     = null
}

variable "alert_slack" {
  description = "同じ内容をSlackで通知する先。Google Cloudの画面でSlackと連携したときに付けた表示名（docs/setup-google-cloud.md）"
  type        = string
  default     = null
}

variable "budget" {
  description = "このプロジェクトの、1か月のGoogle Cloudの費用。monthly（請求先アカウントの通貨）を超えたら、emailに通知する。Slackのチャンネルのメールアドレスを書くと、Slackに届く。emailを省略すると、請求先アカウントの管理者に届く。nullなら、通知しない"
  type = object({
    monthly = number
    email   = optional(string)
  })
  default = null
  validation {
    condition     = try(var.budget.monthly, 1) >= 1 && try(floor(var.budget.monthly) == var.budget.monthly, true)
    error_message = "budgetのmonthlyは、1以上の整数にしてください。"
  }
}

variable "storage_gb_per_person" {
  description = "1人が保存できる、画像と録音の合計容量（GB）。減らしても保存済みのものは削除されず、新しく追加できなくなる"
  type        = number
  default     = 1

  validation {
    condition     = var.storage_gb_per_person > 0
    error_message = "storage_gb_per_person は、0より大きくしてください。"
  }
}

variable "history_days" {
  description = "ノートの以前の版を残す日数。削除したノートを戻せる日数（30日）より短くはできない"
  type        = number
  default     = 30

  validation {
    condition     = var.history_days >= 30 && floor(var.history_days) == var.history_days
    error_message = "history_days は、30以上の整数にしてください。"
  }
}

variable "recording_mb" {
  description = "議事録を作成できる録音や動画の、1ファイルの大きさ（MB）"
  type        = number
  default     = 200

  validation {
    condition     = var.recording_mb > 0 && floor(var.recording_mb) == var.recording_mb
    error_message = "recording_mb は、1以上の整数にしてください。"
  }
}

variable "plus" {
  description = <<-EOT
    有料プランのBrainoid Plus。利用できる量が増える。nullなら、利用者の画面にも管理画面にも表示しない
    storage_gb：Brainoid Plusの人が保存できる、画像と録音の合計容量（GB）
    history_days：プロジェクトの持ち主がBrainoid Plusの人なら、ノートの以前の版を残す日数
    recording_mb：Brainoid Plusの人が議事録を作成できる、録音や動画の1ファイルの大きさ（MB）
    yen：月額料金（円、税込）。変更しても、すでに契約している人の料金は変わらない
  EOT
  type = object({
    storage_gb   = optional(number, 30)
    history_days = optional(number, 365)
    recording_mb = optional(number, 2048)
    yen          = optional(number, 680)
  })
  default = null
  validation {
    condition = var.plus == null || try(
      var.plus.history_days >= var.history_days && floor(var.plus.history_days) == var.plus.history_days &&
      var.plus.recording_mb >= var.recording_mb && floor(var.plus.recording_mb) == var.plus.recording_mb, false
    )
    error_message = "plusのhistory_daysとrecording_mbは、無料プランの値（history_days、recording_mb）以上の整数にしてください。"
  }
  validation {
    condition = var.plus == null || try(
      var.plus.storage_gb > var.storage_gb_per_person && var.plus.yen >= 50 && floor(var.plus.yen) == var.plus.yen, false
    )
    error_message = "storage_gbは storage_gb_per_person より大きく、yenは50以上の整数にしてください。"
  }
}

variable "payments" {
  description = <<-EOT
    Brainoid PlusとAIの残高を、カードで支払えるようにする。先に account/infra/stripe.sh で鍵を預ける（docs/setup-google-cloud.md）。nullなら、支払いのボタンを表示しない
    portal：解約やカードの変更に使う、Stripeの画面の設定。account/infra/stripe.sh が出す
    disclosure_url：特定商取引法に基づく表記のURL。prodでは必須
  EOT
  type = object({
    portal         = string
    disclosure_url = optional(string, "")
  })
  default = null
  validation {
    condition     = var.payments == null || try(startswith(var.payments.portal, "bpc_"), false)
    error_message = "portalは、account/infra/stripe.sh が出した bpc_ で始まる文字にしてください。"
  }
  validation {
    condition = var.payments == null || try(
      startswith(var.payments.disclosure_url, "https://") || (var.payments.disclosure_url == "" && var.environment != "prod"), false
    )
    error_message = "disclosure_urlは https:// で始まるURLにしてください。prodでは、省けません。"
  }
}

variable "database_alert_gb" {
  description = "データベースがこの容量（GB）を超えたら、毎日通知する。ディスクは自動で増え、減らすことはできない"
  type        = number
  default     = 20
}

variable "image_readers" {
  description = "この環境のイメージの読み取りを許可するサービスアカウント。次の環境のデプロイ用に渡す"
  type        = list(string)
  default     = []
}
