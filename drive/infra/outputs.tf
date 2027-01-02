output "recordings_bucket" {
  value = google_storage_bucket.recordings.name
}

output "images_bucket" {
  value = google_storage_bucket.images.name
}
