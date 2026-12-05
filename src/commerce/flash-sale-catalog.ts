import {
  isPromotionCampaignKind,
  PROMOTION_CAMPAIGN_KINDS,
  resolveFlashSaleBadgeVariant,
  type PromotionCampaignKind,
} from "./promotion-pricing.ts";
import { buildVariantStockCte } from "./storefront-catalog.ts";
import { sortClothingSizes } from "./clothing-size.ts";
import { orderProductVariants } from "./product-variant-order.ts";
import { withAdvisorySellableStock } from "./capacity-advisory.ts";
import { resolveSellingPolicy } from "./capacity-policy.ts";
import { compositeComponentsAreShared, LAST_SIZES_TOTAL_STOCK_LIMIT } from "./storefront-product.ts";
import type { StorefrontDiscoveryQuery } from "./storefront-discovery.ts";
import {
  resolveStorefrontProductMedia,
  extractCompositeComponentImageUrls,
  remainingComponentCandidateBudget,
  type StorefrontProductMedia,
} from "./product-media.ts";
import {
  fetchComponentMediaForProducts,
  type ComponentMediaByProduct,
} from "./storefront-component-media.ts";
import type { SaleListingCache } from "./sale-listing-cache.ts";
import { Prisma, type PrismaClient } from "../generated/prisma/client.ts";

const MAX_FLASH_SALE_PAGE_SIZE = 48;
const MAX_STOREFRONT_OFFSET = 50_000;
const MAX_POSTGRES_INTEGER = 2_147_483_647;

type FlashSaleCountRow = { count: bigint };
type FlashSaleBoundaryRow = { boundary: Date | null };
type FlashSaleIdRow = {
  id: string;
  representativeVariantId: string;
  basePrice: number;
  sortPrice: number;
  endsAt: Date;
  campaignName: string;
  hasCheaperCurrentVariant: boolean;
};
type SaleCampaignKind = PromotionCampaignKind;
type SaleIdRow = Omit<FlashSaleIdRow, "endsAt"> & {
  kind: SaleCampaignKind;
  endsAt: Date | null;
  /** Only on `/sale/xa-hang-le-size`: this product's valid Flash Sale variants, when it was admitted. */
  admittedFlashVariantIds: string[];
  /**
   * The sale variants the shopper's size, colour and price choices matched; empty when none were
   * chosen. The card reads its price from these, the same variants that picked the representative.
   */
  matchedVariantIds: string[];
};

/** One page of `listSalePage`'s heavy read: the ranked ids and their projected money, validated. */
export type SaleIdPage = Readonly<{ totalCount: number; rows: readonly Readonly<SaleIdRow>[] }>;

const PROMOTION_PRICING_REVISION_ID = "current";

const flashProductSelection = {
  id: true,
  pancakeProductId: true,
  slug: true,
  name: true,
  primaryImageUrl: true,
  sellingPolicy: { select: { sellingMode: true, negativeStockLimit: true } },
  variantColorOrder: { select: { colors: true } },
  variants: {
    where: { isPresent: true, isActive: true },
    orderBy: [{ pancakeVariationId: "asc" }],
    select: {
      id: true,
      pancakeVariationId: true,
      color: true,
      size: true,
      pancakeRetailPrice: true,
      pancakeRetailPriceAfterDiscount: true,
      pancakeImageUrls: true,
      compositeComponents: {
        orderBy: [{ componentVariantId: "asc" }],
        select: { componentVariantId: true },
      },
      warehouseStocks: {
        orderBy: [{ pancakeWarehouseId: "asc" }],
        select: { quantity: true },
      },
    },
  },
} satisfies Prisma.ProductMirrorSelect;

type SelectedFlashProduct = Prisma.ProductMirrorGetPayload<{ select: typeof flashProductSelection }>;

function parseShopId(shopId: number): number {
  if (!Number.isSafeInteger(shopId) || shopId <= 0 || shopId > MAX_POSTGRES_INTEGER) {
    throw new RangeError("Storefront shop id must fit a positive PostgreSQL INTEGER");
  }
  return shopId;
}

function parsePageSize(pageSize: number): number {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_FLASH_SALE_PAGE_SIZE) {
    throw new RangeError(
      `Flash Sale page size must be between 1 and ${MAX_FLASH_SALE_PAGE_SIZE}`,
    );
  }
  return pageSize;
}

function parsePageOffset(page: number, pageSize: number): number {
  if (!Number.isSafeInteger(page) || page < 1) {
    throw new RangeError("Storefront product page must be a positive integer");
  }
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset) || offset > MAX_STOREFRONT_OFFSET) {
    throw new RangeError("Storefront product page is outside the supported catalog window");
  }
  return offset;
}

function parseJsonStringArray(value: Prisma.JsonValue): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function sumWarehouseStocks(stocks: readonly { quantity: number }[]): number {
  let total = 0;
  for (const stock of stocks) {
    if (!Number.isFinite(stock.quantity)) {
      throw new Error("Flash Sale catalog contains malformed warehouse quantity");
    }
    total += stock.quantity;
    if (!Number.isFinite(total)) {
      throw new Error("Flash Sale catalog stock total is outside numeric bounds");
    }
  }
  return total;
}

