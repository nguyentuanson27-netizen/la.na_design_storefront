import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { ApplicablePromotionCampaign } from "../../src/commerce/promotion-pricing.ts";
import {
  STANDARD_STANDALONE_CAPACITY,
  type StorefrontVariantFacts,
} from "../../src/commerce/storefront-product.ts";
import {
  describeLowStock,
  formatFlashClock,
  NO_PRODUCT_URGENCY,
  resolveFlashRemainingMs,
  resolveFlashSalePresentation,
  type ProductUrgency,
} from "../../src/components/headless/product-urgency.ts";
import {
  COMPOSITE_PARENT_KIND_KEY,
  type StorefrontProjectionOption,
} from "../../src/commerce/storefront-projection.ts";
import {
  resolveInitialVariantSelection,
  resolveSelectionAfterKindChange,
  resolveSelectionAfterSizeChange,
  resolveVariantSelectionView,
} from "../../src/components/headless/variant-selection-model.ts";
import { buildProductUrgency } from "../../src/routes/product-model.ts";
import { withFixtureAvailability } from "../fixtures/storefront-projection-option.ts";

/** The product page's Flash Sale countdown and "Còn x", decided from the card's own rules. */

const now = new Date("2026-10-20T03:00:00.000Z");

/** A standalone selection: no kind, and a variant (with its size) once one resolves. */
function chose(variantId: string | null, size: string | null = null, kindKey: string | null = null) {
  return { kindKey, variantId, size };
}
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function variant(id: string, size: string, sellableStock: number): StorefrontVariantFacts {
  return {
    id,
    pancakeVariationId: `pancake-${id}`,
    color: null,
    size,
    sellableStock,
    retailPrice: 429_000,
    retailPriceAfterDiscount: 429_000,
  };
}

function flash(endsInMs: number, id = "flash-1"): ApplicablePromotionCampaign {
  return {
    id,
    name: "Flash",
    kind: "FLASH_SALE",
    discountType: "FIXED_PRICE",
    percentageValue: null,
    fixedPriceVnd: BigInt(49_000),
    startsAt: new Date(now.getTime() - HOUR),
    endsAt: new Date(now.getTime() + endsInMs),
  };
}

test("the page counts down the representative, then the chosen variant's own campaign", () => {
  const urgency = buildProductUrgency({
    variants: [variant("v-s", "S", 3), variant("v-m", "M", 2), variant("v-l", "L", 6)],
    productCapacity: STANDARD_STANDALONE_CAPACITY,
    campaignsByVariantId: new Map([
      ["v-s", [flash(20 * HOUR + 38 * MINUTE)]],
      ["v-m", [flash(2 * HOUR, "flash-2")]],
    ]),
    now,
  });

  assert.equal(resolveFlashRemainingMs(urgency, chose(null)), 2 * HOUR);
  assert.equal(resolveFlashRemainingMs(urgency, chose("v-s")), 20 * HOUR + 38 * MINUTE);
  // L is not on Flash Sale: choosing it hides the countdown rather than showing someone else's.
  assert.equal(resolveFlashRemainingMs(urgency, chose("v-l")), null);
});

test("no Flash Sale means no countdown and no photograph tag", () => {
  const urgency = buildProductUrgency({
    variants: [variant("v-s", "S", 3)],
    productCapacity: STANDARD_STANDALONE_CAPACITY,
    campaignsByVariantId: new Map(),
    now,
  });
  assert.equal(urgency.flash, null);
  assert.equal(resolveFlashRemainingMs(urgency, chose(null)), null);
});

test('"Còn x" gives the total before a choice, then the chosen size\'s own count', () => {
  const urgency = buildProductUrgency({
    variants: [variant("v-s", "S", 0), variant("v-m", "M", 2), variant("v-l", "L", 1)],
    productCapacity: STANDARD_STANDALONE_CAPACITY,
    campaignsByVariantId: new Map(),
    now,
  });

  assert.equal(describeLowStock(urgency, chose(null, null)), "Chỉ còn 3 sản phẩm");
  assert.equal(describeLowStock(urgency, chose("v-m", "M")), "Size M chỉ còn 2 sản phẩm");
  assert.equal(describeLowStock(urgency, chose("v-m", null)), "Chỉ còn 2 sản phẩm");
});

