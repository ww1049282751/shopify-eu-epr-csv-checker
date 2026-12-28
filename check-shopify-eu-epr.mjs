#!/usr/bin/env node
/**
 * shopify-eu-epr-csv-checker (v0.2.0)
 * Zero-dependency, 100% offline Node.js CLI to audit EU-27 packaging EPR orders from
 * Shopify, WooCommerce, and Amazon EU CSV/TSV exports, rescue multi-item blank Shipping Country
 * rows via Forward-Fill, check Germany LUCID / France CITEO <10,000 UVC, and evaluate the
 * Dec 26, 2026 Reg. (EU) 2026/2859 1-tonne Authorised Representative (AR) threshold.
 *
 * 100% local processing — never reads or outputs buyer names, emails, or street addresses.
 * Estimates are for operational pre-checks only; not legal or tax advice.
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

export const AR_REGULATION_2026_2859 = {
  regulation: 'Reg. (EU) 2026/2859',
  effectiveDate: '2026-12-26',
  euCrossBorderThresholdKg: 1000,
  euCrossBorderWarningKg: 800,
};

const DEFAULT_GRAMS_PER_UNIT = 180;
const DEFAULT_PARCEL_GRAMS = 120;

const COUNTRY_NAME_TO_ISO = Object.fromEntries(
  Object.entries(EU27_COUNTRIES).flatMap(([code, name]) => [
    [code, code],
    [name.toUpperCase(), code],
  ]),
);
Object.assign(COUNTRY_NAME_TO_ISO, {
  DEUTSCHLAND: 'DE',
  ALLEMAGNE: 'DE',
  ALEMANIA: 'DE',
  GERMANIA: 'DE',
  FRANKREICH: 'FR',
  FRANCIA: 'FR',
  ESPANA: 'ES',
  ESPAÑA: 'ES',
  SPANIEN: 'ES',
  ESPAGNE: 'ES',
  SPAGNA: 'ES',
  ITALIEN: 'IT',
  ITALIE: 'IT',
  ITALIA: 'IT',
  OESTERREICH: 'AT',
  ÖSTERREICH: 'AT',
  AUTRICHE: 'AT',
  NEDERLAND: 'NL',
  NIEDERLANDE: 'NL',
  BELGIQUE: 'BE',
  BELGIEN: 'BE',
  POLSKA: 'PL',
  POLEN: 'PL',
  SVERIGE: 'SE',
  SCHWEDEN: 'SE',
  'CZECH REPUBLIC': 'CZ',
});

/**
 * Detect delimiter (comma, semicolon, or tab) from the first header line outside quotes.
 */
export function detectDelimiter(text) {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let firstLine = '';
  let inQuotes = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && (ch === '\r' || ch === '\n')) {
      break;
    }
    firstLine += ch;
  }

  const counts = { ',': 0, ';': 0, '\t': 0 };
  inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && counts[ch] !== undefined) counts[ch] += 1;
  }

  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';'] && counts['\t'] > 0) return '\t';
  if (counts[';'] > counts[','] && counts[';'] > 0) return ';';
  return ',';
}

/**
 * RFC-4180 compliant CSV/TSV parser (handles quoted delimiters, escaped quotes, CRLF/LF, UTF-8 BOM).
 */
