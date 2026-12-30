ALTER TABLE "pages" ADD COLUMN "public_id" text;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_public_id_unique" UNIQUE("public_id");