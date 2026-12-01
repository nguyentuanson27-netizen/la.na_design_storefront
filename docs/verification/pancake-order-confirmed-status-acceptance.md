# Pancake confirmed initial status (`status: 1`) — API contract & acceptance evidence

- **PR:** #290 (`feat(pancake): send website orders with confirmed POS status (status: 1)`)
- **Date:** 2026-12-01
- **Authorized test shop:** `715077776` (operator-approved sandbox/test shop; production shop `4741464` was not modified). No API key or customer PII is recorded here.

## 1. API contract evidence for `status`

Two independent sources establish the request/read-back semantics of `status: 1`:

1. **Checked-in fingerprinted OpenAPI schema evidence (`docs/integrations/pancake-order-status-contract-observed.json`):**
   - Source fingerprint: SHA-256 `44916312beb9f6d23ec96ac2ef4cf6428274ca024708f23afd19794ecddba81f` (`2,774,602` bytes, OpenAPI `3.1.0`, server `https://pos.pages.fm/api/v1`).
   - Verified numeric `status` enum: `[0, 17, 11, 12, 13, 20, 1, 8, 9, 2, 3, 16, 4, 15, 5, 6, 7]`.
2. **Official Pancake POS OpenAPI schema (`https://docs.pancake.biz/pos/api/openapi.json?lang=en` & `?lang=vi`, inspected 2026-12-01):**
   - `POST /shops/{SHOP_ID}/orders` request body explicitly defines `status` as `integer` with the same enum `[0, 17, 11, 12, 13, 20, 1, 8, 9, 2, 3, 16, 4, 15, 5, 6, 7]`.
   - Index 6 (`status: 1`) has English description `"Confirmed"`, Vietnamese `"Đã xác nhận"`, and internal `status_name: "submitted"`.
   - `0` is `"New"` / `"Mới"` (`new`), `17` is `"Waiting for confirmation"` / `"Chờ xác nhận"` (`wait_submit`), `7` is `"Deleted recently"` (`cancelOrder`).

## 2. Live API read-back & inventory lifecycle acceptance (shop `715077776`, 2026-12-01)

Every live write used `buildPancakeCreateOrderRequest` (`status: 1`) and `createPancakeOrderGateway` (`createOrder`, `readOrder`, `fetchOrderStatus`, `cancelOrder`) and was immediately canceled (`status: 7`) after verification (`noOrderMayBeOpen: true`).

### A. Production acceptance suites re-run with `status: 1`

1. **Gift & Quantity Adapter Acceptance** (`pnpm pancake:gift-quantity:adapter`, `runId: 441a6744`, composite SKU `SQ069S`, variation `9e7a1103-6e08-4580-be46-41678726f1dd`, initial stock `5`):
   - `ADAPTER_TIER_SPLIT_PAID` (POS `#12`): lines `2 × 100.001đ + 1 × 90.001đ` → read-back `status: 1`, `total_price: 290003`, `verdictWhileOpen: "MATCH"`, canceled to `status: 7` → **`PASS`**.
   - `ADAPTER_PAID_PLUS_GIFT_SAME_VARIATION` (POS `#13`): lines `1 × 99.000đ + 1 × 1.000đ` → read-back `status: 1`, `total_price: 100000`, `verdictWhileOpen: "MATCH"`, canceled to `status: 7` → **`PASS`**.
2. **Voucher v1 Exact-Money Acceptance** (`pnpm pancake:voucher:accept`, `runId: a9607376`, SKU `SQ069S`, variation `9e7a1103-6e08-4580-be46-41678726f1dd`):
   - `F1_SPLIT_ONE_LINE` (POS `#14`): read-back `statusWhileOpen: 1`, `total_price: 290000`, `verdictWhileOpen: "MATCH"`, `statusAfterCancel: 7` → **`PASS`**.
   - `F2_SAME_VARIATION_TWO_LINES` (POS `#15`): read-back `statusWhileOpen: 1`, `total_price: 550000`, `verdictWhileOpen: "MATCH"`, `statusAfterCancel: 7` → **`PASS`**.
   - `F3_VOUCHER_THEN_GIFT_OFFSET` (POS `#16`): read-back `statusWhileOpen: 1`, `total_price: 570000`, `verdictWhileOpen: "MATCH"`, `statusAfterCancel: 7` → **`PASS`**.
   - `F4_TINY_PRICES` (POS `#17`): read-back `statusWhileOpen: 1`, `total_price: 4`, `verdictWhileOpen: "MATCH"`, `statusAfterCancel: 7` → **`PASS`**.

### B. Targeted live lifecycle scenarios (shop `715077776`, orders `#18`–`#22`)

