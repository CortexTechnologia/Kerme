-- CreateEnum
CREATE TYPE "LegalDocumentType" AS ENUM ('INSTITUTION_TERMS', 'PARTICIPANT_RECHARGE_TERMS');

-- CreateTable
CREATE TABLE "LegalAcceptance" (
    "id" TEXT NOT NULL,
    "documentType" "LegalDocumentType" NOT NULL,
    "documentVersion" TEXT NOT NULL,
    "documentHashSha256" TEXT NOT NULL,
    "organizationId" TEXT,
    "userId" TEXT,
    "eventId" TEXT,
    "cardId" TEXT,
    "paymentIntentId" TEXT,
    "signerName" TEXT,
    "signerDocument" TEXT,
    "signerEmail" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadataJson" JSONB,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LegalAcceptance_organizationId_documentType_acceptedAt_idx" ON "LegalAcceptance"("organizationId", "documentType", "acceptedAt");

-- CreateIndex
CREATE INDEX "LegalAcceptance_eventId_documentType_acceptedAt_idx" ON "LegalAcceptance"("eventId", "documentType", "acceptedAt");

-- CreateIndex
CREATE INDEX "LegalAcceptance_cardId_acceptedAt_idx" ON "LegalAcceptance"("cardId", "acceptedAt");

-- CreateIndex
CREATE INDEX "LegalAcceptance_paymentIntentId_idx" ON "LegalAcceptance"("paymentIntentId");

-- AddForeignKey
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalAcceptance" ADD CONSTRAINT "LegalAcceptance_paymentIntentId_fkey" FOREIGN KEY ("paymentIntentId") REFERENCES "PaymentIntent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
