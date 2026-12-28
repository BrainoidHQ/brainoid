CREATE TABLE "icon_names" (
	"name_key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" uuid NOT NULL,
	"chosen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "links" (
	"source_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"target_key" text NOT NULL,
	"relation_key" text DEFAULT '' NOT NULL,
	CONSTRAINT "links_source_id_target_key_relation_key_pk" PRIMARY KEY("source_id","target_key","relation_key")
);
--> statement-breakpoint
CREATE TABLE "page_aliases" (
	"project_id" uuid NOT NULL,
	"alias_key" text NOT NULL,
	"page_id" uuid NOT NULL,
	CONSTRAINT "page_aliases_project_id_alias_key_pk" PRIMARY KEY("project_id","alias_key")
);
--> statement-breakpoint
CREATE TABLE "page_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"page_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"state" "bytea" NOT NULL,
	"markdown" text NOT NULL,
	"user_ids" uuid[] NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "page_updates" (
	"page_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"update" "bytea" NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_updates_page_id_seq_pk" PRIMARY KEY("page_id","seq")
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"title_key" text NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"indexed_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "icon_names" ADD CONSTRAINT "icon_names_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_source_id_pages_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_aliases" ADD CONSTRAINT "page_aliases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_aliases" ADD CONSTRAINT "page_aliases_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_snapshots" ADD CONSTRAINT "page_snapshots_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_updates" ADD CONSTRAINT "page_updates_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_updates" ADD CONSTRAINT "page_updates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "icon_names_user_id_idx" ON "icon_names" USING btree ("user_id","chosen_at");--> statement-breakpoint
CREATE INDEX "links_target_idx" ON "links" USING btree ("project_id","target_key");--> statement-breakpoint
CREATE INDEX "page_aliases_page_id_idx" ON "page_aliases" USING btree ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "page_snapshots_page_id_seq_idx" ON "page_snapshots" USING btree ("page_id","seq");--> statement-breakpoint
CREATE INDEX "page_updates_created_at_idx" ON "page_updates" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pages_title_key_idx" ON "pages" USING btree ("project_id","title_key") WHERE "pages"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "pages_recent_idx" ON "pages" USING btree ("project_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "pages"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "pages_deleted_at_idx" ON "pages" USING btree ("deleted_at") WHERE "pages"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "pages_unindexed_idx" ON "pages" USING btree ("updated_at") WHERE "pages"."last_seq" > "pages"."indexed_seq";