| Scenario | POS Order | Read-back Status / `status_name` | `status_history` | Stock BEFORE (`remain`/`actual`) | Stock AFTER CREATE (`status: 1`) & Sync (`sellableStock`) | Stock AFTER CANCEL (`status: 7`) | Notes |
|---|---|---|---|---|---|---|---|
| COD regular (`V36-S`, qty `1`) | `#18` | `1` / `submitted` | `[null→0, 0→1]` | `2 / 2` | `1 / 2` (sync `sellableStock: 1`) | `2 / 2` | Atomic create + immediate reservation decrement |
| `BANK_TRANSFER` (`V36-S`, qty `1`) | `#19` | `1` / `submitted` | `[null→0, 0→1]` | `2 / 2` | `1 / 2` (sync `sellableStock: 1`) | `2 / 2` | Note `[CHUYỂN KHOẢN - chờ thanh toán] [ORDER:TEST-PR290-BT] ...` preserved verbatim; Pancake `GET` still computes `cod: 529000` when no payment transaction is attached (existing Pancake POS behavior; `cod: 0` was sent) |
| Composite (`SQ069S`, qty `1`) | `#20` | `1` / `submitted` | `[null→0, 0→1]` | Parent `5 / 5`, `SQ069-AO-S` `5 / 5`, `SQ069-QUAN-S` `5 / 5` | All 3: `4 / 5` (sync `sellableStock: 4`) | All 3: `5 / 5` | Parent and both components decremented & restored identically |
| Oversell / Preorder negative (`V36-S`, stock `2`, qty `3`) | `#21` | `1` / `submitted` | `[null→0, 0→1]` | `2 / 2` | `-1 / 2` (sync `sellableStock: -1`) | `2 / 2` | POS accepts `status: 1` below zero |
| Zero-stock Preorder (`SV3354-S`, stock `0`, qty `1`) | `#22` | `1` / `submitted` | `[null→0, 0→1]` | `0 / 0` | `-1 / 0` | `0 / 0` | POS accepts `status: 1` starting at `0` |

## 3. Website reservation & catalog-sync compatibility

- **No double-deduct / no lost reservation:** Both `status: 0` and `status: 1` immediately decrement Pancake's `remain_quantity` by the ordered quantity (verified above via `V36-S`, `SQ069S` components, and `SV3354-S`) while leaving `actual_remain_quantity` untouched until fulfillment.
- Because `syncPancakeCatalog()` (`src/commerce/catalog-sync.ts`) captures `syncedAt` **before** fetching Pancake variations and `handOffMirroredCapacity()` (`src/commerce/capacity-handoff.ts`) retires a `COMMITTED` local hold (`VariantCapacityReservation`) only when `syncedAt > committedAt`, the website still avoids double-deduction and lost holds unchanged.
- **No false cancel / drift on read-back:** `isPancakeOrderCancelledStatus()` (`src/integrations/pancake/order-readback.ts`) treats only `[6, 7]` as cancelled; `status: 1` passes `compareOrderReadBack` (`MATCH`) for voucher and gift-quantity benefit orders.
- **Reconciliation & preorder snapshot:** `pancake-order-status-reconciliation.ts` stores `pancakeStatus: 1` verbatim without inventing a `LocalOrderState` transition; `createPreorderSnapshotAtConfirmation()` freezes I7 preorder state locally before external status changes.

## 4. Boundaries of what was and was not verified

- **Verified live against shop `715077776`:** Single-POST `status: 1` persistence, read-back (`1` and cancel `7`), stock `remain_quantity` / `actual_remain_quantity` lifecycle across create/catalog-read/cancel, composite parent+component stock, zero-stock & negative-stock preorder orders, `BANK_TRANSFER` note preservation, `pancake:gift-quantity:adapter` (2/2 PASS), and `pancake:voucher:accept` (4/4 PASS).
- **Verified offline via automated tests & code review:** `buildPancakeCreateOrderRequest` mapper tests (`tests/integrations/pancake-order-create.test.ts`), gateway tests (`tests/integrations/pancake-order-gateway.test.ts`), and full `createPancakeOrderSubmissionService` submission tests with mocked Prisma (`tests/domain/pancake-order-submit-selling-modes.test.ts`), including `BANK_TRANSFER` (`status: 1`, `cod: 0`, preserved `[CHUYỂN KHOẢN - chờ thanh toán]` note).
- **Not run locally (deferred to GitHub CI):** `tests/database/*.test.ts` (including `pancake-order-submit.test.ts` and `syncSnapshot` DB transaction tests), because local PostgreSQL is not running and `.env.test.local` is absent locally.
- **Production flag note:** `BANK_TRANSFER_ENABLED` remains off by default (`docs/integrations/bank-transfer.md`). Observe live `cod` behavior in the POS UI when closing bank-transfer gate 2 if needed; this PR leaves payment logic untouched.
