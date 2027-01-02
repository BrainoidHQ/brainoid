# OpenTofuで動かす。下の encryption はTerraformにないので、まちがえて terraform で動かしても、何も起きずに止まる。
terraform {
  required_version = ">= 1.13"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
  # バケットは、製品の準備で作ったもの（notes/infra/bootstrap.sh）を共用する。中の置き場所は、製品ごとに分かれている。
  # tofu init -backend-config="bucket=<プロジェクトID>-tfstate"
  backend "gcs" {
    prefix = "brainoid-shared"
  }
  # stateと、ファイルに残す変更の一覧は、手元で暗号化してから保存する。バケットを読めても、鍵を使う権限がなければ中は見えない。
  # enforcedは、暗号化されていないものを、読むことも書くことも断る。鍵は、根の infra/bootstrap.sh が作る。
  encryption {
    key_provider "gcp_kms" "state" {
      kms_encryption_key = "projects/${var.project_id}/locations/asia-northeast1/keyRings/brainoid-shared/cryptoKeys/state"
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
  billing_project       = var.project_id
  user_project_override = true
}

variable "project_id" {
  type = string
}

variable "authorized_domains" {
  description = "ログインの画面を置いてよいドメイン。書き方は terraform.tfvars.example"
  type        = list(string)
}

module "sign_in" {
  source             = "../../modules/sign-in"
  project_id         = var.project_id
  authorized_domains = var.authorized_domains
}
