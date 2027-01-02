# 権限を付け終えてから渡す。先に動かすと、サーバーがデータベースにつなげず、起動に失敗する。
output "email" {
  value      = google_service_account.this.email
  depends_on = [google_project_iam_member.connect, google_project_iam_member.login]
}

output "member" {
  value = google_service_account.this.member
}

output "id" {
  description = "権限を付与するときに使う、サービスアカウントの識別子"
  value       = google_service_account.this.name
}

output "user" {
  description = "データベースの中での名前"
  value       = google_sql_user.this.name
}
