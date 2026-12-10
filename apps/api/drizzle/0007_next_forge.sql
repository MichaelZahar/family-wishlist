ALTER TABLE "family_invitation" DROP CONSTRAINT "family_invitation_created_by_profile_id_profile_id_fk";
--> statement-breakpoint
ALTER TABLE "family_invitation" DROP CONSTRAINT "family_invitation_used_by_profile_id_profile_id_fk";
--> statement-breakpoint
ALTER TABLE "family_invitation" ALTER COLUMN "created_by_profile_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "family_invitation" ALTER COLUMN "created_at" SET DATA TYPE timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "family_invitation" ALTER COLUMN "created_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "family_invitation" ADD CONSTRAINT "family_invitation_created_by_profile_id_profile_id_fk" FOREIGN KEY ("created_by_profile_id") REFERENCES "public"."profile"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_invitation" ADD CONSTRAINT "family_invitation_used_by_profile_id_profile_id_fk" FOREIGN KEY ("used_by_profile_id") REFERENCES "public"."profile"("id") ON DELETE set null ON UPDATE no action;