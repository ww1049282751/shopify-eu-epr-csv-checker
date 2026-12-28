import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeEuEprOrdersCsv, analyzeShopifyOrdersCsv } from './check-shopify-eu-epr.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCsv = fs.readFileSync(path.join(__dirname, 'sample-orders-export.csv'), 'utf8');
const wooSampleCsv = fs.readFileSync(path.join(__dirname, 'samples/woocommerce-eu-orders.csv'), 'utf8');
const amazonSampleTsv = fs.readFileSync(path.join(__dirname, 'samples/amazon-eu-orders.tsv'), 'utf8');

test('v0.1.0 compatibility: Shopify CSV forward-fills blank Shipping Country rows, retains refunded-but-shipped, excludes digital & unfulfilled', () => {
  const report = analyzeShopifyOrdersCsv(sampleCsv, { year: 2026 });

  assert.equal(report.version, '0.2.0');
  assert.equal(report.platform, 'shopify');
  assert.equal(report.summary.coveredEuCountries, 3);
  assert.equal(report.summary.totalEuOrders, 4);
  assert.equal(report.summary.totalEuUnits, 12);
  assert.equal(report.summary.germanyLucidRequired, true);
  assert.equal(report.summary.franceUvc, 5);
  assert.equal(report.summary.franceCiteoStatus, 'under_10000_uvc_simplified');

  assert.equal(report.diagnostics.forwardFilledRows, 4);
  assert.equal(report.diagnostics.naiveFilterDroppedEuUnits, 5);
  assert.equal(report.diagnostics.refundedButFulfilledRows, 1);
  assert.equal(report.diagnostics.excludedUnfulfilled, 1);
  assert.equal(report.diagnostics.excludedNonPhysical, 1);
  assert.equal(report.diagnostics.nonEuFulfilledOrders, 1);

  const de = report.countries.find((c) => c.countryCode === 'DE');
  assert.equal(de.fulfilledOrders, 2);
  assert.equal(de.shippedUnits, 6);
  assert.equal(de.recoveredBlankRowUnits, 3);
  assert.equal(de.arStatus, 'required_non_eu_zero_exemption');

  const fr = report.countries.find((c) => c.countryCode === 'FR');
  assert.equal(fr.fulfilledOrders, 1);
  assert.equal(fr.shippedUnits, 5);
  assert.equal(fr.recoveredBlankRowUnits, 2);
});

test('v0.2.0 multi-platform: WooCommerce semicolon CSV auto-detection, forward-fill, refunded retention & zero PII', () => {
  const report = analyzeEuEprOrdersCsv(wooSampleCsv, { year: 2026 });
  assert.equal(report.platform, 'woocommerce');
  assert.equal(report.diagnostics.delimiter, ';');
  assert.equal(report.diagnostics.forwardFilledRows, 1);
  assert.equal(report.diagnostics.naiveFilterDroppedEuUnits, 3);
  assert.equal(report.diagnostics.refundedButFulfilledRows, 1);
  assert.equal(report.diagnostics.excludedUnfulfilled, 1);
  assert.equal(report.diagnostics.nonEuFulfilledOrders, 1);
  assert.equal(report.summary.coveredEuCountries, 3);
  assert.equal(report.summary.totalEuOrders, 3);
  assert.equal(report.summary.totalEuUnits, 10);

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('buyer-de@example.invalid'), 'must never leak buyer email');
});

test('v0.2.0 multi-platform: Amazon EU Seller Central TSV & EU VAT Transaction CSV', () => {
  const tsvReport = analyzeEuEprOrdersCsv(amazonSampleTsv, { year: 2026 });
  assert.equal(tsvReport.platform, 'amazon_seller_central');
  assert.equal(tsvReport.diagnostics.delimiter, 'TAB');
  assert.equal(tsvReport.summary.coveredEuCountries, 3);
  assert.equal(tsvReport.summary.totalEuOrders, 3);
  assert.equal(tsvReport.summary.totalEuUnits, 9);
  assert.equal(tsvReport.diagnostics.excludedUnfulfilled, 2);
  assert.equal(tsvReport.diagnostics.nonEuFulfilledOrders, 1);
  assert.ok(!JSON.stringify(tsvReport).includes('amz-de@example.invalid'));

  const vatCsv = [
    'TRANSACTION_EVENT_ID,TRANSACTION_TYPE,TAX_CALCULATION_DATE,SELLER_SKU,QTY,ARRIVAL_COUNTRY',
    '404-111-222,SALE,2026-05-01,SKU-1,2,DE',
    '404-111-333,REFUND,2026-05-02,SKU-1,1,DE',
    '404-111-444,SALE,2026-05-03,SKU-2,4,ES',
  ].join('\n');
  const vatReport = analyzeEuEprOrdersCsv(vatCsv, { year: 2026 });
  assert.equal(vatReport.platform, 'amazon_eu_vat');
  assert.equal(vatReport.summary.totalEuOrders, 2);
  assert.equal(vatReport.summary.totalEuUnits, 6);
  assert.equal(vatReport.diagnostics.excludedUnfulfilled, 1);
});

test('v0.2.0 Reg. (EU) 2026/2859 (Dec 26, 2026) 1-tonne Authorised Representative check: non-EU vs EU seller', () => {
  const highVolCsv = [
    'Name,Fulfillment Status,Shipping Country,Lineitem quantity,Lineitem requires shipping,Created at',
    '#9001,fulfilled,DE,6000,true,2026-04-01',
    '#9002,fulfilled,FR,4600,true,2026-04-02',
    '#9003,fulfilled,IT,100,true,2026-04-03',
  ].join('\n');

  // Non-EU seller: zero exemption across all 3 EU countries even for 100 units to IT
  const nonEu = analyzeEuEprOrdersCsv(highVolCsv, { sellerBase: 'non-eu', gramsPerUnit: 180, parcelGrams: 120 });
  assert.equal(nonEu.arThresholdCheck.effectiveDate, '2026-12-26');
  assert.equal(nonEu.arThresholdCheck.arRequiredCount, 3);
  assert.deepEqual(nonEu.arThresholdCheck.arRequiredCountries.sort(), ['DE', 'FR', 'IT']);

  // EU seller: DE >= 1,000 kg (1,080.12 kg -> required), FR = 828.12 kg (warning >= 800 kg), IT = 18.12 kg (below 1 t)
  const eu = analyzeEuEprOrdersCsv(highVolCsv, { sellerBase: 'eu', gramsPerUnit: 180, parcelGrams: 120 });
  assert.equal(eu.arThresholdCheck.arRequiredCount, 1);
  assert.deepEqual(eu.arThresholdCheck.arRequiredCountries, ['DE']);
  assert.deepEqual(eu.arThresholdCheck.arWarningCountries, ['FR']);
  assert.equal(eu.countries.find((c) => c.countryCode === 'DE').arStatus, 'required_over_1t');
  assert.equal(eu.countries.find((c) => c.countryCode === 'FR').arStatus, 'warning_near_1t');
  assert.equal(eu.countries.find((c) => c.countryCode === 'IT').arStatus, 'below_1t_keep_ledger');
});

test('CLI execution works offline for --json and table modes', () => {
  const jsonOut = execFileSync(
    process.execPath,
    [path.join(__dirname, 'check-shopify-eu-epr.mjs'), path.join(__dirname, 'samples/woocommerce-eu-orders.csv'), '--seller-base', 'eu', '--json'],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.platform, 'woocommerce');
  assert.equal(parsed.arThresholdCheck.sellerBase, 'eu');
  assert.equal(parsed.arThresholdCheck.arRequiredCount, 0);
});
