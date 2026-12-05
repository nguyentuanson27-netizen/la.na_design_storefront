/**
 * The Flash Sale facts a card on an ordinary listing (collection, category, `/shop`) needs, so it
 * carries the same FLASH SALE tag and price as the card on `/sale/flash-sale`. Remaining time
 * stays in the projection, but listing cards intentionally do not render a countdown (PDP only).
 *
 * Nothing is priced here: the listing's own promotional rule resolves every variant, and this only
 * reads back which campaign won. The membership test mirrors the Flash listing's SQL
 * (`flashSaleEligibility` over purchasable `sale_variant` rows): a purchasable, ready-stock option
 * whose single resolved campaign is a `FLASH_SALE` with a complete, ordered window and a real
 * discount. The representative is the cheapest such option, ties broken by id, exactly as there.
 */

import {
  resolveFlashSaleBadgeVariant,
  type ApplicablePromotionCampaign,
  type FlashSaleBadgeVariant,
  type PromotionPricingResult,
} from "./promotion-pricing.ts";
import { buildPromotionalStorefrontPricing } from "./storefront-promotion-projection.ts";
import {
  buildStorefrontVariantOptions,
  type StorefrontProductCapacity,
  type StorefrontVariantFacts,
} from "./storefront-product.ts";

export type StorefrontListingFlashSale = Readonly<{
  representativeVariantId: string;
  basePriceVnd: number;
  effectivePriceVnd: number;
  hasCheaperCurrentVariant: boolean;
  /** Server-relative remaining duration. No browser wall-clock deadline is exposed. */
  remainingMs: number;
  badgeVariant?: FlashSaleBadgeVariant;
}>;

type FlashSaleInput = Readonly<{
  variants: readonly StorefrontVariantFacts[];
  productCapacity?: StorefrontProductCapacity;
  campaignsByVariantId: ReadonlyMap<string, readonly ApplicablePromotionCampaign[]>;
  now: Date;
}>;

type FlashCandidate = Readonly<{
  id: string;
  base: number;
  effective: number;
  endsAt: Date;
  badgeVariant: FlashSaleBadgeVariant;
}>;

/** Every ready-stock option a Flash Sale prices, plus the options for sale it is compared against. */
function collectFlashCandidates({ variants, productCapacity, campaignsByVariantId, now }: FlashSaleInput) {
  const pricingByVariantId = new Map<string, PromotionPricingResult>();
  const pricingRule = buildPromotionalStorefrontPricing({
    campaignsByVariantId,
    now,
    onResolved: (variantId, pricing) => pricingByVariantId.set(variantId, pricing),
  });
  const options = buildStorefrontVariantOptions(variants, pricingRule, productCapacity);
  // Ready stock only, as the Flash listing's `isPurchasable` requires (`sellableStock > 0`): an
  // `OVERSELL` variant at zero or below is still purchasable, but that listing would not admit it,
  // so it can neither badge the card nor represent its price.
  const forSale = options.filter(
    (option) => option.purchasable && !option.isPreorderSale && option.sellableStock > 0,
  );

  const candidates: FlashCandidate[] = [];
  for (const option of forSale) {
    const pricing = pricingByVariantId.get(option.id);
    const promotion = pricing?.promotion;
    if (
      !pricing?.isDiscounted
      || promotion?.kind !== "FLASH_SALE"
      || promotion.startsAt === null
      || promotion.endsAt === null
      || promotion.endsAt.getTime() <= promotion.startsAt.getTime()
      || pricing.basePriceVnd === null
      || pricing.effectivePriceVnd === null
      || pricing.effectivePriceVnd >= pricing.basePriceVnd
    ) {
      continue;
    }
    candidates.push({
      id: option.id,
      base: pricing.basePriceVnd,
      effective: pricing.effectivePriceVnd,
      endsAt: promotion.endsAt,
      badgeVariant: resolveFlashSaleBadgeVariant(promotion.name),
    });
  }
  return { forSale, candidates };
}

export function resolveStorefrontListingFlashSale(
  input: FlashSaleInput,
): StorefrontListingFlashSale | undefined {
  const { forSale, candidates } = collectFlashCandidates(input);

  let representative: FlashCandidate | null = null;
  for (const candidate of candidates) {
    if (
      representative === null
      || candidate.effective < representative.effective
      || (candidate.effective === representative.effective && candidate.id < representative.id)
    ) {
      representative = candidate;
    }
  }
  if (representative === null) return undefined;

  const cheapest = representative.effective;
  return Object.freeze({
    representativeVariantId: representative.id,
    basePriceVnd: representative.base,
    effectivePriceVnd: cheapest,
    hasCheaperCurrentVariant: forSale.some(
      (option) => option.price !== null && option.price < cheapest,
    ),
    remainingMs: Math.max(0, representative.endsAt.getTime() - input.now.getTime()),
    ...(representative.badgeVariant === "special-deal"
      ? { badgeVariant: "special-deal" as const }
      : {}),
  });
}

/**
 * How long each Flash-priced variant's own campaign has left, keyed by variant id; a variant no
 * Flash Sale prices is absent. The product page counts down the variant the shopper chose, which may
 * belong to a different Flash campaign than the card's representative.
 */
export function resolveStorefrontFlashSaleRemainingByVariantId(
  input: FlashSaleInput,
): Readonly<Record<string, number>> {
  const { candidates } = collectFlashCandidates(input);
  return Object.freeze(
    Object.fromEntries(
      candidates.map((candidate) => [
        candidate.id,
        Math.max(0, candidate.endsAt.getTime() - input.now.getTime()),
      ]),
    ),
  );
}

/** Per-variant badge variant for variants on Special Deal Flash Sales (`"flash"` omitted). */
export function resolveStorefrontFlashSaleBadgeVariantsByVariantId(
  input: FlashSaleInput,
): Readonly<Record<string, FlashSaleBadgeVariant>> {
  const { candidates } = collectFlashCandidates(input);
  return Object.freeze(
    Object.fromEntries(
      candidates
        .filter((candidate) => candidate.badgeVariant === "special-deal")
        .map((candidate) => [candidate.id, candidate.badgeVariant]),
    ),
  );
}

/** Attaches each product's Flash presentation, read against the campaigns its listing already holds. */
export function withListingFlashSale<
  P extends Readonly<{
    variants: readonly StorefrontVariantFacts[];
    productCapacity?: StorefrontProductCapacity;
  }>,
>(
  products: readonly P[],
  campaignsByVariantId: ReadonlyMap<string, readonly ApplicablePromotionCampaign[]>,
  now: Date,
): (P & { flashSale: StorefrontListingFlashSale | undefined })[] {
  return products.map((product) => ({
    ...product,
    flashSale: resolveStorefrontListingFlashSale({
      variants: product.variants,
      productCapacity: product.productCapacity,
      campaignsByVariantId,
      now,
    }),
  }));
}

/**
 * Shortens each product's Flash countdown by the time a cached listing has been held, so a hit shows
 * what is left now rather than what was left when the entry was read. Products without a Flash Sale
 * are returned as they are.
 */
export function rebaseListingFlashSaleRemaining<
  P extends Readonly<{ flashSale?: StorefrontListingFlashSale | undefined }>,
>(products: readonly P[], elapsedMs: number): P[] {
  return products.map((product) =>
    product.flashSale === undefined || elapsedMs <= 0
      ? product
      : {
          ...product,
          flashSale: {
            ...product.flashSale,
            remainingMs: Math.max(0, product.flashSale.remainingMs - elapsedMs),
          },
        },
  );
}
