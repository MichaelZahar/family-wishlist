CREATE TABLE "hidden_reminder" (
	"event_id" uuid NOT NULL,
	"occurrence_date" date NOT NULL,
	"recipient_profile_id" uuid NOT NULL,
	"offset_days" smallint NOT NULL,
	"family_id" uuid NOT NULL,
	"hidden_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hidden_reminder_pkey" PRIMARY KEY("event_id","occurrence_date","recipient_profile_id","offset_days"),
	CONSTRAINT "hidden_reminder_offset_days_check" CHECK ("hidden_reminder"."offset_days" IN (14, 3))
);
--> statement-breakpoint
ALTER TABLE "hidden_reminder" ADD CONSTRAINT "hidden_reminder_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hidden_reminder" ADD CONSTRAINT "hidden_reminder_event_family_fk" FOREIGN KEY ("event_id","family_id") REFERENCES "public"."event"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hidden_reminder" ADD CONSTRAINT "hidden_reminder_recipient_family_fk" FOREIGN KEY ("recipient_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hidden_reminder_recipient_idx" ON "hidden_reminder" USING btree ("family_id","recipient_profile_id","occurrence_date");