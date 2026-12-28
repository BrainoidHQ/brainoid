CREATE TYPE "public"."page_kind" AS ENUM('page', 'agent', 'class');--> statement-breakpoint
CREATE TABLE "page_properties" (
	"page_id" uuid NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"values" text[] NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "page_properties_page_id_name_key_pk" PRIMARY KEY("page_id","name_key")
);
--> statement-breakpoint
ALTER TABLE "links" ADD COLUMN "is_definition" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "kind" "page_kind" DEFAULT 'page' NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "has_old_facts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "page_properties" ADD CONSTRAINT "page_properties_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- これまでは、本文の「type:: [[エージェント]]」がエージェントの印だった。
-- 本文に書かれた型とプロパティは、同期サーバーが起動したときに、has_old_factsの印のある全ページで欄に移す。
UPDATE "pages" SET "kind" = 'agent' WHERE "id" IN (
	SELECT "source_id" FROM "links"
	WHERE "relation_key" IN ('type', '型') AND "target_key" IN ('エージェント', 'agent')
);
