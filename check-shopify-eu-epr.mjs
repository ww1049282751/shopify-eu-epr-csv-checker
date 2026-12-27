#!/usr/bin/env node
/**
 * shopify-eu-epr-csv-checker
 * Zero-dependency offline CLI to fix Shopify orders_export.csv blank Shipping Country
 * rows on multi-item orders and summarize EU-27 order/unit counts for DE LUCID & FR CITEO.
 *
 * 100% local processing — never reads or outputs buyer names, emails, or street addresses.
 */

import fs from 'node:fs';
import path from 'node:path';

export const EU27_COUNTRIES = {
  AT: 'Austria',
  BE: 'Belgium',
  BG: 'Bulgaria',
  HR: 'Croatia',
  CY: 'Cyprus',
  CZ: 'Czechia',
  DK: 'Denmark',
  EE: 'Estonia',
  FI: 'Finland',
  FR: 'France',
  DE: 'Germany',
  GR: 'Greece',
  HU: 'Hungary',
  IE: 'Ireland',
  IT: 'Italy',
  LV: 'Latvia',
  LT: 'Lithuania',
  LU: 'Luxembourg',
  MT: 'Malta',
  NL: 'Netherlands',
  PL: 'Poland',
  PT: 'Portugal',
  RO: 'Romania',
  SK: 'Slovakia',
  SI: 'Slovenia',
  ES: 'Spain',
  SE: 'Sweden',
};

const REQUIRED_COLUMNS = [
  'Name',
  'Fulfillment Status',
  'Shipping Country',
  'Lineitem quantity',
];

/**
 * RFC-4180 compliant CSV parser (handles quoted commas, escaped quotes, CRLF/LF, UTF-8 BOM).
 */
export function parseCsv(text) {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function extractCalendarYear(createdAt) {
  const match = String(createdAt || '').trim().match(/^(\d{4})-\d{2}-\d{2}/);
  return match ? Number(match[1]) : null;
}

export function analyzeShopifyOrdersCsv(csvText, options = {}) {
  const yearFilter = options.year ? Number(options.year) : null;
  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    throw new Error('CSV file is empty.');
  }

  const headers = rows[0].map((h) => h.trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));

  const missing = REQUIRED_COLUMNS.filter((col) => idx[col] === undefined);
  if (missing.length > 0) {
    throw new Error(`Missing required Shopify Orders CSV column(s): ${missing.join(', ')}`);
  }

  const hasReqShip = idx['Lineitem requires shipping'] !== undefined;
  const hasFinancial = idx['Financial Status'] !== undefined;
  const hasCreatedAt = idx['Created at'] !== undefined;

  let prevOrderName = '';
  let prevCountry = '';
  let prevFulfillment = '';
  let prevFinancial = '';
  let prevCreatedAt = '';

  const diagnostics = {
    totalRows: rows.length - 1,
    forwardFilledRows: 0,
    excludedUnfulfilled: 0,
    excludedNonPhysical: 0,
    excludedByYear: 0,
    refundedButFulfilledRows: 0,
    nonEuFulfilledOrders: 0,
    naiveFilterDroppedEuUnits: 0,
  };

  const countryMap = new Map();
  const nonEuOrders = new Set();

  for (let r = 1; r < rows.length; r += 1) {
    const cols = rows[r];
    const orderName = (cols[idx['Name']] || '').trim();
    if (!orderName) continue;

    let rawCountry = (cols[idx['Shipping Country']] || '').trim().toUpperCase();
    let fulfillment = (cols[idx['Fulfillment Status']] || '').trim().toLowerCase();
    let financial = hasFinancial ? (cols[idx['Financial Status']] || '').trim().toLowerCase() : '';
    let createdAt = hasCreatedAt ? (cols[idx['Created at']] || '').trim() : '';

    const wasCountryBlank = rawCountry === '';
    if (orderName === prevOrderName) {
      if (!rawCountry && prevCountry) {
        rawCountry = prevCountry;
        diagnostics.forwardFilledRows += 1;
      }
      if (!fulfillment && prevFulfillment) fulfillment = prevFulfillment;
      if (!financial && prevFinancial) financial = prevFinancial;
      if (!createdAt && prevCreatedAt) createdAt = prevCreatedAt;
    } else {
      prevOrderName = orderName;
      prevCountry = rawCountry;
      prevFulfillment = fulfillment;
      prevFinancial = financial;
      prevCreatedAt = createdAt;
    }

    if (yearFilter !== null) {
      const rowYear = extractCalendarYear(createdAt);
      if (rowYear !== yearFilter) {
        diagnostics.excludedByYear += 1;
        continue;
      }
    }

    if (fulfillment !== 'fulfilled' && fulfillment !== 'partial') {
      diagnostics.excludedUnfulfilled += 1;
      continue;
    }

    if (hasReqShip) {
      const reqShipVal = (cols[idx['Lineitem requires shipping']] || '').trim().toLowerCase();
      if (reqShipVal === 'false' || reqShipVal === '0' || reqShipVal === 'no') {
        diagnostics.excludedNonPhysical += 1;
        continue;
      }
    }

    const qty = Math.max(0, Number.parseInt(cols[idx['Lineitem quantity']] || '0', 10) || 0);
    if (qty === 0) continue;

    if (!EU27_COUNTRIES[rawCountry]) {
      nonEuOrders.add(orderName);
      continue;
    }

    if (financial.includes('refund')) {
      diagnostics.refundedButFulfilledRows += 1;
    }
    if (wasCountryBlank) {
      diagnostics.naiveFilterDroppedEuUnits += qty;
    }

    let bucket = countryMap.get(rawCountry);
    if (!bucket) {
      bucket = {
        countryCode: rawCountry,
        countryName: EU27_COUNTRIES[rawCountry],
        orders: new Set(),
        units: 0,
        recoveredUnits: 0,
      };
      countryMap.set(rawCountry, bucket);
    }
    bucket.orders.add(orderName);
    bucket.units += qty;
    if (wasCountryBlank) bucket.recoveredUnits += qty;
  }

  diagnostics.nonEuFulfilledOrders = nonEuOrders.size;

  const countries = [...countryMap.values()]
    .map((b) => ({
      countryCode: b.countryCode,
      countryName: b.countryName,
      fulfilledOrders: b.orders.size,
      shippedUnits: b.units,
      recoveredBlankRowUnits: b.recoveredUnits,
    }))
    .sort((a, b) => b.fulfilledOrders - a.fulfilledOrders || a.countryCode.localeCompare(b.countryCode));

  const totalEuOrders = countries.reduce((s, c) => s + c.fulfilledOrders, 0);
  const totalEuUnits = countries.reduce((s, c) => s + c.shippedUnits, 0);
  const de = countries.find((c) => c.countryCode === 'DE') || null;
  const fr = countries.find((c) => c.countryCode === 'FR') || null;

  return {
    yearFilter,
    summary: {
      coveredEuCountries: countries.length,
      totalEuOrders,
      totalEuUnits,
      germanyLucidRequired: Boolean(de && de.fulfilledOrders > 0),
      franceCiteoStatus: !fr
        ? 'no_fr_shipments'
        : fr.shippedUnits < 10000
          ? 'under_10000_uvc_simplified'
          : 'over_10000_uvc_detailed',
      franceUvc: fr ? fr.shippedUnits : 0,
    },
    diagnostics,
    countries,
  };
}

