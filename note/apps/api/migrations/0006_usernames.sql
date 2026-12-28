ALTER TABLE "icon_names" RENAME TO "usernames";--> statement-breakpoint
ALTER TABLE "usernames" DROP CONSTRAINT "icon_names_user_id_users_id_fk";
--> statement-breakpoint
DROP INDEX "icon_names_user_id_idx";--> statement-breakpoint
ALTER TABLE "usernames" ADD CONSTRAINT "usernames_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usernames_user_id_idx" ON "usernames" USING btree ("user_id","chosen_at");