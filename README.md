# shopify-eu-epr-csv-checker

A zero-dependency, 100% offline Node.js CLI to audit EU-27 packaging EPR orders from **Shopify, WooCommerce, and Amazon EU** CSV/TSV exports—fixing blank multi-item `Shipping Country` rows via Forward-Fill, verifying **Germany ZSVR LUCID** & **France CITEO `<10,000 UVC`**, and checking the **Dec 26, 2026 Reg. (EU) 2026/2859 1-tonne Authorised Representative (AR)** threshold.

## What's new in `v0.2.0`

- **Multi-platform local CSV/TSV detection**: Auto-detects **Shopify** (`orders_export.csv`), **WooCommerce** (including European semicolon `;` exports), **Amazon EU Seller Central** TSV/CSV reports, and **Amazon EU VAT Transaction Reports** (`TRANSACTION_EVENT_ID` / `ARRIVAL_COUNTRY`).
- **Dec 26, 2026 `Reg. (EU) 2026/2859` 1-tonne Authorised Representative (AR) check**:
  - `--seller-base non-eu` (default): Flags **zero 1-tonne exemption** for non-EU established sellers (US / UK / CN / etc.) from parcel #1 per destination Member State.
  - `--seller-base eu`: Evaluates per-country annual packaging weight estimates against the **1,000 kg (1 tonne)** cross-border AR trigger (with an 800 kg early-warning band).
- **Configurable baseline weight model**: Pass `--grams-per-unit` and `--parcel-grams` to estimate per-country kg alongside rescued multi-item units.

## Why this exists

When you export orders from Shopify Admin (`Orders -> Export -> CSV for Excel`) or multi-line WooCommerce exports, only the **first row** of a multi-item order contains `Shipping Country`, `Fulfillment Status`, and `Created at`. Rows 2, 3+ leave those columns blank:

```csv
Name,Financial Status,Fulfillment Status,Shipping Country,Lineitem quantity,Lineitem sku
#1001,paid,fulfilled,DE,1,CANDLE-200G
#1001,,,,2,REFILL-POUCH
#1001,,,,1,MATCHES-BOX
```

If you filter `Shipping Country = DE` or `FR` directly in Excel or Google Sheets, you quietly drop rows 2 and 3—typically **under-reporting 20%–40% of primary product packaging weight** for Germany LUCID or under-counting France CITEO UVC units.

## Key guarantees

- **Zero dependencies & 100% offline** — pure Node.js ESM (`node >= 18`). No packages to install, no network calls.
- **Zero buyer PII** — never reads or prints customer names, emails, phone numbers, or street addresses.
- **Physical dispatch rules** — retains shipped orders even if refunded later (physical packaging still entered the EU waste stream) while excluding unfulfilled, cancelled, and digital/virtual items.

## Quick start

```bash
git clone https://github.com/ww1049282751/shopify-eu-epr-csv-checker.git
cd shopify-eu-epr-csv-checker

# 1) Shopify sample CSV
node check-shopify-eu-epr.mjs sample-orders-export.csv

# 2) WooCommerce semicolon CSV sample (EU-established seller 1-tonne AR check)
node check-shopify-eu-epr.mjs samples/woocommerce-eu-orders.csv --seller-base eu

# 3) Amazon EU Seller Central TSV sample
node check-shopify-eu-epr.mjs samples/amazon-eu-orders.tsv --year 2026

# 4) Custom packaging weight model + machine-readable JSON output
node check-shopify-eu-epr.mjs /path/to/orders.csv --year 2026 --seller-base non-eu --grams-per-unit 160 --parcel-grams 110 --json
```

### Example output (`v0.2.0`)

