-- Additive support for multiple configured read-only secondary Pancake POS shops.
-- Keeps legacy single-shop columns intact while introducing per-shop activation/epoch state and
-- per-(variant, secondaryShopId) newer-read-wins watermarks.

CREATE TABLE "SecondaryCatalogSyncShop" (
    "primaryShopId" INTEGER NOT NULL,
    "secondaryShopId" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecondaryCatalogSyncShop_pkey" PRIMARY KEY ("primaryShopId","secondaryShopId")
);

CREATE INDEX "SecondaryCatalogSyncShop_primaryShopId_isActive_idx" ON "SecondaryCatalogSyncShop"("primaryShopId", "isActive");

ALTER TABLE "SecondaryCatalogSyncShop" ADD CONSTRAINT "SecondaryCatalogSyncShop_primaryShopId_fkey" FOREIGN KEY ("primaryShopId") REFERENCES "CatalogSyncState"("pancakeShopId") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "VariantSecondaryStockWatermark" (
    "variantId" TEXT NOT NULL,
    "secondaryShopId" INTEGER NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VariantSecondaryStockWatermark_pkey" PRIMARY KEY ("variantId","secondaryShopId")
);

ALTER TABLE "VariantSecondaryStockWatermark" ADD CONSTRAINT "VariantSecondaryStockWatermark_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "VariantMirror"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill existing active single-shop deployment state so an in-place deploy preserves watermarks
-- and activation epochs without dropping or re-reading stock.
INSERT INTO "SecondaryCatalogSyncShop" ("primaryShopId", "secondaryShopId", "isActive", "epoch", "updatedAt")
SELECT "pancakeShopId", "secondaryShopId", true, GREATEST("secondaryEpoch", 1), "updatedAt"
FROM "CatalogSyncState"
WHERE "secondaryShopId" IS NOT NULL;

INSERT INTO "VariantSecondaryStockWatermark" ("variantId", "secondaryShopId", "observedAt")
SELECT v."id", cs."secondaryShopId", v."secondaryStockObservedAt"
FROM "VariantMirror" v
JOIN "ProductMirror" p ON p."id" = v."productId"
JOIN "CatalogSyncState" cs ON cs."pancakeShopId" = p."pancakeShopId"
WHERE v."secondaryStockObservedAt" IS NOT NULL
  AND cs."secondaryShopId" IS NOT NULL;
