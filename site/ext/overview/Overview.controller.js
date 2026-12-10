sap.ui.define([
  "sap/fe/core/PageController",
  "sap/ui/model/json/JSONModel",
  "sap/m/Link",
  "sap/m/MessageToast",
  "sap/m/MessageBox",
  "salesregister/ext/overview/Calc"
], function (PageController, JSONModel, Link, MessageToast, MessageBox, Calc) {
  "use strict";

  // Horizon-like palette shared by the donuts and their legends
  var PALETTE = ["#0070f2", "#36a41d", "#e76500", "#7858ff", "#049f9a", "#d20a0a", "#c87b00", "#1a9898", "#a100c2", "#5d36ff"];
  var STEP_COLORS = {
    positive: "#36a41d", negative: "#d20a0a", subtotal: "#256f3a", tax: "#0070f2", total: "#002a86"
  };
  var SEGMENT_LABEL = { WE01: "Domestic (WE01)", WE02: "Export (WE02)" };

  function emptyState() {
    return {
      salesOrgs: [], fiscalYear: "", dateFrom: "", dateTo: "", compareFrom: "", compareTo: "",
      channels: [], regions: [], customers: [], plants: [], billingTypes: [], drill: []
    };
  }

  function isoDate(d) {
    if (!d) { return ""; }
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  return PageController.extend("salesregister.ext.overview.Overview", {

    // ------------------------------------------------------------------ lifecycle
    onInit: function () {
      PageController.prototype.onInit.apply(this, arguments);
      this._ov = new JSONModel({
        busy: false, unit: "L", unitLabel: "INR Lakhs", subtitle: "", footer: "",
        state: emptyState(), fiscalYears: [{ key: "", text: "All" }],
        amountKpis: [], qtyKpis: [], segments: [], composition: { slices: [], legend: [] }, products: { items: [], note: "" },
        bridge: [], summary: [], drillCurrent: ""
      });
      this._ov.setSizeLimit(1000);
      this.getView().setModel(this._ov, "ov");
      this._configureCharts();
    },

    onAfterRendering: function () {
      if (!this._loadedOnce) {
        this._loadedOnce = true;
        this._loadFiscalYears();
        this.load();
      }
    },

    // ------------------------------------------------------------------ data access
    _serviceUrl: function () {
      var m = this.getView().getModel();
      return (m && m.getServiceUrl && m.getServiceUrl()) || "/odata/v4/sales-register/";
    },

    /** GET SalesRegisterItems?$apply=... and return the rows. */
    _query: function (apply, extra) {
      var url = this._serviceUrl() + "SalesRegisterItems?$apply=" + encodeURIComponent(apply) + (extra || "");
      return fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (r) {
        if (!r.ok) { throw new Error("HTTP " + r.status + " for " + apply); }
        return r.json();
      }).then(function (j) { return j.value || []; });
    },

    _loadFiscalYears: function () {
      var that = this;
      this._query("groupby((FiscalYear))").then(function (rows) {
        var items = [{ key: "", text: "All" }].concat(rows.map(function (r) {
          var y = Number(r.FiscalYear);
          return { key: r.FiscalYear, text: y + "-" + String(y + 1).slice(2) };
        }));
        that._ov.setProperty("/fiscalYears", items);
      });
    },

    /** Loads every tile for the current filter state and drill path. */
    load: function () {
      var that = this;
      var ov = this._ov;
      var state = ov.getProperty("/state");
      var unit = ov.getProperty("/unit");
      var filter = Calc.buildFilter(state);
      var level = Math.min(state.drill.length, Calc.HIERARCHY.length - 1);
      var h = Calc.HIERARCHY[level];
      var totalsAgg = "aggregate(NetValue,TotalTaxAmount,ItemCount,BillingDocument with countdistinct as Docs," +
        "Customer_ID with countdistinct as Customers,BillingDate with max as MaxBillingDate)";
      var segAgg = "groupby((SalesOrganization_code),aggregate(NetValue,TotalTaxAmount))";
      var requests = [
        this._query(Calc.apply(filter, totalsAgg)),
        this._query(Calc.apply(filter, segAgg)),
        this._query(Calc.apply(filter, "groupby((BillingType_code),aggregate(NetValue,CGSTAmount,SGSTAmount,IGSTAmount,TCSAmount))")),
        this._query(Calc.apply(filter, "groupby((" + h.field + "," + h.text + "),aggregate(NetValue))"))
      ];
      // Invoiced quantity (never summed across units): totals per unit, per channel/region/customer and per product
      var qd = Calc.QTY_DIMENSIONS;
      var qtyRequests = [
        this._query(Calc.apply(filter, "groupby((SalesUnit),aggregate(InvoicedQuantity))")),
        this._query(Calc.apply(filter, "groupby((" + qd.channel.field + "," + qd.channel.text + ",SalesUnit),aggregate(InvoicedQuantity))")),
        this._query(Calc.apply(filter, "groupby((" + qd.region.field + "," + qd.region.text + ",SalesUnit),aggregate(InvoicedQuantity))")),
        this._query(Calc.apply(filter, "groupby((" + qd.customer.field + "," + qd.customer.text + ",SalesUnit),aggregate(InvoicedQuantity))")),
        this._query(Calc.apply(filter, "groupby((" + qd.product.field + ",SalesUnit),aggregate(InvoicedQuantity))"))
      ];
      var hasCompare = !!(state.compareFrom && state.compareTo);
      if (hasCompare) {
        var cFilter = Calc.buildFilter(state, { from: state.compareFrom, to: state.compareTo });
        requests.push(this._query(Calc.apply(cFilter, totalsAgg)), this._query(Calc.apply(cFilter, segAgg)));
      }
      ov.setProperty("/busy", true);
      return Promise.all([Promise.all(requests), Promise.all(qtyRequests)]).then(function (all) {
        var res = all[0], qty = all[1];
        var totals = res[0][0] || {};
        var exportNet = that._exportNet(res[1]);
        var cmp = hasCompare ? (res[4][0] || {}) : null;
        var cmpExport = hasCompare ? that._exportNet(res[5]) : 0;
        ov.setProperty("/unitLabel", Calc.unitText(unit));
        var asOnText = "As on " + Calc.formatDate(totals.MaxBillingDate);
        ov.setProperty("/amountKpis", Calc.buildKpis(totals, exportNet, unit, cmp, cmpExport));
        ov.setProperty("/qtyKpis", [
          Calc.buildQtyTile(qd.channel, qty[1], qty[0], asOnText),
          Calc.buildQtyTile(qd.region, qty[2], qty[0], asOnText),
          Calc.buildQtyTile(qd.customer, qty[3], qty[0], asOnText)
        ]);
        var products = Calc.buildProducts(qty[4]);
        var pUnits = Object.keys(products.totals);
        products.note = pUnits.length > 1 ? "Colours = unit of measure. Quantities in different units are not added or compared." : "";
        ov.setProperty("/products", products);
        that._setProductColors(products.items);
        ov.setProperty("/segments", res[1].map(function (r) {
          return {
            code: r.SalesOrganization_code, label: SEGMENT_LABEL[r.SalesOrganization_code] || r.SalesOrganization_code,
            net: Calc.toUnit(r.NetValue, unit), gross: Calc.toUnit((r.NetValue || 0) + (r.TotalTaxAmount || 0), unit)
          };
        }).sort(function (a, b) { return a.code < b.code ? -1 : 1; }));

        var bridge = Calc.buildBridge(res[2], unit);
        ov.setProperty("/bridge", bridge.steps);
        ov.setProperty("/summary", Calc.buildSummary(bridge, unit));
        that._setBridgeColors(bridge.steps);

        var comp = Calc.buildComposition(res[3], "NetValue", h.field, h.text, unit);
        that._colorize(comp);
        comp.title = "Net Sales by " + h.title;
        comp.level = h.title;
        comp.leaf = level === Calc.HIERARCHY.length - 1;
        if (comp.leaf) {
          comp.legend.forEach(function (s) { s.label = s.label + " (" + s.key + ")"; });
        }
        ov.setProperty("/composition", comp);

        var asOn = Calc.formatDate(totals.MaxBillingDate);
        ov.setProperty("/subtitle", "Company Code WESL · " + (state.fiscalYear ? "FY " + state.fiscalYear + "-" + String(Number(state.fiscalYear) + 1).slice(2) : "All fiscal years") +
          " · " + (totals.ItemCount || 0) + " billing items" + (hasCompare ? " · comparison " + Calc.formatDate(state.compareFrom) + " to " + Calc.formatDate(state.compareTo) : ""));
        ov.setProperty("/footer", "All amounts are in " + Calc.unitText(unit) + " | As on " + asOn +
          " | Gross Billing = Net Sales + CGST + SGST + IGST + TCS");
        that._updateBreadcrumbs();
      }).catch(function (e) {
        MessageBox.error("Could not load the sales register: " + e.message);
      }).finally(function () {
        ov.setProperty("/busy", false);
      });
    },

    _exportNet: function (segRows) {
      var r = (segRows || []).filter(function (x) { return x.SalesOrganization_code === "WE02"; })[0];
      return r ? Number(r.NetValue) || 0 : 0;
    },

    _colorize: function (comp) {
      var i = 0;
      comp.legend.forEach(function (s) { s.color = s.drawn ? PALETTE[i++ % PALETTE.length] : "#a9b4be"; });
    },

    // ------------------------------------------------------------------ charts
    _configureCharts: function () {
      var view = this.getView();
      var common = {
        title: { visible: false },
        general: { background: { color: "transparent" } },
        interaction: { selectability: { mode: "SINGLE" } }
      };
      view.byId("segmentChart").setVizProperties(Object.assign({}, common, {
        legend: { visible: true }, legendGroup: { layout: { position: "bottom" } },
        plotArea: { colorPalette: ["#36a41d", "#e76500"], dataLabel: { visible: true, formatString: "#,##0.00" }, gap: { innerGroupSpacing: 0.1 } },
        valueAxis: { title: { visible: true, text: "Amount (in Lakhs)" } },
        categoryAxis: { title: { visible: false } }
      }));
      var donut = Object.assign({}, common, {
        legend: { visible: false },
        plotArea: { colorPalette: PALETTE, dataLabel: { visible: true, type: "percentage" } }
      });
      view.byId("compositionChart").setVizProperties(donut);
      view.byId("productChart").setVizProperties(Object.assign({}, common, {
        legend: { visible: true }, legendGroup: { layout: { position: "bottom" } },
        plotArea: { colorPalette: PALETTE, dataLabel: { visible: true, formatString: "#,##0" }, gap: { barSpacing: 0.3 }, window: { start: "firstDataPoint", end: "lastDataPoint" } },
        valueAxis: { title: { visible: false }, label: { formatString: "#,##0" } },
        categoryAxis: { title: { visible: false } }
      }));
      view.byId("documentChart").setVizProperties(Object.assign({}, common, {
        legend: { visible: false },
        plotArea: { colorPalette: ["#0070f2"], dataLabel: { visible: true, formatString: "#,##0.00" } },
        valueAxis: { title: { visible: false } }, categoryAxis: { title: { visible: false } }
      }));
      view.byId("bridgeChart").setVizProperties(Object.assign({}, common, {
        legend: { visible: false },
        plotArea: { dataLabel: { visible: true, formatString: "#,##0.00" } },
        valueAxis: { title: { visible: true, text: "Amount (in Lakhs)" } },
        categoryAxis: { title: { visible: false } }
      }));
    },

    /** Same unit = same colour in every selection (PC blue, WP green, TON orange, KG purple). */
    _setProductColors: function (items) {
      var fixed = { PC: "#0070f2", WP: "#36a41d", TON: "#e76500", KG: "#7858ff" };
      var extra = [PALETTE[4], PALETTE[5], PALETTE[6], PALETTE[7]], n = 0;
      var units = [];
      items.forEach(function (i) { if (units.indexOf(i.unit) < 0) { units.push(i.unit); } });
      var rules = units.map(function (u) {
        return { dataContext: { Unit: u }, properties: { color: fixed[u] || extra[n++ % extra.length] }, displayName: u };
      });
      this.getView().byId("productChart").setVizProperties({ plotArea: { dataPointStyle: { rules: rules } } });
    },

    _setBridgeColors: function (steps) {
      var unitLabel = this._ov.getProperty("/unit") === "Cr" ? "Amount (in Crores)" : "Amount (in Lakhs)";
      var rules = steps.map(function (s) {
        return { dataContext: { Step: s.label }, properties: { color: STEP_COLORS[s.kind] || "#0070f2" }, displayName: s.label };
      });
      this.getView().byId("bridgeChart").setVizProperties({
        plotArea: { dataPointStyle: { rules: rules } },
        valueAxis: { title: { text: unitLabel } }
      });
      this.getView().byId("segmentChart").setVizProperties({ valueAxis: { title: { text: unitLabel } } });
    },

    _selected: function (oEvent, dim) {
      var data = oEvent.getParameter("data") || [];
      oEvent.getSource().vizSelection([], { clearSelection: true });
      return data.length && data[0].data ? data[0].data[dim] : undefined;
    },

    // ------------------------------------------------------------------ drill-down
    onCompositionSelect: function (oEvent) {
      var label = this._selected(oEvent, "Member");
      var slice = this._ov.getProperty("/composition/legend").filter(function (s) { return s.label === label; })[0];
      if (slice) { this._drillInto(slice); }
    },

    onCompositionLegendPress: function (oEvent) {
      this._drillInto(oEvent.getSource().getBindingContext("ov").getObject());
    },

    onDocumentSelect: function (oEvent) {
      var label = this._selected(oEvent, "Billing Document");
      var doc = this._ov.getProperty("/composition/legend").filter(function (s) { return s.label === label; })[0];
      if (doc) { this._drillInto(doc); }
    },

    /** Channel > Region > Customer > Billing Document; the last level opens the item list. */
    _drillInto: function (slice) {
      var state = this._ov.getProperty("/state");
      var level = state.drill.length;
      var h = Calc.HIERARCHY[Math.min(level, Calc.HIERARCHY.length - 1)];
      if (level >= Calc.HIERARCHY.length - 1) {
        this.navigateToList({ drill: [{ field: h.field, value: slice.key }] });
        return;
      }
      state.drill = state.drill.concat([{ field: h.field, value: slice.key, label: slice.label, title: h.title }]);
      this._ov.setProperty("/state/drill", state.drill);
      this.load();
    },

    onDrillReset: function () {
      this._ov.setProperty("/state/drill", []);
      this.load();
    },

    _updateBreadcrumbs: function () {
      var that = this;
      var crumbs = this.getView().byId("drillCrumbs");
      var drill = this._ov.getProperty("/state/drill");
      crumbs.destroyLinks();
      if (!drill.length) { return; }
      crumbs.addLink(new Link({ text: "All Channels", press: function () { that._truncateDrill(0); } }));
      drill.slice(0, -1).forEach(function (d, i) {
        crumbs.addLink(new Link({ text: d.label, tooltip: d.title, press: function () { that._truncateDrill(i + 1); } }));
      });
      this._ov.setProperty("/drillCurrent", drill[drill.length - 1].label);
    },

    _truncateDrill: function (n) {
      this._ov.setProperty("/state/drill", this._ov.getProperty("/state/drill").slice(0, n));
      this.load();
    },

    onSegmentSelect: function (oEvent) {
      var label = this._selected(oEvent, "Segment");
      var seg = this._ov.getProperty("/segments").filter(function (s) { return s.label === label; })[0];
      if (seg) { this.navigateToList({ salesOrgs: [seg.code] }); }
    },

    onProductSelect: function (oEvent) {
      var label = this._selected(oEvent, "Product");
      var item = this._ov.getProperty("/products/items").filter(function (p) { return p.label === label; })[0];
      if (item) { this.navigateToList(item.drill); }
    },

    /** A segment row inside an Invoice Qty tile opens the item list filtered to that channel / region / customer. */
    onQtyRowPress: function (oEvent) {
      this.navigateToList(oEvent.getSource().getBindingContext("ov").getObject().drill);
    },

    onBridgeSelect: function (oEvent) {
      var label = this._selected(oEvent, "Step");
      var step = this._ov.getProperty("/bridge").filter(function (s) { return s.label === label; })[0];
      if (!step) { return; }
      var tax = Calc.TAXES.filter(function (t) { return t.label === label; })[0];
      this.navigateToList(tax ? { taxFlag: tax.flag } : step.drill);
    },

    onSummaryPress: function (oEvent) {
      var row = oEvent.getSource().getBindingContext("ov").getObject();
      var tax = Calc.TAXES.filter(function (t) { return t.label === row.particulars; })[0];
      this.navigateToList(tax ? { taxFlag: tax.flag } : row.drill);
    },

    onKpiPress: function (oEvent) {
      var kpi = oEvent.getSource().getBindingContext("ov").getObject();
      this.navigateToList(kpi.drill);
    },

    onOpenList: function () {
      this.navigateToList({});
    },

    /** Opens the Analytical List Page with the overview filters (plus extra) as URL parameters. */
    navigateToList: function (extra) {
      var state = this._ov.getProperty("/state");
      var query = Calc.toListQuery(state, extra);
      if (extra && extra.taxFlag) { query[extra.taxFlag] = "Yes"; }
      this.routing.navigateToRoute("SalesRegisterItemsList", { "?query": query });
    },

    // ------------------------------------------------------------------ filter bar
    onSearch: function () {
      this.load();
    },

    onReset: function () {
      var view = this.getView();
      this._ov.setProperty("/state", emptyState());
      view.byId("fBillingDate").setValue("");
      view.byId("fCompare").setValue("");
      this.load();
    },

    onDateChange: function (oEvent) {
      var src = oEvent.getSource();
      var from = isoDate(src.getDateValue());
      var to = isoDate(src.getSecondDateValue() || src.getDateValue());
      var isCompare = src.getId().indexOf("fCompare") >= 0;
      this._ov.setProperty(isCompare ? "/state/compareFrom" : "/state/dateFrom", from);
      this._ov.setProperty(isCompare ? "/state/compareTo" : "/state/dateTo", from ? to : "");
    },

    onUnitChange: function () {
      this.load();
    },

    onRefresh: function () {
      this.load().then(function () { MessageToast.show("Sales register refreshed"); });
    },

    onFullScreen: function () {
      var el = document.documentElement;
      if (!document.fullscreenElement && el.requestFullscreen) {
        el.requestFullscreen();
      } else if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    },

    onExportSummary: function () {
      var unit = this._ov.getProperty("/unitLabel");
      var lines = [["Sr. No", "Particulars", "Amount (" + unit + ")", "Amount (INR)"].join(",")];
      this._ov.getProperty("/summary").forEach(function (r) {
        lines.push([r.sr, '"' + r.particulars + '"', r.amount.replace(/,/g, ""), String(r.raw)].join(","));
      });
      var blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "sales-register-summary.csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  });
});
