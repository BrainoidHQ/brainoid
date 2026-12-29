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
    prefix = "brainoid-note"
  }
}

provider "google" {
  project               = var.project_id
  region                = "asia-northeast1"
  billing_project       = var.project_id
  user_project_override = true
  # ほかの製品と同じプロジェクトでも、請求の画面で費用を分けて見られるようにする。
  default_labels = { product = "brainoid-note" }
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

variable "domain" {
  type    = string
  default = null
}

variable "alert_email" {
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
  domain               = var.domain
  alert_email          = var.alert_email
  ai_anthropic         = var.ai_anthropic

  database_tier = "db-custom-1-3840"
  min_instances = 1
}

output "app_url" {
  value = module.environment.app_url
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
