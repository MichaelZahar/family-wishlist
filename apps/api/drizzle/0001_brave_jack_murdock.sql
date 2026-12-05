CREATE TABLE "wish" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"owner_profile_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"url" text,
	"price" numeric(11, 2),
	"currency" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "wish_title_check" CHECK (char_length("wish"."title") BETWEEN 1 AND 200 AND "wish"."title" = btrim("wish"."title")),
	CONSTRAINT "wish_description_check" CHECK ("wish"."description" IS NULL OR char_length("wish"."description") BETWEEN 1 AND 2000),
	CONSTRAINT "wish_url_check" CHECK ("wish"."url" IS NULL OR (char_length("wish"."url") <= 2048 AND "wish"."url" ~* '^https?://')),
	CONSTRAINT "wish_price_check" CHECK ("wish"."price" IS NULL OR "wish"."price" BETWEEN 0 AND 999999999),
	CONSTRAINT "wish_price_currency_check" CHECK (("wish"."price" IS NULL) = ("wish"."currency" IS NULL)),
	CONSTRAINT "wish_currency_check" CHECK ("wish"."currency" IS NULL OR "wish"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "wish" ADD CONSTRAINT "wish_family_id_organization_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wish" ADD CONSTRAINT "wish_owner_profile_id_profile_id_fk" FOREIGN KEY ("owner_profile_id") REFERENCES "public"."profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wish_pool_idx" ON "wish" USING btree ("family_id","owner_profile_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "wish"."deleted_at" IS NULL;