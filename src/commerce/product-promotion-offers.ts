/**
 * The gift / quantity-tier campaigns a product page may name (UX-02: "khuyến mại hỗ trợ quyết
 * định, không lấn CTA mua").
 *
 * The cart and checkout learn about these campaigns from the server quote; until now the product
 * page did not mention them at all, so a shopper only discovered "Mua 2 giảm 10%" after adding. This
 * read names the campaigns that cover this product, and nothing more: no amount, no threshold
 * maths, no claim that the shopper qualifies, and no sentence of its own about how the benefit is
 * applied (owner request 2026-10-18: the campaign's name only). The quote in the cart stays the only
 * place a benefit is computed.
 *
 * It fails closed on every axis, because a promotion shown and then refused is the false promise
 * UX-03 forbids:
 *   - the gift/quantity feature gate is off, or the POS shop has no line-level pricing evidence
 *     (the same condition under which checkout would refuse a benefit order) -> nothing;
 *   - the campaign's scope does not resolve this product (exclude wins, unfrozen Fixed matches none);
 *   - a tier campaign with no unit or no rung (a ladder is validated where it is published; this
 *     page deliberately never imports the tier engine, which only the cart may price with);
 *   - a gift campaign none of whose gifts can be granted today: the cart's entitlement only offers
 *     standalone gift variants with READY stock (`gift-quantity-entitlement.ts`), and so does this
 *     page (`isReadyGiftOption`), or it would advertise a gift the cart then reports as gone;
 *   - any read error -> nothing, and the page renders as it did before
 *     (`product-promotion-offers-runtime.ts`, which owns the database read).
 */

import { isGiftQuantityPromotionsEnabled } from "./gift-quantity-gate.ts";
import type { ActiveGiftQuantityCampaign } from "./gift-quantity-candidate-repository.ts";
import { buildScopeResolver, type ScopeProductFacts } from "./gift-quantity-scope.ts";
import { readLineLevelPricingVerifiedShopIds } from "./pancake-line-level-contract.ts";

/** At most this many are named; the page is about the product, not the promotions. */
export const MAX_PRODUCT_PROMOTION_OFFERS = 2;

export type ProductPromotionOffer = Readonly<{
  /** The campaign id; a stable React key. */
  id: string;
  kind: "GIFT" | "TIER";
  /** The campaign's own name, the same words the cart's savings rows use ("Mua 5 giảm 10%"). */
  label: string;
  /** Structured full lines when a tier ladder expands cleanly on the PDP offer ticket. */
  lines?: readonly string[];
}>;

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Whether the page may name a benefit at all: the feature is on, and the POS shop has the
 * line-level pricing evidence without which checkout refuses a benefit order.
 */
export function areProductPromotionOffersOpen(env: Env = process.env): boolean {
  if (!isGiftQuantityPromotionsEnabled(env)) return false;
  const raw = env.PANCAKE_SHOP_ID?.trim();
  if (!raw || !/^[1-9][0-9]{0,14}$/.test(raw)) return false;
  return readLineLevelPricingVerifiedShopIds(env).includes(Number(raw));
}

/**
 * Whether one gift variant could be granted today. Callers must provide derived READY stock:
 * for FULL SETs this comes from component capacity, never the parent's warehouse stock.
 * Preorder or oversell capacity never authorizes a gift.
 */
export function isReadyGiftOption(
  option: Readonly<{ active: boolean; composite: boolean; stock: number; held: number }>,
): boolean {
  if (!option.active) return false;
  const ready = option.stock - option.held;
  return Number.isSafeInteger(ready) && ready >= 1;
}

/**
 * The campaigns whose scope resolves this product. The runtime narrows to these before it reads
 * any gift stock, so a product no gift campaign covers costs no stock or hold query at all.
 */
export function campaignsCoveringProduct(
  campaigns: readonly ActiveGiftQuantityCampaign[],
  product: ScopeProductFacts,
): readonly ActiveGiftQuantityCampaign[] {
  return campaigns.filter(({ scope, frozen }) => buildScopeResolver(scope, frozen)(product));
}

