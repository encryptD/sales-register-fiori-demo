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
   * The two amount KPI cards (the three Invoice Qty tiles come from buildQtyTile).
   * totals  : { NetValue, ItemCount, MaxBillingDate }
   * exportNet: net value of export sales (sales organization WE02)
   * compare : optional totals for the comparison period
   */
  function buildKpis(totals, exportNet, unit, compare, compareExportNet) {
    var net = totals.NetValue || 0;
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
    var cShare = cmp && cNet ? (compareExportNet / cNet) * 100 : 0;
    var cards = [
      { id: "net", title: "Net Sales", number: formatNumber(net, unit), unit: unitText(unit), value: formatAmount(net, unit), raw: round2(net), tooltip: formatINR(net),
        caption: delta(net, cNet), icon: "sap-icon://wallet", color: "green", highlight: true, drill: {} },
      { id: "export", title: "Export Share", number: share.toFixed(2), unit: "%", value: share.toFixed(2) + " %", raw: share,
        tooltip: "Export net sales " + formatINR(exportNet) + " of " + formatINR(net),
        caption: cmp ? delta(share, cShare, true) : formatAmount(exportNet, unit) + " export net sales (WE02)",
        icon: "sap-icon://performance", color: "purple", drill: { salesOrgs: ["WE02"] } }
    ];
    cards.forEach(function (c) { c.asOn = asOn; c.trend = c.caption.indexOf("-") === 0 ? "Down" : (c.caption.indexOf("+") === 0 ? "Up" : "None"); });
    return cards;
  }

  // ---------------------------------------------------------------- invoiced quantity
  /**
   * Invoiced quantity is stored in the item's sales unit (@Measures.Unit: SalesUnit), and the register mixes
   * units (PC, WP, TON, KG), so quantities are NEVER added across units. Totals and breakdowns are kept per
   * unit; the "dominant" unit (largest absolute total) drives the headline number and the bar lengths, and
   * every other unit is listed next to it.
   */
  var QTY_DIMENSIONS = {
    channel: { id: "qtyChannel", title: "Distribution Channel wise Invoice Qty", field: "DistributionChannel_code", text: "DistributionChannelName",
      icon: "sap-icon://shipping-status", color: "teal" },
    region: { id: "qtyRegion", title: "Region wise Invoice Qty", field: "Region_code", text: "RegionName",
      icon: "sap-icon://map-2", color: "orange" },
    customer: { id: "qtyCustomer", title: "Customer wise Invoice Qty", field: "Customer_ID", text: "CustomerName",
      icon: "sap-icon://customer", color: "blue" },
    product: { id: "qtyProduct", title: "Product wise Invoice Qty", field: "Material_ID", text: null }
  };

  function formatQty(v) {
    return (Number(v) || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 3 });
  }

  function round3(v) {
    return Math.round((Number(v) || 0) * 1000) / 1000 + 0;
  }

  /** rows of groupby((SalesUnit),aggregate(InvoicedQuantity)) -> { PC: 1476, ... } */
  function unitTotals(rows) {
    var t = {};
    (rows || []).forEach(function (r) {
      var u = r.SalesUnit || "";
      t[u] = round3((t[u] || 0) + (Number(r.InvoicedQuantity) || 0));
    });
    return t;
  }

  /** Unit with the largest absolute total (ties: alphabetical). */
  function dominantUnit(totals) {
    var units = Object.keys(totals || {});
    units.sort(function (a, b) { return Math.abs(totals[b]) - Math.abs(totals[a]) || (a < b ? -1 : 1); });
    return units[0] || "";
  }

  function unitOrder(totals) {
    return Object.keys(totals).sort(function (a, b) { return Math.abs(totals[b]) - Math.abs(totals[a]) || (a < b ? -1 : 1); });
  }

  /** "1,148 PC + 229 WP + 1 KG" (largest unit first); every unit is written out. */
  function formatPerUnit(perUnit, order) {
    var units = order.filter(function (u) { return perUnit[u] !== undefined && perUnit[u] !== 0; });
    if (!units.length) { return "0"; }
    return units.map(function (u) { return formatQty(perUnit[u]) + " " + u; }).join(" · ");
  }

  /**
   * One Invoice Qty KPI tile.
   * spec      : QTY_DIMENSIONS entry
   * rows      : groupby((field,text,SalesUnit),aggregate(InvoicedQuantity))
   * totalRows : groupby((SalesUnit),aggregate(InvoicedQuantity))
   * asOn      : "As on dd.mm.yyyy"
   * maxRows   : number of segments listed before "+ n more"
   */
  function buildQtyTile(spec, rows, totalRows, asOn, maxRows) {
    var totals = unitTotals(totalRows);
    var order = unitOrder(totals);
    var dom = dominantUnit(totals);
    var others = order.filter(function (u) { return u !== dom && totals[u] !== 0; });
    var segs = {}, keys = [];
    (rows || []).forEach(function (r) {
      var k = r[spec.field];
      if (!segs[k]) { segs[k] = { key: k, label: (spec.text && r[spec.text]) || String(k), perUnit: {} }; keys.push(k); }
      var u = r.SalesUnit || "";
      segs[k].perUnit[u] = round3((segs[k].perUnit[u] || 0) + (Number(r.InvoicedQuantity) || 0));
    });
    var list = keys.map(function (k) {
      var g = segs[k];
      g.domQty = g.perUnit[dom] || 0;
      return g;
    }).sort(function (a, b) { return b.domQty - a.domQty || (a.label < b.label ? -1 : 1); });
    var max = list.reduce(function (m, g) { return Math.max(m, g.domQty); }, 0);
    var limit = maxRows || 6;
    var shown = list.slice(0, limit).map(function (g) {
      var otherUnits = unitOrder(g.perUnit).filter(function (u) { return u !== dom && g.perUnit[u] !== 0; });
      return {
        key: g.key, label: g.label, qty: g.domQty, unit: dom,
        main: formatQty(g.domQty) + " " + dom,
        extra: otherUnits.length ? "also " + otherUnits.map(function (u) { return formatQty(g.perUnit[u]) + " " + u; }).join(" · ") : "",
        text: formatPerUnit(g.perUnit, unitOrder(g.perUnit)),
        perUnit: g.perUnit,
        pct: max > 0 && g.domQty > 0 ? Math.round((g.domQty / max) * 1000) / 10 : 0,
        drill: { drill: [{ field: spec.field, value: g.key }] }
      };
    });
    var more = Math.max(0, list.length - shown.length);
    return {
      id: spec.id, title: spec.title, number: formatQty(totals[dom] || 0), unit: dom, scaleText: dom,
      value: formatPerUnit(totals, order), raw: totals[dom] || 0, totals: totals, dominantUnit: dom,
      caption: others.length ? "Other units: " + others.map(function (u) { return formatQty(totals[u]) + " " + u; }).join(" · ") : "single unit: " + dom,
      tooltip: "Invoiced quantity per unit: " + formatPerUnit(totals, order) + ". Units are never added together.",
      asOn: asOn, icon: spec.icon, color: spec.color, trend: "None", highlight: false, drill: {},
      rows: shown, moreCount: more, moreText: more ? "+ " + more + " more (open item list)" : "",
      note: "Units are never added. Bars show " + dom + (others.length ? " only; other units are listed beside each row." : ".")
    };
  }

  /**
   * Product wise Invoice Qty chart data: one entry per material and unit, sorted by quantity (descending).
   * rows: groupby((Material_ID,SalesUnit),aggregate(InvoicedQuantity))
   */
  function buildProducts(rows) {
    var list = (rows || []).map(function (r) {
      var unit = r.SalesUnit || "";
      var qty = round3(r.InvoicedQuantity);
      return { key: r.Material_ID, unit: unit, qty: qty, label: r.Material_ID + " (" + unit + ")", display: formatQty(qty) + " " + unit,
        drill: { drill: [{ field: "Material_ID", value: r.Material_ID }] } };
    });
    list.sort(function (a, b) { return b.qty - a.qty || (a.label < b.label ? -1 : 1); });
    return { items: list, totals: unitTotals(rows) };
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

  /** Commas separate multiple values in the list URL, so a comma (or %) inside a value is escaped (e.g. material names). */
  function escapeValue(v) {
    return String(v).replace(/%/g, "%25").replace(/,/g, "%2C");
  }

  /** Converts the filter state (plus extra filters) into ListReport hash query parameters. */
  function toListQuery(state, extra) {
    var q = {};
    var s = Object.assign({}, state || {}, extra || {});
    s.drill = ((state && state.drill) || []).concat((extra && extra.drill) || []);
    Object.keys(MULTI_FIELDS).forEach(function (key) {
      if (s[key] && s[key].length) { q[MULTI_FIELDS[key]] = s[key].map(escapeValue).join(","); }
    });
    if (s.fiscalYear) { q.FiscalYear = s.fiscalYear; }
    if (s.dateFrom || s.dateTo) { q.BillingDate = (s.dateFrom || "") + ".." + (s.dateTo || ""); }
    s.drill.forEach(function (d) { q[d.field] = escapeValue(d.value); });
    return q;
  }

  return {
    LAKH: LAKH, CRORE: CRORE, HIERARCHY: HIERARCHY, BILLING_TYPES: BILLING_TYPES, TAXES: TAXES, MULTI_FIELDS: MULTI_FIELDS,
    round2: round2, toUnit: toUnit, formatAmount: formatAmount, formatNumber: formatNumber, unitText: unitText, formatINR: formatINR, formatDate: formatDate,
    buildFilter: buildFilter, apply: apply, pctChange: pctChange, buildKpis: buildKpis, buildBridge: buildBridge,
    buildSummary: buildSummary, buildComposition: buildComposition, toListQuery: toListQuery,
    QTY_DIMENSIONS: QTY_DIMENSIONS, formatQty: formatQty, unitTotals: unitTotals, dominantUnit: dominantUnit, buildQtyTile: buildQtyTile, buildProducts: buildProducts
  };
});
