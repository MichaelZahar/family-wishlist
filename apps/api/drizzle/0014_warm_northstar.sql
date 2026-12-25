ALTER TABLE "reservation" DROP CONSTRAINT "reservation_reserver_check";--> statement-breakpoint
ALTER TABLE "wishlist" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "wishlist" ADD COLUMN "count_from" date DEFAULT (now() AT TIME ZONE 'Etc/GMT+12')::date NOT NULL;--> statement-breakpoint
ALTER TABLE "wishlist" ADD COLUMN "archive_on" date;--> statement-breakpoint
ALTER TABLE "wishlist" ADD COLUMN "archived_event_title" text;--> statement-breakpoint
ALTER TABLE "wishlist" ADD COLUMN "archived_event_date" date;--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD COLUMN "added_on" date DEFAULT (now() AT TIME ZONE 'Etc/GMT+12')::date NOT NULL;--> statement-breakpoint
ALTER TABLE "reservation" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
CREATE INDEX "wishlist_archive_due_idx" ON "wishlist" USING btree ("family_id","archive_on") WHERE "wishlist"."status" = 'active' AND "wishlist"."event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "wishlist_archive_idx" ON "wishlist" USING btree ("family_id","owner_profile_id","archive_on" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "wishlist"."status" = 'archived';--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_status_check" CHECK ("wishlist"."status" IN ('active', 'archived'));--> statement-breakpoint
ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_archived_check" CHECK ("wishlist"."status" <> 'archived' OR num_nulls("wishlist"."archive_on", "wishlist"."archived_event_title", "wishlist"."archived_event_date") = 0);--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_status_check" CHECK ("reservation"."status" IN ('active', 'gifted'));--> statement-breakpoint
ALTER TABLE "reservation" ADD CONSTRAINT "reservation_reserver_check" CHECK (num_nonnulls("reservation"."reserver_profile_id", "reservation"."guest_name") = 1 OR ("reservation"."status" = 'gifted' AND num_nonnulls("reservation"."reserver_profile_id", "reservation"."guest_name") = 0));--> statement-breakpoint
CREATE VIEW "public"."gifted_wish" AS (select "wish_id", "family_id" from "reservation" where "reservation"."status" = 'gifted');