export function parseCsv(text, delimiter = detectDelimiter(text)) {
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
    } else if (ch === delimiter) {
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

function normHeader(h) {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

function findColumn(headers, aliases) {
  const normMap = new Map(headers.map((h, i) => [normHeader(h), i]));
  for (const alias of aliases) {
    const idx = normMap.get(normHeader(alias));
    if (idx !== undefined) return idx;
  }
  return -1;
}

function normalizeCountryCode(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  if (!clean) return '';
  if (EU27_COUNTRIES[clean]) return clean;
  return COUNTRY_NAME_TO_ISO[clean] || clean;
}

function extractCalendarYear(rawDate) {
  const str = String(rawDate || '').trim();
  const isoMatch = str.match(/^(\d{4})[-/]\d{1,2}[-/]\d{1,2}/);
  if (isoMatch) return Number(isoMatch[1]);
  const euMatch = str.match(/^\d{1,2}[./-]\d{1,2}[./-](\d{4})/);
  if (euMatch) return Number(euMatch[1]);
  return null;
}

function detectPlatformSchema(headers, requestedPlatform = 'auto') {
  const hasShopify =
    findColumn(headers, ['Name']) !== -1 &&
    findColumn(headers, ['Fulfillment Status']) !== -1 &&
    findColumn(headers, ['Shipping Country']) !== -1 &&
    findColumn(headers, ['Lineitem quantity']) !== -1;

  const hasAmazonSeller =
    findColumn(headers, ['amazon-order-id', 'amazon order id']) !== -1 &&
    findColumn(headers, ['ship-country', 'ship country']) !== -1;

  const hasAmazonVat =
    findColumn(headers, ['TRANSACTION_EVENT_ID']) !== -1 &&
    findColumn(headers, ['ARRIVAL_COUNTRY', 'SALE_ARRIVAL_COUNTRY']) !== -1;

  const hasWoo =
    findColumn(headers, ['Order Number', 'Order ID', 'Order #', 'Bestellnummer', 'Numéro de commande']) !== -1 &&
    findColumn(headers, [
      'Shipping Country Code',
      'Shipping Country',
      'Country Code (Shipping)',
      'Country (Shipping)',
      'Lieferland',
      'Pays de livraison',
    ]) !== -1;

  let platform = requestedPlatform;
  if (platform === 'auto') {
    if (hasShopify) platform = 'shopify';
    else if (hasAmazonSeller) platform = 'amazon_seller_central';
    else if (hasAmazonVat) platform = 'amazon_eu_vat';
    else if (hasWoo) platform = 'woocommerce';
    else platform = 'shopify';
  } else if (platform === 'amazon') {
    platform = hasAmazonVat && !hasAmazonSeller ? 'amazon_eu_vat' : 'amazon_seller_central';
  }

  if (platform === 'shopify') {
    return {
      platform: 'shopify',
      orderIdIdx: findColumn(headers, ['Name']),
      countryIdx: findColumn(headers, ['Shipping Country']),
      qtyIdx: findColumn(headers, ['Lineitem quantity']),
      statusIdx: findColumn(headers, ['Fulfillment Status']),
      financialIdx: findColumn(headers, ['Financial Status']),
      reqShipIdx: findColumn(headers, ['Lineitem requires shipping']),
      dateIdx: findColumn(headers, ['Created at']),
      missingLabels: [
        ['Name', findColumn(headers, ['Name'])],
        ['Fulfillment Status', findColumn(headers, ['Fulfillment Status'])],
        ['Shipping Country', findColumn(headers, ['Shipping Country'])],
        ['Lineitem quantity', findColumn(headers, ['Lineitem quantity'])],
      ]
        .filter(([, i]) => i === -1)
        .map(([label]) => label),
    };
  }

  if (platform === 'amazon_eu_vat') {
    const orderIdIdx = findColumn(headers, ['TRANSACTION_EVENT_ID', 'ACTIVITY_TRANSACTION_ID']);
    const countryIdx = findColumn(headers, ['ARRIVAL_COUNTRY', 'SALE_ARRIVAL_COUNTRY']);
    const qtyIdx = findColumn(headers, ['QTY', 'QUANTITY']);
    const statusIdx = findColumn(headers, ['TRANSACTION_TYPE']);
    const dateIdx = findColumn(headers, ['TAX_CALCULATION_DATE', 'TRANSACTION_COMPLETE_DATE', 'ACTIVITY_PERIOD']);
    return {
      platform: 'amazon_eu_vat',
      orderIdIdx,
      countryIdx,
      qtyIdx,
      statusIdx,
      financialIdx: -1,
      reqShipIdx: -1,
      dateIdx,
      missingLabels: [
        ['TRANSACTION_EVENT_ID', orderIdIdx],
        ['ARRIVAL_COUNTRY', countryIdx],
        ['QTY', qtyIdx],
      ]
        .filter(([, i]) => i === -1)
        .map(([label]) => label),
    };
  }

  if (platform === 'amazon_seller_central') {
    const orderIdIdx = findColumn(headers, ['amazon-order-id', 'amazon order id', 'order-id']);
    const countryIdx = findColumn(headers, ['ship-country', 'ship country', 'recipient-country']);
    const qtyIdx = findColumn(headers, ['quantity', 'quantity-purchased', 'item-quantity', 'qty']);
    const statusIdx = findColumn(headers, ['order-status', 'item-status', 'status']);
    const dateIdx = findColumn(headers, ['purchase-date', 'payments-date', 'shipment-date']);
    return {
      platform: 'amazon_seller_central',
      orderIdIdx,
      countryIdx,
      qtyIdx,
      statusIdx,
      financialIdx: -1,
      reqShipIdx: -1,
      dateIdx,
      missingLabels: [
        ['amazon-order-id', orderIdIdx],
        ['ship-country', countryIdx],
        ['quantity', qtyIdx],
      ]
        .filter(([, i]) => i === -1)
        .map(([label]) => label),
    };
  }

  // WooCommerce (native or common order export plugins in EN/DE/FR/ES/IT)
  const orderIdIdx = findColumn(headers, ['Order Number', 'Order ID', 'Order #', 'Bestellnummer', 'Numéro de commande', 'Número de pedido']);
  const countryIdx = findColumn(headers, [
    'Shipping Country Code',
    'Shipping Country',
    'Country Code (Shipping)',
    'Country (Shipping)',
    'Lieferland',
    'Pays de livraison',
    'País de envío',
    'Paese di spedizione',
    'Country',
  ]);
  const qtyIdx = findColumn(headers, ['Quantity', 'Item Quantity', 'Qty', 'Lineitem quantity', 'Menge', 'Quantité', 'Cantidad', 'Quantità']);
  const statusIdx = findColumn(headers, ['Order Status', 'Status', 'Bestellstatus', 'Statut', 'Estado', 'Stato']);
  const reqShipIdx = findColumn(headers, ['Requires Shipping', 'Needs Shipping', 'Lineitem requires shipping']);
  const virtualIdx = findColumn(headers, ['Virtual', 'Is Virtual', 'Downloadable']);
  const dateIdx = findColumn(headers, ['Order Date', 'Date', 'Created at', 'Bestelldatum', 'Date de commande']);
  return {
    platform: 'woocommerce',
    orderIdIdx,
    countryIdx,
    qtyIdx,
    statusIdx,
    financialIdx: -1,
    reqShipIdx,
    virtualIdx,
    dateIdx,
    missingLabels: [
      ['Order Number / Order ID', orderIdIdx],
      ['Shipping Country', countryIdx],
      ['Quantity', qtyIdx],
    ]
      .filter(([, i]) => i === -1)
      .map(([label]) => label),
  };
}

function isShippedStatus(platform, statusRaw) {
  const s = String(statusRaw || '').trim().toLowerCase();
  if (platform === 'shopify') {
    return s === 'fulfilled' || s === 'partial';
  }
  if (platform === 'amazon_eu_vat') {
    return s === '' || s === 'sale' || s === 'shipment';
  }
  if (platform === 'amazon_seller_central') {
    if (!s) return true;
    if (s.includes('cancel') || s.includes('pending') || s.includes('unshipped')) return false;
    return s.startsWith('shipped') || s.includes('delivered') || s.includes('fulfilled');
  }
  // WooCommerce
  if (!s) return true;
  if (
    s.includes('cancel') ||
    s.includes('storn') ||
    s.includes('annul') ||
    s.includes('fail') ||
    s.includes('pending') ||
    s.includes('on-hold') ||
    s.includes('draft') ||
    s.includes('trash')
  ) {
    return false;
  }
  return (
    s.includes('completed') ||
    s.includes('processing') ||
    s.includes('shipped') ||
    s.includes('delivered') ||
    s.includes('fulfilled') ||
    s.includes('refund') ||
    s.includes('versendet') ||
    s.includes('abgeschlossen') ||
    s.includes('expédi') ||
    s.includes('enviad') ||
    s.includes('sped')
  );
}

function evaluateArStatus(sellerBase, estimatedKg) {
  if (sellerBase === 'non-eu') {
    return {
      status: 'required_non_eu_zero_exemption',
      requiresAr: true,
      note: 'Non-EU seller: ZERO 1-tonne exemption under Reg. (EU) 2026/2859 (effective Dec 26, 2026).',
    };
  }
  if (estimatedKg >= AR_REGULATION_2026_2859.euCrossBorderThresholdKg) {
    return {
      status: 'required_over_1t',
      requiresAr: true,
      note: `EU cross-border estimate (${estimatedKg.toFixed(3)} kg) meets/exceeds 1,000 kg (1 tonne) AR trigger.`,
    };
  }
  if (estimatedKg >= AR_REGULATION_2026_2859.euCrossBorderWarningKg) {
    return {
      status: 'warning_near_1t',
      requiresAr: false,
      note: `Approaching 1,000 kg EU cross-border AR trigger (${estimatedKg.toFixed(3)} kg >= 800 kg warning line).`,
    };
  }
  return {
    status: 'below_1t_keep_ledger',
    requiresAr: false,
    note: `Below 1,000 kg (${estimatedKg.toFixed(3)} kg): EU-established seller may rely on <1 t AR deferral if backed by auditable weight records (local EPR registration may still apply).`,
  };
}

/**
 * Unified multi-platform EU-27 packaging EPR & Reg. (EU) 2026/2859 1-tonne AR analyzer.
 * Supports Shopify, WooCommerce, and Amazon EU CSV/TSV exports.
 */
export function analyzeEuEprOrdersCsv(csvText, options = {}) {
  const yearFilter = options.year ? Number(options.year) : null;
  const requestedPlatform = options.platform || 'auto';
  const sellerBase = options.sellerBase === 'eu' ? 'eu' : 'non-eu';
  const gramsPerUnit =
    typeof options.gramsPerUnit === 'number' && Number.isFinite(options.gramsPerUnit) && options.gramsPerUnit >= 0
      ? options.gramsPerUnit
      : DEFAULT_GRAMS_PER_UNIT;
  const parcelGrams =
    typeof options.parcelGrams === 'number' && Number.isFinite(options.parcelGrams) && options.parcelGrams >= 0
      ? options.parcelGrams
      : DEFAULT_PARCEL_GRAMS;

  const delimiter = detectDelimiter(csvText);
  const rows = parseCsv(csvText, delimiter);
  if (rows.length === 0) {
    throw new Error('CSV file is empty.');
  }

  const headers = rows[0].map((h) => h.trim());
  const schema = detectPlatformSchema(headers, requestedPlatform);

  if (schema.missingLabels.length > 0) {
    throw new Error(`Missing required ${schema.platform} CSV column(s): ${schema.missingLabels.join(', ')}`);
  }

  let prevOrderName = '';
  let prevCountry = '';
  let prevStatus = '';
  let prevFinancial = '';
  let prevDate = '';

  const diagnostics = {
    platform: schema.platform,
    delimiter: delimiter === '\t' ? 'TAB' : delimiter,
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
    const orderName = (cols[schema.orderIdIdx] || '').trim();
    if (!orderName) continue;

    let rawCountry = normalizeCountryCode(cols[schema.countryIdx] || '');
    let status = schema.statusIdx !== -1 ? (cols[schema.statusIdx] || '').trim().toLowerCase() : '';
    let financial = schema.financialIdx !== -1 ? (cols[schema.financialIdx] || '').trim().toLowerCase() : '';
    let dateStr = schema.dateIdx !== -1 ? (cols[schema.dateIdx] || '').trim() : '';

    const wasCountryBlank = rawCountry === '';
    if (orderName === prevOrderName) {
      if (!rawCountry && prevCountry) {
        rawCountry = prevCountry;
        diagnostics.forwardFilledRows += 1;
      }
      if (!status && prevStatus) status = prevStatus;
      if (!financial && prevFinancial) financial = prevFinancial;
      if (!dateStr && prevDate) dateStr = prevDate;
    } else {
      prevOrderName = orderName;
      prevCountry = rawCountry;
      prevStatus = status;
      prevFinancial = financial;
      prevDate = dateStr;
    }

    if (yearFilter !== null) {
      const rowYear = extractCalendarYear(dateStr);
      if (rowYear !== yearFilter) {
        diagnostics.excludedByYear += 1;
        continue;
      }
    }

    if (!isShippedStatus(schema.platform, status)) {
      diagnostics.excludedUnfulfilled += 1;
      continue;
    }

    if (schema.reqShipIdx !== -1) {
      const reqShipVal = (cols[schema.reqShipIdx] || '').trim().toLowerCase();
      if (reqShipVal === 'false' || reqShipVal === '0' || reqShipVal === 'no') {
        diagnostics.excludedNonPhysical += 1;
        continue;
      }
    }

    if (schema.virtualIdx !== undefined && schema.virtualIdx !== -1) {
      const virtVal = (cols[schema.virtualIdx] || '').trim().toLowerCase();
      if (virtVal === 'true' || virtVal === '1' || virtVal === 'yes') {
        diagnostics.excludedNonPhysical += 1;
        continue;
      }
    }

    const qty = Math.max(0, Number.parseInt(cols[schema.qtyIdx] || '0', 10) || 0);
    if (qty === 0) continue;

    if (!EU27_COUNTRIES[rawCountry]) {
      nonEuOrders.add(orderName);
      continue;
    }

    if (financial.includes('refund') || (schema.platform === 'woocommerce' && status.includes('refund'))) {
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
    .map((b) => {
      const fulfilledOrders = b.orders.size;
      const shippedUnits = b.units;
      const estimatedPackagingKg = Number(((fulfilledOrders * parcelGrams + shippedUnits * gramsPerUnit) / 1000).toFixed(3));
      const ar = evaluateArStatus(sellerBase, estimatedPackagingKg);
      return {
        countryCode: b.countryCode,
        countryName: b.countryName,
        fulfilledOrders,
        shippedUnits,
        recoveredBlankRowUnits: b.recoveredUnits,
        estimatedPackagingKg,
        arStatus: ar.status,
        arRequired: ar.requiresAr,
        arNote: ar.note,
      };
    })
    .sort((a, b) => b.fulfilledOrders - a.fulfilledOrders || a.countryCode.localeCompare(b.countryCode));

  const totalEuOrders = countries.reduce((s, c) => s + c.fulfilledOrders, 0);
  const totalEuUnits = countries.reduce((s, c) => s + c.shippedUnits, 0);
  const totalEstimatedKg = Number(countries.reduce((s, c) => s + c.estimatedPackagingKg, 0).toFixed(3));
  const de = countries.find((c) => c.countryCode === 'DE') || null;
  const fr = countries.find((c) => c.countryCode === 'FR') || null;
  const arRequiredCountries = countries.filter((c) => c.arRequired).map((c) => c.countryCode);
  const arWarningCountries = countries.filter((c) => c.arStatus === 'warning_near_1t').map((c) => c.countryCode);

  return {
    version: '0.2.0',
    platform: schema.platform,
    yearFilter,
    assumptions: {
      sellerBase,
      gramsPerUnit,
      parcelGrams,
      note: 'Operational baseline packaging estimates only; not legal or tax advice.',
    },
    summary: {
      coveredEuCountries: countries.length,
      totalEuOrders,
      totalEuUnits,
      totalEstimatedKg,
      germanyLucidRequired: Boolean(de && de.fulfilledOrders > 0),
      franceCiteoStatus: !fr
        ? 'no_fr_shipments'
        : fr.shippedUnits < 10000
          ? 'under_10000_uvc_simplified'
          : 'over_10000_uvc_detailed',
      franceUvc: fr ? fr.shippedUnits : 0,
    },
    arThresholdCheck: {
      ...AR_REGULATION_2026_2859,
      sellerBase,
      arRequiredCount: arRequiredCountries.length,
      arRequiredCountries,
      arWarningCountries,
    },
    diagnostics,
    countries,
  };
}

/** Backwards-compatible v0.1.0 export */
export function analyzeShopifyOrdersCsv(csvText, options = {}) {
  return analyzeEuEprOrdersCsv(csvText, options);
}

function formatTable(report) {
  const lines = [];
  lines.push('');
  lines.push(`=== EU-27 Packaging EPR & Reg. 2026/2859 AR Check v${report.version} (100% Offline, Zero PII) ===`);
  lines.push(
    `Platform detected: ${report.platform} (delimiter: ${report.diagnostics.delimiter}) | Seller base: ${report.assumptions.sellerBase} | Weight model: ${report.assumptions.gramsPerUnit}g/unit + ${report.assumptions.parcelGrams}g/parcel`,
  );
  if (report.yearFilter) lines.push(`Year filter: ${report.yearFilter} (local calendar year)`);
  lines.push(
    `Rows scanned: ${report.diagnostics.totalRows} | Forward-filled blank country rows: ${report.diagnostics.forwardFilledRows} | Units rescued from blank rows: ${report.diagnostics.naiveFilterDroppedEuUnits}`,
  );
  lines.push(
    `EU-27 covered: ${report.summary.coveredEuCountries} countries | Fulfilled EU orders: ${report.summary.totalEuOrders} | Shipped EU units: ${report.summary.totalEuUnits} | Est. packaging: ${report.summary.totalEstimatedKg.toFixed(3)} kg`,
  );
  if (report.diagnostics.refundedButFulfilledRows > 0) {
    lines.push(
      `Refunded-but-shipped rows retained (physical packaging still entered waste stream): ${report.diagnostics.refundedButFulfilledRows}`,
    );
  }
  lines.push('');
  lines.push('Country        | Orders | Units | Rescued | Est. kg | Reg. 2026/2859 AR Status');
  lines.push('---------------+--------+-------+---------+---------+----------------------------------');
  for (const c of report.countries) {
    const label = `${c.countryCode} ${c.countryName}`.padEnd(14, ' ');
    const orders = String(c.fulfilledOrders).padStart(6, ' ');
    const units = String(c.shippedUnits).padStart(5, ' ');
    const rescued = String(c.recoveredBlankRowUnits).padStart(7, ' ');
    const kg = c.estimatedPackagingKg.toFixed(3).padStart(7, ' ');
    const arBadge =
      c.arStatus === 'required_non_eu_zero_exemption'
        ? 'AR REQUIRED (non-EU: 0 kg exemp.)'
        : c.arStatus === 'required_over_1t'
          ? 'AR REQUIRED (>= 1,000 kg)'
          : c.arStatus === 'warning_near_1t'
            ? 'WARNING (near 1,000 kg)'
            : 'Below 1 t (keep weight ledger)';
    lines.push(`${label} | ${orders} | ${units} | ${rescued} | ${kg} | ${arBadge}`);
  }
  lines.push('');
  if (report.summary.germanyLucidRequired) {
    lines.push('-> [DE] Germany ZSVR LUCID: 0 kg threshold applies from parcel #1 (reconcile LUCID & Dual System to 0.001 kg).');
  }
  if (report.summary.franceUvc > 0) {
    const tier =
      report.summary.franceCiteoStatus === 'under_10000_uvc_simplified'
        ? '<10,000 UVC (eligible for CITEO Simplified Flat-Fee tier)'
        : '>=10,000 UVC (detailed per-SKU CITEO declaration required)';
    lines.push(`-> [FR] France CITEO: ${report.summary.franceUvc} UVC -> ${tier}.`);
  }
  if (report.arThresholdCheck.sellerBase === 'non-eu' && report.arThresholdCheck.arRequiredCount > 0) {
    lines.push(
      `-> [Reg. (EU) 2026/2859 · effective 2026-12-26] Non-EU sellers receive ZERO 1-tonne Authorised Representative exemption (${report.arThresholdCheck.arRequiredCountries.join(', ')}).`,
    );
  } else if (report.arThresholdCheck.arRequiredCount > 0) {
    lines.push(
      `-> [Reg. (EU) 2026/2859 · effective 2026-12-26] EU seller >= 1,000 kg AR trigger reached in: ${report.arThresholdCheck.arRequiredCountries.join(', ')}.`,
    );
  } else if (report.arThresholdCheck.arWarningCountries.length > 0) {
    lines.push(
      `-> [Reg. (EU) 2026/2859 · effective 2026-12-26] Approaching 1,000 kg AR trigger in: ${report.arThresholdCheck.arWarningCountries.join(', ')}.`,
    );
  } else {
    lines.push(
      '-> [Reg. (EU) 2026/2859 · effective 2026-12-26] EU seller currently below 1,000 kg per member state — keep auditable weight logs.',
    );
  }
  lines.push('');
  lines.push('Prefer browser-local .xlsx / CSV checks, interactive 1-tonne AR calculator, or native DE/FR/ES/IT filing previews?');
  lines.push('- Free Offline Web Checker: https://tareledger.crisplo.com/free-eu-packaging-check');
  lines.push('- EU-27 EPR & 1-Tonne AR Calculator: https://tareledger.crisplo.com/eu-epr-calculator');
  lines.push('- TareLedger for WooCommerce Plugin: https://tareledger.crisplo.com/woocommerce');
  lines.push('');
  return lines.join('\n');
}

function runCli(argv) {
  let filePath = '';
  let year = null;
  let platform = 'auto';
  let sellerBase = 'non-eu';
  let gramsPerUnit = DEFAULT_GRAMS_PER_UNIT;
  let parcelGrams = DEFAULT_PARCEL_GRAMS;
  let asJson = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node check-shopify-eu-epr.mjs <orders.csv|tsv> [options]',
          '',
          'Options:',
          '  --platform auto|shopify|woocommerce|amazon   Force CSV format (default: auto)',
          '  --year <YYYY>                                Filter by local calendar year',
          '  --seller-base non-eu|eu                      Reg. (EU) 2026/2859 1-tonne AR rule (default: non-eu)',
          '  --grams-per-unit <g>                         Primary packaging grams per shipped unit (default: 180)',
          '  --parcel-grams <g>                           Outer parcel grams per fulfilled order (default: 120)',
          '  --json                                       Output machine-readable JSON',
        ].join('\n'),
      );
      process.exit(0);
    } else if (arg === '--json') {
      asJson = true;
    } else if (arg === '--year' && argv[i + 1]) {
      year = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--platform' && argv[i + 1]) {
      platform = String(argv[i + 1]).toLowerCase();
      i += 1;
    } else if (arg === '--seller-base' && argv[i + 1]) {
      sellerBase = String(argv[i + 1]).toLowerCase() === 'eu' ? 'eu' : 'non-eu';
      i += 1;
    } else if (arg === '--grams-per-unit' && argv[i + 1]) {
      gramsPerUnit = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--parcel-grams' && argv[i + 1]) {
      parcelGrams = Number(argv[i + 1]);
      i += 1;
    } else if (!arg.startsWith('-') && !filePath) {
      filePath = arg;
    }
  }

  if (!filePath) {
    console.error('Error: please pass a Shopify, WooCommerce, or Amazon EU CSV/TSV file path.');
    console.error('Example: node check-shopify-eu-epr.mjs sample-orders-export.csv');
    process.exit(1);
  }

  const absPath = path.resolve(process.cwd(), filePath);
  const csvText = fs.readFileSync(absPath, 'utf8');
  const report = analyzeEuEprOrdersCsv(csvText, {
    year,
    platform,
    sellerBase,
    gramsPerUnit,
    parcelGrams,
  });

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
