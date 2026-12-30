CREATE TYPE "public"."payment_state" AS ENUM('renewing', 'canceling', 'failing');--> statement-breakpoint
CREATE TABLE "card_payments" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"subscription_id" text,
	"state" "payment_state",
	"yen" integer,
	"at" timestamp with time zone,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_payments_customer_id_unique" UNIQUE("customer_id")
);
--> statement-breakpoint
ALTER TABLE "plan_grants" ADD COLUMN "is_paid" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_grants_paid_idx" ON "plan_grants" USING btree ("user_id") WHERE "plan_grants"."is_paid";