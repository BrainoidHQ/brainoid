CREATE TABLE "publication_stops" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"reason" text NOT NULL,
	"stopped_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "publication_stop_id" uuid;--> statement-breakpoint
ALTER TABLE "publication_stops" ADD CONSTRAINT "publication_stops_stopped_by_users_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_publication_stop_id_publication_stops_id_fk" FOREIGN KEY ("publication_stop_id") REFERENCES "public"."publication_stops"("id") ON DELETE no action ON UPDATE no action;