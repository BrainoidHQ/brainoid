CREATE TABLE "page_search" (
	"page_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigint NOT NULL,
	"body" text NOT NULL,
	"folded" text NOT NULL,
	"grams" integer[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "links" ADD COLUMN "target_title" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "links" ADD COLUMN "relation_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "links" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "page_search" ADD CONSTRAINT "page_search_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_search_grams_idx" ON "page_search" USING gin ("grams");--> statement-breakpoint
CREATE INDEX "links_relation_idx" ON "links" USING btree ("project_id","relation_key","target_key") WHERE "links"."relation_key" <> '';