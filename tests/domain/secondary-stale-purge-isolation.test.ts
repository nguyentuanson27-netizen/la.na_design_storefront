process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/test?schema=public";

import assert from "node:assert/strict";
import test from "node:test";

import { dropStaleSecondaryStock } from "../../src/commerce/catalog-sync-runtime.ts";

test("dropStaleSecondaryStock isolates per-shop purge errors: shop A fails while shops B and C are still processed", async () => {
  const attemptedShopIds: number[] = [];
  const purgedShopIds: number[] = [];
  const fixedNow = new Date("2026-12-03T03:00:00.000Z");

  const config = {
    apiKey: "primary-key",
    shopId: 4_741_464,
    secondaryShops: [
      { shopId: 101, apiKey: "key-a" },
      { shopId: 102, apiKey: "key-b" },
      { shopId: 103, apiKey: "key-c" },
    ],
  };

  const originalConsoleError = console.error;
  const loggedErrors: string[] = [];
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(" "));
  };

  try {
    await dropStaleSecondaryStock(
      config,
      () => fixedNow,
      async (_prisma, options) => {
        assert.equal(options.primaryShopId, 4_741_464);
        assert.equal(options.observedAt?.toISOString(), fixedNow.toISOString());
        assert.ok(options.syncedBefore instanceof Date);
        assert.ok(options.syncedBefore.getTime() < fixedNow.getTime());
        attemptedShopIds.push(options.shopId!);
        if (options.shopId === 101) {
          throw new Error("simulated lock timeout for shop A");
        }
        purgedShopIds.push(options.shopId!);
        return options.shopId === 102 ? 2 : 0;
      },
    );
  } finally {
    console.error = originalConsoleError;
  }

  assert.deepEqual(attemptedShopIds, [101, 102, 103]);
  assert.deepEqual(purgedShopIds, [102, 103]);
  assert.ok(loggedErrors.some((line) => line.includes("Stale secondary stock could not be dropped")));
  assert.ok(loggedErrors.some((line) => line.includes("Dropped 2 stale secondary warehouse stock row(s)")));
});
