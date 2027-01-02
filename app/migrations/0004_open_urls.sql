CREATE TABLE "stopped_urls" (
	"stop_id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "note_aliases" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_slugs" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stopped_urls" ADD CONSTRAINT "stopped_urls_stop_id_publication_stops_id_fk" FOREIGN KEY ("stop_id") REFERENCES "public"."publication_stops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stopped_urls" ADD CONSTRAINT "stopped_urls_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stopped_urls_note_id_idx" ON "stopped_urls" USING btree ("note_id");--> statement-breakpoint
CREATE INDEX "notes_published_idx" ON "notes" USING btree ("project_id","published_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "notes"."published_at" is not null and "notes"."deleted_at" is null;--> statement-breakpoint
-- 公開のURLにプロジェクトの名前が入り、一覧にも載るようになった。前の約束で公開したノートは、いったん非公開に戻し、公開し直すかを所有者に決めてもらう。
UPDATE "notes" SET "published_at" = NULL WHERE "published_at" IS NOT NULL;--> statement-breakpoint
-- notesとpublication_stopsのpublic_idは、もう使わない。入れ替え中の前の版が読み書きするので、この版では消さず、次の版で消す（snapshotには、もうない）。
ALTER TABLE "publication_stops" ALTER COLUMN "public_id" DROP NOT NULL;