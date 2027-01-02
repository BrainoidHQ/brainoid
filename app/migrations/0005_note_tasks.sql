CREATE TABLE "note_tasks" (
	"note_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"mark" text NOT NULL,
	"text" text NOT NULL,
	"day" date,
	"mentions" text[] NOT NULL,
	CONSTRAINT "note_tasks_note_id_position_pk" PRIMARY KEY("note_id","position")
);
--> statement-breakpoint
ALTER TABLE "note_search" ADD COLUMN "tasks_seq" bigint DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "note_tasks" ADD CONSTRAINT "note_tasks_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_tasks" ADD CONSTRAINT "note_tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_tasks_project_idx" ON "note_tasks" USING btree ("project_id","day");