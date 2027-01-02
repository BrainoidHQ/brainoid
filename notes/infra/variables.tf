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
  description = "画面とAPIのサーバー。AIの仕事を、列に入れる"
  type        = string
}

variable "scheduler" {
  description = "決まった時刻に動かすための、サービスアカウント"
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
  description = "1つの回線から大量に来たら断る決まり（infra/modules/environment/domain.tf）"
  type        = string
  default     = null
  validation {
    condition     = (var.security_policy != null) == var.behind_load_balancer
    error_message = "ロードバランサーを通すときは、security_policyも渡してください。"
  }
}

variable "visitor_headers" {
  description = "ロードバランサーが書き足す、相手のIPアドレスのヘッダー"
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
