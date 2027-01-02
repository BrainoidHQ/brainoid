CREATE TABLE "dropped_classes" (
	"project_id" uuid NOT NULL,
	"title_key" text NOT NULL,
	CONSTRAINT "dropped_classes_project_id_title_key_pk" PRIMARY KEY("project_id","title_key")
);
--> statement-breakpoint
CREATE TABLE "note_tidying" (
	"note_id" uuid PRIMARY KEY NOT NULL,
	"due_at" timestamp with time zone,
	"tidied_at" timestamp with time zone,
	"text_hash" text,
	"is_stopped" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tidied_fields" (
	"note_id" uuid NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"values" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_decided" boolean DEFAULT false NOT NULL,
	"is_added" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tidied_fields_note_id_name_key_pk" PRIMARY KEY("note_id","name_key")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "tidy_by" uuid;--> statement-breakpoint
ALTER TABLE "dropped_classes" ADD CONSTRAINT "dropped_classes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_tidying" ADD CONSTRAINT "note_tidying_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tidied_fields" ADD CONSTRAINT "tidied_fields_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_tidying_due_idx" ON "note_tidying" USING btree ("due_at") WHERE "note_tidying"."due_at" is not null;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_tidy_by_users_id_fk" FOREIGN KEY ("tidy_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;