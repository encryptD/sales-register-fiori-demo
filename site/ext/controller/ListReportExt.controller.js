/*
 * ListReport (ALP) controller extension: applies drill-down filters passed by the
 * Sales Register Overview as URL hash parameters, e.g.
 *   #/SalesRegisterItems?DistributionChannel_code=02&Region_code=24&BillingDate=2025-04-01..2026-03-31
 * Multi-values are comma-separated; tax drills use the HasCGST/HasSGST/HasIGST/HasTCS = Yes flags.
 */
sap.ui.define(["sap/ui/core/mvc/ControllerExtension"], function (ControllerExtension) {
  "use strict";

  var MANAGED = [
    "SalesOrganization_code", "DistributionChannel_code", "Region_code", "Customer_ID", "Plant_code",
    "BillingType_code", "FiscalYear", "BillingDate", "BillingDocument", "Material_ID",
    "HasCGST", "HasSGST", "HasIGST", "HasTCS"
  ];

  function unescapeValue(v) {
    return v.replace(/%2C/g, ",").replace(/%25/g, "%");
  }

  function findFilterBar(view) {
    return view.findAggregatedObjects(true, function (c) { return c.isA && c.isA("sap.ui.mdc.FilterBar"); })[0];
  }

  return ControllerExtension.extend("salesregister.ext.controller.ListReportExt", {
    override: {
      onInit: function () {
        var router = this.base.getAppComponent().getRouter();
        router.getRoute("SalesRegisterItemsList").attachPatternMatched(this._onPatternMatched, this);
        router.attachRouteMatched(function (e) {
          if (e.getParameter("name") !== "SalesRegisterItemsList") { this._lastKey = null; }
        }, this);
        // The first navigation matched before this controller existed: read the current hash.
        var info = router.getRouteInfoByHash(router.getHashChanger().getHash());
        if (info && info.name === "SalesRegisterItemsList") {
          this._schedule((info.arguments && info.arguments["?query"]) || {});
        }
      }
    },

    _onPatternMatched: function (oEvent) {
      this._schedule(oEvent.getParameter("arguments")["?query"] || {});
    },

    /* Waits until the macro FilterBar exists and is initialized, then applies the query. */
    _schedule: function (query) {
      var that = this;
      var key = JSON.stringify(query);
      if (key === this._lastKey) { return this._lastPromise; }
      this._lastKey = key;
      this._lastPromise = new Promise(function (resolve) {
        var tries = 0;
        (function poll() {
          var fb = findFilterBar(that.base.getView());
          if (fb || tries++ > 100) { resolve(fb); } else { setTimeout(poll, 200); }
        })();
      }).then(function (fb) { return that._applyQuery(query, fb); })
        .catch(function (e) { /* eslint-disable-next-line no-console */ console.warn("Sales Register drill filter not applied", e); });
      return this._lastPromise;
    },

    _applyQuery: function (query, fb) {
      var keys = Object.keys(query || {}).filter(function (k) { return MANAGED.indexOf(k) >= 0; });
      if (!keys.length || !fb) { return Promise.resolve(); }
      var api = this.base.getExtensionAPI();
      function safe(field, op, val) {
        try { return Promise.resolve(api.setFilterValues(field, op, val)).catch(function (e) { return e; }); } catch (e) { return Promise.resolve(e); }
      }
      var ready = fb && fb.initialized ? fb.initialized() : Promise.resolve();
      return ready.then(function () {
        var steps = MANAGED.map(function (field) {
          var raw = query[field];
          if (raw === undefined || raw === "") {
            return safe(field, "EQ", []);
          }
          if (field === "BillingDate") {
            var p = String(raw).split("..");
            if (p[0] && p[1]) { return safe(field, "BT", [p[0], p[1]]); }
            if (p[0]) { return safe(field, "GE", p[0]); }
            return safe(field, "LE", p[1]);
          }
          return safe(field, "EQ", String(raw).split(",").map(unescapeValue));
        });
        return Promise.all(steps);
      }).then(function () {
        if (fb && fb.triggerSearch) { return fb.triggerSearch(); }
      });
    }
  });
});
