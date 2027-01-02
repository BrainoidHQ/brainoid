CREATE TABLE "note_files" (
	"note_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"is_shown" boolean NOT NULL,
	CONSTRAINT "note_files_note_id_file_id_pk" PRIMARY KEY("note_id","file_id")
);
--> statement-breakpoint
ALTER TABLE "drive"."files" ADD COLUMN "shelf" text DEFAULT 'recordings' NOT NULL;--> statement-breakpoint
ALTER TABLE "drive"."files" ADD COLUMN "small_type" text;--> statement-breakpoint
ALTER TABLE "drive"."files" ADD COLUMN "small_size" bigint;--> statement-breakpoint
ALTER TABLE "drive"."files" ADD COLUMN "trashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "note_files" ADD CONSTRAINT "note_files_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_files_file_idx" ON "note_files" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "files_trashed_idx" ON "drive"."files" USING btree ("trashed_at") WHERE "drive"."files"."trashed_at" is not null;