function toFlashProduct(product: SelectedFlashProduct, componentMedia?: ComponentMediaByProduct) {
  const orderedVariants = orderProductVariants(product.variants, product.variantColorOrder?.colors);
  const componentImageUrlsById = componentMedia?.get(product.id);
  const parentVariantImageUrls = orderedVariants.map((variant) =>
    parseJsonStringArray(variant.pancakeImageUrls),
  );
  const componentVariantImageUrls = extractCompositeComponentImageUrls(
    orderedVariants,
    remainingComponentCandidateBudget({
      primaryImageUrl: product.primaryImageUrl,
      variantImageUrls: parentVariantImageUrls,
    }),
    componentImageUrlsById,
  );

  const media: StorefrontProductMedia = resolveStorefrontProductMedia({
    productName: product.name,
    primaryImageUrl: product.primaryImageUrl,
    variantImageUrls: [...parentVariantImageUrls, ...componentVariantImageUrls],
  });

  return {
    id: product.id,
    pancakeProductId: product.pancakeProductId,
    slug: product.slug,
    name: product.name,
    media,
    variants: orderedVariants.map((variant) => ({
      id: variant.id,
      pancakeVariationId: variant.pancakeVariationId,
      color: variant.color,
      size: variant.size,
      retailPrice: variant.pancakeRetailPrice,
      retailPriceAfterDiscount: variant.pancakeRetailPriceAfterDiscount,
      sellableStock: sumWarehouseStocks(variant.warehouseStocks),
    })),
    // The same product-level capacity `toStorefrontProduct` resolves, so a sale card judges stock
    // (availability, "Còn x") by the product's real policy rather than the STANDARD default.
    productCapacity: {
      ...resolveSellingPolicy(product.sellingPolicy),
      isComposite: orderedVariants.some((variant) => variant.compositeComponents.length > 0),
      sharesComponents: compositeComponentsAreShared(orderedVariants),
    },
  };
}

/**
 * Sale membership reuses the one sanctioned SQL pricing projection. This layer adds only
 * purchasability and the requirement that the single resolved campaign produces a real discount.
 *
 * `sale_variant` is `MATERIALIZED`: the listing reads it once, inside a per-product `LATERAL`, and
 * PostgreSQL inlines a CTE read once. Inlined, its join was re-planned and re-run for every
 * product -- on production data the Flash Sale page scanned `sale_variant_eligible` 14,904 times
 * (about 71M rows, ~8s of a ~9.8s read). Materializing changes only how the rows are produced,
 * never which rows.
 */
function buildSaleCte(now: Date) {
  return Prisma.sql`
    ${buildVariantStockCte(now)},
    "sale_variant_dimension" AS (
      SELECT
        vs.*,
        vc."candidateCount",
        BOOL_OR(NULLIF(BTRIM(vs."color"), '') IS NOT NULL)
          OVER (PARTITION BY vs."productId") AS "hasColorDimension"
      FROM "variant_stock" vs
      JOIN "variant_candidate" vc ON vc."id" = vs."id"
    ),
    "sale_variant_mapping" AS (
      SELECT
        svd.*,
        COUNT(*) OVER (
          PARTITION BY
            svd."productId",
            CASE
              WHEN svd."hasColorDimension" THEN LOWER(BTRIM(svd."color"))
              ELSE ''
            END,
            LOWER(BTRIM(svd."size"))
        ) AS "optionCount"
      FROM "sale_variant_dimension" svd
    ),
    "sale_variant_eligible" AS (
      SELECT
        svm.*,
        (
          NULLIF(BTRIM(svm."size"), '') IS NOT NULL
          AND (
            NOT svm."hasColorDimension"
            OR NULLIF(BTRIM(svm."color"), '') IS NOT NULL
          )
          AND svm."optionCount" = 1
          AND svm."sellableStock" > 0
          AND svm."resolvedPrice" IS NOT NULL
        ) AS "isPurchasable"
      FROM "sale_variant_mapping" svm
    ),
    "sale_variant" AS MATERIALIZED (
      SELECT
        sve."id",
        sve."productId",
        sve."size",
        sve."color",
        sve."basePrice"::float8 AS "basePrice",
        sve."resolvedPrice",
        c."kind"::text AS "kind",
        c."name" AS "campaignName",
        c."startsAt",
        c."endsAt"
      FROM "sale_variant_eligible" sve
      JOIN "variant_campaign" vc ON vc."variantId" = sve."id"
      JOIN "PromotionCampaign" c ON c."id" = vc."campaignId"
      WHERE sve."isPurchasable" = TRUE
        AND sve."candidateCount" = 1
        AND sve."basePrice" IS NOT NULL
        AND sve."resolvedPrice" < sve."basePrice"::float8
        AND c."kind"::text IN (${Prisma.join([...PROMOTION_CAMPAIGN_KINDS])})
    )
  `;
}

/**
 * What makes a `sale_variant` row a Flash Sale: the kind and a complete, ordered window. The
 * promotion contract requires both bounds, so a Flash row missing either fails closed here rather
 * than being read as unbounded the way the generic active-window check reads it.
 */
