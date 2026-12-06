CREATE TABLE "event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"date" date NOT NULL,
	"yearly" boolean NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_type_check" CHECK ("event"."type" IN ('birthday', 'anniversary', 'custom')),
	CONSTRAINT "event_title_check" CHECK (char_length("event"."title") BETWEEN 1 AND 200 AND "event"."title" = btrim("event"."title")),
	CONSTRAINT "event_date_check" CHECK ("event"."date" BETWEEN '1900-01-01' AND '2100-12-31')
);
--> statement-breakpoint
CREATE TABLE "wishlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"owner_profile_id" uuid NOT NULL,
	"title" text NOT NULL,
	"event_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wishlist_title_check" CHECK (char_length("wishlist"."title") BETWEEN 1 AND 200 AND "wishlist"."title" = btrim("wishlist"."title"))
);
--> statement-breakpoint
CREATE TABLE "wishlist_item" (
	"wishlist_id" uuid NOT NULL,
	"wish_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "wishlist_item_wishlist_id_wish_id_pk" PRIMARY KEY("wishlist_id","wish_id"),
	CONSTRAINT "wishlist_item_position_check" CHECK ("wishlist_item"."position" > 0)
);
--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_profile_id_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_owner_profile_id_profile_id_fk" FOREIGN KEY ("owner_profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."event"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_wishlist_id_wishlist_id_fk" FOREIGN KEY ("wishlist_id") REFERENCES "public"."wishlist"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_wish_id_wish_id_fk" FOREIGN KEY ("wish_id") REFERENCES "public"."wish"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_owner_idx" ON "event" USING btree ("family_id","profile_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "wishlist_owner_idx" ON "wishlist" USING btree ("family_id","owner_profile_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "wishlist_event_idx" ON "wishlist" USING btree ("event_id") WHERE "wishlist"."event_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "wishlist_item_position_uidx" ON "wishlist_item" USING btree ("wishlist_id","position");--> statement-breakpoint
CREATE INDEX "wishlist_item_wish_idx" ON "wishlist_item" USING btree ("wish_id");