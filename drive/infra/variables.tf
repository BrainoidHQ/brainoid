variable "platform" {
  description = "どのサーバーにも共通の値。infra/modules/environment/main.tf の local.platform"
  type = object({
    project_id     = string
    project_number = string
    region         = string
  })
}

variable "app_member" {
  description = "画面とAPIのサーバーと、掃除のジョブ"
  type        = string
}

variable "worker_member" {
  description = "NotesのAIのサーバー。録音から議事録を書く"
  type        = string
}

variable "recording_origins" {
  description = "録音を送れる画面の住所"
  type        = list(string)
}

variable "image_origins" {
  description = "画像を送れる画面の住所"
  type        = list(string)
}
