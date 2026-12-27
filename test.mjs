import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeShopifyOrdersCsv } from './check-shopify-eu-epr.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCsv = fs.readFileSync(path.join(__dirname, 'sample-orders-export.csv'), 'utf8');

test('forward-fills blank Shipping Country rows, retains refunded-but-shipped, excludes digital & unfulfilled', () => {
  const report = analyzeShopifyOrdersCsv(sampleCsv, { year: 2026 });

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

  const fr = report.countries.find((c) => c.countryCode === 'FR');
  assert.equal(fr.fulfilledOrders, 1);
  assert.equal(fr.shippedUnits, 5);
  assert.equal(fr.recoveredBlankRowUnits, 2);
});
