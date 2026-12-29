CREATE TABLE "daily_writing" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"bytes" bigint NOT NULL,
	CONSTRAINT "daily_writing_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "withdrawn_costs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payer_hash" text NOT NULL,
	"cost" bigint NOT NULL,
	"is_erased" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "withdrawn_costs_payer_idx" ON "withdrawn_costs" USING btree ("payer_hash");