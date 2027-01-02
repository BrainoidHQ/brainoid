CREATE TABLE "account"."logins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"provider" text NOT NULL,
	"email" text,
	"display_name" text NOT NULL,
	"photo_url" text,
	"signed_in_at" timestamp with time zone NOT NULL,
	"device" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account"."passes" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"login_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"challenge" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account"."sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"login_id" uuid NOT NULL,
	"product" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account"."passes" ADD CONSTRAINT "passes_login_id_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "account"."logins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."sessions" ADD CONSTRAINT "sessions_login_id_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "account"."logins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "logins_uid_idx" ON "account"."logins" USING btree ("uid");--> statement-breakpoint
CREATE INDEX "logins_seen_at_idx" ON "account"."logins" USING btree ("seen_at");--> statement-breakpoint
CREATE INDEX "passes_login_idx" ON "account"."passes" USING btree ("login_id");--> statement-breakpoint
CREATE INDEX "passes_expires_at_idx" ON "account"."passes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "sessions_login_idx" ON "account"."sessions" USING btree ("login_id");