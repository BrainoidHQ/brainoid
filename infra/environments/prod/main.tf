terraform {
  required_version = ">= 1.11"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
  # バケットは infra/bootstrap.sh が作る。
  # terraform init -backend-config="bucket=<プロジェクトID>-tfstate"
  backend "gcs" {
    prefix = "brainoid-notes"
  }
}

provider "google" {
  project               = var.project_id
  region                = "asia-northeast1"
  billing_project       = var.project_id
  user_project_override = true
  # ほかの製品と同じプロジェクトでも、請求の画面で費用を分けて見られるようにする。
  default_labels = { product = "brainoid-notes" }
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
  description = "公開ノートなどの問題を、外の人が知らせる窓口。だれにでも見える"
  type        = string
  default     = ""
}

variable "sign_in_providers" {
  description = "ログインに使えるサービス。書き方は terraform.tfvars.example"
  type        = list(string)
  default     = ["google"]
}

variable "terms" {
  description = "使う人に同意してもらう、利用規約とプライバシーポリシーの版の一覧。書き方は terraform.tfvars.example"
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
  description = "AIの費用を、1人ごとの残高から引く。書き方は terraform.tfvars.example"
  type = object({
    yen_per_usd = number
    trial_yen   = optional(number, 300)
  })
  default = null
}

variable "plus" {
  description = "会費のBrainoid Plus。書き方は terraform.tfvars.example"
  type = object({
    storage_gb = optional(number, 30)
    yen        = optional(number, 680)
  })
  default = null
}

variable "payments" {
  description = "カードでの支払い。先に infra/stripe.sh を動かす。書き方は terraform.tfvars.example"
  type = object({
    portal         = string
    disclosure_url = optional(string, "")
  })
  default = null
}

variable "domain" {
  description = "Notesを開くドメイン。配ったリンクや公開ノートのURLに残るので、使い始めたら変えない"
  type        = string
  nullable    = false
}

variable "account_domain" {
  description = "ログインとアカウントの画面を開くドメイン。Notesとは別の名前にする"
  type        = string
  nullable    = false
}

variable "drive_domain" {
  description = "入れた画像と録音を見る画面を開くドメイン。これも、別の名前にする"
  type        = string
  nullable    = false
}

variable "admin_domain" {
  description = "運営する人の管理画面を開くドメイン。これも、別の名前にする"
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
  domain               = var.domain
  account_domain       = var.account_domain
  drive_domain         = var.drive_domain
  admin_domain         = var.admin_domain
  alert_email          = var.alert_email
  alert_slack          = var.alert_slack
  ai_anthropic         = var.ai_anthropic

  # 使う人が少ない間の、小さい構成。大きくする手順は docs/setup-google-cloud.md の「Scale up prod」。
  database_tier = "db-f1-micro"
  max_instances = 2
  # db-f1-microは、25個までしかつながらない。
  max_sync_instances   = 1
  max_worker_instances = 1
  database_pool        = 2
}

output "app_url" {
  value = module.environment.app_url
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
