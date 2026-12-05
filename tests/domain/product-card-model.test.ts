import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProductCardModel,
  LAST_SIZES_TOTAL_STOCK_LIMIT,
  LOW_STOCK_LIMIT,
} from "../../src/components/headless/build-product-card-model.ts";
import {
  compositeComponentsAreShared,
  STANDARD_STANDALONE_CAPACITY,
  type StorefrontPricingRule,
  type StorefrontProductCapacity,
  type StorefrontVariantFacts,
} from "../../src/commerce/storefront-product.ts";
import type { StorefrontProductMedia } from "../../src/commerce/product-media.ts";

/**
 * Characterization tests for the pricing and tracking behaviour that lived inside
 * `StorefrontProductCard`. The expected strings are written as literals on purpose: they are what
 * the card renders today, so any drift in the extracted builder shows up as a diff here rather than
 * as a wrong price in front of a shopper.
 *
 * The four edge cases are the ones spec 06 §5 names: composite (product-level price), several
 * variants with only one on sale, flash sale with a representative variant, and an out-of-stock
 * variant that is still displayed.
 */

/**
 * A realistic purchasable variant. Two baseline rules make the details load-bearing:
 * `resolveStorefrontPrice` is equality-gated, so a variant whose mirrored discount field disagrees
 * with its retail price resolves to no price at all; and `buildStorefrontVariantOptions` clears
 * `isDiscounted` on any variant the shopper cannot buy, which includes one with no size.
 */
function variant(overrides: Partial<StorefrontVariantFacts> = {}): StorefrontVariantFacts {
  const retailPrice = overrides.retailPrice ?? 100_000;
  return {
    id: "variant-1",
    pancakeVariationId: "pancake-1",
    color: null,
    size: "S",
    sellableStock: 5,
    retailPrice,
    retailPriceAfterDiscount: retailPrice,
    ...overrides,
  };
}

/**
 * The VND formatter emits U+00A0 before the ₫ sign, not a plain space. Spelling that out keeps the
 * expected values honest literals rather than something re-derived from the formatter under test.
 */
const vnd = (amount: string): string => `${amount}\u00A0₫`;

const media: StorefrontProductMedia = {
  primary: { url: "https://content.pancake.vn/a/1/2/3/primary.jpg", alt: "Ảnh chính" },
  gallery: [
    { url: "https://content.pancake.vn/a/1/2/3/primary.jpg", alt: "Ảnh chính" },
    { url: "https://content.pancake.vn/a/1/2/3/hover.jpg", alt: "Ảnh phụ" },
  ],
};

/* ------------------------------------------------------------------- price text */

test("a single price renders as the exact formatted amount", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant()],
  });

  assert.equal(model.price.displayText, vnd("100.000"));
  assert.equal(model.price.compareAtText, null);
  assert.equal(model.price.isRange, false);
  assert.equal(model.price.discountPercent, null);
});

test("a spread of prices renders as a `Từ` range", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [
      variant({ id: "a", size: "S", retailPrice: 100_000 }),
      variant({ id: "b", size: "M", retailPrice: 150_000 }),
    ],
  });

  assert.equal(model.price.displayText, `Từ ${vnd("100.000")}`);
  assert.equal(model.price.isRange, true);
});

test("a product with no usable price keeps the baseline placeholder", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant({ retailPrice: null, retailPriceAfterDiscount: null })],
  });

  assert.equal(model.price.displayText, "Giá đang cập nhật");
  assert.equal(model.price.compareAtText, null);
});

test("the equality gate is preserved: a disagreeing discount field shows no price", () => {
  // `resolveStorefrontPrice` returns null unless retail and after-discount agree. That is a
  // deliberate money guard -- a mirrored row the two systems disagree about is not quoted to a
  // shopper -- and extracting the card must not soften it into showing one of the two numbers.
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant({ retailPrice: 150_000, retailPriceAfterDiscount: 100_000 })],
  });

  assert.equal(model.price.displayText, "Giá đang cập nhật");
});

/* --------------------------------------------------------------- edge case: sale */