```text
=== EU-27 Packaging EPR & Reg. 2026/2859 AR Check v0.2.0 (100% Offline, Zero PII) ===
Platform detected: shopify (delimiter: ,) | Seller base: non-eu | Weight model: 180g/unit + 120g/parcel
Rows scanned: 10 | Forward-filled blank country rows: 4 | Units rescued from blank rows: 5
EU-27 covered: 3 countries | Fulfilled EU orders: 4 | Shipped EU units: 12 | Est. packaging: 2.640 kg
Refunded-but-shipped rows retained (physical packaging still entered waste stream): 1

Country        | Orders | Units | Rescued | Est. kg | Reg. 2026/2859 AR Status
---------------+--------+-------+---------+---------+----------------------------------
DE Germany     |      2 |     6 |       3 |   1.320 | AR REQUIRED (non-EU: 0 kg exemp.)
AT Austria     |      1 |     1 |       0 |   0.300 | AR REQUIRED (non-EU: 0 kg exemp.)
FR France      |      1 |     5 |       2 |   1.020 | AR REQUIRED (non-EU: 0 kg exemp.)

-> [DE] Germany ZSVR LUCID: 0 kg threshold applies from parcel #1 (reconcile LUCID & Dual System to 0.001 kg).
-> [FR] France CITEO: 5 UVC -> <10,000 UVC (eligible for CITEO Simplified Flat-Fee tier).
-> [Reg. (EU) 2026/2859 · effective 2026-12-26] Non-EU sellers receive ZERO 1-tonne Authorised Representative exemption (DE, AT, FR).
```

## Browser-local tools, interactive calculator & WooCommerce plugin (TareLedger)

If you (or your compliance advisor / agency clients) prefer zero-install browser tools (supporting CSV, semicolon-CSV, TSV and Excel `.xlsx` with zero file uploads, 97/129/EC weight breakdowns, and 24-language PPWR Annex VIII Declaration of Conformity previews):

- **Free Offline Web Checker (English)**: [tareledger.crisplo.com/free-eu-packaging-check](https://tareledger.crisplo.com/free-eu-packaging-check)
- **2026–2027 EU-27 EPR & 1-Tonne AR Interactive Calculator**: [tareledger.crisplo.com/eu-epr-calculator](https://tareledger.crisplo.com/eu-epr-calculator)
- **TareLedger for WooCommerce (Zero-PII WordPress Plugin · Early Access)**: [tareledger.crisplo.com/woocommerce](https://tareledger.crisplo.com/woocommerce)

### Native European language checkers (100% browser-local)

- **Deutsch (DE / AT / CH · ZSVR LUCID & VerpackG)**: [tareledger.crisplo.com/de/lucid-verpackung-check](https://tareledger.crisplo.com/de/lucid-verpackung-check)
- **Français (FR / BE · CITEO `<10 000 UVC` & Loi AGEC)**: [tareledger.crisplo.com/fr/citeo-emballage-check](https://tareledger.crisplo.com/fr/citeo-emballage-check)
- **Español (ES · Real Decreto 1055/2022 & Ecoembes / MITECO)**: [tareledger.crisplo.com/es/epr-envases-check](https://tareledger.crisplo.com/es/epr-envases-check)
- **Italiano (IT · CONAI & D.Lgs. 116/2020 97/129/CE)**: [tareledger.crisplo.com/it/conai-imballaggi-check](https://tareledger.crisplo.com/it/conai-imballaggi-check)
- **简体中文（中国跨境卖家 EU-27 / PPWR 专版）**: [tareledger.crisplo.com/cn-ppwr-check](https://tareledger.crisplo.com/cn-ppwr-check)

### Practical filing guides

- [Dec 26 Reg. (EU) 2026/2859 1-Tonne AR Exemption & Feb 12 PPWR Guide](https://tareledger.crisplo.com/guides/eu-ppwr-regulation-2026-2859-1-tonne-ar-exemption-shopify)
- [Fixing Shopify `orders_export.csv` for Germany LUCID Packaging Weight](https://tareledger.crisplo.com/guides/shopify-orders-csv-de-lucid-packaging-weight-fix)
- [France CITEO EPR Under 10,000 UVC Guide for Shopify Stores](https://tareledger.crisplo.com/guides/france-citeo-epr-under-10000-uvc-shopify-guide)
- [EU PPWR Annex VIII Declaration of Conformity (24-Language Checklist)](https://tareledger.crisplo.com/guides/eu-ppwr-annex-viii-declaration-of-conformity-shopify)

## Run tests

```bash
npm test
```

## License

MIT — provided as-is for practical operational pre-checks; not legal or tax advice.