function formatTable(report) {
  const lines = [];
  lines.push('');
  lines.push('=== Shopify EU-27 Packaging EPR CSV Check (100% Offline, Zero PII) ===');
  if (report.yearFilter) lines.push(`Year filter: ${report.yearFilter} (local calendar year from Created at)`);
  lines.push(
    `Rows scanned: ${report.diagnostics.totalRows} | Forward-filled blank country rows: ${report.diagnostics.forwardFilledRows} | Units rescued from blank rows: ${report.diagnostics.naiveFilterDroppedEuUnits}`,
  );
  lines.push(
    `EU-27 covered: ${report.summary.coveredEuCountries} countries | Fulfilled EU orders: ${report.summary.totalEuOrders} | Shipped EU units: ${report.summary.totalEuUnits}`,
  );
  if (report.diagnostics.refundedButFulfilledRows > 0) {
    lines.push(
      `Refunded-but-shipped rows retained (physical packaging still entered waste stream): ${report.diagnostics.refundedButFulfilledRows}`,
    );
  }
  lines.push('');
  lines.push('Country        | Orders | Shipped Units | Units Rescued (Blank Rows)');
  lines.push('---------------+--------+---------------+---------------------------');
  for (const c of report.countries) {
    const label = `${c.countryCode} ${c.countryName}`.padEnd(14, ' ');
    const orders = String(c.fulfilledOrders).padStart(6, ' ');
    const units = String(c.shippedUnits).padStart(13, ' ');
    const rescued = String(c.recoveredBlankRowUnits).padStart(26, ' ');
    lines.push(`${label} | ${orders} | ${units} | ${rescued}`);
  }
  lines.push('');
  if (report.summary.germanyLucidRequired) {
    lines.push('-> [DE] Germany ZSVR LUCID: 0 kg threshold applies from parcel #1 (Dec 31 planned forecast deadline).');
  }
  if (report.summary.franceUvc > 0) {
    const tier =
      report.summary.franceCiteoStatus === 'under_10000_uvc_simplified'
        ? '<10,000 UVC (eligible for CITEO Simplified Flat-Fee tier)'
        : '>=10,000 UVC (detailed per-SKU CITEO declaration required)';
    lines.push(`-> [FR] France CITEO: ${report.summary.franceUvc} UVC -> ${tier}.`);
  }
  lines.push('');
  lines.push('Need browser-local kg estimates or a draft EU PPWR Annex VIII DoC preview?');
  lines.push('Free offline web checker (no install, zero CSV upload): https://tareledger.crisplo.com/free-eu-packaging-check');
  lines.push('');
  return lines.join('\n');
}

function runCli(argv) {
  let filePath = '';
  let year = null;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node check-shopify-eu-epr.mjs <orders_export.csv> [--year 2026] [--json]');
      process.exit(0);
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--year' && argv[i + 1]) {
      year = Number(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('-') && !filePath) {
      filePath = arg;
    }
  }

  if (!filePath) {
    console.error('Error: please pass a Shopify orders_export.csv file path.');
    console.error('Example: node check-shopify-eu-epr.mjs sample-orders-export.csv');
    process.exit(1);
  }

  const absPath = path.resolve(process.cwd(), filePath);
  const csvText = fs.readFileSync(absPath, 'utf8');
  const report = analyzeShopifyOrdersCsv(csvText, { year });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isDirectRun) {
  runCli(process.argv.slice(2));
}
