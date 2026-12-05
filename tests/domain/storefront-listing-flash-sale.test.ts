import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveFlashSaleBadgeVariant,
  type ApplicablePromotionCampaign,
} from "../../src/commerce/promotion-pricing.ts";
import {
  rebaseListingFlashSaleRemaining,
  resolveStorefrontFlashSaleBadgeVariantsByVariantId,
  resolveStorefrontListingFlashSale,
  withListingFlashSale,
} from "../../src/commerce/storefront-listing-flash-sale.ts";
import {
  flashSaleBadgeLabel,
  NO_PRODUCT_URGENCY,
  resolveFlashBadgeVariant,
} from "../../src/components/headless/product-urgency.ts";
import type { StorefrontVariantFacts } from "../../src/commerce/storefront-product.ts";
import { parseCategoryDiscoverySearchParams } from "../../src/commerce/category-discovery-url.ts";
import { buildCategoryViewModel } from "../../src/routes/category-model.ts";
import { buildHomeCards } from "../../src/routes/home-model.ts";
import { CATEGORY_DESTINATIONS } from "../../src/routes/category-destinations.ts";
import type { TrackingEvent } from "../../src/tracking/commerce-events.ts";

/** Ordinary listings (collection, category, `/shop`, the homepage) resolve the Flash card the Flash listing shows. */

const now = new Date("2026-10-20T03:00:00.000Z");
const HOUR = 60 * 60 * 1000;

function variant(id: string, size: string, overrides: Partial<StorefrontVariantFacts> = {}) {
  return {
    id,
    pancakeVariationId: `pancake-${id}`,
    color: null,
    size,
    sellableStock: 3,
    retailPrice: 429_000,
    retailPriceAfterDiscount: 429_000,
    ...overrides,
  } satisfies StorefrontVariantFacts;
}

function campaign(overrides: Partial<ApplicablePromotionCampaign> = {}): ApplicablePromotionCampaign {
  return {
    id: "flash-1",
    name: "Flash",
    kind: "FLASH_SALE",
    discountType: "FIXED_PRICE",
    percentageValue: null,
    fixedPriceVnd: BigInt(49_000),
    startsAt: new Date(now.getTime() - HOUR),
    endsAt: new Date(now.getTime() + 20 * HOUR + 38 * 60_000),
    ...overrides,
  };
}

test("a Flash-priced variant gives the product the Flash listing's presentation", () => {
  const flashSale = resolveStorefrontListingFlashSale({
    variants: [variant("v-s", "S"), variant("v-m", "M")],
    campaignsByVariantId: new Map([
      ["v-s", [campaign()]],
      ["v-m", [campaign()]],
    ]),
    now,
  });

  assert.deepEqual(flashSale, {
    representativeVariantId: "v-m",
    basePriceVnd: 429_000,
    effectivePriceVnd: 49_000,
    hasCheaperCurrentVariant: false,
    remainingMs: 20 * HOUR + 38 * 60_000,
  });
});

test("a product priced by another campaign kind, or not at all, carries no Flash presentation", () => {
  const variants = [variant("v-s", "S")];
  assert.equal(
    resolveStorefrontListingFlashSale({ variants, campaignsByVariantId: new Map(), now }),
    undefined,
  );
  assert.equal(
    resolveStorefrontListingFlashSale({
      variants,
      campaignsByVariantId: new Map([["v-s", [campaign({ kind: "PROMOTION" })]]]),
      now,
    }),
    undefined,
  );
});

test("a Flash campaign without a complete window, or one not yet started, is not a Flash card", () => {
  const variants = [variant("v-s", "S")];
  for (const flash of [
    campaign({ endsAt: null }),
    campaign({ startsAt: null }),
    campaign({ startsAt: new Date(now.getTime() + HOUR), endsAt: new Date(now.getTime() + 2 * HOUR) }),
  ]) {
    assert.equal(
      resolveStorefrontListingFlashSale({
        variants,
        campaignsByVariantId: new Map([["v-s", [flash]]]),
        now,
      }),
      undefined,
    );
  }
});