test("several variants with only one on sale keeps the strike-through", () => {
  // The sale price is the lowest on the card, so the baseline shows a bare amount. "Sale từ" is
  // reserved for the case below, where some *other* variant is currently cheaper than the sale
  // representative -- a distinction worth pinning, because it is easy to reimplement as "any sale".
  const pricingRule: StorefrontPricingRule = (candidate) =>
    candidate.id === "b"
      ? { price: 89_000, basePriceVnd: 150_000, isDiscounted: true }
      : { price: 100_000, basePriceVnd: 100_000, isDiscounted: false };

  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant({ id: "a", size: "S", retailPrice: 100_000 }), variant({ id: "b", size: "M", retailPrice: 150_000 })],
    pricingRule,
  });

  assert.equal(model.price.displayText, vnd("89.000"));
  assert.equal(model.price.compareAtText, vnd("150.000"));
  assert.equal(model.price.isRange, false);
  assert.ok((model.price.discountPercent ?? 0) > 0, "a discount badge is shown");
});

test("`Sale từ` appears only when another variant undercuts the sale representative", () => {
  const pricingRule: StorefrontPricingRule = (candidate) =>
    candidate.id === "b"
      ? { price: 89_000, basePriceVnd: 150_000, isDiscounted: true }
      : { price: 60_000, basePriceVnd: 60_000, isDiscounted: false };

  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [
      variant({ id: "a", size: "S", retailPrice: 60_000 }),
      variant({ id: "b", size: "M", retailPrice: 150_000 }),
    ],
    pricingRule,
  });

  assert.equal(model.price.displayText, `Sale từ ${vnd("89.000")}`);
  assert.equal(model.price.compareAtText, vnd("150.000"));
  assert.equal(model.price.isRange, true);
});

/* ---------------------------------------------------------- edge case: composite */

test("a composite product prices at the product level, not per variant", () => {
  // Composite products carry one product-level price: every variant resolves to the same amount, so
  // the card shows a single price rather than a range.
  const pricingRule: StorefrontPricingRule = () => ({
    price: 250_000,
    basePriceVnd: 250_000,
    isDiscounted: false,
  });

  const model = buildProductCardModel({
    slug: "set-do",
    name: "Set đồ",
    variants: [
      variant({ id: "a", size: "S", retailPrice: 120_000 }),
      variant({ id: "b", size: "M", retailPrice: 180_000 }),
    ],
    pricingRule,
  });

  assert.equal(model.price.displayText, vnd("250.000"));
  assert.equal(model.price.isRange, false);
  assert.equal(model.price.compareAtText, null);
});

/* -------------------------------------------------------- edge case: flash sale */

test("a flash sale uses its representative variant and ignores the option range", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant({ id: "a", size: "S", retailPrice: 100_000 }), variant({ id: "b", size: "M", retailPrice: 150_000 })],
    flashSale: {
      representativeVariantId: "b",
      basePriceVnd: 150_000,
      effectivePriceVnd: 89_000,
      hasCheaperCurrentVariant: false,
      remainingMs: 3 * 60 * 60 * 1000 + 25 * 60 * 1000,
    },
  });

  assert.equal(model.price.displayText, vnd("89.000"));
  assert.equal(model.price.compareAtText, vnd("150.000"));
  assert.equal(model.price.discountPercent, 41);
  assert.equal(model.flashSale?.remainingMs, 3 * 60 * 60 * 1000 + 25 * 60 * 1000);
  assert.equal(model.flashSale?.countdownText, "Còn 3 giờ 25 phút");
});

test("a flash sale with a cheaper current variant says `Sale từ`", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant()],
    flashSale: {
      representativeVariantId: "variant-1",
      basePriceVnd: 150_000,
      effectivePriceVnd: 89_000,
      hasCheaperCurrentVariant: true,
      remainingMs: 60_000,
    },
  });

  assert.equal(model.price.displayText, `Sale từ ${vnd("89.000")}`);
});

