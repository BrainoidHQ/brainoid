variable "platform" {
  description = "どのサーバーにも共通の値。infra/modules/environment/main.tf の local.platform"
  type = object({
    project_id        = string
    project_number    = string
    region            = string
    keep              = bool # まちがえて消せないようにするか
    ingress           = string
    network           = string
    subnetwork        = string
    database_instance = string
    placeholder_image = string
  })
}

variable "app_member" {
  description = "画面とAPIのサーバー。AIのジョブをキューに追加する"
  type        = string
}

variable "scheduler" {
  description = "定期実行に使うサービスアカウント"
  type = object({
    email  = string
    member = string
  })
}

variable "behind_load_balancer" {
  description = "独自ドメインを使い、ロードバランサーを通すか"
  type        = bool
  default     = false
}

variable "security_policy" {
  description = "1つのIPアドレスからの大量のアクセスを拒否するルール（infra/modules/environment/domain.tf）"
  type        = string
  default     = null
  validation {
    condition     = (var.security_policy != null) == var.behind_load_balancer
    error_message = "ロードバランサーを通すときは、security_policyも渡してください。"
  }
}

variable "visitor_headers" {
  description = "ロードバランサーが追加する、接続元のIPアドレスのヘッダー"
  type        = list(string)
  default     = []
}

variable "min_instances" {
  type = number
}

variable "max_sync_instances" {
  type = number
}

variable "max_worker_instances" {
  type = number
}

variable "ai_enabled" {
  type = bool
}

variable "sync_env" {
  description = "同時編集のサーバーの設定"
  type        = map(string)
}

variable "worker_env" {
  description = "AIのサーバーの設定"
  type        = map(string)
}