/** The gift variants a campaign set names, so the runtime reads stock only for those. */
export function giftOptionVariantIds(campaigns: readonly ActiveGiftQuantityCampaign[]): readonly string[] {
  return [
    ...new Set(
      campaigns
        .filter(({ campaign }) => campaign.kind === "GIFT_ITEM")
        .flatMap(({ campaign }) => campaign.giftOptions.map((option) => option.variantId)),
    ),
  ];
}

function formatOrderSubtotalThresholdVi(vnd: number): string {
  if (vnd >= 1_000_000) {
    const millions = vnd / 1_000_000;
    const text = Number.isInteger(millions)
      ? String(millions)
      : millions.toFixed(1).replace(/\.0$/, "").replace(".", ",");
    return `${text} triệu`;
  }
  return `${vnd.toLocaleString("vi-VN")}đ`;
}

function buildOrderSubtotalTierLines(
  tiers: readonly Readonly<{ minQuantity: number; discountValue: number }>[],
): readonly string[] {
  return Object.freeze(
    [...tiers]
      .sort((a, b) => a.minQuantity - b.minQuantity)
      .map(
        (tier) =>
          `Giảm ${tier.discountValue}% tổng hóa đơn khi mua đơn hàng có giá trị từ ${formatOrderSubtotalThresholdVi(tier.minQuantity)}`,
      ),
  );
}

/** The active campaigns that cover this product and can be honoured, in stack order. */
export function selectProductPromotionOffers(
  campaigns: readonly ActiveGiftQuantityCampaign[],
  product: ScopeProductFacts,
  /** Gift variants that pass `isReadyGiftOption`; a gift campaign needs at least one of them. */
  readyGiftVariantIds: ReadonlySet<string>,
): readonly ProductPromotionOffer[] {
  const offers: ProductPromotionOffer[] = [];
  for (const { campaign, scope, frozen } of campaigns) {
    if (!buildScopeResolver(scope, frozen)(product)) continue;
    const label = campaign.name.trim();
    if (label === "") continue;
    if (campaign.kind === "GIFT_ITEM") {
      if (!campaign.giftOptions.some((option) => readyGiftVariantIds.has(option.variantId))) continue;
      offers.push({ id: campaign.id, kind: "GIFT", label });
    } else {
      if (campaign.tierUnit === null || campaign.tierDiscountedUnits === null) continue;
      if (campaign.tiers.length === 0) continue;
      if (campaign.tierBasis === "ORDER_SUBTOTAL" && campaign.tierUnit === "PERCENTAGE") {
        offers.push({
          id: campaign.id,
          kind: "TIER",
          label,
          lines: buildOrderSubtotalTierLines(campaign.tiers),
        });
      } else {
        offers.push({ id: campaign.id, kind: "TIER", label });
      }
    }
    if (offers.length === MAX_PRODUCT_PROMOTION_OFFERS) break;
  }
  return Object.freeze(offers);
}

export type ProductPromotionOfferDisplay =
  | Readonly<{ multiline: false; text: string }>
  | Readonly<{ multiline: true; title: string | null; items: readonly string[] }>;

/**
 * Formats a campaign's own name (or pre-built tier lines) into clean multi-line parts on the PDP
 * offer ticket, without changing short single-clause names.
 */
export function formatProductPromotionOfferLines(
  rawLabel: string,
  prebuiltLines?: readonly string[],
): ProductPromotionOfferDisplay {
  if (prebuiltLines && prebuiltLines.length > 0) {
    return { multiline: true, title: null, items: prebuiltLines };
  }
  const trimmed = rawLabel.trim();
  if (trimmed.includes("\n")) {
    const rawLines = trimmed
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (rawLines.length > 1) {
      const first = rawLines[0]!;
      if (first.endsWith(":")) {
        return { multiline: true, title: first.slice(0, -1).trim() || null, items: rawLines.slice(1) };
      }
      return { multiline: true, title: null, items: rawLines };
    }
  }

  if (trimmed.includes("·")) {
    const colonIdx = trimmed.indexOf(":");
    const dotIdx = trimmed.indexOf("·");
    let title: string | null = null;
    let body = trimmed;
    if (colonIdx > 0 && colonIdx < dotIdx) {
      title = trimmed.slice(0, colonIdx).trim() || null;
      body = trimmed.slice(colonIdx + 1);
    }
    const items = body
      .split("·")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (items.length > 1) {
      return { multiline: true, title, items };
    }
  }

  return { multiline: false, text: rawLabel };
}
