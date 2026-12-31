ALTER TABLE "orders" DROP CONSTRAINT "orders_total";--> statement-breakpoint
DROP INDEX "orders_unpaid";--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "check_at" DROP NOT NULL;--> statement-breakpoint
-- Orders that are paid or closed have nothing left to wait for.
UPDATE "orders" SET "check_at" = null WHERE "status" <> 'awaiting_payment';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "method" text DEFAULT 'online' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "cash_fee_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "confirm_by" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "remind_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "orders_due" ON "orders" USING btree ("check_at") WHERE "orders"."check_at" is not null;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_cash" CHECK (case when "orders"."method" = 'cash' then "orders"."confirm_by" is not null and "orders"."cash_fee_paise" >= 0
        else "orders"."cash_fee_paise" = 0 and "orders"."status" <> 'awaiting_confirmation' end);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_total" CHECK ("orders"."total_paise" = "orders"."items_paise" - "orders"."discount_paise" + "orders"."delivery_paise" + "orders"."cash_fee_paise"
        and "orders"."total_paise" >= 0);