test("only ready-stock variants count, and a cheaper non-Flash variant reads as 'Sale từ'", () => {
  const soldOut = resolveStorefrontListingFlashSale({
    variants: [variant("v-s", "S", { sellableStock: 0 })],
    campaignsByVariantId: new Map([["v-s", [campaign()]]]),
    now,
  });
  assert.equal(soldOut, undefined);

  const mixed = resolveStorefrontListingFlashSale({
    variants: [variant("v-s", "S"), variant("v-m", "M", { retailPrice: 39_000 })],
    campaignsByVariantId: new Map([["v-s", [campaign()]]]),
    now,
  });
  assert.equal(mixed?.representativeVariantId, "v-s");
  assert.equal(mixed?.hasCheaperCurrentVariant, true);
});

test("a category card built from a Flash product shows the tag, the countdown and the Flash price", () => {
  const variants = [variant("v-s", "S")];
  const flashSale = resolveStorefrontListingFlashSale({
    variants,
    campaignsByVariantId: new Map([["v-s", [campaign()]]]),
    now,
  });
  const destination = Object.values(CATEGORY_DESTINATIONS)[0]!;
  const model = buildCategoryViewModel({
    destination,
    categoryKey: "set-do",
    breadcrumbs: [],
    subcategories: [],
    discovery: parseCategoryDiscoverySearchParams("set-do", {}),
    products: [{ id: "p-1", slug: "quan-sq5255", name: "QUẦN SQ5255", variants, flashSale }],
    facets: { sizes: [] },
    totalCount: 1,
    totalPages: 1,
    page: 1,
    hasPrevious: false,
    hasNext: false,
    pageSize: 24,
    selectEventBySlug: new Map<string, TrackingEvent>(),
  });

  const card = model.cards[0]!;
  assert.equal(card.flashSale?.countdownText, "Còn 20 giờ 38 phút");
  assert.equal(card.marketingBadge?.label, "-89%");
  assert.match(card.price.compareAtText ?? "", /429\.000/);
  assert.match(card.price.displayText, /49\.000/);
});

test("homepage cards carry the Flash presentation through", () => {
  const variants = [variant("v-s", "S")];
  const [product] = withListingFlashSale(
    [{ id: "p-1", slug: "quan-sq5255", name: "QUẦN SQ5255", variants }],
    new Map([["v-s", [campaign()]]]),
    now,
  );
  const [card] = buildHomeCards({ products: [product!], selectEventBySlug: new Map() });

  assert.equal(card!.model.flashSale?.countdownText, "Còn 20 giờ 38 phút");
  assert.equal(card!.model.marketingBadge?.label, "-89%");
});

test("an OVERSELL variant at zero or below neither badges nor represents the card", () => {
  const oversell = { sellingMode: "OVERSELL", negativeStockLimit: -20, isComposite: false } as const;
  const cheaperFlash = campaign({ id: "flash-cheap", fixedPriceVnd: BigInt(39_000) });

  for (const stock of [0, -3]) {
    const variants = [
      variant("v-s", "S", { sellableStock: stock }),
      variant("v-m", "M", { sellableStock: 2 }),
    ];
    // The zero-stock variant is still purchasable under OVERSELL; the Flash listing would not admit it.
    const flashSale = resolveStorefrontListingFlashSale({
      variants,
      productCapacity: oversell,
      campaignsByVariantId: new Map([
        ["v-s", [cheaperFlash]],
        ["v-m", [campaign()]],
      ]),
      now,
    });
    assert.equal(flashSale?.representativeVariantId, "v-m");
    assert.equal(flashSale?.effectivePriceVnd, 49_000);

    assert.equal(
      resolveStorefrontListingFlashSale({
        variants: [variant("v-s", "S", { sellableStock: stock })],
        productCapacity: oversell,
        campaignsByVariantId: new Map([["v-s", [cheaperFlash]]]),
        now,
      }),
      undefined,
    );
  }
});

