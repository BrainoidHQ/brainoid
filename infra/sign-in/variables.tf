variable "project_id" {
  description = "Google CloudのプロジェクトID。環境ごとに分ける"
  type        = string
}

variable "authorized_domains" {
  description = "ログイン画面の設置を許可するドメイン。ここにないものは削除されるので、すべての製品の分を書く"
  type        = list(string)
  validation {
    condition     = contains(var.authorized_domains, "${var.project_id}.firebaseapp.com")
    error_message = "<プロジェクトID>.firebaseapp.com も書いてください。ログインのポップアップが、ここを経由して戻ります。"
  }
  validation {
    condition     = alltrue([for domain in var.authorized_domains : can(regex("^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$", domain))])
    error_message = "account.example.com のように、ドメインだけを小文字で書いてください。https:// や / は付けません。"
  }
}
