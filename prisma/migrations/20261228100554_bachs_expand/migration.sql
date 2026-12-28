-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'BACHS';

-- CreateTable
CREATE TABLE "MerchantAccount" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "accountId" TEXT,
    "setupDigest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "enrolled" BOOLEAN NOT NULL DEFAULT false,
    "card" BOOLEAN NOT NULL DEFAULT false,
    "transfer" BOOLEAN NOT NULL DEFAULT false,
    "payouts" BOOLEAN NOT NULL DEFAULT false,
    "bankReady" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'NEW',
    "checkedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MerchantAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutAttempt" (
    "id" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "gross" DECIMAL(10,2) NOT NULL,
    "fee" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "checkoutId" TEXT,
    "holdUntil" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "openKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CheckoutAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentEvent" (
    "id" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "accountId" TEXT,
    "eventType" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentEffect" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentEffect_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MerchantAccount_businessId_environment_key" ON "MerchantAccount"("businessId", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantAccount_environment_accountId_key" ON "MerchantAccount"("environment", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutAttempt_openKey_key" ON "CheckoutAttempt"("openKey");

-- CreateIndex
CREATE INDEX "CheckoutAttempt_kind_targetId_idx" ON "CheckoutAttempt"("kind", "targetId");

-- CreateIndex
CREATE INDEX "CheckoutAttempt_state_updatedAt_idx" ON "CheckoutAttempt"("state", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutAttempt_merchantId_requestKey_key" ON "CheckoutAttempt"("merchantId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutAttempt_environment_checkoutId_key" ON "CheckoutAttempt"("environment", "checkoutId");

-- CreateIndex
CREATE INDEX "PaymentEvent_state_nextAt_idx" ON "PaymentEvent"("state", "nextAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEvent_environment_eventId_key" ON "PaymentEvent"("environment", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentEffect_key_key" ON "PaymentEffect"("key");

-- CreateIndex
CREATE INDEX "PaymentEffect_state_nextAt_idx" ON "PaymentEffect"("state", "nextAt");

-- AddForeignKey
ALTER TABLE "MerchantAccount" ADD CONSTRAINT "MerchantAccount_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutAttempt" ADD CONSTRAINT "CheckoutAttempt_merchantId_fkey" FOREIGN KEY ("merchantId") REFERENCES "MerchantAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
