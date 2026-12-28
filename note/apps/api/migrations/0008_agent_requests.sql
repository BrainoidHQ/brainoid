ALTER TABLE "agent_runs" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_agent_id_pages_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_runs_agent_idx" ON "agent_runs" USING btree ("agent_id","created_at");--> statement-breakpoint
-- これまでの記録は、エージェントのページに付いていた。
UPDATE "agent_runs" SET "agent_id" = "page_id" WHERE "question" = '';
