CREATE TYPE "public"."suggestion_status" AS ENUM('open', 'accepted', 'declined');--> statement-breakpoint
ALTER TYPE "public"."run_problem" ADD VALUE 'limit';--> statement-breakpoint
CREATE TABLE "agents" (
	"page_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_text" text NOT NULL,
	"web_search" boolean NOT NULL,
	"time_zone" text NOT NULL,
	"is_stopped" boolean DEFAULT false NOT NULL,
	"next_run_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "link_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"page_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"relation_key" text NOT NULL,
	"relation_name" text NOT NULL,
	"target_key" text NOT NULL,
	"target_title" text NOT NULL,
	"status" "suggestion_status" DEFAULT 'open' NOT NULL,
	"decided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "writes" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "undone_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "searches" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "provisional_run_id" uuid;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agents_next_run_at_idx" ON "agents" USING btree ("next_run_at") WHERE "agents"."next_run_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "link_suggestions_once_idx" ON "link_suggestions" USING btree ("page_id","relation_key","target_key");--> statement-breakpoint
CREATE INDEX "link_suggestions_run_idx" ON "link_suggestions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "pages_provisional_idx" ON "pages" USING btree ("project_id","updated_at" DESC NULLS LAST) WHERE "pages"."provisional_run_id" is not null and "pages"."deleted_at" is null;