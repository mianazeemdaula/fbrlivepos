-- Sale reversals: Debit Notes linked to the confirmed sale they reverse. Additive-only.
ALTER TABLE "Invoice" ADD COLUMN "reversalOfId" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "reversalReason" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "reversedAt" TIMESTAMP(3);
ALTER TABLE "InvoiceItem" ADD COLUMN "reversalOfItemId" TEXT;

CREATE INDEX "Invoice_reversalOfId_idx" ON "Invoice"("reversalOfId");

ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