test("the flash countdown keeps the baseline day/hour/minute thresholds", () => {
  const countdown = (remainingMs: number): string | null =>
    buildProductCardModel({
      slug: "s",
      name: "n",
      variants: [variant()],
      flashSale: {
        representativeVariantId: "variant-1",
        basePriceVnd: 150_000,
        effectivePriceVnd: 89_000,
        hasCheaperCurrentVariant: false,
        remainingMs,
      },
    }).flashSale?.countdownText ?? null;

  assert.equal(countdown(2 * 24 * 60 * 60 * 1000 + 5 * 60 * 60 * 1000), "Còn 2 ngày 5 giờ");
  assert.equal(countdown(2 * 24 * 60 * 60 * 1000), "Còn 2 ngày");
  assert.equal(countdown(90 * 60 * 1000), "Còn 1 giờ 30 phút");
  assert.equal(countdown(45 * 60 * 1000), "Còn 45 phút");
  // A partial minute rounds up to one, and an elapsed sale shows nothing at all.
  assert.equal(countdown(1), "Còn 1 phút");
  assert.equal(countdown(0), null);
  assert.equal(countdown(Number.NaN), null);
});

/* --------------------------------------------------- edge case: out of stock */

test("an out-of-stock variant is still priced and displayed", () => {
  const model = buildProductCardModel({
    slug: "ao-thun",
    name: "Áo thun",
    variants: [variant({ sellableStock: 0 })],
  });

  assert.equal(model.price.displayText, vnd("100.000"));
  assert.equal(model.availability, "out-of-stock");
});

test("availability distinguishes all-in, none-in and partial stock", () => {
  const availabilityOf = (variants: StorefrontVariantFacts[]) =>
    buildProductCardModel({ slug: "s", name: "n", variants }).availability;

  assert.equal(availabilityOf([variant({ sellableStock: 3 })]), "in-stock");
  assert.equal(availabilityOf([variant({ sellableStock: 0 })]), "out-of-stock");
  assert.equal(
    availabilityOf([variant({ id: "a", size: "S", sellableStock: 3 }), variant({ id: "b", size: "M", sellableStock: 0 })]),
    "partial",
  );
});

/* ------------------------------------------------------------------ identity */

test("the href is the encoded product path and the select event passes through", () => {
  const selectEvent = { event: "select_item", item_list_id: "home" } as const;
  const model = buildProductCardModel({
    slug: "áo thun/summer",
    name: "Áo thun",
    variants: [variant()],
    selectEvent,
  });

  assert.equal(model.href, `/shop/${encodeURIComponent("áo thun/summer")}`);
  assert.deepEqual(model.selectEvent, selectEvent);
  assert.equal(model.name, "Áo thun");
});

test("a card with no select event carries null rather than omitting it", () => {
  const model = buildProductCardModel({ slug: "s", name: "n", variants: [variant()] });
  assert.equal(model.selectEvent, null);
});

/* --------------------------------------------------------------------- media */

test("primary and hover images follow the baseline gallery rule", () => {
  const model = buildProductCardModel({ slug: "s", name: "n", variants: [variant()], media });

  assert.deepEqual(model.primaryImage, {
    url: "https://content.pancake.vn/a/1/2/3/primary.jpg",
    alt: "Ảnh chính",
  });
  assert.deepEqual(model.hoverImage, {
    url: "https://content.pancake.vn/a/1/2/3/hover.jpg",
    alt: "Ảnh phụ",
  });
});

test("a gallery whose second image repeats the primary yields no hover image", () => {
  // Baseline rule: the hover image exists only when the gallery's second entry is a different photo.
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant()],
    media: {
      primary: media.primary,
      gallery: [media.gallery[0]!, media.gallery[0]!],
    },
  });

  assert.equal(model.hoverImage, null);
  assert.notEqual(model.primaryImage, null);
});

test("no media at all yields no images and no swatches", () => {
  const model = buildProductCardModel({ slug: "s", name: "n", variants: [variant()] });

  assert.equal(model.primaryImage, null);
  assert.equal(model.hoverImage, null);
  assert.deepEqual(model.colorSwatches, []);
});

/* ------------------------------------------------------------- colour swatches */

