CREATE TABLE "connected_projects" (
	"connection_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connected_projects_connection_id_project_id_pk" PRIMARY KEY("connection_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "account"."access_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account"."connection_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "account"."connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"product" text NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"host" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "account"."refresh_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "members_connect" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "connected_projects" ADD CONSTRAINT "connected_projects_member_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."project_members"("project_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."access_tokens" ADD CONSTRAINT "access_tokens_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "account"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."connection_codes" ADD CONSTRAINT "connection_codes_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "account"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."refresh_tokens" ADD CONSTRAINT "refresh_tokens_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "account"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connected_projects_member_idx" ON "connected_projects" USING btree ("project_id","user_id");--> statement-breakpoint
CREATE INDEX "access_tokens_connection_idx" ON "account"."access_tokens" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "access_tokens_expires_at_idx" ON "account"."access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "connection_codes_connection_idx" ON "account"."connection_codes" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "connection_codes_expires_at_idx" ON "account"."connection_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "connections_uid_idx" ON "account"."connections" USING btree ("uid");--> statement-breakpoint
CREATE INDEX "connections_seen_at_idx" ON "account"."connections" USING btree ("seen_at");--> statement-breakpoint
CREATE INDEX "refresh_tokens_connection_idx" ON "account"."refresh_tokens" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_replaced_at_idx" ON "account"."refresh_tokens" USING btree ("replaced_at");