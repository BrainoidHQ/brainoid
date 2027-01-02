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

variable "domain" {
  description = "独自ドメイン。nullなら、run.appのURLで使う"
  type        = string
  default     = null
}

variable "operators" {
  description = "管理画面を開ける人のGoogleアカウント。空なら、だれも開けない"
  type        = list(string)
}

variable "env" {
  description = "ほかのサーバーと同じ値で動かすための設定"
  type        = map(string)
}

variable "secrets" {
  description = "保存した鍵。設定の名前と、Secret Managerの中の名前"
  type        = map(string)
  default     = {}
}
