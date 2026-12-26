CREATE TABLE "gift_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"author_profile_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"url" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_note_id_family_uidx" UNIQUE("id","family_id"),
	CONSTRAINT "gift_note_title_check" CHECK (char_length("gift_note"."title") BETWEEN 1 AND 200),
	CONSTRAINT "gift_note_description_check" CHECK ("gift_note"."description" IS NULL OR char_length("gift_note"."description") BETWEEN 1 AND 2000),
	CONSTRAINT "gift_note_url_check" CHECK ("gift_note"."url" IS NULL OR (char_length("gift_note"."url") <= 2048 AND "gift_note"."url" ~* '^https?://'))
);
--> statement-breakpoint
CREATE TABLE "gift_note_name" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"author_profile_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"used_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gift_note_name_author_key_uidx" UNIQUE("author_profile_id","name_key"),
	CONSTRAINT "gift_note_name_name_check" CHECK (char_length("gift_note_name"."name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE TABLE "gift_note_recipient" (
	"note_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"profile_id" uuid,
	"name" text,
	"name_key" text,
	CONSTRAINT "gift_note_recipient_pkey" PRIMARY KEY("note_id","position"),
	CONSTRAINT "gift_note_recipient_kind_check" CHECK (("gift_note_recipient"."profile_id" IS NULL) <> ("gift_note_recipient"."name" IS NULL) AND ("gift_note_recipient"."name" IS NULL) = ("gift_note_recipient"."name_key" IS NULL)),
	CONSTRAINT "gift_note_recipient_name_check" CHECK ("gift_note_recipient"."name" IS NULL OR char_length("gift_note_recipient"."name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "gift_note" ADD CONSTRAINT "gift_note_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note" ADD CONSTRAINT "gift_note_author_family_fk" FOREIGN KEY ("author_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note_name" ADD CONSTRAINT "gift_note_name_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note_name" ADD CONSTRAINT "gift_note_name_author_family_fk" FOREIGN KEY ("author_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note_recipient" ADD CONSTRAINT "gift_note_recipient_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note_recipient" ADD CONSTRAINT "gift_note_recipient_note_family_fk" FOREIGN KEY ("note_id","family_id") REFERENCES "public"."gift_note"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gift_note_recipient" ADD CONSTRAINT "gift_note_recipient_profile_family_fk" FOREIGN KEY ("profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gift_note_author_idx" ON "gift_note" USING btree ("family_id","author_profile_id","created_at");--> statement-breakpoint
CREATE INDEX "gift_note_recipient_profile_idx" ON "gift_note_recipient" USING btree ("profile_id");