CREATE TABLE "share_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wishlist_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "share_link_token_hash_check" CHECK ("share_link"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "share_link_revoked_check" CHECK ("share_link"."revoked_at" IS NULL OR "share_link"."revoked_at" >= "share_link"."created_at")
);
--> statement-breakpoint
CREATE TABLE "wishlist_share" (
	"wishlist_id" uuid NOT NULL,
	"recipient_profile_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_share_pkey" PRIMARY KEY("wishlist_id","recipient_profile_id")
);
--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_wishlist_family_fk" FOREIGN KEY ("wishlist_id","family_id") REFERENCES "public"."wishlist"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_share" ADD CONSTRAINT "wishlist_share_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_share" ADD CONSTRAINT "wishlist_share_wishlist_family_fk" FOREIGN KEY ("wishlist_id","family_id") REFERENCES "public"."wishlist"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_share" ADD CONSTRAINT "wishlist_share_recipient_family_fk" FOREIGN KEY ("recipient_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "share_link_token_hash_uidx" ON "share_link" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "share_link_active_uidx" ON "share_link" USING btree ("wishlist_id") WHERE "share_link"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "share_link_wishlist_idx" ON "share_link" USING btree ("wishlist_id","family_id");--> statement-breakpoint
CREATE INDEX "wishlist_share_recipient_idx" ON "wishlist_share" USING btree ("family_id","recipient_profile_id","created_at" DESC NULLS FIRST,"wishlist_id" DESC NULLS FIRST);