test("swatches list each distinct colour once, in first-seen order", () => {
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [
      variant({ id: "a", color: "Đen", size: "S" }),
      variant({ id: "b", color: "Đen", size: "M" }),
      variant({ id: "c", color: "Trắng", size: "S" }),
    ],
    media,
  });

  assert.deepEqual(
    model.colorSwatches.map((swatch) => swatch.color),
    ["Đen", "Trắng"],
  );
});

test("a swatch takes its image from the variant gallery mapping when the caller has one", () => {
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [
      variant({ id: "a", color: "Đen", size: "S" }),
      variant({ id: "c", color: "Trắng", size: "M" }),
    ],
    media,
    galleryIndexByVariantId: { a: 0, c: 1 },
  });

  assert.deepEqual(model.colorSwatches, [
    { color: "Đen", image: media.gallery[0]! },
    { color: "Trắng", image: media.gallery[1]! },
  ]);
});

test("without a gallery mapping a swatch is colour-only rather than guessed", () => {
  // Listing surfaces do not carry `galleryIndexByVariantId` today. Inventing an image would be
  // worse than saying there is none: the swatch would point at an unrelated photo.
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant({ id: "a", color: "Đen", size: "S" })],
    media,
  });

  assert.deepEqual(model.colorSwatches, [{ color: "Đen", image: null }]);
});

test("a gallery index outside the gallery yields no image rather than a blank frame", () => {
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant({ id: "a", color: "Đen", size: "S" })],
    media,
    galleryIndexByVariantId: { a: 99 },
  });

  assert.deepEqual(model.colorSwatches, [{ color: "Đen", image: null }]);
});

test("variants with no colour contribute no swatches", () => {
  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant({ color: null })],
    media,
  });

  assert.deepEqual(model.colorSwatches, []);
});

/* ---------------------------------------------------- F5: marketing badge priority */

test("F5 marketing badge priority: Sale > Hàng mới > Bán chạy", () => {
  const onSaleVariant = variant({ retailPrice: 150_000, retailPriceAfterDiscount: 100_000 });
  const pricingRule: StorefrontPricingRule = () => ({
    price: 100_000,
    basePriceVnd: 150_000,
    isDiscounted: true,
  });

  // When all 3 are true, Sale wins
  const allThree = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [onSaleVariant],
    pricingRule,
    isNewArrival: true,
    isBestseller: true,
  });
  assert.deepEqual(allThree.marketingBadge, { type: "sale", label: "-33%" });

  // When not on sale, Hàng mới beats Bán chạy
  const newAndBestseller = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant()],
    isNewArrival: true,
    isBestseller: true,
  });
  assert.deepEqual(newAndBestseller.marketingBadge, { type: "new", label: "Hàng mới" });

  // When only Bán chạy
  const onlyBestseller = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant()],
    isBestseller: true,
  });
  assert.deepEqual(onlyBestseller.marketingBadge, { type: "bestseller", label: "Bán chạy" });

  // When neither
  const neither = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [variant()],
  });
  assert.equal(neither.marketingBadge, null);
});

test("F5 availability is independent from marketing badge priority", () => {
  const oosVariant = variant({ id: "v-oos", size: "S", sellableStock: 0, retailPrice: 150_000 });
  const inStockVariant = variant({ id: "v-in", size: "M", sellableStock: 5, retailPrice: 150_000 });
  const pricingRule: StorefrontPricingRule = () => ({
    price: 100_000,
    basePriceVnd: 150_000,
    isDiscounted: true,
  });

  const model = buildProductCardModel({
    slug: "s",
    name: "n",
    variants: [oosVariant, inStockVariant],
    pricingRule,
    isNewArrival: true,
  });

  // Availability says partial, marketingBadge still resolves to sale
  assert.equal(model.availability, "partial");
  assert.deepEqual(model.marketingBadge, { type: "sale", label: "-33%" });
});

/* ------------------------------------------------------------------ immutability */

test("the model is frozen, so a brand component cannot mutate shared state", () => {
  const model = buildProductCardModel({ slug: "s", name: "n", variants: [variant()], media });

  assert.throws(() => {
    (model as { name: string }).name = "changed";
  }, TypeError);
});


