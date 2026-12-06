/*
 * Browser shim: answers every request to `.../odata/v4/sales-register/` from the in-browser
 * OData engine (odata-engine.js) instead of a CAP backend. It patches XMLHttpRequest (used by the
 * UI5 OData V4 model) and fetch (used by the overview dashboard). Nothing leaves the browser.
 *
 * Usage: window.SalesRegisterMock.install(dbJson)
 */
(function () {
  "use strict";
  var SERVICE = "/odata/v4/sales-register/";

  function install(db) {
    var engine = window.ODataEngine.create(db);

    function match(url) {
      var u;
      try { u = new URL(url, document.baseURI); } catch (e) { return null; }
      var i = u.pathname.indexOf(SERVICE);
      if (i < 0) { return null; }
      return { path: decodeURIComponent(u.pathname.slice(i + SERVICE.length)), qs: u.search.replace(/^\?/, "") };
    }

    function serve(method, m, headers, body) {
      return engine.handle({ method: method, path: m.path, qs: m.qs, headers: headers || {}, body: body || "" });
    }

    // ---- XMLHttpRequest ------------------------------------------------------------------
    var proto = XMLHttpRequest.prototype;
    var origOpen = proto.open, origSend = proto.send, origSetHeader = proto.setRequestHeader;
    var origGetHeader = proto.getResponseHeader, origGetAll = proto.getAllResponseHeaders, origAbort = proto.abort;

    proto.open = function (method, url) {
      var m = match(url);
      if (m) {
        this.__mock = { method: method.toUpperCase(), m: m, headers: {}, aborted: false };
        define(this, { readyState: 1, status: 0, statusText: "", responseText: "", response: "", responseURL: String(url) });
        fire(this, "readystatechange");
        return;
      }
      this.__mock = null;
      return origOpen.apply(this, arguments);
    };
    proto.setRequestHeader = function (k, v) {
      if (this.__mock) { this.__mock.headers[String(k).toLowerCase()] = v; return; }
      return origSetHeader.apply(this, arguments);
    };
    proto.getResponseHeader = function (k) {
      if (this.__mock) { var h = this.__mock.res && this.__mock.res.headers; return h && h[String(k).toLowerCase()] !== undefined ? h[String(k).toLowerCase()] : null; }
      return origGetHeader.apply(this, arguments);
    };
    proto.getAllResponseHeaders = function () {
      if (this.__mock) {
        var h = (this.__mock.res && this.__mock.res.headers) || {};
        return Object.keys(h).map(function (k) { return k + ": " + h[k]; }).join("\r\n") + "\r\n";
      }
      return origGetAll.apply(this, arguments);
    };
    proto.abort = function () {
      if (this.__mock) { this.__mock.aborted = true; return; }
      return origAbort.apply(this, arguments);
    };
    proto.send = function (body) {
      var self = this, mk = this.__mock;
      if (!mk) { return origSend.apply(this, arguments); }
      setTimeout(function () {
        if (mk.aborted) { return; }
        var res = serve(mk.method, mk.m, mk.headers, typeof body === "string" ? body : "");
        mk.res = res;
        var text = res.body;
        var rt = self.responseType;
        define(self, { readyState: 2, status: res.status, statusText: res.status === 200 ? "OK" : "Error" });
        fire(self, "readystatechange");
        define(self, { readyState: 3 });
        fire(self, "readystatechange");
        var response = text;
        if (rt === "json") { try { response = JSON.parse(text); } catch (e) { response = null; } }
        else if (rt === "arraybuffer") { response = new TextEncoder().encode(text).buffer; }
        else if (rt === "blob") { response = new Blob([text], { type: res.headers["content-type"] }); }
        define(self, { readyState: 4, responseText: (rt === "" || rt === "text") ? text : undefined, response: response,
          responseXML: null });
        fire(self, "readystatechange");
        fire(self, "load", true);
        fire(self, "loadend", true);
      }, 0);
    };

    function define(o, props) {
      Object.keys(props).forEach(function (k) {
        Object.defineProperty(o, k, { configurable: true, enumerable: true, writable: true, value: props[k] });
      });
    }
    function fire(xhr, type, progress) {
      var ev;
      try { ev = progress ? new ProgressEvent(type) : new Event(type); } catch (e) { ev = new Event(type); }
      xhr.dispatchEvent(ev);
    }

    // ---- fetch ---------------------------------------------------------------------------
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url);
      var m = match(url);
      if (!m) { return origFetch.apply(this, arguments); }
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      var hdrs = {};
      new Headers((init && init.headers) || (input && input.headers) || {}).forEach(function (v, k) { hdrs[k.toLowerCase()] = v; });
      var body = init && typeof init.body === "string" ? init.body : "";
      return Promise.resolve().then(function () {
        var res = serve(method, m, hdrs, body);
        return new Response(method === "HEAD" ? null : res.body, { status: res.status, headers: res.headers });
      });
    };

    window.SalesRegisterMock.engine = engine;
  }

  window.SalesRegisterMock = { install: install };
})();
