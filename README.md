# shopify-eu-epr-csv-checker

A zero-dependency, 100% offline Node.js script that fixes the hidden blank-country pitfall in Shopify's native `orders_export.csv` and summarizes your EU-27 fulfilled order & shipped unit (UVC) counts for **Germany ZSVR LUCID** and **France CITEO** packaging EPR reporting.

## Why this exists

When you export orders from Shopify Admin (`Orders -> Export -> CSV for Excel`), Shopify only populates `Shipping Country`, `Fulfillment Status`, and `Created at` on the **first row** of a multi-item order. Rows 2, 3+ leave those columns blank:

```csv
Name,Financial Status,Fulfillment Status,Shipping Country,Lineitem quantity,Lineitem sku
#1001,paid,fulfilled,DE,1,CANDLE-200G
#1001,,,,2,REFILL-POUCH
#1001,,,,1,MATCHES-BOX
```

If you filter `Shipping Country = DE` or `FR` directly in Excel or Google Sheets, you quietly drop rows 2 and 3—typically **under-reporting 20%–40% of primary product packaging weight** for Germany LUCID or under-counting France CITEO UVC units.

## What the script does

- **Zero dependencies & 100% offline** — pure Node.js ESM (`node >= 18`). No packages to install, no network calls.
- **Zero buyer PII** — never reads or prints customer names, emails, or street addresses.
- **Forward-Fills blank rows by Order `Name`** — rescues every multi-item line and reports exactly how many units would have been dropped by a naive spreadsheet filter.
- **Uses physical dispatch rules** — keeps `fulfilled` / `partial` orders with `Lineitem requires shipping = true` (including parcels refunded after dispatch, because the physical box still entered the destination waste stream), and excludes digital goods and unfulfilled orders.
- **Flags DE LUCID & FR CITEO thresholds** — highlights Germany's 0 kg threshold from parcel #1 and checks whether your France annual unit count is under or over CITEO's `<10,000 UVC` simplified flat-fee ceiling.

## Quick start

```bash
git clone https://github.com/ww1049282751/shopify-eu-epr-csv-checker.git
cd shopify-eu-epr-csv-checker

# Try on the included sample CSV
node check-shopify-eu-epr.mjs sample-orders-export.csv

# Run on your own Shopify orders_export.csv (optionally filter by calendar year)
node check-shopify-eu-epr.mjs /path/to/orders_export.csv --year 2026

# Output machine-readable JSON
node check-shopify-eu-epr.mjs /path/to/orders_export.csv --year 2026 --json
```

### Example output

```text
=== Shopify EU-27 Packaging EPR CSV Check (100% Offline, Zero PII) ===
Rows scanned: 10 | Forward-filled blank country rows: 4 | Units rescued from blank rows: 5
EU-27 covered: 3 countries | Fulfilled EU orders: 4 | Shipped EU units: 12
Refunded-but-shipped rows retained (physical packaging still entered waste stream): 1

Country        | Orders | Shipped Units | Units Rescued (Blank Rows)
---------------+--------+---------------+---------------------------
DE Germany     |      2 |             6 |                          3
AT Austria     |      1 |             1 |                          0
FR France      |      1 |             5 |                          2

-> [DE] Germany ZSVR LUCID: 0 kg threshold applies from parcel #1 (Dec 31 planned forecast deadline).
-> [FR] France CITEO: 5 UVC -> <10,000 UVC (eligible for CITEO Simplified Flat-Fee tier).
```

## Prefer a zero-install browser version?

If you (or your compliance advisor / agency clients) prefer drag-and-drop without running a terminal command, you can run the same 100% browser-local Web Worker check—plus baseline paper/plastic kg estimates and a draft English EU PPWR Annex VIII Declaration of Conformity preview—with zero CSV uploads:

- **Free Offline Web Checker**: [tareledger.crisplo.com/free-eu-packaging-check](https://tareledger.crisplo.com/free-eu-packaging-check)
- **Step-by-step Year-End Filing Guides**:
  - [Fixing Shopify `orders_export.csv` for Dec 31 Germany LUCID](https://tareledger.crisplo.com/guides/shopify-orders-csv-de-lucid-packaging-weight-fix)
  - [France CITEO EPR Under 10,000 UVC Guide for Shopify Stores](https://tareledger.crisplo.com/guides/france-citeo-epr-under-10000-uvc-shopify-guide)
  - [EU PPWR Annex VIII Declaration of Conformity (24-Language Checklist)](https://tareledger.crisplo.com/guides/eu-ppwr-annex-viii-declaration-of-conformity-shopify)

## Run tests

```bash
npm test
```

## License

MIT — provided as-is for practical data verification; not legal or tax advice.
