ALTER TABLE "refunds" ADD COLUMN "upi" text;--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_upi_reference" ON "refunds" USING btree ("bank_reference") WHERE "refunds"."method" = 'upi';