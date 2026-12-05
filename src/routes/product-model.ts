import {
  isApprovedSizeGuideId,
  type ApprovedSizeGuideId,
} from "../brand/size-guide.config.ts";
import type { SizeChart } from "../brand/schema.ts";
import type { ProductFeedback, ProductFeedbackImage } from "../commerce/feedback-repository.ts";
import type { StorefrontProductMedia } from "../commerce/product-media.ts";
import type { ApplicablePromotionCampaign } from "../commerce/promotion-pricing.ts";
import {
  resolveStorefrontFlashSaleBadgeVariantsByVariantId,
  resolveStorefrontFlashSaleRemainingByVariantId,
  resolveStorefrontListingFlashSale,
} from "../commerce/storefront-listing-flash-sale.ts";
import {
  resolveLowStockByVariantId,
  resolveLowStockTotal,
} from "../commerce/storefront-low-stock.ts";
import { buildPromotionalStorefrontPricing } from "../commerce/storefront-promotion-projection.ts";
import type { StorefrontProjectionOption } from "../commerce/storefront-projection.ts";
import {
  buildStorefrontVariantOptions,
  type StorefrontPricingRule,
  type StorefrontVariantFacts,
  type StorefrontProductCapacity,
} from "../commerce/storefront-product.ts";
import type { DeepLinkedVariantSelection } from "../commerce/storefront-variant-deep-link.ts";
import {
  buildProductCardModel,
  type ProductCardModel,
  type StorefrontFlashSalePresentation,
} from "../components/headless/build-product-card-model.ts";
import type { ProductUrgency } from "../components/headless/product-urgency.ts";
import { FEEDBACK_PATH, parseConfiguredCopy } from "../content/homepage-content.ts";
import type { HomepageConfig } from "../content/homepage.config.ts";
import type { TrackingEvent } from "../tracking/commerce-events.ts";
import { buildSizeGuideViewModel, type SizeGuideViewModel } from "./evergreen-model.ts";

/**
 * Everything the product route decides, as one pure function.
 *
 * Separate from `product.ts` because that file reaches the catalog runtime and `notFound()`. What
 * is left is what the page decided inline: where a deep link opens the gallery, which editorial
 * blocks have anything to say, and the related grid's cards.
 */

export type ProductMappedSizeGuide = Readonly<{
  id: ApprovedSizeGuideId;
  chart: SizeChart;
  tolerance: SizeGuideViewModel["tolerance"];
  circumferenceSemanticsNote: string;
  guidanceNote: string;
  /** Admin-set artwork for the guide; `null` draws the table from `chart` instead. */
  imageUrl: string | null;
  /** The product's Pancake code, named in the phone sheet's title; `null` when it has none. */
  productCode: string | null;
}>;

export type ProductEditorial = Readonly<{
  description: string | null;
  material: string | null;
  craftDetails: readonly string[];
  /** The exact manually mapped approved guide; null means no PDP trigger. */
  sizeGuide: ProductMappedSizeGuide | null;
  careInstructions: string | null;
  /** Whether the detail-notes section has any product-specific row at all. */
  hasNotes: boolean;
}>;

export type RelatedProduct = Readonly<{
  id: string;
  slug: string;
  name: string;
  media?: StorefrontProductMedia | null;
  variants: StorefrontVariantFacts[];
  /**
   * I5/F8a — the product's real capacity, when the read supplied one. Absent keeps the approved
   * STANDARD default, which is what this surface assumed before F8a.
   */
  productCapacity?: StorefrontProductCapacity;
  /** Present when a Flash Sale prices this product; the card then renders as on the Flash listing. */
  flashSale?: StorefrontFlashSalePresentation;
}>;

export type ProductViewModel = Readonly<{
  slug: string;
  name: string;
  media: StorefrontProductMedia;
  collections: readonly Readonly<{ slug: string; title: string }>[];
  editorial: ProductEditorial;
  options: readonly StorefrontProjectionOption[];
  productLevelOptions: readonly StorefrontProjectionOption[];
  colorDimensionLabel?: string;
  deepLinkedSelection: DeepLinkedVariantSelection | null;
  /** Which gallery image to open on, before the shopper touches anything. */
  initialGalleryIndex: number;
  galleryIndexByVariantId: Readonly<Record<string, number>>;
  relatedCards: readonly Readonly<{ id: string; model: ProductCardModel }>[];
}>;

