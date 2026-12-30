ALTER TABLE "usernames" DROP CONSTRAINT "usernames_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "usernames" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "usernames" ADD CONSTRAINT "usernames_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;