test("Lẻ size - Chỉ còn ít needs a clearance discount and stock that proves both claims", () => {
  const pricingRule: StorefrontPricingRule = () => ({
    price: 100_000,
    basePriceVnd: 200_000,
    isDiscounted: true,
  });
  const sized = (size: string, sellableStock: number) =>
    variant({
      id: `v-${size}`,
      pancakeVariationId: `pv-${size}`,
      size,
      sellableStock,
      retailPrice: 200_000,
      retailPriceAfterDiscount: 200_000,
    });
  const card = (variants: ReturnType<typeof sized>[], extra: { isClearance?: boolean; discounted?: boolean } = {}) =>
    buildProductCardModel({
      slug: "s",
      name: "n",
      variants,
      pricingRule: extra.discounted === false ? undefined : pricingRule,
      isClearance: extra.isClearance ?? true,
    });

  // S sold out, 9 pieces left in M and L: both claims hold.
  const proved = card([sized("S", 0), sized("M", 4), sized("L", 5)]);
  assert.equal(proved.lastSizesLeft, true);
  assert.deepEqual(proved.marketingBadge, { type: "sale", label: "-50%" });

  // Exactly 10 left is not "fewer than 10".
  assert.equal(card([sized("S", 0), sized("M", 5), sized("L", 5)]).lastSizesLeft, false);
  // Every size still in stock: not "lẻ size", however few remain.
  assert.equal(card([sized("S", 1), sized("M", 1)]).lastSizesLeft, false);
  // Nothing left at all: the card says Hết hàng instead.
  assert.equal(card([sized("S", 0), sized("M", 0)]).lastSizesLeft, false);
  // Stock proves it, but the campaign is not a clearance one, or there is no discount.
  assert.equal(card([sized("S", 0), sized("M", 2)], { isClearance: false }).lastSizesLeft, false);
  assert.equal(card([sized("S", 0), sized("M", 2)], { discounted: false }).lastSizesLeft, false);
  assert.equal(LAST_SIZES_TOTAL_STOCK_LIMIT, 10);
});

test("Lẻ size - Chỉ còn ít never counts a preorder size as a few pieces left", () => {
  const pricingRule: StorefrontPricingRule = () => ({ price: 100_000, basePriceVnd: 200_000, isDiscounted: true });
  const variants = [
    variant({ id: "v-s", pancakeVariationId: "pv-s", size: "S", sellableStock: 0 }),
    variant({ id: "v-m", pancakeVariationId: "pv-m", size: "M", sellableStock: 0 }),
    variant({ id: "v-l", pancakeVariationId: "pv-l", size: "L", sellableStock: 2 }),
  ];
  // Under PREORDER the zero-stock sizes stay purchasable as Đặt trước, so nothing is "sold out" and
  // supply is not limited: the claim is not proved.
  const preorder = buildProductCardModel({
    slug: "s",
    name: "n",
    variants,
    pricingRule,
    isClearance: true,
    productCapacity: { ...STANDARD_STANDALONE_CAPACITY, sellingMode: "PREORDER" },
  });
  assert.equal(preorder.lastSizesLeft, false);
});

test("Lẻ size - Chỉ còn ít decides sold out per size, not per colour × size option", () => {
  const pricingRule: StorefrontPricingRule = () => ({ price: 100_000, basePriceVnd: 200_000, isDiscounted: true });
  const option = (color: string, size: string, sellableStock: number) =>
    variant({ id: `v-${color}-${size}`, pancakeVariationId: `pv-${color}-${size}`, color, size, sellableStock });
  const card = (variants: ReturnType<typeof option>[]) =>
    buildProductCardModel({ slug: "s", name: "n", variants, pricingRule, isClearance: true });

  // Đen / S is gone but S still sells in Trắng: no size is missing, so no claim, even with 8 left.
  assert.equal(card([option("Đen", "S", 0), option("Trắng", "S", 4), option("Đen", "M", 4)]).lastSizesLeft, false);

  // S is gone in every colour: that is a missing size, and 8 left proves "chỉ còn ít".
  assert.equal(
    card([option("Đen", "S", 0), option("Trắng", "S", 0), option("Đen", "M", 4), option("Trắng", "M", 4)])
      .lastSizesLeft,
    true,
  );

  // Size labels compare trimmed and case-insensitive, so " s " is still size S.
  assert.equal(card([option("Đen", "S", 0), option("Trắng", " s ", 3), option("Đen", "M", 4)]).lastSizesLeft, false);
});

