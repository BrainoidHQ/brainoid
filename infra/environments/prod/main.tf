# OpenTofuで動かす。下の encryption はTerraformにないので、まちがえて terraform で動かしても、何も起きずに止まる。
terraform {
  required_version = ">= 1.13"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
  # バケットは infra/bootstrap.sh が作る。ログインの設定（infra/sign-in）も、同じバケットの別の場所に入る。
  # tofu init -backend-config="bucket=<プロジェクトID>-tfstate"
  backend "gcs" {
    prefix = "brainoid"
  }
  # stateと、ファイルに残す変更の一覧は、手元で暗号化してから保存する。バケットを読めても、鍵を使う権限がなければ中は見えない。
  # enforcedは、暗号化されていないものを、読むことも書くことも断る。鍵は infra/bootstrap.sh が作る。
  encryption {
    key_provider "gcp_kms" "state" {
      kms_encryption_key = "projects/${var.project_id}/locations/asia-northeast1/keyRings/brainoid-shared/cryptoKeys/environment"
      key_length         = 32
    }
    method "aes_gcm" "state" {
      keys = key_provider.gcp_kms.state
    }
    state {
      method   = method.aes_gcm.state
      enforced = true
    }
    plan {
      method   = method.aes_gcm.state
      enforced = true
    }
  }
}

provider "google" {
  project               = var.project_id
  region                = "asia-northeast1"
  billing_project       = var.project_id
  user_project_override = true
  # 請求の画面で、製品ごとの費用を分けて見られるようにする。1つの製品だけが使うものには、製品の infra/ が別の名前を付ける。
  default_labels = { product = "brainoid" }
}

variable "project_id" {
  type = string
}

variable "github_repository_id" {
  type = string
}

variable "allowed_emails" {
  type = list(string)
}

variable "admin_emails" {
  description = "このサービスを運営する人のGoogleアカウント。管理画面（Brainoid Admin）を使える"
  type        = list(string)
  default     = []
}

variable "contact_email" {
  description = "公開ノートなどの問題を、外部の人が報告する窓口。だれにでも表示される"
  type        = string
  default     = ""
}

variable "sign_in_providers" {
  description = "ログインに使えるサービス。書き方は terraform.tfvars.example"
  type        = list(string)
  default     = ["google"]
}

variable "terms" {
  description = "利用者に同意してもらう、利用規約とプライバシーポリシーの版の一覧。書き方は terraform.tfvars.example"
  type = list(object({
    version     = string
    url         = string
    privacy_url = string
    points      = optional(list(string), [])
    changes     = optional(string)
  }))
  default = []
}

variable "ai_balance" {
  description = "AIの費用を、1人ごとの残高から差し引く。書き方は terraform.tfvars.example"
  type = object({
    yen_per_usd = number
    trial_yen   = optional(number, 300)
  })
  default = null
}

variable "plus" {
  description = "有料プランのBrainoid Plus。書き方は terraform.tfvars.example"
  type = object({
    storage_gb   = optional(number, 30)
    history_days = optional(number, 365)
    recording_mb = optional(number, 2048)
    yen          = optional(number, 680)
  })
  default = null
}

variable "payments" {
  description = "カードでの支払い。先に account/infra/stripe.sh を動かす。書き方は terraform.tfvars.example"
  type = object({
    portal         = string
    disclosure_url = optional(string, "")
  })
  default = null
}

variable "notes_domain" {
  description = "Notesを開くドメイン。共有したリンクや公開ノートのURLに残るので、運用開始後は変更しない"
  type        = string
  nullable    = false
}

variable "account_domain" {
  description = "ログインとアカウントの画面を開くドメイン。Notesとは別の名前にする"
  type        = string
  nullable    = false
}

variable "drive_domain" {
  description = "画像と録音を管理する画面を開くドメイン。これも、別の名前にする"
  type        = string
  nullable    = false
}

variable "admin_domain" {
  description = "運営者の管理画面を開くドメイン。これも、別の名前にする"
  type        = string
  nullable    = false
}

variable "alert_email" {
  type    = string
  default = null
}

variable "alert_slack" {
  type    = string
  default = null
}

variable "budget" {
  type = object({
    monthly = number
    email   = optional(string)
  })
  default = null
}

variable "ai_anthropic" {
  type = object({
    organization_id    = string
    federation_rule_id = string
    service_account_id = string
    workspace_id       = string
  })
  default = null
}

module "environment" {
  source               = "../../modules/environment"
  environment          = "prod"
  project_id           = var.project_id
  github_repository_id = var.github_repository_id
  allowed_emails       = var.allowed_emails
  admin_emails         = var.admin_emails
  contact_email        = var.contact_email
  sign_in_providers    = var.sign_in_providers
  terms                = var.terms
  ai_balance           = var.ai_balance
  plus                 = var.plus
  payments             = var.payments
  notes_domain         = var.notes_domain
  account_domain       = var.account_domain
  drive_domain         = var.drive_domain
  admin_domain         = var.admin_domain
  alert_email          = var.alert_email
  alert_slack          = var.alert_slack
  budget               = var.budget
  ai_anthropic         = var.ai_anthropic

  # 使う人が少ない間の、小さい構成。大きくする手順は docs/setup-google-cloud.md の「Scale up prod」。
  database_tier = "db-f1-micro"
  max_instances = 2
  # db-f1-microは、25個までしかつながらない。
  max_sync_instances   = 1
  max_worker_instances = 1
  database_pool        = 2
}

output "notes_url" {
  value = module.environment.notes_url
}

output "account_url" {
  value = module.environment.account_url
}

output "drive_url" {
  value = module.environment.drive_url
}

output "admin_url" {
  value = module.environment.admin_url
}

output "domain_ip_address" {
  value = module.environment.domain_ip_address
}

output "deployer" {
  value = module.environment.deployer
}

output "github_variables" {
  value = module.environment.github_variables
}
