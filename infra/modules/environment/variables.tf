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
  description = "配備を許すリポジトリの番号。名前は、手放すと他人が取れるので使わない"
  type        = string
  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.github_repository_id))
    error_message = "名前ではなく、gh api repos/<持ち主>/<リポジトリ> --jq .id で出る番号を書いてください。"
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
  description = "公開ノートなどの問題を、外の人が知らせる窓口。だれにでも見える。空なら、案内を出さない"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^([^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+)?$", var.contact_email))
    error_message = "メールアドレスを1つだけ書いてください。"
  }
}

variable "sign_in_providers" {
  description = "ログインに使えるサービス。先に、Identity Platformの画面でつないでおく（docs/setup-google-cloud.md の「Add GitHub sign-in」）"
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
  description = "使う人に同意してもらう、利用規約とプライバシーポリシーの版の一覧。古い順に書く。versionは、効力が生じる日。pointsは、同意の画面に出す要点。changesは、前の版から変わったこと。空なら、同意を求めない"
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
    error_message = "termsの2つ目からは、前の版から変わったことを、changesに書いてください。"
  }
}

variable "signup_mode" {
  description = "invite：招待された人だけ。open：だれでも"
  type        = string
  default     = "invite"
}

variable "notes_domain" {
  description = "Notesのドメイン。入れると、ロードバランサーとCDNを前に置く。nullならrun.appのURLで使う"
  type        = string
  default     = null
  validation {
    condition     = var.notes_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?[.])+[a-z]{2,}$", var.notes_domain))
    error_message = "notes.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
}

variable "account_domain" {
  description = "ログインとアカウントの画面（Brainoid Account）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く。同じサーバーが、ドメインを見て答え分ける"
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
  description = "入れた画像と録音を見る画面（Brainoid Drive）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く。これも、同じサーバーが答える"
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
  description = "運営する人の管理画面（Brainoid Admin）を開くドメイン。notes_domainを書くなら、別の名前で必ず書く"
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
  description = "trueにすると、別の場所に予備を置く。費用はおよそ2倍"
  type        = bool
  default     = false
}

variable "min_instances" {
  description = "0なら、使われていない間は費用がかからない。その代わり、最初の1回が遅く、同期サーバーが応答するかは見張らない"
  type        = number
  default     = 0
}

variable "max_instances" {
  description = "想定外の費用を防ぐ上限"
  type        = number
  default     = 4
}

variable "max_sync_instances" {
  description = "同期サーバーの上限。1台で1000人までつながる"
  type        = number
  default     = 2
}

variable "database_pool" {
  description = <<-EOT
    1台のサーバーが使うデータベース接続の数。
    配備中は新旧の版が並ぶので、(max_instances + max_sync_instances + max_worker_instances + 管理画面の1) × この数 × 2 が、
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
  description = "falseにすると、AIに関わるものを画面に何も出さない"
  type        = bool
  default     = true
}

variable "ai_tidying" {
  description = <<-EOT
    trueにすると、ノートを自動で整えるスイッチが、プロジェクトの設定に出る
    オンにしたプロジェクトでは、書いた文章を、聞かれなくてもAIに送る。正しく整えられるかを測ってからにする（docs/development.md）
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
    error_message = "いまのClaudeが動くのは、global、us、euのどれかです。"
  }
}

variable "ai_anthropic" {
  description = <<-EOT
    Anthropicと直接契約したClaudeにつなぐための、4つのID。Claude Consoleで作る（docs/setup-google-cloud.md）
    入れると、AIのつなぎ先がそちらに替わり、Webの記事を丸ごと読めるようになる
    nullなら、GoogleのModel GardenにあるClaudeを使う
    どれも鍵ではなく、これだけではつながらない。それでも、リポジトリには入れず、terraform.tfvars に書く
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
    error_message = "Anthropicに直接つなぐときは、ヨーロッパの中だけでは動かせません。ai_location は global か us にしてください。"
  }
}

variable "ai_balance" {
  description = <<-EOT
    AIの費用を、1人ごとの残高から、使った分だけ引く。nullなら残高を使わず、1人ごとの月の上限（ai_limits_usd の person_month）だけを決める
    yen_per_usd：AIの定価1ドル分を、残高から何円引くか。変えても、もう引いた分は変わらない
    trial_yen：登録した人に、1回だけ渡す残高（円）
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
    AIの費用の上限（ドル）。書かなかったものは、下の値になる
    reply：返事1つ、agent_run：エージェントの1回
    person_month：残高を使わないときに、1人が1か月に使える分
    tidy_run：ノートを自動で整える1回
    agent_day：1人の分で、自動で動くエージェントと、自動で整える分を合わせた1日
    total_month：すべての人を合わせた月。達しても、買った残高は使える
    trial_total_month：そのうち、登録したときにもらうお試しの分を、全員で合わせた額。書かなければ、total_month の4割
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
  description = "止まったときやエラーが出たときに、メールで知らせる先。alert_slack と両方nullなら、見張らない"
  type        = string
  default     = null
}

variable "alert_slack" {
  description = "同じことをSlackで知らせる先。Google Cloudの画面でSlackをつないだときに付けた表示名（docs/setup-google-cloud.md）"
  type        = string
  default     = null
}

variable "budget" {
  description = "1か月の、このプロジェクトのGoogle Cloudの費用。monthly（請求先アカウントの通貨）を超えたら、emailに知らせる。Slackのチャンネルに付けたメールアドレスを書くと、Slackに届く。emailがなければ、請求先アカウントを管理する人に届く。nullなら、知らせない"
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
  description = "1人が入れておける、画像と録音を合わせた大きさ（GB）。減らしても、入れてあるものは消えず、新しく入れられなくなる"
  type        = number
  default     = 1

  validation {
    condition     = var.storage_gb_per_person > 0
    error_message = "storage_gb_per_person は、0より大きくしてください。"
  }
}

variable "plus" {
  description = <<-EOT
    会費のBrainoid Plus。入れておける大きさが増える。nullなら、画面にも管理画面にも、何も出さない
    storage_gb：会費の人が入れておける、画像と録音を合わせた大きさ（GB）
    yen：1か月の会費（円、税込み）。変えても、すでに払っている人の会費は変わらない
  EOT
  type = object({
    storage_gb = optional(number, 30)
    yen        = optional(number, 680)
  })
  default = null
  validation {
    condition = var.plus == null || try(
      var.plus.storage_gb > var.storage_gb_per_person && var.plus.yen >= 50 && floor(var.plus.yen) == var.plus.yen, false
    )
    error_message = "storage_gbは storage_gb_per_person より大きく、yenは50以上の整数にしてください。"
  }
}

variable "payments" {
  description = <<-EOT
    カードで、会費とAIの残高を払えるようにする。先に account/infra/stripe.sh で鍵を預ける（docs/setup-google-cloud.md）。nullなら、払うボタンを出さない
    portal：解約やカードの変更に使う、Stripeの画面の設定。account/infra/stripe.sh が出す
    disclosure_url：特定商取引法に基づく表記のURL。prodでは必ず要る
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
  description = "データベースがこの大きさ（GB）を超えたら、毎日知らせる。ディスクは自動で増え、減らすことはできない"
  type        = number
  default     = 20
}

variable "image_readers" {
  description = "この環境のイメージを読んでよいサービスアカウント。次の環境の配備用に渡す"
  type        = list(string)
  default     = []
}
