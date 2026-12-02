export type PancakeSecondaryShopConfig = {
  apiKey: string;
  shopId: number;
};

export type PancakeConfig = {
  apiKey: string;
  shopId: number;
  /** Pancake POS order source ID (`PANCAKE_ORDER_SOURCE_ID`); absent when not configured. */
  orderSourceId?: number;
  /** Optional secondary Pancake shops for read-only inventory aggregation by SKU. */
  secondaryShops?: readonly PancakeSecondaryShopConfig[];
};

type ServerEnvironment = Readonly<Record<string, string | undefined>>;

export class PancakeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PancakeConfigError";
  }
}

function parsePositiveShopId(input: string | undefined, message: string): number {
  const trimmed = input?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new PancakeConfigError(message);
  }
  const shopId = Number(trimmed);
  if (!Number.isSafeInteger(shopId) || shopId <= 0) {
    throw new PancakeConfigError(message);
  }
  return shopId;
}

export function readPancakeShopId(env: ServerEnvironment = process.env): number {
  return parsePositiveShopId(env.PANCAKE_SHOP_ID, "PANCAKE_SHOP_ID must be a positive integer");
}

/**
 * The optional POS order source ("Nguồn đơn") that tags storefront orders. Unset or blank means
 * orders are created without a source; a set but malformed value fails closed rather than silently
 * dropping the tag.
 */
export function readPancakeOrderSourceId(env: ServerEnvironment = process.env): number | undefined {
  const input = env.PANCAKE_ORDER_SOURCE_ID?.trim();
  if (!input) return undefined;
  const id = /^\d+$/.test(input) ? Number(input) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new PancakeConfigError("PANCAKE_ORDER_SOURCE_ID must be a positive integer when set");
  }
  return id;
}

export function readPancakeSecondaryShopConfig(
  env: ServerEnvironment = process.env,
): PancakeSecondaryShopConfig | null {
  const shopIdInput = env.PANCAKE_SECONDARY_SHOP_ID?.trim();
  const apiKey = env.PANCAKE_SECONDARY_API_KEY?.trim();

  if (!shopIdInput && !apiKey) {
    return null;
  }

  if (!apiKey) {
    throw new PancakeConfigError(
      "PANCAKE_SECONDARY_API_KEY must be configured when PANCAKE_SECONDARY_SHOP_ID is set",
    );
  }
  const shopId = parsePositiveShopId(
    shopIdInput,
    "PANCAKE_SECONDARY_SHOP_ID must be a positive integer when PANCAKE_SECONDARY_API_KEY is set",
  );

  return { apiKey, shopId };
}

/**
 * Parses all configured read-only secondary Pancake shops: optional single `PANCAKE_SECONDARY_SHOP_ID`
 * / `PANCAKE_SECONDARY_API_KEY` plus comma-separated `<shopId>:<apiKey>` pairs in `PANCAKE_SECONDARY_SHOPS`.
 * Fails closed on malformed entries or duplicate shop IDs without ever echoing API keys.
 */
export function readPancakeSecondaryShopsConfig(
  env: ServerEnvironment = process.env,
): PancakeSecondaryShopConfig[] {
  const shops: PancakeSecondaryShopConfig[] = [];
  const seenShopIds = new Set<number>();

  const single = readPancakeSecondaryShopConfig(env);
  if (single) {
    seenShopIds.add(single.shopId);
    shops.push(single);
  }

  const rawList = env.PANCAKE_SECONDARY_SHOPS?.trim();
  if (!rawList) {
    return shops;
  }

  for (const rawEntry of rawList.split(",")) {
    const entry = rawEntry.trim();
    if (!entry) {
      throw new PancakeConfigError("PANCAKE_SECONDARY_SHOPS must not contain empty entries");
    }
    const separatorIndex = entry.indexOf(":");
    if (separatorIndex <= 0) {
      throw new PancakeConfigError(
        "PANCAKE_SECONDARY_SHOPS entries must use <shopId>:<apiKey> format",
      );
    }
    const shopId = parsePositiveShopId(
      entry.slice(0, separatorIndex),
      "PANCAKE_SECONDARY_SHOPS shopId must be a positive integer",
    );
    const apiKey = entry.slice(separatorIndex + 1).trim();
    if (!apiKey) {
      throw new PancakeConfigError("PANCAKE_SECONDARY_SHOPS entry apiKey must not be blank");
    }
    if (seenShopIds.has(shopId)) {
      throw new PancakeConfigError("Secondary Pancake shop IDs must be unique");
    }
    seenShopIds.add(shopId);
    shops.push({ shopId, apiKey });
  }

  return shops;
}

export function readPancakeConfig(env: ServerEnvironment = process.env): PancakeConfig {
  const apiKey = env.PANCAKE_API_KEY?.trim();
  if (!apiKey) {
    throw new PancakeConfigError("PANCAKE_API_KEY must be configured on the server");
  }

  const orderSourceId = readPancakeOrderSourceId(env);
  const secondaryShops = readPancakeSecondaryShopsConfig(env);
  const shopId = readPancakeShopId(env);
  if (secondaryShops.some((secondary) => secondary.shopId === shopId)) {
    // The same shop read twice would add its stock to itself, in the mirror and at checkout alike.
    throw new PancakeConfigError("Secondary Pancake shop IDs must differ from PANCAKE_SHOP_ID");
  }
  return {
    apiKey,
    shopId,
    ...(orderSourceId === undefined ? {} : { orderSourceId }),
    ...(secondaryShops.length > 0 ? { secondaryShops } : {}),
  };
}