test('"Còn x" counts the ready pieces of a STANDARD product below the limit', () => {
  const card = (variants: StorefrontVariantFacts[]) =>
    buildProductCardModel({
      slug: "low",
      name: "Low",
      variants,
      productCapacity: STANDARD_STANDALONE_CAPACITY,
    }).lowStockLabel;

  assert.equal(LOW_STOCK_LIMIT, 5);
  assert.equal(
    card([
      variant({ id: "s", pancakeVariationId: "p-s", size: "S", sellableStock: 1 }),
      variant({ id: "m", pancakeVariationId: "p-m", size: "M", sellableStock: 3 }),
      variant({ id: "l", pancakeVariationId: "p-l", size: "L", sellableStock: 0 }),
    ]),
    "Còn 4",
  );
  assert.equal(card([variant({ sellableStock: 5 })]), null);
  assert.equal(card([variant({ sellableStock: 0 })]), null);
});

test('"Còn x" is never claimed under preorder, overselling, or an unread policy', () => {
  const variants = [variant({ sellableStock: 2 })];
  for (const sellingMode of ["PREORDER", "OVERSELL"] as const) {
    assert.equal(
      buildProductCardModel({
        slug: "low",
        name: "Low",
        variants,
        productCapacity: { ...STANDARD_STANDALONE_CAPACITY, sellingMode },
      }).lowStockLabel,
      null,
    );
  }
  assert.equal(buildProductCardModel({ slug: "low", name: "Low", variants }).lowStockLabel, null);
});

test('a card that says "Còn x" drops "Lẻ size - Chỉ còn ít"', () => {
  const pricingRule: StorefrontPricingRule = () => ({
    price: 100_000,
    basePriceVnd: 200_000,
    isDiscounted: true,
  });
  const sized = (size: string, sellableStock: number) =>
    variant({ id: `v-${size}`, pancakeVariationId: `pv-${size}`, size, sellableStock });
  const card = (variants: StorefrontVariantFacts[]) =>
    buildProductCardModel({
      slug: "s",
      name: "n",
      variants,
      pricingRule,
      productCapacity: STANDARD_STANDALONE_CAPACITY,
      isClearance: true,
    });

  const few = card([sized("S", 0), sized("M", 3)]);
  assert.equal(few.lowStockLabel, "Còn 3");
  assert.equal(few.lastSizesLeft, false);

  // Above the "Còn x" limit the clearance tag still speaks for the scattered sizes.
  const scattered = card([sized("S", 0), sized("M", 4), sized("L", 4)]);
  assert.equal(scattered.lowStockLabel, null);
  assert.equal(scattered.lastSizesLeft, true);
});

test('"Còn x" counts a FULL SET whose sizes share no component, and not one whose sizes do', () => {
  const card = (capacity: StorefrontProductCapacity) =>
    buildProductCardModel({
      slug: "set",
      name: "Set",
      variants: [
        variant({ id: "s", pancakeVariationId: "p-s", size: "S", sellableStock: 2 }),
        variant({ id: "m", pancakeVariationId: "p-m", size: "M", sellableStock: 2 }),
      ],
      productCapacity: capacity,
    }).lowStockLabel;
  const composite = { ...STANDARD_STANDALONE_CAPACITY, isComposite: true };

  // Each size assembled from its own components: the sets are independent, 2 + 2 left.
  assert.equal(card({ ...composite, sharesComponents: false }), "Còn 4");
  // Both sizes drawing on one component with 2 pieces left can only sell 2 sets: a summed
  // "Còn 4" would be false, so nothing is said. Nor when the read did not check.
  assert.equal(card({ ...composite, sharesComponents: true }), null);
  assert.equal(card(composite), null);
});

