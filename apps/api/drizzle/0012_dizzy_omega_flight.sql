CREATE TABLE "feed_entry" (
	"entry_id" uuid NOT NULL,
	"wishlist_id" uuid NOT NULL,
	"wish_id" uuid NOT NULL,
	"recipient_profile_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"type" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"changed_fields" text[],
	"position" integer,
	"live_wish_id" uuid,
	"wish_title" text,
	"title_frozen_at" timestamp (3) with time zone,
	CONSTRAINT "feed_entry_pkey" PRIMARY KEY("entry_id","wishlist_id","wish_id"),
	CONSTRAINT "feed_entry_live_xor_title_check" CHECK (("feed_entry"."live_wish_id" IS NULL) = ("feed_entry"."wish_title" IS NOT NULL)),
	CONSTRAINT "feed_entry_live_wish_check" CHECK ("feed_entry"."live_wish_id" IS NULL OR "feed_entry"."live_wish_id" = "feed_entry"."wish_id"),
	CONSTRAINT "feed_entry_title_frozen_check" CHECK (("feed_entry"."wish_title" IS NULL) = ("feed_entry"."title_frozen_at" IS NULL)),
	CONSTRAINT "feed_entry_occurred_check" CHECK ("feed_entry"."occurred_at" >= "feed_entry"."created_at"),
	CONSTRAINT "feed_entry_type_check" CHECK ("feed_entry"."type" IN ('wish_added', 'wish_updated', 'wish_removed')),
	CONSTRAINT "feed_entry_type_changed_fields_check" CHECK (("feed_entry"."type" = 'wish_updated') = ("feed_entry"."changed_fields" IS NOT NULL)),
	CONSTRAINT "feed_entry_changed_fields_check" CHECK ("feed_entry"."changed_fields" IS NULL OR (cardinality("feed_entry"."changed_fields") > 0 AND "feed_entry"."changed_fields" <@ ARRAY['title', 'description', 'url', 'price', 'currency', 'imageUrl', 'store']::text[])),
	CONSTRAINT "feed_entry_type_position_check" CHECK (("feed_entry"."type" = 'wish_added') = ("feed_entry"."position" IS NOT NULL)),
	CONSTRAINT "feed_entry_removed_title_check" CHECK ("feed_entry"."type" <> 'wish_removed' OR "feed_entry"."wish_title" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "feed_mark" (
	"recipient_profile_id" uuid PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"viewed_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feed_entry" ADD CONSTRAINT "feed_entry_share_fk" FOREIGN KEY ("wishlist_id","recipient_profile_id","family_id") REFERENCES "public"."wishlist_share"("wishlist_id","recipient_profile_id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_entry" ADD CONSTRAINT "feed_entry_wish_family_fk" FOREIGN KEY ("wish_id","family_id") REFERENCES "public"."wish"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_entry" ADD CONSTRAINT "feed_entry_live_item_fk" FOREIGN KEY ("wishlist_id","live_wish_id") REFERENCES "public"."wishlist_item"("wishlist_id","wish_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_mark" ADD CONSTRAINT "feed_mark_profile_family_fk" FOREIGN KEY ("recipient_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feed_entry_recipient_idx" ON "feed_entry" USING btree ("family_id","recipient_profile_id","occurred_at","entry_id","type");--> statement-breakpoint
CREATE INDEX "feed_entry_wish_idx" ON "feed_entry" USING btree ("wish_id","wishlist_id","recipient_profile_id");--> statement-breakpoint
CREATE INDEX "feed_entry_share_idx" ON "feed_entry" USING btree ("wishlist_id","recipient_profile_id");--> statement-breakpoint
CREATE INDEX "feed_entry_live_idx" ON "feed_entry" USING btree ("wishlist_id","live_wish_id") WHERE "feed_entry"."live_wish_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "feed_entry_occurred_idx" ON "feed_entry" USING btree ("occurred_at","entry_id");--> statement-breakpoint
-- R-12 (specs/009-updates-feed/research.md): отметка просмотра каждому взрослому профилю на момент выпуска.
INSERT INTO "feed_mark" ("recipient_profile_id", "family_id", "viewed_at") SELECT "id", "family_id", now() FROM "profile" WHERE "user_id" IS NOT NULL;