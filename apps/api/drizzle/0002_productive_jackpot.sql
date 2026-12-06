ALTER TABLE "wish" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "wish" ADD COLUMN "store" text;--> statement-breakpoint
ALTER TABLE "wish" ADD COLUMN "parse_status" text DEFAULT 'not_parsed' NOT NULL;--> statement-breakpoint
ALTER TABLE "wish" ADD CONSTRAINT "wish_image_url_check" CHECK ("wish"."image_url" IS NULL OR (char_length("wish"."image_url") <= 2048 AND "wish"."image_url" ~* '^https://'));--> statement-breakpoint
ALTER TABLE "wish" ADD CONSTRAINT "wish_store_check" CHECK ("wish"."store" IS NULL OR (char_length("wish"."store") BETWEEN 1 AND 100 AND "wish"."store" = btrim("wish"."store")));--> statement-breakpoint
ALTER TABLE "wish" ADD CONSTRAINT "wish_parse_status_check" CHECK ("wish"."parse_status" IN ('not_parsed', 'success', 'partial', 'failed'));