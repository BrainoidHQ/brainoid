CREATE SCHEMA "drive";
--> statement-breakpoint
CREATE TABLE "recordings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"file_id" uuid,
	"run_id" uuid,
	"user_id" uuid,
	"name" text NOT NULL,
	"seconds" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"transcript" jsonb,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recordings_fileId_unique" UNIQUE("file_id")
);
--> statement-breakpoint
CREATE TABLE "drive"."files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"size" bigint NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	CONSTRAINT "files_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recordings_note_idx" ON "recordings" USING btree ("note_id","created_at");--> statement-breakpoint
CREATE INDEX "files_project_idx" ON "drive"."files" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "files_user_idx" ON "drive"."files" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "files_uploading_idx" ON "drive"."files" USING btree ("created_at") WHERE "drive"."files"."uploaded_at" is null;--> statement-breakpoint
CREATE INDEX "files_removed_idx" ON "drive"."files" USING btree ("removed_at") WHERE "drive"."files"."removed_at" is not null;