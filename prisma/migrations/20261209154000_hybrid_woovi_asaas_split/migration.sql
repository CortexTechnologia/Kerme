-- CreateEnum
CREATE TYPE "OnlinePaymentMethod" AS ENUM ('PIX', 'CREDIT_CARD');

-- CreateEnum
CREATE TYPE "PaymentGateway" AS ENUM ('WOOVI', 'ASAAS', 'MOCK');

-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'CREDIT_ONLINE_CARD';

-- AlterTable: Organization (Woovi Pix + Asaas Subaccount White-Label)
ALTER TABLE "Organization"
ADD COLUMN     "email" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "address" TEXT,
ADD COLUMN     "addressNumber" TEXT,
ADD COLUMN     "province" TEXT,
ADD COLUMN     "postalCode" TEXT,
ADD COLUMN     "bankCode" TEXT,
ADD COLUMN     "bankAgency" TEXT,
ADD COLUMN     "bankAccount" TEXT,
ADD COLUMN     "bankAccountDigit" TEXT,
ADD COLUMN     "bankAccountType" TEXT,
ADD COLUMN     "wooviSubaccountId" TEXT,
ADD COLUMN     "wooviPixKey" TEXT,
ADD COLUMN     "wooviPixKeyType" TEXT,
ADD COLUMN     "asaasAccountId" TEXT,
ADD COLUMN     "asaasWalletId" TEXT,
ADD COLUMN     "asaasSubaccountApiKeyEncrypted" TEXT,
ADD COLUMN     "onboardingCompletedAt" TIMESTAMP(3);

-- AlterTable: PaymentIntent (Gross-Up Taxa de Conveniência + Split Híbrido)
ALTER TABLE "PaymentIntent"
ADD COLUMN     "paymentMethod" "OnlinePaymentMethod" NOT NULL DEFAULT 'PIX',
ADD COLUMN     "gateway" "PaymentGateway" NOT NULL DEFAULT 'MOCK',
ADD COLUMN     "gatewayPaymentId" TEXT,
ADD COLUMN     "creditAmountCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "convenienceFeeCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "chargedTotalCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "cortexFeeCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "organizerNetCents" INTEGER NOT NULL DEFAULT 0;

-- Backfill registros legados de PaymentIntent se existirem
UPDATE "PaymentIntent"
SET "creditAmountCents" = "amountCents",
    "chargedTotalCents" = "amountCents",
    "cortexFeeCents" = "applicationFeeCents",
    "organizerNetCents" = GREATEST(0, "amountCents" - "applicationFeeCents")
WHERE "creditAmountCents" = 0 AND "amountCents" > 0;

-- CreateIndex
CREATE UNIQUE INDEX "PaymentIntent_gatewayPaymentId_key" ON "PaymentIntent"("gatewayPaymentId");

-- CreateIndex
CREATE INDEX "PaymentIntent_gateway_status_idx" ON "PaymentIntent"("gateway", "status");
