ALTER TABLE "pages" ADD COLUMN "image" text;--> statement-breakpoint
-- 前からあるページの画像は、同期サーバーが起動したときに、本文を読み直して入れる。
UPDATE "page_search" SET "seq" = -1 WHERE "body" LIKE '%https://%';
