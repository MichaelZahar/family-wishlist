ALTER TABLE "wishlist" ADD CONSTRAINT "wishlist_id_family_uidx" UNIQUE("id","family_id");--> statement-breakpoint
ALTER TABLE "wishlist_item" ADD CONSTRAINT "wishlist_item_wishlist_family_fk" FOREIGN KEY ("wishlist_id","family_id") REFERENCES "public"."wishlist"("id","family_id") ON DELETE cascade ON UPDATE no action;