test('a chosen size with enough stock says nothing, even when the total is low elsewhere', () => {
  const urgency: ProductUrgency = {
    flash: null,
    lowStock: { total: null, byVariantId: { "v-m": 2 } },
  };
  assert.equal(describeLowStock(urgency, chose("v-l", "L")), null);
  assert.equal(describeLowStock(urgency, chose(null, null)), null);
});

test('"Còn x" follows the card\'s policy rules on the page too', () => {
  const variants = [variant("v-s", "S", 2)];
  for (const sellingMode of ["PREORDER", "OVERSELL"] as const) {
    const urgency = buildProductUrgency({
      variants,
      productCapacity: { ...STANDARD_STANDALONE_CAPACITY, sellingMode },
      campaignsByVariantId: new Map(),
      now,
    });
    assert.deepEqual(urgency.lowStock, { total: null, byVariantId: {} });
  }

  // A FULL SET whose sizes share a component: each size's own count is exact, the sum is not.
  const shared = buildProductUrgency({
    variants: [variant("v-s", "S", 2), variant("v-m", "M", 2)],
    productCapacity: { ...STANDARD_STANDALONE_CAPACITY, isComposite: true, sharesComponents: true },
    campaignsByVariantId: new Map(),
    now,
  });
  assert.equal(shared.lowStock.total, null);
  assert.deepEqual(shared.lowStock.byVariantId, { "v-s": 2, "v-m": 2 });
});

test("the clock reads hours, minutes and seconds, and days once there are any", () => {
  const clock = formatFlashClock(20 * HOUR + 38 * MINUTE + 12_000);
  assert.equal(clock?.text, "20:38:12");
  assert.equal(clock?.spoken, "Flash Sale kết thúc sau 20 giờ 38 phút");

  assert.equal(formatFlashClock(2 * 24 * HOUR + 4 * HOUR + 1_000)?.text, "2 ngày 04:00:01");
  assert.equal(formatFlashClock(45_000)?.text, "00:00:45");
  assert.equal(formatFlashClock(0), null);
  assert.equal(formatFlashClock(-5), null);
});

test("an empty urgency says nothing", () => {
  assert.equal(resolveFlashRemainingMs(NO_PRODUCT_URGENCY, chose(null)), null);
  assert.equal(describeLowStock(NO_PRODUCT_URGENCY, chose(null, null)), null);
});

test("a cheaper non-Flash promotion keeps the countdown off until a Flash size is chosen", () => {
  // S is cheaper through an ordinary promotion; only M is on Flash Sale. Before a choice the panel
  // quotes S's price, which must not be counted down as a Flash price.
  const promotion: ApplicablePromotionCampaign = {
    ...flash(2 * HOUR, "promo-1"),
    kind: "PROMOTION",
    fixedPriceVnd: BigInt(30_000),
    startsAt: null,
    endsAt: null,
  };
  const urgency = buildProductUrgency({
    variants: [variant("v-s", "S", 5), variant("v-m", "M", 5)],
    productCapacity: STANDARD_STANDALONE_CAPACITY,
    campaignsByVariantId: new Map([
      ["v-s", [promotion]],
      ["v-m", [flash(2 * HOUR)]],
    ]),
    now,
  });

  // The product is still on Flash Sale (the photograph keeps its tag)...
  assert.notEqual(urgency.flash, null);
  // ...but nothing is counted down before a choice, nor on the non-Flash size.
  assert.equal(resolveFlashRemainingMs(urgency, chose(null)), null);
  assert.equal(resolveFlashRemainingMs(urgency, chose("v-s")), null);
  assert.equal(resolveFlashRemainingMs(urgency, chose("v-m")), 2 * HOUR);
});