/**
 * The first `limit` related products a shopper could actually buy, in the order given.
 *
 * Judged by the same card model the grid renders, so "sold out" here means exactly what the card
 * would say: every option refused. A product that is only partly sold out (some sizes left) or only
 * sells on preorder stays. A grid of "Hết hàng" cards recommends nothing, so those are skipped and
 * the next candidate takes the slot.
 */
export function selectSellableRelatedProducts<T extends RelatedProduct>(
  products: readonly T[],
  { pricingRule, limit }: Readonly<{ pricingRule?: StorefrontPricingRule; limit: number }>,
): readonly T[] {
  const kept: T[] = [];
  for (const product of products) {
    if (kept.length >= limit) break;
    const card = buildProductCardModel({
      slug: product.slug,
      name: product.name,
      media: product.media,
      variants: product.variants,
      productCapacity: product.productCapacity,
      flashSale: product.flashSale,
      pricingRule,
      selectEvent: null,
    });
    if (card.availability !== "out-of-stock") kept.push(product);
  }
  return Object.freeze(kept);
}

export type ProductViewModelInput = Readonly<{
  slug: string;
  name: string;
  media: StorefrontProductMedia;
  collections: readonly Readonly<{ slug: string; title: string }>[];
  editorialDescription: string | null;
  material: string | null;
  craftDetails: readonly string[];
  sizeGuide: string | null;
  /** The mapped guide's admin-set artwork, when it has one. */
  sizeGuideImageUrl?: string | null;
  /** The product's Pancake code ("V-DA247"), when it has one. */
  productCode?: string | null;
  careInstructions: string | null;
  options: readonly StorefrontProjectionOption[];
  productLevelOptions: readonly StorefrontProjectionOption[];
  colorDimensionLabel?: string;
  deepLinkedSelection: DeepLinkedVariantSelection | null;
  galleryIndexByVariantId: Readonly<Record<string, number>>;
  relatedProducts: readonly RelatedProduct[];
  relatedPricingRule?: StorefrontPricingRule;
  relatedSelectEventBySlug: ReadonlyMap<string, TrackingEvent>;
}>;

/**
 * Where a `?variant=` deep link opens the gallery.
 *
 * A variant the product's map does not cover opens on the first image rather than on nothing: the
 * link still addressed a real variant, and the panel preselects it either way.
 */
export function resolveInitialGalleryIndex(
  deepLinkedSelection: DeepLinkedVariantSelection | null,
  galleryIndexByVariantId: Readonly<Record<string, number>>,
): number {
  if (deepLinkedSelection === null) return 0;
  return galleryIndexByVariantId[deepLinkedSelection.variantId] ?? 0;
}

export function resolveProductMappedSizeGuide(
  sizeGuideId: string | null,
  imageUrl: string | null = null,
  productCode: string | null = null,
): ProductMappedSizeGuide | null {
  if (!isApprovedSizeGuideId(sizeGuideId)) return null;

  const publicGuide = buildSizeGuideViewModel();
  const chart = publicGuide.charts.find((candidate) => candidate.id === sizeGuideId);
  if (!chart) return null;

  return Object.freeze({
    id: sizeGuideId,
    chart,
    tolerance: publicGuide.tolerance,
    circumferenceSemanticsNote: publicGuide.circumferenceSemanticsNote,
    guidanceNote: publicGuide.guidanceNote,
    imageUrl,
    productCode,
  });
}

export function buildProductViewModel(input: ProductViewModelInput): ProductViewModel {
  const craftDetails = input.craftDetails.filter((detail) => detail.trim().length > 0);
  const sizeGuide = resolveProductMappedSizeGuide(
    input.sizeGuide,
    input.sizeGuideImageUrl ?? null,
    input.productCode ?? null,
  );

  return Object.freeze({
    slug: input.slug,
    name: input.name,
    media: input.media,
    collections: Object.freeze([...input.collections]),
    editorial: Object.freeze({
      description: input.editorialDescription,
      material: input.material,
      craftDetails: Object.freeze(craftDetails),
      sizeGuide,
      careInstructions: input.careInstructions,
      hasNotes:
        input.material !== null
        || craftDetails.length > 0
        || input.careInstructions !== null,
    }),
    options: input.options,
    productLevelOptions: input.productLevelOptions,
    colorDimensionLabel: input.colorDimensionLabel,
    deepLinkedSelection: input.deepLinkedSelection,
    initialGalleryIndex: resolveInitialGalleryIndex(
      input.deepLinkedSelection,
      input.galleryIndexByVariantId,
    ),
    galleryIndexByVariantId: input.galleryIndexByVariantId,
    relatedCards: Object.freeze(
      input.relatedProducts.map((related) =>
        Object.freeze({
          id: related.id,
          model: buildProductCardModel({
            slug: related.slug,
            name: related.name,
            media: related.media,
            variants: related.variants,
            productCapacity: related.productCapacity,
            flashSale: related.flashSale,
            pricingRule: input.relatedPricingRule,
            selectEvent: input.relatedSelectEventBySlug.get(related.slug) ?? null,
          }),
        }),
      ),
    ),
  });
}

