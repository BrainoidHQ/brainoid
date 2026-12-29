ALTER TABLE "agent_arrivals" ADD COLUMN "before" text[];--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "change" jsonb;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "watched_type_key" text;--> statement-breakpoint
CREATE INDEX "agents_watched_type_idx" ON "agents" USING btree ("project_id","watched_type_key") WHERE "agents"."watched_type_key" is not null;