test("a cached Flash countdown is shortened by the time the entry has been held, and never goes negative", () => {
  const flash = (remainingMs: number) => ({
    representativeVariantId: "v",
    basePriceVnd: 100,
    effectivePriceVnd: 80,
    hasCheaperCurrentVariant: false,
    remainingMs,
  });
  const products = [{ id: "a", flashSale: flash(90_000) }, { id: "b", flashSale: undefined }];
  const rebased = rebaseListingFlashSaleRemaining(products, 45_000);
  assert.equal(rebased[0]?.flashSale?.remainingMs, 45_000);
  assert.equal(rebased[1], products[1]);
  assert.equal(rebaseListingFlashSaleRemaining(products, 120_000)[0]?.flashSale?.remainingMs, 0);
  assert.equal(products[0]?.flashSale?.remainingMs, 90_000, "the cached entry itself is not changed");
  assert.equal(rebaseListingFlashSaleRemaining(products, 0)[0], products[0]);
});

test("golden-hour Flash campaigns resolve to special-deal badge on listings and urgency selection", () => {
  assert.equal(resolveFlashSaleBadgeVariant("[Flash Sale T12] Đồng giá 999.000đ"), "flash");
  assert.equal(resolveFlashSaleBadgeVariant("[Flash Sale Giờ Vàng] Đồng giá 899.000đ"), "special-deal");
  assert.equal(flashSaleBadgeLabel("flash"), "FLASH SALE");
  assert.equal(flashSaleBadgeLabel("special-deal"), "SPECIAL DEAL");

  const variants = [variant("v-s", "S"), variant("v-m", "M")];
  const golden = campaign({ name: "[Flash Sale Giờ Vàng] Đồng giá 899.000đ", fixedPriceVnd: BigInt(39_000) });
  const regular = campaign({ name: "[Flash Sale T12] Đồng giá 999.000đ" });
  const campaignsByVariantId = new Map([
    ["v-s", [golden]],
    ["v-m", [regular]],
  ]);

  const flashSale = resolveStorefrontListingFlashSale({ variants, campaignsByVariantId, now });
  assert.equal(flashSale?.badgeVariant, "special-deal");

  const byVariant = resolveStorefrontFlashSaleBadgeVariantsByVariantId({ variants, campaignsByVariantId, now });
  assert.deepEqual(byVariant, { "v-s": "special-deal" });

  const urgency = {
    ...NO_PRODUCT_URGENCY,
    flash: {
      remainingMs: 60_000,
      remainingMsByVariantId: { "v-s": 60_000, "v-m": 120_000 },
      badgeVariant: "special-deal" as const,
      badgeVariantByVariantId: byVariant,
    },
  };
  assert.equal(resolveFlashBadgeVariant(urgency, { kindKey: null, variantId: null, size: null }), "special-deal");
  assert.equal(resolveFlashBadgeVariant(urgency, { kindKey: null, variantId: "v-s", size: "S" }), "special-deal");
  assert.equal(resolveFlashBadgeVariant(urgency, { kindKey: null, variantId: "v-m", size: "M" }), "flash");

  const normalFallbackUrgency = {
    ...NO_PRODUCT_URGENCY,
    flash: {
      remainingMs: 60_000,
      remainingMsByVariantId: { "v-s": 60_000, "v-m": 120_000 },
      badgeVariantByVariantId: byVariant,
    },
  };
  assert.equal(resolveFlashBadgeVariant(normalFallbackUrgency, { kindKey: null, variantId: null, size: null }), "flash");
  assert.equal(resolveFlashBadgeVariant(normalFallbackUrgency, { kindKey: null, variantId: "v-s", size: "S" }), "special-deal");
  assert.equal(resolveFlashBadgeVariant(normalFallbackUrgency, { kindKey: null, variantId: "v-m", size: "M" }), "flash");
});
