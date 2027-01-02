variable "project_id" {
  type = string
}

variable "name" {
  description = "サービスアカウントの名前"
  type        = string
}

variable "description" {
  description = "何が使うのか"
  type        = string
}

variable "database_instance" {
  description = "つなぐデータベースの名前"
  type        = string
}

variable "database_roles" {
  description = "データベースの中で持たせる役割。表を作り変える移行のジョブだけが使う"
  type        = list(string)
  default     = null
}
