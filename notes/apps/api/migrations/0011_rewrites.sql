CREATE TABLE "rewrites" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"request" jsonb NOT NULL,
	"result" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "rewrites" ADD CONSTRAINT "rewrites_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;