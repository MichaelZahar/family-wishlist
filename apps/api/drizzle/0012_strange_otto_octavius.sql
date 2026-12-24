CREATE TABLE "reservation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"wish_id" uuid NOT NULL,
	"reserver_profile_id" uuid,
	"guest_name" text,
	"guest_token_hash" text,
	"share_link_id" uuid,
	"wish_title" text NOT NULL,
	"wish_fingerprint" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservation_wish_uidx" UNIQUE("wish_id"),
	CONSTRAINT "reservation_guest_token_hash_uidx" UNIQUE("guest_token_hash"),
	CONSTRAINT "reservation_reserver_check" CHECK (num_nonnulls("reservation"."reserver_profile_id", "reservation"."guest_name") = 1),
	CONSTRAINT "reservation_guest_check" CHECK (num_nonnulls("reservation"."guest_name", "reservation"."guest_token_hash", "reservation"."share_link_id") IN (0, 3)),
	CONSTRAINT "reservation_guest_name_check" CHECK ("reservation"."guest_name" IS NULL OR char_length("reservation"."guest_name") BETWEEN 1 AND 50),
	CONSTRAINT "reservation_guest_token_hash_check" CHECK ("reservation"."guest_token_hash" IS NULL OR "reservation"."guest_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "reservation_wish_title_check" CHECK (char_length("reservation"."wish_title") BETWEEN 1 AND 200),
	CONSTRAINT "reservation_wish_fingerprint_check" CHECK ("reservation"."wish_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_wish_family_fk" FOREIGN KEY ("wish_id","family_id") REFERENCES "public"."wish"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_reserver_family_fk" FOREIGN KEY ("reserver_profile_id","family_id") REFERENCES "public"."profile"("id","family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reservation_reserver_idx" ON "reservation" USING btree ("family_id","reserver_profile_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);