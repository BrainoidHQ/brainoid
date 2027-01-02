variable "project_id" {
  type = string
}

variable "name" {
  description = "サービスアカウントの名前"
  type        = string
}

variable "description" {
  description = "使う側の説明"
  type        = string
}

variable "database_instance" {
  description = "接続するデータベースの名前"
  type        = string
}

variable "database_roles" {
  description = "データベースの中で付与する役割。テーブルを変更するマイグレーションのジョブだけが使う"
  type        = list(string)
  default     = null
}