test("a composite's other kinds never carry the parent set's countdown or stock", () => {
  // The FULL SET's own variants are on Flash Sale and low on stock. "ÁO LẺ" is another kind on the
  // same page, quoting its own price as soon as it is chosen -- before any size.
  const urgency = buildProductUrgency({
    variants: [variant("set-s", "S", 1), variant("set-m", "M", 1)],
    productCapacity: { ...STANDARD_STANDALONE_CAPACITY, isComposite: true, sharesComponents: false },
    campaignsByVariantId: new Map([
      ["set-s", [flash(2 * HOUR)]],
      ["set-m", [flash(2 * HOUR)]],
    ]),
    now,
  });
  const parent = COMPOSITE_PARENT_KIND_KEY;
  const steps = [
    // No kind chosen yet: the panel quotes the set.
    { selection: chose(null), flash: 2 * HOUR, stock: "Chỉ còn 2 sản phẩm" },
    // "ÁO LẺ" chosen, no size: its own price is on screen, so the set's facts stop.
    { selection: chose(null, null, "ao-le"), flash: null, stock: null },
    // A size of "ÁO LẺ": a child variant, still not the set's.
    { selection: chose("ao-le-s", "S", "ao-le"), flash: null, stock: null },
    // Back to FULL SET, kind only, then a size.
    { selection: chose(null, null, parent), flash: 2 * HOUR, stock: "Chỉ còn 2 sản phẩm" },
    { selection: chose("set-m", "M", parent), flash: 2 * HOUR, stock: "Size M chỉ còn 1 sản phẩm" },
  ];
  for (const step of steps) {
    assert.equal(resolveFlashRemainingMs(urgency, step.selection), step.flash, JSON.stringify(step.selection));
    assert.equal(describeLowStock(urgency, step.selection), step.stock, JSON.stringify(step.selection));
  }
});

function projectionOption(
  overrides: Partial<StorefrontProjectionOption> = {},
): StorefrontProjectionOption {
  return withFixtureAvailability({
    id: "variant-1",
    pancakeVariationId: "pancake-1",
    kindKey: null,
    kindLabel: null,
    color: null,
    size: "S",
    price: 429_000,
    basePriceVnd: null,
    isDiscounted: false,
    purchasable: true,
    isPreorderSale: false,
    unavailableReason: null,
    ...overrides,
  });
}

test("PDP badge and countdown hide together when switching from a Special Deal size to a non-Flash size", () => {
  const urgency = buildProductUrgency({
    variants: [variant("v-s", "S", 3), variant("v-m", "M", 3)],
    productCapacity: STANDARD_STANDALONE_CAPACITY,
    campaignsByVariantId: new Map([
      ["v-s", [{ ...flash(2 * HOUR, "golden-1"), name: "[Flash Sale Giờ Vàng] S" }]],
    ]),
    now,
  });
  const options = [
    projectionOption({
      id: "v-s",
      size: "S",
      price: 49_000,
      basePriceVnd: 429_000,
      isDiscounted: true,
    }),
    projectionOption({
      id: "v-m",
      size: "M",
      price: 429_000,
      basePriceVnd: null,
      isDiscounted: false,
    }),
  ];

  let selection = resolveInitialVariantSelection(options);
  const flashFor = (current: typeof selection) => {
    const view = resolveVariantSelectionView({ options, productLevelOptions: options, selection: current });
    return resolveFlashSalePresentation(
      urgency,
      { kindKey: current.kindKey, variantId: view.selectedVariantId, size: current.size },
      view.priceDisplay.compareAtText,
    );
  };

  assert.deepEqual(
    { active: flashFor(selection).active, badgeVariant: flashFor(selection).badgeVariant },
    { active: true, badgeVariant: "special-deal" },
  );

  selection = resolveSelectionAfterSizeChange({ options, selection, size: "S" });
  assert.deepEqual(
    { active: flashFor(selection).active, badgeVariant: flashFor(selection).badgeVariant },
    { active: true, badgeVariant: "special-deal" },
  );

  // Switching to M (not in Flash Sale) must hide both the countdown and photograph badge instead
  // of falling back to "FLASH SALE".
  selection = resolveSelectionAfterSizeChange({ options, selection, size: "M" });
  assert.equal(flashFor(selection).active, false);

  selection = resolveSelectionAfterSizeChange({ options, selection, size: "S" });
  assert.deepEqual(
    { active: flashFor(selection).active, badgeVariant: flashFor(selection).badgeVariant },
    { active: true, badgeVariant: "special-deal" },
  );
});

