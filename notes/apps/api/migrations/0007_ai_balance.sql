CREATE SCHEMA "account";
--> statement-breakpoint
CREATE TYPE "account"."credit_kind" AS ENUM('trial', 'gift', 'deposit');--> statement-breakpoint
CREATE TYPE "account"."entry_kind" AS ENUM('grant', 'use', 'expire', 'close');--> statement-breakpoint
CREATE TYPE "account"."job_state" AS ENUM('held', 'charged', 'waived');--> statement-breakpoint
CREATE TABLE "account"."accounts" (
	"person_id" uuid PRIMARY KEY NOT NULL,
	"marks" text[] NOT NULL,
	"auto_limit" integer,
	"low_at" timestamp with time zone,
	"auto_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"frozen_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account"."coupons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"memo" text NOT NULL,
	"yen" integer NOT NULL,
	"people" integer NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "account"."credits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" "account"."credit_kind" NOT NULL,
	"amount" bigint NOT NULL,
	"remaining" bigint NOT NULL,
	"source" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credits_remaining_check" CHECK ("account"."credits"."remaining" between 0 and "account"."credits"."amount")
);
--> statement-breakpoint
CREATE TABLE "account"."entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"credit_id" uuid NOT NULL,
	"kind" "account"."entry_kind" NOT NULL,
	"yen" bigint NOT NULL,
	"product" text,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account"."jobs" (
	"product" text NOT NULL,
	"job_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"use" text NOT NULL,
	"is_auto" boolean NOT NULL,
	"state" "account"."job_state" DEFAULT 'held' NOT NULL,
	"price" integer NOT NULL,
	"usd" bigint NOT NULL,
	"yen" bigint NOT NULL,
	"trial_yen" bigint NOT NULL,
	"gift_yen" bigint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "jobs_product_job_id_pk" PRIMARY KEY("product","job_id")
);
--> statement-breakpoint
-- card_payments、coupons、plan_grants、withdrawn_costs と、型の payment_state は、もう使わない。入れ替え中の前の版が読み書きするので、この版では消さず、次の版で消す（snapshotには、もうない）。
ALTER TABLE "agent_runs" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "account"."credits" ADD CONSTRAINT "credits_person_id_accounts_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "account"."accounts"("person_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."entries" ADD CONSTRAINT "entries_person_id_accounts_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "account"."accounts"("person_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."entries" ADD CONSTRAINT "entries_credit_id_credits_id_fk" FOREIGN KEY ("credit_id") REFERENCES "account"."credits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"."jobs" ADD CONSTRAINT "jobs_person_id_accounts_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "account"."accounts"("person_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_marks_idx" ON "account"."accounts" USING gin ("marks");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_token_hash_idx" ON "account"."coupons" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "credits_person_idx" ON "account"."credits" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credits_source_idx" ON "account"."credits" USING btree ("source","person_id");--> statement-breakpoint
CREATE INDEX "entries_person_idx" ON "account"."entries" USING btree ("person_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "entries_job_idx" ON "account"."entries" USING btree ("product","job_id","credit_id");--> statement-breakpoint
CREATE INDEX "jobs_person_idx" ON "account"."jobs" USING btree ("person_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_created_at_idx" ON "account"."jobs" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- 残っているAIプランの期間を、もらった残高に替える。30日を1,250円分とする（これまでの月5ドルを、1ドル250円で数えた額）。
-- 期限なしで渡した人の分は、額を決められない。管理画面の「利用者」から、1人ずつ足す。
WITH "going" AS (
	SELECT "user_id" FROM "plan_grants" WHERE "ends_at" > now() GROUP BY "user_id"
)
INSERT INTO "account"."accounts" ("person_id", "marks")
SELECT "users"."id", ARRAY[encode(sha256(convert_to("users"."auth_uid", 'UTF8')), 'hex')]
FROM "going" JOIN "users" ON "users"."id" = "going"."user_id";--> statement-breakpoint
INSERT INTO "account"."credits" ("id", "person_id", "kind", "amount", "remaining", "source", "expires_at")
SELECT gen_random_uuid(), "user_id", 'gift', "yen", "yen", 'plan', greatest("ends_at", now() + interval '6 months')
FROM (
	SELECT "user_id", max("ends_at") AS "ends_at",
		ceil(extract(epoch FROM max("ends_at") - now()) / 86400 / 30 * 1250)::bigint * 1000000 AS "yen"
	FROM "plan_grants" WHERE "ends_at" > now() GROUP BY "user_id"
) AS "left";--> statement-breakpoint
INSERT INTO "account"."entries" ("id", "person_id", "credit_id", "kind", "yen")
SELECT gen_random_uuid(), "person_id", "id", 'grant', "amount" FROM "account"."credits";--> statement-breakpoint
-- まだ使われていないクーポンのリンクも、1か月を1,250円分として、そのまま使えるようにする。期限なしのものは、作り直して渡す。
INSERT INTO "account"."coupons" ("id", "token_hash", "memo", "yen", "people", "use_count", "created_by", "created_at", "expires_at", "revoked_at")
SELECT "id", "token_hash", "memo", "months" * 1250, "people", "use_count", "created_by", "created_at", "expires_at", "revoked_at"
FROM "coupons" WHERE "months" IS NOT NULL;