function flashSaleEligibility(alias: string) {
  const column = (name: string) => Prisma.raw(`${alias}."${name}"`);
  return Prisma.sql`${column("kind")} = 'FLASH_SALE'
        AND ${column("startsAt")} IS NOT NULL
        AND ${column("endsAt")} IS NOT NULL
        AND ${column("endsAt")} > ${column("startsAt")}`;
}

function buildFlashSaleCte(now: Date) {
  return Prisma.sql`
    ${buildSaleCte(now)},
    "flash_sale_variant" AS (
      SELECT *
      FROM "sale_variant" sv
      WHERE ${flashSaleEligibility("sv")}
    )
  `;
}

/**
 * `/sale/xa-hang-le-size` also lists a product running a Flash Sale when its stock proves it really
 * is "lẻ size" (owner decision, 2026-09-26). The Flash campaign is untouched: the product stays on
 * `/sale/flash-sale` as well, priced and badged as a Flash Sale on both listings.
 *
 * The proof is the one the `Lẻ size - Chỉ còn ít` tag makes (`provesLastSizesLeft`), read from the
 * same projection the sale membership uses:
 *
 * - at least one **size** is sold out -- every option of that size is a mapped, unambiguous option
 *   with no stock left, so a sold-out colour of a size that still sells in another colour does not
 *   count, and neither does a size that is merely unmapped;
 * - at least one option is still purchasable;
 * - the ready pieces left across the purchasable options total fewer than
 *   `LAST_SIZES_TOTAL_STOCK_LIMIT`.
 *
 * Stock is read the way the capacity authority (`evaluateVariantCapacity`) reads it: only a safe
 * integer counts, and a fractional or out-of-range mirrored sum proves neither "sold out" nor "for
 * sale", so a product is never admitted on stock commerce itself refuses to sell.
 *
 * Only a product that sells as `STANDARD` (no stored policy, or a `STANDARD` row) can prove it. Under
 * `OVERSELL` or `PREORDER` a size at zero stock may still be for sale, so stock alone proves nothing
 * and the product stays off this listing. A composite (FULL SET) product -- any variant with
 * component rows -- is never admitted this way either: its capacity comes from its components, not
 * from the parent stock this proof reads. An explicit `CLEARANCE` campaign still lists it.
 */
function buildClearanceLastSizesCte() {
  return Prisma.sql`,
    "clearance_variant" AS (
      SELECT
        sve.*,
        -- The capacity authority counts stock only as a safe integer: a fractional or out-of-range
        -- mirrored sum is refused as invalid-stock, never floored. Neither sold out nor for sale.
        (
          sve."sellableStock" IS NOT NULL
          AND sve."sellableStock" = TRUNC(sve."sellableStock")
          AND ABS(sve."sellableStock") <= 9007199254740991::float8
        ) AS "hasCountStock"
      FROM "sale_variant_eligible" sve
    ),
    "clearance_variant_state" AS (
      SELECT
        cv.*,
        -- STANDARD sells one more unit only when at least one whole unit is left.
        (cv."isPurchasable" AND cv."hasCountStock" AND cv."sellableStock" >= 1) AS "isCountPurchasable"
      FROM "clearance_variant" cv
    ),
    "clearance_size_state" AS (
      SELECT
        cvs."productId",
        BOOL_AND(
          NULLIF(BTRIM(cvs."size"), '') IS NOT NULL
          AND (
            NOT cvs."hasColorDimension"
            OR NULLIF(BTRIM(cvs."color"), '') IS NOT NULL
          )
          AND cvs."optionCount" = 1
          AND cvs."hasCountStock"
          AND cvs."sellableStock" <= 0
        ) AS "isSoldOut"
      FROM "clearance_variant_state" cvs
      GROUP BY cvs."productId", LOWER(BTRIM(COALESCE(cvs."size", '')))
    ),
    "clearance_last_sizes_product" AS (
      SELECT cvs."productId"
      FROM "clearance_variant_state" cvs
      LEFT JOIN "ProductSellingPolicy" psp ON psp."productId" = cvs."productId"
      WHERE (
          psp."productId" IS NULL
          OR psp."sellingMode" = 'STANDARD'::"SellingMode"
        )
        -- A composite (FULL SET) sells from its components' capacity, not the parent rows summed
        -- here, so parent stock proves nothing about its sizes. Fail closed until this proof reads
        -- component-derived capacity.
        AND NOT EXISTS (
          SELECT 1
          FROM "CompositeComponentMirror" ccm
          JOIN "VariantMirror" parent ON parent."id" = ccm."parentVariantId"
          WHERE parent."productId" = cvs."productId"
        )
      GROUP BY cvs."productId"
      HAVING BOOL_OR(cvs."isCountPurchasable")
        AND SUM(
          CASE WHEN cvs."isCountPurchasable" THEN cvs."sellableStock" ELSE 0 END
        ) < ${LAST_SIZES_TOTAL_STOCK_LIMIT}
        AND EXISTS (
          SELECT 1
          FROM "clearance_size_state" css
          WHERE css."productId" = cvs."productId"
            AND css."isSoldOut"
        )
    ),
    "clearance_admitted_flash_variant" AS (
      -- The Flash variants that may represent, and be priced on, an admitted product: valid Flash
      -- Sale rows the capacity authority would actually sell.
      SELECT sv."id", sv."productId"
      FROM "sale_variant" sv
      JOIN "clearance_variant_state" cvs ON cvs."id" = sv."id"
      WHERE ${flashSaleEligibility("sv")}
        AND cvs."isCountPurchasable"
        AND sv."productId" IN (SELECT clsp."productId" FROM "clearance_last_sizes_product" clsp)
    )
  `;
}