test("composite PDP badge and countdown hide on non-Flash parent size and on child sub-kinds", () => {
  const urgency = buildProductUrgency({
    variants: [variant("set-s", "S", 2), variant("set-m", "M", 2)],
    productCapacity: { ...STANDARD_STANDALONE_CAPACITY, isComposite: true, sharesComponents: false },
    campaignsByVariantId: new Map([
      ["set-s", [{ ...flash(2 * HOUR, "golden-set"), name: "[Flash Sale Giờ Vàng] Set" }]],
    ]),
    now,
  });
  const parentOptions = [
    projectionOption({
      id: "set-s",
      kindKey: COMPOSITE_PARENT_KIND_KEY,
      kindLabel: "FULL SET",
      size: "S",
      price: 49_000,
      basePriceVnd: 429_000,
      isDiscounted: true,
    }),
    projectionOption({
      id: "set-m",
      kindKey: COMPOSITE_PARENT_KIND_KEY,
      kindLabel: "FULL SET",
      size: "M",
      price: 429_000,
      basePriceVnd: null,
      isDiscounted: false,
    }),
  ];
  const childOptions = [
    projectionOption({
      id: "ao-s",
      kindKey: "ao-le",
      kindLabel: "ÁO LẺ",
      size: "S",
      price: 199_000,
      basePriceVnd: 250_000,
      isDiscounted: true,
    }),
  ];
  const options = [...parentOptions, ...childOptions];

  let selection = resolveInitialVariantSelection(options);
  const flashFor = (current: typeof selection) => {
    const view = resolveVariantSelectionView({
      options,
      productLevelOptions: parentOptions,
      selection: current,
    });
    return resolveFlashSalePresentation(
      urgency,
      { kindKey: current.kindKey, variantId: view.selectedVariantId, size: current.size },
      view.priceDisplay.compareAtText,
    );
  };

  assert.equal(flashFor(selection).active, true);
  assert.equal(flashFor(selection).badgeVariant, "special-deal");

  selection = resolveSelectionAfterSizeChange({ options, selection, size: "S" });
  assert.equal(flashFor(selection).active, true);
  assert.equal(flashFor(selection).badgeVariant, "special-deal");

  // Parent set size M is not on Flash Sale.
  selection = resolveSelectionAfterSizeChange({ options, selection, size: "M" });
  assert.equal(flashFor(selection).active, false);

  // Child sub-kind ("ÁO LẺ"), even with a discounted PROMOTION, never shows the set's Flash badge or countdown.
  selection = resolveSelectionAfterKindChange({ options, selection, kindKey: "ao-le" });
  assert.equal(flashFor(selection).active, false);
  selection = resolveSelectionAfterSizeChange({ options, selection, size: "S" });
  assert.equal(flashFor(selection).active, false);

  // Returning to FULL SET restores the Flash Sale badge when back on size S.
  selection = resolveSelectionAfterKindChange({ options, selection, kindKey: COMPOSITE_PARENT_KIND_KEY });
  selection = resolveSelectionAfterSizeChange({ options, selection, size: "S" });
  assert.equal(flashFor(selection).active, true);
  assert.equal(flashFor(selection).badgeVariant, "special-deal");
});

test("PDP photograph stage and purchase panel both gate Flash visibility on resolveFlashSalePresentation", () => {
  const detailSource = readFileSync(
    new URL("../../src/components/brand/product-detail.tsx", import.meta.url),
    "utf8",
  );
  const panelSource = readFileSync(
    new URL("../../src/components/brand/purchase-panel.tsx", import.meta.url),
    "utf8",
  );

  assert.match(detailSource, /resolveFlashSalePresentation/);
  assert.doesNotMatch(detailSource, /flashSale=\{urgency\.flash\s*!==\s*null\}/);
  assert.match(panelSource, /resolveFlashSalePresentation/);
});
