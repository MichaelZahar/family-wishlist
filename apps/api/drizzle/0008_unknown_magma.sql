ALTER TABLE "profile" DROP CONSTRAINT "profile_managed_by_profile_id_profile_id_fk";
--> statement-breakpoint
ALTER TABLE "profile" ADD CONSTRAINT "profile_managed_by_family_fk" FOREIGN KEY ("managed_by_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile" ADD CONSTRAINT "profile_not_self_managed_check" CHECK ("profile"."managed_by_profile_id" <> "profile"."id");