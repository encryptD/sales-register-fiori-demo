/*
 * Pure calculation helpers for the Sales Register Overview.
 * No UI5 dependencies, so test/overview.test.js can load this file in Node.
 */
sap.ui.define([], function () {
  "use strict";

  var LAKH = 100000;
  var CRORE = 10000000;

  var BILLING_TYPES = [
    { code: "F2", label: "Invoices (F2)" },
    { code: "L2", label: "Debit Memos (L2)" },
    { code: "G2", label: "Credit Memos (G2)" },
    { code: "CBRE", label: "Returns Credit Memos (CBRE)" }
  ];
  var TAXES = [
    { prop: "CGSTAmount", label: "CGST", flag: "HasCGST" },
    { prop: "SGSTAmount", label: "SGST", flag: "HasSGST" },
    { prop: "IGSTAmount", label: "IGST", flag: "HasIGST" },
    { prop: "TCSAmount", label: "TCS", flag: "HasTCS" }
  ];

  /** Drill hierarchy for the composition donut. */
  var HIERARCHY = [
    { field: "DistributionChannel_code", text: "DistributionChannelName", title: "Distribution Channel" },
    { field: "Region_code", text: "RegionName", title: "Region" },
    { field: "Customer_ID", text: "CustomerName", title: "Customer" },
    { field: "BillingDocument", text: "ReferenceDocumentNumber", title: "Billing Document" }
  ];

  /** Multi-value filter fields of the filter bar: state key -> CDS element. */
  var MULTI_FIELDS = {
    salesOrgs: "SalesOrganization_code",
    channels: "DistributionChannel_code",
    regions: "Region_code",
    customers: "Customer_ID",
    plants: "Plant_code",
    billingTypes: "BillingType_code"
  };

  function round2(v) {
    return Math.round((Number(v) || 0) * 100) / 100 + 0; // + 0 turns -0 into 0
  }

  function scaleOf(unit) {
    return unit === "Cr" ? CRORE : LAKH;
  }

  /** Converts INR to lakhs or crores, rounded to 2 decimals. */
  function toUnit(v, unit) {
    return round2((Number(v) || 0) / scaleOf(unit));
  }

  function formatAmount(v, unit) {
    var n = toUnit(v, unit);
    return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (unit === "Cr" ? " Cr" : " L");
  }

  function formatNumber(v, unit) {
    return toUnit(v, unit).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function unitText(unit) {
    return unit === "Cr" ? "INR Cr" : "INR Lakhs";
  }

  function formatINR(v) {
    return "INR " + round2(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /** Date in ISO format (YYYY-MM-DD) to DD.MM.YYYY. */
  function formatDate(iso) {
    if (!iso) { return ""; }
    var p = String(iso).slice(0, 10).split("-");
    return p[2] + "." + p[1] + "." + p[0];
  }

  function quote(v) {
    return "'" + String(v).replace(/'/g, "''") + "'";
  }

  /**
   * Builds an OData $filter expression for the filter state.
   * Pass a date range in `range` to override the state's billing dates (comparison period).
   */
  function buildFilter(state, range) {
    var parts = [];
    state = state || {};
    Object.keys(MULTI_FIELDS).forEach(function (key) {
      var vals = state[key] || [];
      if (vals.length) {
        parts.push("(" + vals.map(function (v) { return MULTI_FIELDS[key] + " eq " + quote(v); }).join(" or ") + ")");
      }
    });
    if (state.fiscalYear) { parts.push("FiscalYear eq " + quote(state.fiscalYear)); }
    var from = range ? range.from : state.dateFrom;
    var to = range ? range.to : state.dateTo;
    if (from) { parts.push("BillingDate ge " + from); }
    if (to) { parts.push("BillingDate le " + to); }
    (state.drill || []).forEach(function (d) { parts.push(d.field + " eq " + quote(d.value)); });
    return parts.join(" and ");
  }

  /** Prefixes an $apply transformation with filter(...) when a filter is set. */
  function apply(filter, transformation) {
    return filter ? "filter(" + filter + ")/" + transformation : transformation;
  }

  function pctChange(cur, prev) {
    if (!prev) { return null; }
    return round2(((cur - prev) / Math.abs(prev)) * 100);
  }

  /**
   * The five KPI cards.
   * totals  : { NetValue, TotalTaxAmount, Docs, Customers, ItemCount, MaxBillingDate }
   * exportNet: net value of export sales (sales organization WE02)
   * compare : optional totals for the comparison period
   */
  function buildKpis(totals, exportNet, unit, compare, compareExportNet) {
    var net = totals.NetValue || 0;
    var tax = totals.TotalTaxAmount || 0;
    var gross = net + tax;
    var share = net ? round2((exportNet / net) * 100) : 0;
    var asOn = "As on " + formatDate(totals.MaxBillingDate);
    var cmp = compare && (compare.ItemCount || 0) > 0 ? compare : null;
    function delta(cur, prev, isPct) {
      if (!cmp) { return ""; }
      if (isPct) {
        var d = round2(cur - prev);
        return (d >= 0 ? "+" : "") + d.toFixed(2) + " pp vs comparison";
      }
      var c = pctChange(cur, prev);
      return c === null ? "" : (c >= 0 ? "+" : "") + c.toFixed(2) + "% vs comparison";
    }
    var cNet = cmp ? (cmp.NetValue || 0) : 0;
    var cTax = cmp ? (cmp.TotalTaxAmount || 0) : 0;
    var cShare = cmp && cNet ? (compareExportNet / cNet) * 100 : 0;
    var cards = [
      { id: "net", title: "Net Sales", number: formatNumber(net, unit), unit: unitText(unit), value: formatAmount(net, unit), raw: round2(net), tooltip: formatINR(net),
        caption: delta(net, cNet), icon: "sap-icon://wallet", color: "green", drill: {} },
      { id: "tax", title: "Total Tax (GST + TCS)", number: formatNumber(tax, unit), unit: unitText(unit), value: formatAmount(tax, unit), raw: round2(tax), tooltip: formatINR(tax),
        caption: delta(tax, cTax), icon: "sap-icon://receipt", color: "orange", drill: {} },
      { id: "gross", title: "Gross Billing", number: formatNumber(gross, unit), unit: unitText(unit), value: formatAmount(gross, unit), raw: round2(gross), tooltip: formatINR(gross),
        caption: delta(gross, cNet + cTax), icon: "sap-icon://line-chart", color: "blue", highlight: true, drill: {} },
      { id: "export", title: "Export Share", number: share.toFixed(2), unit: "%", value: share.toFixed(2) + " %", raw: share,
        tooltip: "Export net sales " + formatINR(exportNet) + " of " + formatINR(net),
        caption: cmp ? delta(share, cShare, true) : formatAmount(exportNet, unit) + " export net sales (WE02)",
        icon: "sap-icon://performance", color: "purple", drill: { salesOrgs: ["WE02"] } },
      { id: "docs", title: "Billing Documents", number: String(totals.Docs || 0), unit: "docs", value: String(totals.Docs || 0), raw: totals.Docs || 0,
        tooltip: (totals.ItemCount || 0) + " items, " + (totals.Customers || 0) + " customers",
        caption: cmp ? delta(totals.Docs || 0, cmp.Docs || 0) : (totals.ItemCount || 0) + " items · " + (totals.Customers || 0) + " customers",
        icon: "sap-icon://customer", color: "teal", drill: {} }
    ];
    cards.forEach(function (c) { c.asOn = asOn; c.trend = c.caption.indexOf("-") === 0 ? "Down" : (c.caption.indexOf("+") === 0 ? "Up" : "None"); });
    return cards;
  }

  function rowsByCode(rows, field) {
    var map = {};
    (rows || []).forEach(function (r) { map[r[field]] = r; });
    return map;
  }

  /**
   * Bridge from gross sales by billing type to Gross Billing:
   *   F2 + L2 + G2 + CBRE = Net Sales (subtotal)
   *   Net Sales + CGST + SGST + IGST + TCS = Gross Billing (total)
   * byType: rows of groupby((BillingType_code),aggregate(NetValue,CGSTAmount,SGSTAmount,IGSTAmount,TCSAmount))
   */
  function buildBridge(byType, unit) {
    var map = rowsByCode(byType, "BillingType_code");
    var steps = [];
    var net = 0;
    var taxes = { CGSTAmount: 0, SGSTAmount: 0, IGSTAmount: 0, TCSAmount: 0 };
    BILLING_TYPES.forEach(function (bt) {
      var v = map[bt.code] ? Number(map[bt.code].NetValue) || 0 : 0;
      net += v;
      steps.push({ label: bt.label, raw: round2(v), value: toUnit(v, unit), kind: v < 0 ? "negative" : "positive",
        waterfallType: "", drill: { billingTypes: [bt.code] } });
    });
    (byType || []).forEach(function (r) {
      TAXES.forEach(function (t) { taxes[t.prop] += Number(r[t.prop]) || 0; });
    });
    var netRounded = round2(net);
    steps.push({ label: "Net Sales", raw: netRounded, value: toUnit(net, unit), kind: "subtotal", waterfallType: "subtotal:1", drill: {} });
    var tax = 0;
    TAXES.forEach(function (t) {
      tax += taxes[t.prop];
      steps.push({ label: t.label, raw: round2(taxes[t.prop]), value: toUnit(taxes[t.prop], unit),
        kind: taxes[t.prop] < 0 ? "negative" : "tax", waterfallType: "", drill: {} });
    });
    var gross = net + tax;
    steps.push({ label: "Gross Billing", raw: round2(gross), value: toUnit(gross, unit), kind: "total", waterfallType: "total", drill: {} });
    return { steps: steps, net: netRounded, tax: round2(tax), gross: round2(gross), taxes: taxes };
  }

  /** Numbered summary table with lettered subtotal rows (A, B) and a final total. */
  function buildSummary(bridge, unit) {
    var rows = [];
    var n = 0;
    bridge.steps.forEach(function (s) {
      if (s.kind === "subtotal") {
        rows.push({ sr: "A", particulars: "Net Sales (1 to 4)", amount: formatAmount(s.raw, unit).replace(/ (L|Cr)$/, ""), inr: formatINR(s.raw).replace("INR ", ""), raw: s.raw, rowType: "subtotalA", drill: s.drill });
      } else if (s.kind === "total") {
        rows.push({ sr: "B", particulars: "Total Tax (5 to 8)", amount: formatAmount(bridge.tax, unit).replace(/ (L|Cr)$/, ""), inr: formatINR(bridge.tax).replace("INR ", ""), raw: bridge.tax, rowType: "subtotalB", drill: {} });
        rows.push({ sr: "", particulars: "Gross Billing (A + B)", amount: formatAmount(s.raw, unit).replace(/ (L|Cr)$/, ""), inr: formatINR(s.raw).replace("INR ", ""), raw: s.raw, rowType: "total", drill: {} });
      } else {
        n += 1;
        rows.push({ sr: String(n), particulars: s.label, amount: formatAmount(s.raw, unit).replace(/ (L|Cr)$/, ""), inr: formatINR(s.raw).replace("INR ", ""), raw: s.raw, rowType: "item", drill: s.drill });
      }
    });
    return rows;
  }

  /** Slices for a donut with value and % for the legend. Non-positive slices are listed but not drawn. */
  function buildComposition(rows, valueProp, keyProp, textProp, unit) {
    var positive = (rows || []).filter(function (r) { return (Number(r[valueProp]) || 0) > 0; });
    var total = positive.reduce(function (s, r) { return s + Number(r[valueProp]); }, 0);
    var all = (rows || []).map(function (r) {
      var v = Number(r[valueProp]) || 0;
      return {
        key: r[keyProp], label: (textProp && r[textProp]) ? r[textProp] : String(r[keyProp]),
        raw: round2(v), value: toUnit(v, unit), display: formatAmount(v, unit),
        pct: total && v > 0 ? round2((v / total) * 100) : 0, drawn: v > 0
      };
    }).sort(function (a, b) { return b.raw - a.raw; });
    return { slices: all.filter(function (s) { return s.drawn; }), legend: all, total: round2(total) };
  }

  function taxRows(taxes) {
    return TAXES.map(function (t) { return { code: t.label, CompValue: taxes[t.prop] || 0 }; });
  }

  /** Converts the filter state (plus extra filters) into ListReport hash query parameters. */
  function toListQuery(state, extra) {
    var q = {};
    var s = Object.assign({}, state || {}, extra || {});
    s.drill = ((state && state.drill) || []).concat((extra && extra.drill) || []);
    Object.keys(MULTI_FIELDS).forEach(function (key) {
      if (s[key] && s[key].length) { q[MULTI_FIELDS[key]] = s[key].join(","); }
    });
    if (s.fiscalYear) { q.FiscalYear = s.fiscalYear; }
    if (s.dateFrom || s.dateTo) { q.BillingDate = (s.dateFrom || "") + ".." + (s.dateTo || ""); }
    s.drill.forEach(function (d) { q[d.field] = String(d.value); });
    return q;
  }

  return {
    LAKH: LAKH, CRORE: CRORE, HIERARCHY: HIERARCHY, BILLING_TYPES: BILLING_TYPES, TAXES: TAXES, MULTI_FIELDS: MULTI_FIELDS,
    round2: round2, toUnit: toUnit, formatAmount: formatAmount, formatNumber: formatNumber, unitText: unitText, formatINR: formatINR, formatDate: formatDate,
    buildFilter: buildFilter, apply: apply, pctChange: pctChange, buildKpis: buildKpis, buildBridge: buildBridge,
    buildSummary: buildSummary, buildComposition: buildComposition, taxRows: taxRows, toListQuery: toListQuery
  };
});
