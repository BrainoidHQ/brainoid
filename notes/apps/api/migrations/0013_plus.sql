CREATE TYPE "account"."payment_state" AS ENUM('renewing', 'canceling', 'failing');--> statement-breakpoint
ALTER TYPE "account"."entry_kind" ADD VALUE 'refund' BEFORE 'close';--> statement-breakpoint
CREATE TABLE "account"."coupon_uses" (
	"coupon_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_uses_coupon_id_person_id_pk" PRIMARY KEY("coupon_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "account"."cards" (
	"person_id" uuid PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"subscription_id" text,
	"state" "account"."payment_state",
	"yen" integer,
	"at" timestamp with time zone,
	"usable_until" timestamp with time zone,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cards_customer_id_unique" UNIQUE("customer_id")
);
--> statement-breakpoint
ALTER TABLE "account"."accounts" ADD COLUMN "plus_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account"."accounts" ADD COLUMN "plus_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account"."coupons" ADD COLUMN "months" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "account"."coupon_uses" ADD CONSTRAINT "coupon_uses_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "account"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."coupon_uses" ADD CONSTRAINT "coupon_uses_person_id_accounts_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "account"."accounts"("person_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."cards" ADD CONSTRAINT "cards_person_id_accounts_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "account"."accounts"("person_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "coupon_uses_person_idx" ON "account"."coupon_uses" USING btree ("person_id");--> statement-breakpoint
-- これまでに使われたクーポンも、もう1度は使えないようにする。
INSERT INTO "account"."coupon_uses" ("coupon_id", "person_id", "created_at")
SELECT "coupons"."id", "credits"."person_id", "credits"."created_at"
FROM "account"."credits" JOIN "account"."coupons" ON "credits"."source" = 'coupon:' || "coupons"."id";
