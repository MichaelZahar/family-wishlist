CREATE TABLE "email_subscription" (
	"recipient_profile_id" uuid PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" text,
	"token_expires_at" timestamp (3) with time zone,
	"time_zone" text NOT NULL,
	"updates_from" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"checked_on" date,
	CONSTRAINT "email_subscription_token_hash_uidx" UNIQUE("token_hash"),
	CONSTRAINT "email_subscription_token_check" CHECK (("email_subscription"."token_hash" IS NULL) = ("email_subscription"."token_expires_at" IS NULL)),
	CONSTRAINT "email_subscription_time_zone_check" CHECK (char_length("email_subscription"."time_zone") BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE TABLE "emailed_reminder" (
	"recipient_profile_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"occurrence_date" date NOT NULL,
	"offset_days" smallint NOT NULL,
	"family_id" uuid NOT NULL,
	CONSTRAINT "emailed_reminder_pkey" PRIMARY KEY("recipient_profile_id","event_id","occurrence_date","offset_days"),
	CONSTRAINT "emailed_reminder_offset_days_check" CHECK ("emailed_reminder"."offset_days" IN (14, 3))
);
--> statement-breakpoint
ALTER TABLE "email_subscription" ADD CONSTRAINT "email_subscription_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_subscription" ADD CONSTRAINT "email_subscription_recipient_family_fk" FOREIGN KEY ("recipient_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emailed_reminder" ADD CONSTRAINT "emailed_reminder_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emailed_reminder" ADD CONSTRAINT "emailed_reminder_event_family_fk" FOREIGN KEY ("event_id","family_id") REFERENCES "public"."event"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emailed_reminder" ADD CONSTRAINT "emailed_reminder_recipient_family_fk" FOREIGN KEY ("recipient_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;