DROP INDEX "profile_user_id_uidx";--> statement-breakpoint
ALTER TABLE "profile" ADD COLUMN "last_opened_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "profile_user_id_family_uidx" ON "profile" USING btree ("user_id","family_id");