/**
 * The facts behind the page's Flash Sale countdown and "Còn x", from the product's own parent
 * variants -- the same rows its card is decided from, so the page and the card agree.
 *
 * Other kinds a composite page offers (a sub-set, a single component) are left out: they can belong
 * to sibling products with their own policies and campaigns, and choosing one simply shows neither.
 */
export function buildProductUrgency(
  input: Readonly<{
    variants: readonly StorefrontVariantFacts[];
    productCapacity: StorefrontProductCapacity;
    campaignsByVariantId: ReadonlyMap<string, readonly ApplicablePromotionCampaign[]>;
    now: Date;
  }>,
): ProductUrgency {
  const flashSale = resolveStorefrontListingFlashSale(input);
  const options = buildStorefrontVariantOptions(
    input.variants,
    buildPromotionalStorefrontPricing({ campaignsByVariantId: input.campaignsByVariantId, now: input.now }),
    input.productCapacity,
  );

  const badgeVariantByVariantId = flashSale
    ? resolveStorefrontFlashSaleBadgeVariantsByVariantId(input)
    : undefined;
  const hasSpecialDealVariant =
    badgeVariantByVariantId !== undefined && Object.keys(badgeVariantByVariantId).length > 0;

  return Object.freeze({
    flash: flashSale
      ? Object.freeze({
          // Before a choice the panel quotes the cheapest ready variant. When that is not the Flash
          // representative, its price is some other promotion's (or none), and must not be counted
          // down as a Flash price.
          remainingMs: flashSale.hasCheaperCurrentVariant ? null : flashSale.remainingMs,
          remainingMsByVariantId: resolveStorefrontFlashSaleRemainingByVariantId(input),
          ...(flashSale.badgeVariant === "special-deal"
            ? { badgeVariant: "special-deal" as const }
            : {}),
          ...(hasSpecialDealVariant ? { badgeVariantByVariantId } : {}),
        })
      : null,
    lowStock: Object.freeze({
      total: resolveLowStockTotal(options, input.productCapacity),
      byVariantId: resolveLowStockByVariantId(options, input.productCapacity),
    }),
  });
}

/** The product page's customer-photograph rail. */
export type ProductFeedbackSection = Readonly<{
  title: string;
  /** Whose photographs these are: this product's own, or the brand gallery standing in. */
  scope: ProductFeedback["scope"];
  /** `/feedback`, when that gallery is published; `null` renders no link. */
  href: string | null;
  ctaLabel: string;
  images: readonly ProductFeedbackImage[];
}>;

/**
 * The rail, or `null` when there is nothing truthful to show under a heading.
 *
 * The heading says whose photographs these are: the product's own tagged photographs read
 * `productPageTitle`, the brand fallback reads the brand gallery's own title. A missing heading for
 * the scope at hand omits the rail rather than borrowing the other one.
 */
export function buildProductFeedbackSection(
  feedback: ProductFeedback | null,
  config: HomepageConfig["feedback"],
): ProductFeedbackSection | null {
  if (feedback === null || feedback.images.length === 0) return null;
  const title = parseConfiguredCopy(
    feedback.scope === "product" ? config.productPageTitle : config.title,
  );
  const ctaLabel = parseConfiguredCopy(config.ctaLabel);
  if (title === null || ctaLabel === null) return null;

  const galleryPublished =
    feedback.hasBrandGallery
    && parseConfiguredCopy(config.title) !== null
    && parseConfiguredCopy(config.metadataTitle) !== null
    && parseConfiguredCopy(config.metadataDescription) !== null;

  return Object.freeze({
    title,
    scope: feedback.scope,
    href: galleryPublished ? FEEDBACK_PATH : null,
    ctaLabel,
    images: feedback.images,
  });
}
