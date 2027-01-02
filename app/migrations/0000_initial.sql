CREATE TYPE "public"."member_role" AS ENUM('owner', 'member');--> statement-breakpoint
CREATE TYPE "public"."note_kind" AS ENUM('note', 'agent', 'class');--> statement-breakpoint
CREATE TYPE "public"."run_problem" AS ENUM('busy', 'unavailable', 'refused', 'too_long', 'interrupted', 'limit');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('waiting', 'writing', 'done', 'stopped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."suggestion_status" AS ENUM('open', 'accepted', 'declined');--> statement-breakpoint
CREATE TABLE "agent_arrivals" (
	"agent_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	"before" text[],
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	CONSTRAINT "agent_arrivals_agent_id_note_id_pk" PRIMARY KEY("agent_id","note_id")
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"note_id" uuid,
	"agent_id" uuid,
	"user_id" uuid,
	"payer_id" uuid,
	"question" text NOT NULL,
	"purpose" text,
	"checked" jsonb,
	"status" "run_status" DEFAULT 'waiting' NOT NULL,
	"problem" "run_problem",
	"reads" uuid[] DEFAULT '{}' NOT NULL,
	"writes" uuid[] DEFAULT '{}' NOT NULL,
	"fills" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"change" jsonb,
	"summary" text DEFAULT '' NOT NULL,
	"undone_at" timestamp with time zone,
	"model" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"searches" integer DEFAULT 0 NOT NULL,
	"cost" bigint NOT NULL,
	"stop_requested" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"note_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_text" text NOT NULL,
	"web_search" boolean NOT NULL,
	"fills_properties" boolean DEFAULT false NOT NULL,
	"added_type_key" text,
	"watched_type_key" text,
	"time_zone" text NOT NULL,
	"is_stopped" boolean DEFAULT false NOT NULL,
	"next_run_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agreements" (
	"user_id" uuid NOT NULL,
	"version" date NOT NULL,
	"agreed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agreements_user_id_version_pk" PRIMARY KEY("user_id","version")
);
--> statement-breakpoint
CREATE TABLE "chat_turns" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"chat_id" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chats" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"memo" text NOT NULL,
	"months" integer,
	"people" integer NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "daily_refusals" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "daily_refusals_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "daily_writing" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"bytes" bigint NOT NULL,
	CONSTRAINT "daily_writing_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "link_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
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
CREATE TABLE "links" (
	"source_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"target_key" text NOT NULL,
	"relation_key" text DEFAULT '' NOT NULL,
	"target_title" text DEFAULT '' NOT NULL,
	"relation_name" text DEFAULT '' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_definition" boolean DEFAULT false NOT NULL,
	CONSTRAINT "links_source_id_target_key_relation_key_pk" PRIMARY KEY("source_id","target_key","relation_key")
);
--> statement-breakpoint
CREATE TABLE "note_aliases" (
	"project_id" uuid NOT NULL,
	"alias_key" text NOT NULL,
	"note_id" uuid NOT NULL,
	CONSTRAINT "note_aliases_project_id_alias_key_pk" PRIMARY KEY("project_id","alias_key")
);
--> statement-breakpoint
CREATE TABLE "note_properties" (
	"note_id" uuid NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"values" text[] NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "note_properties_note_id_name_key_pk" PRIMARY KEY("note_id","name_key")
);
--> statement-breakpoint
CREATE TABLE "note_search" (
	"note_id" uuid PRIMARY KEY NOT NULL,
	"seq" bigint NOT NULL,
	"body" text NOT NULL,
	"folded" text NOT NULL,
	"grams" integer[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"state" "bytea" NOT NULL,
	"facts" json NOT NULL,
	"markdown" text NOT NULL,
	"user_ids" uuid[] NOT NULL,
	"with_ai" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note_updates" (
	"note_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"update" "bytea" NOT NULL,
	"format" smallint NOT NULL,
	"user_id" uuid,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "note_updates_note_id_seq_pk" PRIMARY KEY("note_id","seq")
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"title_key" text NOT NULL,
	"kind" "note_kind" DEFAULT 'note' NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"image" text,
	"format" smallint NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"indexed_seq" bigint DEFAULT 0 NOT NULL,
	"is_provisional" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_run_id" uuid,
	"is_imported" boolean DEFAULT false NOT NULL,
	"public_id" text,
	"published_at" timestamp with time zone,
	"publication_stop_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "notes_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "plan_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"coupon_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "project_invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"use_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_members" (
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "project_slugs" (
	"slug" text PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_slugs_format" CHECK ("project_slugs"."slug" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"ai_enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "publication_stops" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"reason" text NOT NULL,
	"stopped_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "retired_usernames" (
	"name_hash" text PRIMARY KEY NOT NULL,
	"retired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rewrites" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"request" jsonb NOT NULL,
	"result" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usernames" (
	"name_key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" uuid NOT NULL,
	"chosen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"auth_uid" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"photo_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	"disabled_reason" text,
	CONSTRAINT "users_auth_uid_unique" UNIQUE("auth_uid")
);
--> statement-breakpoint
CREATE TABLE "withdrawn_costs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payer_hash" text NOT NULL,
	"cost" bigint NOT NULL,
	"is_erased" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_arrivals" ADD CONSTRAINT "agent_arrivals_agent_id_agents_note_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("note_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_arrivals" ADD CONSTRAINT "agent_arrivals_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_agent_id_notes_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."notes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_payer_id_users_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD CONSTRAINT "chat_turns_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD CONSTRAINT "chat_turns_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chats" ADD CONSTRAINT "chats_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_refusals" ADD CONSTRAINT "daily_refusals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_suggestions" ADD CONSTRAINT "link_suggestions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_source_id_notes_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_aliases" ADD CONSTRAINT "note_aliases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_aliases" ADD CONSTRAINT "note_aliases_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_properties" ADD CONSTRAINT "note_properties_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_search" ADD CONSTRAINT "note_search_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_snapshots" ADD CONSTRAINT "note_snapshots_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_updates" ADD CONSTRAINT "note_updates_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_updates" ADD CONSTRAINT "note_updates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_publication_stop_id_publication_stops_id_fk" FOREIGN KEY ("publication_stop_id") REFERENCES "public"."publication_stops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_grants" ADD CONSTRAINT "plan_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_grants" ADD CONSTRAINT "plan_grants_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_invites" ADD CONSTRAINT "project_invites_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_invites" ADD CONSTRAINT "project_invites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_slugs" ADD CONSTRAINT "project_slugs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_stops" ADD CONSTRAINT "publication_stops_stopped_by_users_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rewrites" ADD CONSTRAINT "rewrites_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usernames" ADD CONSTRAINT "usernames_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_arrivals_note_id_idx" ON "agent_arrivals" USING btree ("note_id");--> statement-breakpoint
CREATE INDEX "agent_arrivals_waiting_idx" ON "agent_arrivals" USING btree ("created_at") WHERE "agent_arrivals"."started_at" is null;--> statement-breakpoint
CREATE INDEX "agent_runs_note_idx" ON "agent_runs" USING btree ("note_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_agent_idx" ON "agent_runs" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_project_idx" ON "agent_runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_payer_idx" ON "agent_runs" USING btree ("payer_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_created_at_idx" ON "agent_runs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_active_idx" ON "agent_runs" USING btree ("note_id","question") WHERE "agent_runs"."status" in ('waiting', 'writing');--> statement-breakpoint
CREATE INDEX "agents_next_run_at_idx" ON "agents" USING btree ("next_run_at") WHERE "agents"."next_run_at" is not null;--> statement-breakpoint
CREATE INDEX "agents_added_type_idx" ON "agents" USING btree ("project_id","added_type_key") WHERE "agents"."added_type_key" is not null;--> statement-breakpoint
CREATE INDEX "agents_watched_type_idx" ON "agents" USING btree ("project_id","watched_type_key") WHERE "agents"."watched_type_key" is not null;--> statement-breakpoint
CREATE INDEX "chat_turns_chat_idx" ON "chat_turns" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "chats_owner_idx" ON "chats" USING btree ("project_id","user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_token_hash_idx" ON "coupons" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "link_suggestions_once_idx" ON "link_suggestions" USING btree ("note_id","relation_key","target_key");--> statement-breakpoint
CREATE INDEX "link_suggestions_run_idx" ON "link_suggestions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "links_target_idx" ON "links" USING btree ("project_id","target_key");--> statement-breakpoint
CREATE INDEX "links_relation_idx" ON "links" USING btree ("project_id","relation_key","target_key") WHERE "links"."relation_key" <> '';--> statement-breakpoint
CREATE INDEX "note_aliases_note_id_idx" ON "note_aliases" USING btree ("note_id");--> statement-breakpoint
CREATE INDEX "note_search_grams_idx" ON "note_search" USING gin ("grams");--> statement-breakpoint
CREATE UNIQUE INDEX "note_snapshots_note_id_seq_idx" ON "note_snapshots" USING btree ("note_id","seq");--> statement-breakpoint
CREATE INDEX "note_updates_created_at_idx" ON "note_updates" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notes_title_key_idx" ON "notes" USING btree ("project_id","title_key") WHERE "notes"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "notes_recent_idx" ON "notes" USING btree ("project_id","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "notes"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "notes_provisional_idx" ON "notes" USING btree ("project_id","updated_at" DESC NULLS LAST) WHERE "notes"."is_provisional" and "notes"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "notes_deleted_at_idx" ON "notes" USING btree ("deleted_at") WHERE "notes"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "notes_unindexed_idx" ON "notes" USING btree ("updated_at") WHERE "notes"."last_seq" > "notes"."indexed_seq";--> statement-breakpoint
CREATE INDEX "plan_grants_user_id_idx" ON "plan_grants" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_grants_once_idx" ON "plan_grants" USING btree ("coupon_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_invites_token_hash_idx" ON "project_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "project_invites_project_id_idx" ON "project_invites" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_members_user_id_idx" ON "project_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "project_slugs_project_id_idx" ON "project_slugs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "projects_deleted_at_idx" ON "projects" USING btree ("deleted_at") WHERE "projects"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "usernames_user_id_idx" ON "usernames" USING btree ("user_id","chosen_at");--> statement-breakpoint
CREATE INDEX "withdrawn_costs_payer_idx" ON "withdrawn_costs" USING btree ("payer_hash");