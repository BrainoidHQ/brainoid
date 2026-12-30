CREATE TABLE "agent_arrivals" (
	"agent_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	CONSTRAINT "agent_arrivals_agent_id_page_id_pk" PRIMARY KEY("agent_id","page_id")
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "fills" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "fills_properties" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "added_type_key" text;--> statement-breakpoint
ALTER TABLE "agent_arrivals" ADD CONSTRAINT "agent_arrivals_agent_id_agents_page_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("page_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_arrivals" ADD CONSTRAINT "agent_arrivals_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_arrivals_page_id_idx" ON "agent_arrivals" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "agent_arrivals_waiting_idx" ON "agent_arrivals" USING btree ("created_at") WHERE "agent_arrivals"."started_at" is null;--> statement-breakpoint
CREATE INDEX "agents_added_type_idx" ON "agents" USING btree ("project_id","added_type_key") WHERE "agents"."added_type_key" is not null;