function parseSaleCampaignKind(kind: SaleCampaignKind | undefined): SaleCampaignKind | null {
  if (kind === undefined) return null;
  if (!isPromotionCampaignKind(kind)) {
    throw new RangeError(`Sale campaign kind must be one of ${PROMOTION_CAMPAIGN_KINDS.join(", ")}`);
  }
  return kind;
}

/**
 * Narrows `sale_variant` to one campaign kind, or leaves it whole. Flash Sale reuses the Flash
 * listing's own eligibility, window invariant included; `sale_variant."kind"` is already projected
 * as text, so the Promotion parameter compares without a cast.
 */
function saleKindFilter(alias: string, kind: SaleCampaignKind | null) {
  if (kind === null) return Prisma.empty;
  if (kind === "FLASH_SALE") return Prisma.sql`AND ${flashSaleEligibility(alias)}`;
  if (kind === "CLEARANCE") {
    // Needs `buildClearanceLastSizesCte` in the same statement.
    return Prisma.sql`AND (
      ${Prisma.raw(alias)}."kind" = 'CLEARANCE'
      OR ${Prisma.raw(alias)}."id" IN (SELECT cafv."id" FROM "clearance_admitted_flash_variant" cafv)
    )`;
  }
  return Prisma.sql`AND ${Prisma.raw(alias)}."kind" = ${kind}`;
}

/**
 * The shopper's size, colour and price choices, as a predicate on `sale_variant` rows.
 *
 * Like the category listings, a product matches when ONE of its sale variants satisfies every choice
 * at once (size M in the chosen colour inside the price band), and the representative price is read
 * from the matching variants, so the card shows the price of what the filter asked for. `omit`
 * leaves one choice out, for the facet that must keep every other size selectable.
 */
function saleVariantFilters(
  alias: string,
  discovery: StorefrontDiscoveryQuery,
  { omitSize = false }: Readonly<{ omitSize?: boolean }> = {},
) {
  const column = (name: string) => Prisma.raw(`${alias}."${name}"`);
  const filters: Prisma.Sql[] = [];
  if (discovery.color) {
    filters.push(Prisma.sql`LOWER(BTRIM(${column("color")})) = LOWER(${discovery.color})`);
  }
  if (discovery.size && !omitSize) {
    filters.push(Prisma.sql`LOWER(BTRIM(${column("size")})) = LOWER(${discovery.size})`);
  }
  if (discovery.minPriceVnd !== null) {
    filters.push(Prisma.sql`${column("resolvedPrice")} >= ${discovery.minPriceVnd}`);
  }
  if (discovery.maxPriceVnd !== null) {
    filters.push(Prisma.sql`${column("resolvedPrice")} <= ${discovery.maxPriceVnd}`);
  }
  return filters.length === 0 ? Prisma.empty : Prisma.sql`AND ${Prisma.join(filters, " AND ")}`;
}

/**
 * The listing's order. `default` and `price-asc` are the order this listing always had (cheapest
 * representative first); the others only change which key leads. Every branch ends on the product
 * id, so a page boundary never repeats or skips a product.
 */
function saleOrder(sort: StorefrontDiscoveryQuery["sort"]) {
  switch (sort) {
    case "price-desc":
      return Prisma.sql`representative."sortPrice" DESC, p."name" ASC, p."id" ASC`;
    case "name-asc":
      return Prisma.sql`p."name" ASC, representative."sortPrice" ASC, p."id" ASC`;
    case "name-desc":
      return Prisma.sql`p."name" DESC, representative."sortPrice" ASC, p."id" ASC`;
    case "default":
    case "price-asc":
      return Prisma.sql`representative."sortPrice" ASC, p."name" ASC, p."id" ASC`;
  }
}

/**
 * The campaign kinds whose discounts a listing shows. `/sale/xa-hang-le-size` shows Flash Sale too,
 * but only on the Flash variants of the products `buildClearanceLastSizesCte` admitted; see
 * `listSalePage`.
 */
export function saleListingCampaignKinds(kind: SaleCampaignKind): readonly SaleCampaignKind[] {
  return kind === "CLEARANCE" ? ["CLEARANCE", "FLASH_SALE"] : [kind];
}

function assertProjectedMoney(row: Pick<FlashSaleIdRow, "basePrice" | "sortPrice">) {
  if (
    !Number.isSafeInteger(row.basePrice)
    || !Number.isSafeInteger(row.sortPrice)
    || row.basePrice <= 0
    || row.sortPrice <= 0
    || row.sortPrice >= row.basePrice
  ) {
    throw new Error("Sale projection returned invalid representative money");
  }
}