test("components are shared only when two parent variants use the same one", () => {
  const parent = (...ids: string[]) => ({
    compositeComponents: ids.map((componentVariantId) => ({ componentVariantId })),
  });
  assert.equal(compositeComponentsAreShared([parent("top-s", "skirt-s"), parent("top-m", "skirt-m")]), false);
  assert.equal(compositeComponentsAreShared([parent("top-s", "belt"), parent("top-m", "belt")]), true);
  assert.equal(compositeComponentsAreShared([parent("top-s", "top-s"), parent()]), false);
});

/* ---------------------------------------------------- price scope (filtered listings) */

test("priceScopeVariantIds prices the card from the matched variants only", () => {
  // M is 160k and L is 800k, both discounted. A listing filtered to size L must show 800k: showing
  // the cheapest size's 160k would put the card outside the price band the shopper chose.
  const pricingRule: StorefrontPricingRule = (candidate) =>
    candidate.id === "m"
      ? { price: 160_000, basePriceVnd: 200_000, isDiscounted: true }
      : { price: 800_000, basePriceVnd: 1_000_000, isDiscounted: true };
  const variants = [
    variant({ id: "m", size: "M", retailPrice: 200_000 }),
    variant({ id: "l", size: "L", retailPrice: 1_000_000 }),
  ];

  const unscoped = buildProductCardModel({ slug: "ao-dai", name: "Áo dài", variants, pricingRule });
  assert.match(unscoped.price.displayText, /160\.000/);

  const scoped = buildProductCardModel({
    slug: "ao-dai",
    name: "Áo dài",
    variants,
    pricingRule,
    priceScopeVariantIds: ["l"],
  });
  assert.equal(scoped.price.displayText, vnd("800.000"));
  assert.equal(scoped.price.compareAtText, vnd("1.000.000"));
  assert.equal(scoped.price.isRange, false);
  assert.equal(scoped.price.discountPercent, 20);

  // Only the price follows the filter: what the product can be sold as does not.
  assert.equal(scoped.availability, unscoped.availability);
  assert.equal(scoped.availabilityLabel, unscoped.availabilityLabel);
  assert.equal(scoped.lowStockLabel, unscoped.lowStockLabel);
});

test("priceScopeVariantIds that is empty, absent or matches nothing leaves the price over every variant", () => {
  const pricingRule: StorefrontPricingRule = (candidate) =>
    candidate.id === "m"
      ? { price: 160_000, basePriceVnd: 200_000, isDiscounted: true }
      : { price: 800_000, basePriceVnd: 1_000_000, isDiscounted: true };
  const variants = [
    variant({ id: "m", size: "M", retailPrice: 200_000 }),
    variant({ id: "l", size: "L", retailPrice: 1_000_000 }),
  ];
  const base = buildProductCardModel({ slug: "ao-dai", name: "Áo dài", variants, pricingRule });

  for (const priceScopeVariantIds of [[], ["not-a-variant"]] as const) {
    const model = buildProductCardModel({ slug: "ao-dai", name: "Áo dài", variants, pricingRule, priceScopeVariantIds });
    assert.equal(model.price.displayText, base.price.displayText);
  }
});

test("a Flash Sale card ignores priceScopeVariantIds: its price is the representative the read chose", () => {
  const variants = [variant({ id: "m", size: "M", retailPrice: 200_000 }), variant({ id: "l", size: "L", retailPrice: 1_000_000 })];
  const flashSale = { representativeVariantId: "l", basePriceVnd: 1_000_000, effectivePriceVnd: 800_000, hasCheaperCurrentVariant: false, remainingMs: 60_000 };
  const withScope = buildProductCardModel({ slug: "ao-dai", name: "Áo dài", variants, flashSale, priceScopeVariantIds: ["m"] });
  const without = buildProductCardModel({ slug: "ao-dai", name: "Áo dài", variants, flashSale });
  assert.equal(withScope.price.displayText, without.price.displayText);
  assert.equal(without.flashSale?.badgeVariant, undefined);

  const specialDeal = buildProductCardModel({
    slug: "ao-dai",
    name: "Áo dài",
    variants,
    flashSale: { ...flashSale, badgeVariant: "special-deal" },
  });
  assert.equal(specialDeal.flashSale?.badgeVariant, "special-deal");
});