export function createFlashSaleCatalogRepository(
  client: PrismaClient,
  {
    saleIdPageCache,
    saleFacetsCache,
  }: Readonly<{
    /** Shares `listSalePage`'s heavy read across requests (`sale-listing-cache.ts`). */
    saleIdPageCache?: SaleListingCache<SaleIdPage>;
    /** Shares `listSaleFacets`' read the same way, under the same promotion generation. */
    saleFacetsCache?: SaleListingCache<readonly string[]>;
  }> = {},
) {
  /**
   * Runs one sale projection read with JIT compilation off, in its own transaction so `SET LOCAL`
   * ends with it and the count and page reads still run in parallel. The projection's estimated
   * cost is far above `jit_above_cost`, and on production data compiling it took ~1.45s while the
   * page read itself ran in ~0.6s; the count read spent ~100ms compiling for ~340ms of work.
   */
  async function withoutJit<T>(query: Prisma.PrismaPromise<T>): Promise<T> {
    const [, rows] = await client.$transaction([client.$executeRaw`SET LOCAL jit = off`, query]);
    return rows;
  }

  async function hydrateProducts(shopId: number, idRows: readonly Readonly<{ id: string }>[]) {
    const ids = idRows.map((row) => row.id);
    const products = ids.length === 0
      ? []
      : await client.productMirror.findMany({
          where: {
            pancakeShopId: shopId,
            isPresent: true,
            isActive: true,
            id: { in: ids },
          },
          select: flashProductSelection,
        });
    const componentMedia = await fetchComponentMediaForProducts(client, products);
    return {
      byId: new Map(products.map((product) => [product.id, product])),
      componentMedia,
    };
  }

  async function listFlashSalePage({
    shopId,
    pageSize,
    discovery,
    now = new Date(),
  }: {
    shopId: number;
    pageSize: number;
    discovery: StorefrontDiscoveryQuery;
    now?: Date;
  }) {
    const safeShopId = parseShopId(shopId);
    const safePageSize = parsePageSize(pageSize);
    const offset = parsePageOffset(discovery.page, safePageSize);
    const cte = buildFlashSaleCte(now);

    const [countRows, idRows] = await Promise.all([
      client.$queryRaw<FlashSaleCountRow[]>(Prisma.sql`
        ${cte}
        SELECT COUNT(*)::bigint AS "count"
        FROM "ProductMirror" p
        WHERE p."pancakeShopId" = ${safeShopId}
          AND p."isPresent" = TRUE
          AND p."isActive" = TRUE
          AND EXISTS (
            SELECT 1 FROM "flash_sale_variant" fsv WHERE fsv."productId" = p."id"
          )
      `),
      client.$queryRaw<FlashSaleIdRow[]>(Prisma.sql`
        ${cte}
        SELECT
          p."id",
          representative."representativeVariantId",
          representative."basePrice",
          representative."sortPrice",
          representative."endsAt",
          representative."campaignName",
          representative."hasCheaperCurrentVariant"
        FROM "ProductMirror" p
        JOIN LATERAL (
          SELECT
            fsv."id" AS "representativeVariantId",
            fsv."basePrice",
            fsv."resolvedPrice" AS "sortPrice",
            fsv."endsAt",
            fsv."campaignName",
            EXISTS (
              SELECT 1
              FROM "sale_variant_eligible" current_variant
              WHERE current_variant."productId" = p."id"
                AND current_variant."isPurchasable" = TRUE
                AND current_variant."resolvedPrice" < fsv."resolvedPrice"
            ) AS "hasCheaperCurrentVariant"
          FROM "flash_sale_variant" fsv
          WHERE fsv."productId" = p."id"
          ORDER BY fsv."resolvedPrice" ASC, fsv."id" ASC
          LIMIT 1
        ) representative ON TRUE
        WHERE p."pancakeShopId" = ${safeShopId}
          AND p."isPresent" = TRUE
          AND p."isActive" = TRUE
        ORDER BY representative."sortPrice" ASC, p."name" ASC, p."id" ASC
        LIMIT ${safePageSize}
        OFFSET ${offset}
      `),
    ]);

    const totalCount = countRows[0] ? Number(countRows[0].count) : 0;
    if (!Number.isSafeInteger(totalCount) || totalCount < 0) {
      throw new Error("Flash Sale result count is outside safe integer bounds");
    }
    for (const row of idRows) assertProjectedMoney(row);

    const { byId, componentMedia } = await hydrateProducts(safeShopId, idRows);
    // Cards carry the advisory capacity figure (`capacity-advisory.ts`), the TypeScript side of the
    // projection that just admitted these products.
    const orderedProducts = await withAdvisorySellableStock(client, safeShopId, idRows.map((row) => {
      const product = byId.get(row.id);
      if (!product) throw new Error("Flash Sale result changed during read");
      return {
        ...toFlashProduct(product, componentMedia),
        flashSale: Object.freeze({
          representativeVariantId: row.representativeVariantId,
          basePriceVnd: row.basePrice,
          effectivePriceVnd: row.sortPrice,
          hasCheaperCurrentVariant: row.hasCheaperCurrentVariant,
          remainingMs: Math.max(0, row.endsAt.getTime() - now.getTime()),
          ...(resolveFlashSaleBadgeVariant(row.campaignName) === "special-deal"
            ? { badgeVariant: "special-deal" as const }
            : {}),
        }),
      };
    }));

    return {
      products: orderedProducts,
      page: discovery.page,
      pageSize: safePageSize,
      totalCount,
      totalPages: Math.ceil(totalCount / safePageSize),
      hasPrevious: discovery.page > 1,
      hasNext: offset + orderedProducts.length < totalCount,
    };
  }

  /**
   * What `listSalePage`'s read depends on besides the catalog itself: the durable promotion pricing
   * revision, which every promotion mutation advances in its own transaction, and the next instant
   * a campaign window of any kind opens or closes. Window membership is decided against `now`, and
   * the next boundary is the first instant that decision can change; every kind counts, because a
   * campaign of another kind changes a variant's candidate count and so its resolved price.
   */
  async function readPricingGeneration(
    now: Date,
  ): Promise<Readonly<{ key: string; nextBoundaryAt: Date | null }>> {
    const [revisionRow, boundary] = await Promise.all([
      client.promotionPricingRevision.findUnique({
        where: { id: PROMOTION_PRICING_REVISION_ID },
        select: { revision: true },
      }),
      readNextSaleBoundary({ now }),
    ]);
    if (revisionRow === null) {
      throw new Error("Promotion pricing revision row is missing; migrations are not deployed");
    }
    return Object.freeze({
      key: `r${revisionRow.revision}:b${boundary === null ? "none" : boundary.getTime()}`,
      nextBoundaryAt: boundary,
    });
  }

  async function readSaleIdPageGeneration(now: Date): Promise<string> {
    return (await readPricingGeneration(now)).key;
  }

  /**
   * `/sale` and its sub-listings. Without `kind` every active discount is listed; with it, only
   * products whose discount comes from that campaign kind, and the representative price is chosen
   * among that kind's variants so the card shows the discount the listing is about.
   *
   * `CLEARANCE` is the one listing that also shows a second kind: a Flash Sale product whose stock
   * proves it is "lẻ size" (`buildClearanceLastSizesCte`). Such a product carries
   * `admittedFlashVariantIds` -- exactly its valid Flash Sale variants -- so the route lets those
   * variants' Flash price, and nothing else, through the listing's pricing scope; a product that is
   * only on Clearance never shows a Flash sibling's price.
   */
  async function listSalePage({
    shopId,
    pageSize,
    discovery,
    kind,
    now = new Date(),
  }: {
    shopId: number;
    pageSize: number;
    discovery: StorefrontDiscoveryQuery;
    kind?: SaleCampaignKind;
    now?: Date;
  }) {
    const safeShopId = parseShopId(shopId);
    const safePageSize = parsePageSize(pageSize);
    const offset = parsePageOffset(discovery.page, safePageSize);
    const safeKind = parseSaleCampaignKind(kind);
    const cte = safeKind === "CLEARANCE"
      ? Prisma.sql`${buildSaleCte(now)}${buildClearanceLastSizesCte()}`
      : buildSaleCte(now);
    const admittedFlashVariantIds = safeKind === "CLEARANCE"
      ? Prisma.sql`ARRAY(
          SELECT cafv."id"
          FROM "clearance_admitted_flash_variant" cafv
          WHERE cafv."productId" = p."id"
          ORDER BY cafv."id"
        )`
      : Prisma.sql`ARRAY[]::text[]`;

    const variantFilters = saleVariantFilters("sv", discovery);
    const hasVariantFilters = discovery.size !== null || discovery.color !== null
      || discovery.minPriceVnd !== null || discovery.maxPriceVnd !== null;
    const matchedVariantIds = hasVariantFilters
      ? Prisma.sql`ARRAY(
          SELECT mv."id"
          FROM "sale_variant" mv
          WHERE mv."productId" = p."id" ${saleKindFilter("mv", safeKind)} ${saleVariantFilters("mv", discovery)}
          ORDER BY mv."id"
        )`
      : Prisma.sql`ARRAY[]::text[]`;

    const loadIdPage = async (): Promise<SaleIdPage> => {
      const [countRows, idRows] = await Promise.all([
        withoutJit(client.$queryRaw<FlashSaleCountRow[]>(Prisma.sql`
          ${cte}
          SELECT COUNT(*)::bigint AS "count"
          FROM "ProductMirror" p
          WHERE p."pancakeShopId" = ${safeShopId}
            AND p."isPresent" = TRUE
            AND p."isActive" = TRUE
            AND EXISTS (
              SELECT 1 FROM "sale_variant" sv
              WHERE sv."productId" = p."id" ${saleKindFilter("sv", safeKind)} ${variantFilters}
            )
        `)),
        withoutJit(client.$queryRaw<SaleIdRow[]>(Prisma.sql`
          ${cte}
          SELECT
            p."id",
            representative."representativeVariantId",
            representative."basePrice",
            representative."sortPrice",
            representative."kind",
            representative."endsAt",
            representative."campaignName",
            representative."hasCheaperCurrentVariant",
            ${admittedFlashVariantIds} AS "admittedFlashVariantIds",
            ${matchedVariantIds} AS "matchedVariantIds"
          FROM "ProductMirror" p
          JOIN LATERAL (
            SELECT
              sv."id" AS "representativeVariantId",
              sv."basePrice",
              sv."resolvedPrice" AS "sortPrice",
              sv."kind",
              sv."endsAt",
              sv."campaignName",
              EXISTS (
                SELECT 1
                FROM "sale_variant_eligible" current_variant
                WHERE current_variant."productId" = p."id"
                  AND current_variant."isPurchasable" = TRUE
                  AND current_variant."resolvedPrice" < sv."resolvedPrice"
              ) AS "hasCheaperCurrentVariant"
            FROM "sale_variant" sv
            WHERE sv."productId" = p."id" ${saleKindFilter("sv", safeKind)} ${variantFilters}
            ORDER BY sv."resolvedPrice" ASC, sv."id" ASC
            LIMIT 1
          ) representative ON TRUE
          WHERE p."pancakeShopId" = ${safeShopId}
            AND p."isPresent" = TRUE
            AND p."isActive" = TRUE
          ORDER BY ${saleOrder(discovery.sort)}
          LIMIT ${safePageSize}
          OFFSET ${offset}
        `)),
      ]);

      const totalCount = countRows[0] ? Number(countRows[0].count) : 0;
      if (!Number.isSafeInteger(totalCount) || totalCount < 0) {
        throw new Error("Sale result count is outside safe integer bounds");
      }
      for (const row of idRows) assertProjectedMoney(row);
      return Object.freeze({ totalCount, rows: Object.freeze(idRows.map((row) => Object.freeze(row))) });
    };

    const cacheKey = saleIdPageCache
      ? [
          "sale",
          safeShopId,
          safeKind ?? "ALL",
          safePageSize,
          discovery.page,
          // Free text from the URL: serialised, not concatenated, so no two filters share a key.
          JSON.stringify([
            discovery.sort,
            discovery.size?.trim().toLowerCase() ?? null,
            discovery.color?.trim().toLowerCase() ?? null,
            discovery.minPriceVnd,
            discovery.maxPriceVnd,
          ]),
          await readSaleIdPageGeneration(now),
        ].join(":")
      : null;
    const firstRead = saleIdPageCache && cacheKey !== null
      ? await saleIdPageCache.read(cacheKey, loadIdPage)
      : { value: await loadIdPage(), cached: false };
    let idPage = firstRead.value;

    let { byId, componentMedia } = await hydrateProducts(safeShopId, idPage.rows);
    // A cached page can name a product or representative variant the catalog sync has since taken
    // off sale. Read that page fresh instead of failing it, or rendering a price for a variant
    // that is gone; only a read this request waited on is trusted to be current.
    if (
      saleIdPageCache
      && cacheKey !== null
      && firstRead.cached
      && idPage.rows.some((row) => {
        const product = byId.get(row.id);
        return !product || !product.variants.some((variant) => variant.id === row.representativeVariantId);
      })
    ) {
      idPage = await saleIdPageCache.refresh(cacheKey, loadIdPage);
      ({ byId, componentMedia } = await hydrateProducts(safeShopId, idPage.rows));
    }
    const { totalCount } = idPage;

    // Cards carry the advisory capacity figure (`capacity-advisory.ts`), the TypeScript side of the
    // projection that just admitted these products.
    const orderedProducts = await withAdvisorySellableStock(client, safeShopId, idPage.rows.map((row) => {
      const product = byId.get(row.id);
      if (!product) throw new Error("Sale result changed during read");
      const withAdmitted = row.admittedFlashVariantIds.length > 0
        ? { ...toFlashProduct(product, componentMedia), admittedFlashVariantIds: Object.freeze([...row.admittedFlashVariantIds]) }
        : toFlashProduct(product, componentMedia);
      // Carried to the card so its price follows the filtered variants (see `priceScopeVariantIds`).
      const base = row.matchedVariantIds.length > 0
        ? { ...withAdmitted, matchedVariantIds: Object.freeze([...row.matchedVariantIds]) }
        : withAdmitted;
      if (row.kind === "CLEARANCE") return { ...base, isClearance: true as const };
      if (row.kind !== "FLASH_SALE" || row.endsAt === null || row.endsAt <= now) return base;
      return {
        ...base,
        flashSale: Object.freeze({
          representativeVariantId: row.representativeVariantId,
          basePriceVnd: row.basePrice,
          effectivePriceVnd: row.sortPrice,
          hasCheaperCurrentVariant: row.hasCheaperCurrentVariant,
          remainingMs: Math.max(0, row.endsAt.getTime() - now.getTime()),
          ...(resolveFlashSaleBadgeVariant(row.campaignName) === "special-deal"
            ? { badgeVariant: "special-deal" as const }
            : {}),
        }),
      };
    }));

    return {
      products: orderedProducts,
      page: discovery.page,
      pageSize: safePageSize,
      totalCount,
      totalPages: Math.ceil(totalCount / safePageSize),
      hasPrevious: discovery.page > 1,
      hasNext: offset + orderedProducts.length < totalCount,
    };
  }

  /**
   * The sizes a shopper can still pick on a sale listing, given the colour and price they chose.
   *
   * It reads the same `sale_variant` projection and the same predicate as `listSalePage`, minus the
   * size choice itself, so a size is offered exactly when the grid would list a product for it and
   * the size that is selected always stays offered to switch off.
   */
  async function listSaleFacets({
    shopId,
    discovery,
    kind,
    now = new Date(),
  }: {
    shopId: number;
    discovery: StorefrontDiscoveryQuery;
    kind?: SaleCampaignKind;
    now?: Date;
  }): Promise<Readonly<{ sizes: readonly string[] }>> {
    const safeShopId = parseShopId(shopId);
    const safeKind = parseSaleCampaignKind(kind);
    const cte = safeKind === "CLEARANCE"
      ? Prisma.sql`${buildSaleCte(now)}${buildClearanceLastSizesCte()}`
      : buildSaleCte(now);
    const filters = saleVariantFilters("sv", discovery, { omitSize: true });

    const loadSizes = async (): Promise<readonly string[]> => {
      const rows = await withoutJit(client.$queryRaw<{ value: string }[]>(Prisma.sql`
        ${cte}
        SELECT DISTINCT BTRIM(sv."size") AS "value"
        FROM "sale_variant" sv
        INNER JOIN "ProductMirror" p ON p."id" = sv."productId"
        WHERE p."pancakeShopId" = ${safeShopId}
          AND p."isPresent" = TRUE
          AND p."isActive" = TRUE
          AND NULLIF(BTRIM(sv."size"), '') IS NOT NULL
          ${saleKindFilter("sv", safeKind)}
          ${filters}
      `));
      return Object.freeze(rows.map(({ value }) => value));
    };

    const cacheKey = saleFacetsCache
      ? [
          "sale-facets",
          safeShopId,
          safeKind ?? "ALL",
          JSON.stringify([
            discovery.color?.trim().toLowerCase() ?? null,
            discovery.minPriceVnd,
            discovery.maxPriceVnd,
          ]),
          await readSaleIdPageGeneration(now),
        ].join(":")
      : null;
    const sizes = saleFacetsCache && cacheKey !== null
      ? (await saleFacetsCache.read(cacheKey, loadSizes)).value
      : await loadSizes();

    const list = [...sizes];
    // A size in the URL that nothing matches under the other choices stays listed, so its chip and
    // its pill can still be switched off instead of vanishing and leaving an empty grid unexplained.
    if (discovery.size && !list.some((size) => size.toLowerCase() === discovery.size!.toLowerCase())) {
      list.push(discovery.size);
    }
    return Object.freeze({ sizes: Object.freeze(sortClothingSizes(list)) });
  }

  async function readNextFlashSaleBoundary({
    now = new Date(),
  }: { now?: Date } = {}): Promise<Date | null> {
    const rows = await client.$queryRaw<FlashSaleBoundaryRow[]>(Prisma.sql`
      SELECT MIN("boundary") AS "boundary" FROM (
        SELECT "startsAt" AS "boundary"
        FROM "PromotionCampaign"
        WHERE "isEnabled" = TRUE
          AND "kind" = 'FLASH_SALE'::"PromotionCampaignKind"
          AND "startsAt" IS NOT NULL
          AND "startsAt" > ${now}
        UNION ALL
        SELECT "endsAt" AS "boundary"
        FROM "PromotionCampaign"
        WHERE "isEnabled" = TRUE
          AND "kind" = 'FLASH_SALE'::"PromotionCampaignKind"
          AND "endsAt" IS NOT NULL
          AND "endsAt" > ${now}
      ) boundaries
    `);
    return rows[0]?.boundary ?? null;
  }

  async function readNextSaleBoundary({
    now = new Date(),
    kind,
  }: { now?: Date; kind?: SaleCampaignKind } = {}): Promise<Date | null> {
    const safeKind = parseSaleCampaignKind(kind);
    // A listing refreshes on the boundaries of every kind it can show: a Flash window opening or
    // closing changes `/sale/xa-hang-le-size` as well as `/sale/flash-sale`.
    const kinds = safeKind === null ? PROMOTION_CAMPAIGN_KINDS : saleListingCampaignKinds(safeKind);
    const kindFilter = Prisma.sql`"kind"::text IN (${Prisma.join([...kinds])})`;
    const rows = await client.$queryRaw<FlashSaleBoundaryRow[]>(Prisma.sql`
      SELECT MIN("boundary") AS "boundary" FROM (
        SELECT "startsAt" AS "boundary"
        FROM "PromotionCampaign"
        WHERE "isEnabled" = TRUE
          AND ${kindFilter}
          AND "startsAt" IS NOT NULL
          AND "startsAt" > ${now}
        UNION ALL
        SELECT "endsAt" AS "boundary"
        FROM "PromotionCampaign"
        WHERE "isEnabled" = TRUE
          AND ${kindFilter}
          AND "endsAt" IS NOT NULL
          AND "endsAt" > ${now}
      ) boundaries
    `);
    return rows[0]?.boundary ?? null;
  }

  return {
    listFlashSalePage,
    listSalePage,
    listSaleFacets,
    readNextFlashSaleBoundary,
    readNextSaleBoundary,
    readPricingGeneration,
  };
}
