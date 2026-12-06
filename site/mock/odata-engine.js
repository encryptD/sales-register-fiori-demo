/*
 * Tiny in-browser OData V4 engine for the Sales Register demo.
 *
 * It answers the requests the Fiori Elements app and the overview dashboard send to the CAP service
 * (read-only): entity sets, key reads, $metadata, $count, $select, $filter, $orderby, $top, $skip,
 * $search, $apply (filter, groupby, aggregate, compute, concat, orderby, top, skip, topcount,
 * bottomcount, search) and multipart / JSON $batch.
 *
 * It has no DOM dependency, so it also runs in Node (see test/engine.test.js).
 * Data and $metadata are the real output of the CAP service (see tools/export-data.js).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); } else { root.ODataEngine = factory(); }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var KEYS = {
    SalesRegisterItems: ["BillingDocument", "BillingDocumentItem"], Customers: ["ID"], Materials: ["ID"]
  };
  var SEARCHABLE = ["BillingDocument", "ReferenceDocumentNumber", "Material_ID", "CustomerName", "RegionName", "PlantName",
    "DistributionChannelName", "ProductGroupName"];
  var NUMERIC = { "Edm.Decimal": 1, "Edm.Int16": 1, "Edm.Int32": 1, "Edm.Int64": 1, "Edm.Double": 1, "Edm.Single": 1, "Edm.Byte": 1 };

  // ---------------------------------------------------------------- helpers
  function ODataError(status, message) { var e = new Error(message); e.status = status; return e; }

  /** Splits s on `sep` at nesting depth 0 (outside quotes and parentheses). */
  function splitTop(s, sep) {
    var out = [], depth = 0, q = false, cur = "";
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) { cur += c; if (c === "'") { if (s[i + 1] === "'") { cur += "'"; i++; } else { q = false; } } continue; }
      if (c === "'") { q = true; cur += c; continue; }
      if (c === "(") { depth++; } else if (c === ")") { depth--; }
      if (c === sep && depth === 0) { out.push(cur); cur = ""; } else { cur += c; }
    }
    out.push(cur);
    return out;
  }

  function cmp(a, b) {
    if (a === b) { return 0; }
    if (a === null || a === undefined) { return -1; }
    if (b === null || b === undefined) { return 1; }
    return a < b ? -1 : 1;
  }

  // ---------------------------------------------------------------- $filter / expression parser
  var TOKEN = /\s*(?:('(?:[^']|'')*')|(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2})?)|(\d{4}-\d{2}-\d{2})|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z_$@][A-Za-z0-9_$@./]*)|(\(|\)|,))/y;

  function tokenize(src) {
    var toks = [], pos = 0;
    TOKEN.lastIndex = 0;
    while (pos < src.length) {
      if (/^\s*$/.test(src.slice(pos))) { break; }
      TOKEN.lastIndex = pos;
      var m = TOKEN.exec(src);
      if (!m) { throw ODataError(400, "Cannot parse expression near: " + src.slice(pos, pos + 30)); }
      pos = TOKEN.lastIndex;
      if (m[1] !== undefined) { toks.push({ t: "str", v: m[1].slice(1, -1).replace(/''/g, "'") }); }
      else if (m[2] !== undefined) { toks.push({ t: "str", v: m[2] }); }
      else if (m[3] !== undefined) { toks.push({ t: "str", v: m[3] }); }
      else if (m[4] !== undefined) { toks.push({ t: "num", v: Number(m[4]) }); }
      else if (m[5] !== undefined) { toks.push({ t: "id", v: m[5] }); }
      else { toks.push({ t: "p", v: m[6] }); }
    }
    return toks;
  }

  /** Parses a $filter / compute expression into an AST. */
  function parseExpr(src) {
    var toks = tokenize(src), i = 0;
    function peek() { return toks[i]; }
    function isId(v) { return toks[i] && toks[i].t === "id" && toks[i].v.toLowerCase() === v; }
    function expectP(v) { if (!toks[i] || toks[i].v !== v || toks[i].t !== "p") { throw ODataError(400, "Expected " + v + " in: " + src); } i++; }

    function parseOr() { var l = parseAnd(); while (isId("or")) { i++; l = { op: "or", l: l, r: parseAnd() }; } return l; }
    function parseAnd() { var l = parseNot(); while (isId("and")) { i++; l = { op: "and", l: l, r: parseNot() }; } return l; }
    function parseNot() { if (isId("not")) { i++; return { op: "not", e: parseNot() }; } return parseCmp(); }
    function parseCmp() {
      var l = parseAdd();
      var t = peek();
      if (t && t.t === "id") {
        var v = t.v.toLowerCase();
        if (["eq", "ne", "gt", "ge", "lt", "le"].indexOf(v) >= 0) { i++; return { op: v, l: l, r: parseAdd() }; }
        if (v === "in") {
          i++; expectP("(");
          var list = [];
          while (peek() && peek().v !== ")") { list.push(parseAdd()); if (peek() && peek().v === ",") { i++; } }
          expectP(")");
          return { op: "in", l: l, list: list };
        }
      }
      return l;
    }
    function parseAdd() {
      var l = parseMul();
      while (peek() && peek().t === "id" && (peek().v === "add" || peek().v === "sub")) { var o = toks[i++].v; l = { op: o, l: l, r: parseMul() }; }
      return l;
    }
    function parseMul() {
      var l = parsePrimary();
      while (peek() && peek().t === "id" && (peek().v === "mul" || peek().v === "div" || peek().v === "divby" || peek().v === "mod")) {
        var o = toks[i++].v; l = { op: o, l: l, r: parsePrimary() };
      }
      return l;
    }
    function parsePrimary() {
      var t = toks[i++];
      if (!t) { throw ODataError(400, "Unexpected end of expression: " + src); }
      if (t.t === "str") { return { lit: t.v }; }
      if (t.t === "num") { return { lit: t.v }; }
      if (t.t === "p" && t.v === "(") { var e = parseOr(); expectP(")"); return e; }
      if (t.t === "id") {
        var low = t.v.toLowerCase();
        if (low === "true") { return { lit: true }; }
        if (low === "false") { return { lit: false }; }
        if (low === "null") { return { lit: null }; }
        if (peek() && peek().v === "(" && peek().t === "p") {
          i++;
          var args = [];
          while (peek() && peek().v !== ")") { args.push(parseOr()); if (peek() && peek().v === ",") { i++; } }
          expectP(")");
          return { fn: low, args: args };
        }
        return { prop: t.v };
      }
      throw ODataError(400, "Unexpected token in expression: " + src);
    }
    var ast = parseOr();
    if (i < toks.length) { throw ODataError(400, "Unexpected trailing tokens in: " + src); }
    return ast;
  }

  function evalExpr(n, row) {
    if (n.lit !== undefined) { return n.lit; }
    if (n.prop !== undefined) { var v = row[n.prop]; return v === undefined ? null : v; }
    if (n.fn) {
      var a = n.args.map(function (x) { return evalExpr(x, row); });
      var s = a[0] === null || a[0] === undefined ? null : a[0];
      switch (n.fn) {
        // the CAP/SQLite service compares case-sensitively
        case "contains": return s !== null && String(s).indexOf(String(a[1])) >= 0;
        case "startswith": return s !== null && String(s).indexOf(String(a[1])) === 0;
        case "endswith": { var t = String(a[1]); return s !== null && String(s).slice(-t.length) === t; }
        case "tolower": return s === null ? null : String(s).toLowerCase();
        case "toupper": return s === null ? null : String(s).toUpperCase();
        case "length": return s === null ? null : String(s).length;
        case "trim": return s === null ? null : String(s).trim();
        case "concat": return String(a[0]) + String(a[1]);
        case "substring": return s === null ? null : (a.length > 2 ? String(s).substr(a[1], a[2]) : String(s).substr(a[1]));
        case "indexof": return s === null ? null : String(s).indexOf(String(a[1]));
        case "year": return s === null ? null : Number(String(s).slice(0, 4));
        case "month": return s === null ? null : Number(String(s).slice(5, 7));
        case "day": return s === null ? null : Number(String(s).slice(8, 10));
        case "round": return Math.round(a[0]);
        case "floor": return Math.floor(a[0]);
        case "ceiling": return Math.ceil(a[0]);
        default: throw ODataError(501, "Unsupported function " + n.fn);
      }
    }
    switch (n.op) {
      case "or": return !!evalExpr(n.l, row) || !!evalExpr(n.r, row);
      case "and": return !!evalExpr(n.l, row) && !!evalExpr(n.r, row);
      case "not": return !evalExpr(n.e, row);
      case "in": { var lv = evalExpr(n.l, row); return n.list.some(function (x) { return looseEq(lv, evalExpr(x, row)); }); }
      case "eq": return looseEq(evalExpr(n.l, row), evalExpr(n.r, row));
      case "ne": return !looseEq(evalExpr(n.l, row), evalExpr(n.r, row));
      case "gt": case "ge": case "lt": case "le": {
        var x = evalExpr(n.l, row), y = evalExpr(n.r, row);
        if (x === null || y === null) { return false; }
        var c = cmp(x, y);
        return n.op === "gt" ? c > 0 : n.op === "ge" ? c >= 0 : n.op === "lt" ? c < 0 : c <= 0;
      }
      case "add": return evalExpr(n.l, row) + evalExpr(n.r, row);
      case "sub": return evalExpr(n.l, row) - evalExpr(n.r, row);
      case "mul": return evalExpr(n.l, row) * evalExpr(n.r, row);
      case "div": case "divby": return evalExpr(n.l, row) / evalExpr(n.r, row);
      case "mod": return evalExpr(n.l, row) % evalExpr(n.r, row);
    }
    throw ODataError(400, "Cannot evaluate expression");
  }

  function looseEq(a, b) {
    if (a === null || a === undefined) { return b === null || b === undefined; }
    if (b === null || b === undefined) { return false; }
    return a === b;
  }

  // ---------------------------------------------------------------- engine factory
  function create(db) {
    var types = parseMetadataTypes(db.metadata);
    var sets = {};
    Object.keys(db.sets).forEach(function (name) {
      var rows = db.sets[name];
      var tmap = types[entityTypeOf(db.metadata, name)] || {};
      sets[name] = {
        name: name, keys: KEYS[name] || ["code"], types: tmap,
        raw: rows,
        typed: rows.map(function (r) { return typeRow(r, tmap); })
      };
      // default order: by key (what the database returns for the CAP service)
      var order = sets[name].keys;
      var idx = sets[name].raw.map(function (_, i) { return i; }).sort(function (a, b) {
        for (var k = 0; k < order.length; k++) { var c = cmp(sets[name].typed[a][order[k]], sets[name].typed[b][order[k]]); if (c) { return c; } }
        return 0;
      });
      sets[name].raw = idx.map(function (i) { return rows[i]; });
      sets[name].typed = sets[name].raw.map(function (r) { return typeRow(r, tmap); });
    });

    function typeRow(r, tmap) {
      var o = {};
      Object.keys(r).forEach(function (k) {
        var v = r[k];
        o[k] = (v !== null && tmap[k] && NUMERIC[tmap[k].type]) ? Number(v) : v;
      });
      return o;
    }

    // ------------------------------------------------------------ $apply
    function defaultMethod(set, prop) {
      var t = set.types[prop];
      if (prop === "CompanyCodeCurrency") { return "max"; }
      if (t && NUMERIC[t.type]) { return "sum"; }
      return "max";
    }

    function scaleOf(set, prop) { var t = set.types[prop]; return t && t.scale !== undefined ? t.scale : null; }

    function aggregateRows(rows, items, set) {
      var out = {};
      items.forEach(function (it) {
        var vals;
        if (it.count) { out[it.alias] = rows.length; return; }
        var m = it.method || defaultMethod(set, it.prop);
        var alias = it.alias || it.prop;
        vals = rows.map(function (r) { return it.expr ? evalExpr(it.expr, r) : r[it.prop]; }).filter(function (v) { return v !== null && v !== undefined; });
        var res;
        switch (m) {
          case "sum": {
            if (!vals.length) { res = null; break; }
            var sc = scaleOf(set, it.prop);
            var s = vals.reduce(function (a, b) { return a + b; }, 0);
            var p = Math.pow(10, sc === null ? 6 : sc);
            res = Math.round(s * p) / p;
            break;
          }
          case "average": res = vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null; break;
          case "min": res = vals.length ? vals.reduce(function (a, b) { return cmp(a, b) <= 0 ? a : b; }) : null; break;
          case "max": res = vals.length ? vals.reduce(function (a, b) { return cmp(a, b) >= 0 ? a : b; }) : null; break;
          case "countdistinct": res = Object.keys(vals.reduce(function (acc, v) { acc[typeof v + ":" + v] = 1; return acc; }, {})).length; break;
          default: throw ODataError(501, "Unsupported aggregation method " + m);
        }
        out[alias] = res;
      });
      return out;
    }

    function parseAggregateItems(arg, set) {
      return splitTop(arg, ",").map(function (raw) {
        raw = raw.trim();
        var m = /^\$count\s+as\s+(\w+)$/i.exec(raw);
        if (m) { return { count: true, alias: m[1] }; }
        m = /^(.*?)\s+with\s+(sum|min|max|average|countdistinct)\s+as\s+(\w+)$/i.exec(raw);
        if (m) { return { prop: m[1].trim(), method: m[2].toLowerCase(), alias: m[3], expr: /^[\w./]+$/.test(m[1].trim()) ? null : parseExpr(m[1]) }; }
        m = /^(.*?)\s+as\s+(\w+)$/i.exec(raw);
        if (m) { return { prop: m[1].trim(), alias: m[2], expr: parseExpr(m[1]) }; }
        // AggregatedProperty shortcuts such as sumCGSTAmount
        var sm = /^(sum|min|max|avg)([A-Z]\w*)$/.exec(raw);
        if (!set.types[raw] && sm && set.types[sm[2]]) { return { prop: sm[2], alias: raw, method: sm[1] === "avg" ? "average" : sm[1] }; }
        return { prop: raw };
      });
    }

    /** Runs a transformation chain (a/b/c) on rows. Group results are plain objects (typed). */
    function runChain(chain, rows, set, ctx) {
      splitTop(chain, "/").forEach(function (step) {
        step = step.trim();
        var m = /^(\w+)\(([\s\S]*)\)$/.exec(step);
        if (!m) { if (step === "identity") { return; } throw ODataError(400, "Cannot parse transformation: " + step); }
        var name = m[1], arg = m[2];
        switch (name) {
          case "identity": break;
          case "filter": { var ast = parseExpr(arg); rows = rows.filter(function (r) { return evalExpr(ast, r); }); break; }
          case "search": rows = searchRows(rows, arg, SEARCHABLE); break;
          case "compute": {
            var items = splitTop(arg, ",").map(function (x) { var mm = /^([\s\S]*)\s+as\s+(\w+)$/i.exec(x.trim()); return { expr: parseExpr(mm[1]), alias: mm[2] }; });
            rows = rows.map(function (r) { var o = Object.assign({}, r); items.forEach(function (it) { o[it.alias] = evalExpr(it.expr, o); }); return o; });
            break;
          }
          case "aggregate": rows = [aggregateRows(rows, parseAggregateItems(arg, set), set)]; break;
          case "groupby": {
            var parts = splitTop(arg, ",");
            var propList = parts[0].trim().replace(/^\(|\)$/g, "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
            var rest = parts.slice(1).join(",").trim();
            var groups = {}, order = [];
            rows.forEach(function (r) {
              var key = JSON.stringify(propList.map(function (p) { return r[p] === undefined ? null : r[p]; }));
              if (!groups[key]) { groups[key] = []; order.push(key); }
              groups[key].push(r);
            });
            order.sort(function (a, b) {
              var A = JSON.parse(a), B = JSON.parse(b);
              for (var k = 0; k < A.length; k++) { var c = cmp(A[k], B[k]); if (c) { return c; } }
              return 0;
            });
            rows = order.map(function (key) {
              var g = groups[key], o = {};
              if (rest) {
                var res = [g];
                var aggM = /^aggregate\(([\s\S]*)\)$/.exec(rest);
                if (aggM) { o = aggregateRows(g, parseAggregateItems(aggM[1], set), set); }
              }
              propList.forEach(function (p) { o[p] = g[0][p] === undefined ? null : g[0][p]; });
              return o;
            });
            break;
          }
          case "concat": {
            var chains = splitTop(arg, ",");
            var base = rows, all = [];
            chains.forEach(function (c) { all = all.concat(runChain(c.trim(), base, set, ctx)); });
            rows = all;
            break;
          }
          case "orderby": rows = orderRows(rows, arg); break;
          case "top": rows = rows.slice(0, Number(arg)); break;
          case "skip": rows = rows.slice(Number(arg)); break;
          case "topcount": case "bottomcount": {
            var pp = splitTop(arg, ",");
            var n = Number(pp[0]), prop = pp[1].trim();
            rows = rows.slice().sort(function (a, b) { return name === "topcount" ? cmp(b[prop], a[prop]) : cmp(a[prop], b[prop]); }).slice(0, n);
            break;
          }
          default: throw ODataError(501, "Unsupported transformation " + name);
        }
      });
      return rows;
    }

    function searchRows(rows, term, fields) {
      var words = [], re = /"([^"]*)"|(\S+)/g, m;
      while ((m = re.exec(term))) { words.push((m[1] !== undefined ? m[1] : m[2]).toLowerCase()); }
      words = words.filter(function (w) { return w !== "and"; });
      return rows.filter(function (r) {
        return words.every(function (w) {
          return fields.some(function (f) { return r[f] !== null && r[f] !== undefined && String(r[f]).toLowerCase().indexOf(w) >= 0; });
        });
      });
    }

    function orderRows(rows, spec) {
      var keys = splitTop(spec, ",").map(function (s) {
        var p = s.trim().split(/\s+/);
        return { prop: p[0], dir: (p[1] || "asc").toLowerCase() === "desc" ? -1 : 1 };
      });
      return rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) {
        for (var k = 0; k < keys.length; k++) {
          var c = cmp(a.r[keys[k].prop], b.r[keys[k].prop]) * keys[k].dir;
          if (c) { return c; }
        }
        return a.i - b.i;
      }).map(function (x) { return x.r; });
    }

    // ------------------------------------------------------------ entity requests
    function readSet(set, query, key) {
      var rows;
      var aggregated = false;
      if (key) {
        rows = set.typed.filter(function (r) { return Object.keys(key).every(function (k) { return String(r[k]) === String(key[k]); }); });
        if (!rows.length) { throw ODataError(404, "Not found"); }
        var rawRow = set.raw[set.typed.indexOf(rows[0])];
        return { single: applySelect(rawRow, query.$select, false, set) };
      }
      rows = set.typed;
      var rawIndex = null;
      if (query.$apply) {
        aggregated = true;
        rows = runChain(query.$apply, rows, set, {});
      } else {
        rawIndex = true;
      }
      if (query.$search) {
        rows = aggregated ? searchRows(rows, query.$search, groupedCols(query.$apply, SEARCHABLE)) :
          searchRows(rows, query.$search, set.name === "SalesRegisterItems" ? SEARCHABLE : stringProps(set));
      }
      if (query.$filter) { var ast = parseExpr(query.$filter); rows = rows.filter(function (r) { return evalExpr(ast, r); }); }
      if (query.$orderby) { rows = orderRows(rows, query.$orderby); }
      var count = rows.length;
      var skip = Number(query.$skip || 0);
      var top = query.$top !== undefined ? Number(query.$top) : Infinity;
      rows = rows.slice(skip, skip + top);
      if (rawIndex) {
        // restore the raw (string decimal) representation for plain reads
        var pos = new Map(set.typed.map(function (r, i) { return [r, i]; }));
        rows = rows.map(function (r) { return set.raw[pos.get(r)]; });
      }
      rows = rows.map(function (r) { return applySelect(r, query.$select, aggregated, set); });
      return { rows: rows, count: query.$count === "true" ? count : undefined };
    }

    function groupedCols(apply, fallback) {
      var m = /groupby\(\(([^)]*)\)/.exec(apply);
      return m ? m[1].split(",").map(function (s) { return s.trim(); }) : fallback;
    }
    function stringProps(set) { return Object.keys(set.types).filter(function (k) { return set.types[k].type === "Edm.String"; }); }

    function applySelect(row, select, noKeys, set) {
      if (!select) { return row; }
      var o = {};
      if (!noKeys && set) { set.keys.forEach(function (k) { o[k] = row[k]; }); }
      select.split(",").map(function (s) { return s.trim(); }).forEach(function (k) { if (k in row) { o[k] = row[k]; } });
      return o;
    }

    // ------------------------------------------------------------ request dispatch
    function parseQuery(qs) {
      var q = {};
      (qs || "").split("&").forEach(function (kv) {
        if (!kv) { return; }
        var i = kv.indexOf("=");
        var k = decodeURIComponent((i < 0 ? kv : kv.slice(0, i)).replace(/\+/g, "%20"));
        var v = i < 0 ? "" : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, "%20"));
        q[k] = v;
      });
      return q;
    }

    function parseKey(str, set) {
      var key = {};
      var parts = splitTop(str, ",");
      parts.forEach(function (p) {
        var m = /^\s*(?:(\w+)\s*=\s*)?'((?:[^']|'')*)'\s*$/.exec(p);
        if (!m) { throw ODataError(400, "Bad key predicate: " + str); }
        key[m[1] || "$single"] = m[2].replace(/''/g, "'");
      });
      if (key.$single !== undefined) { var only = {}; only[set.keys[0]] = key.$single; return only; }
      return key;
    }

    function jsonResponse(status, obj, ctype) {
      return { status: status, headers: { "content-type": ctype || "application/json; charset=utf-8", "odata-version": "4.0" }, body: JSON.stringify(obj) };
    }
    function errorResponse(e) {
      var status = e.status || 500;
      return jsonResponse(status, { error: { "@Common.numericSeverity": 4, code: String(status), message: status === 404 ? "Not Found" : e.message } });
    }

    /** Handles one non-batch request. `path` is relative to the service root. */
    var etag = 'W/"' + hash(db.metadata) + '"';
    function handleOne(method, path, qs) {
      try {
        var query = parseQuery(qs);
        if (path === "" || path === "/") {
          if (method === "HEAD") { return { status: 200, headers: { "odata-version": "4.0", "content-type": "application/json", etag: etag }, body: "" }; }
          var root = jsonResponse(200, { "@odata.context": "$metadata", "@odata.metadataEtag": etag, value: Object.keys(sets).map(function (n) { return { name: n, url: n }; }) });
          root.headers.etag = etag;
          return root;
        }
        if (path === "$metadata") {
          return { status: 200, headers: { "content-type": "application/xml; charset=utf-8", "odata-version": "4.0", etag: etag }, body: db.metadata };
        }
        if (method !== "GET" && method !== "HEAD") { throw ODataError(405, "The demo is read-only"); }
        var m = /^(\w+)(?:\(([^)]*(?:\([^)]*\)[^)]*)*)\))?(\/\$count)?$/.exec(path);
        if (!m || !sets[m[1]]) { throw ODataError(404, "Not found: " + path); }
        var set = sets[m[1]];
        if (m[3]) {
          var cnt = readSet(set, Object.assign({}, query, { $top: undefined, $skip: undefined, $select: undefined }));
          return { status: 200, headers: { "content-type": "text/plain", "odata-version": "4.0" }, body: String(cnt.rows.length) };
        }
        var res = readSet(set, query, m[2] ? parseKey(m[2], set) : null);
        if (res.single) {
          return jsonResponse(200, Object.assign({ "@odata.context": "$metadata#" + set.name + "/$entity" }, res.single));
        }
        var body = { "@odata.context": "$metadata#" + set.name };
        if (res.count !== undefined) { body["@odata.count"] = res.count; }
        body.value = res.rows;
        return jsonResponse(200, body);
      } catch (e) {
        if (!e.status) { e.status = 500; }
        return errorResponse(e);
      }
    }

    function splitUrl(rel) {
      var qi = rel.indexOf("?");
      var p = qi < 0 ? rel : rel.slice(0, qi);
      return { path: decodeURIComponent(p).replace(/^\/+/, ""), qs: qi < 0 ? "" : rel.slice(qi + 1) };
    }

    var STATUS = { 200: "OK", 400: "Bad Request", 404: "Not Found", 405: "Method Not Allowed", 500: "Internal Server Error", 501: "Not Implemented" };

    function handleMultipartBatch(body, boundary) {
      var parts = body.split("--" + boundary).slice(1).filter(function (p) { return !/^--/.test(p.trim()) && p.trim() !== ""; });
      var out = "";
      parts.forEach(function (part) {
        var seg = part.replace(/^\r?\n/, "");
        var sep = seg.search(/\r?\n\r?\n/);
        var partHeaders = seg.slice(0, sep);
        var rest = seg.slice(sep).replace(/^\r?\n\r?\n/, "");
        if (/multipart\/mixed/i.test(partHeaders)) { throw ODataError(400, "Change sets are not supported by the read-only demo"); }
        var line = /^(GET|HEAD|POST|PUT|PATCH|DELETE)\s+(\S+)/.exec(rest.trim());
        var sp = splitUrl(line[2]);
        var r = handleOne(line[1], sp.path, sp.qs);
        out += "--" + "RESP" + "\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\n" +
          "HTTP/1.1 " + r.status + " " + (STATUS[r.status] || "") + "\r\n" +
          "odata-version: 4.0\r\ncontent-type: " + r.headers["content-type"] + "\r\n\r\n" + r.body + "\r\n";
      });
      return out;
    }

    /**
     * @param {{method:string, path:string, qs:string, headers:Object, body:string}} req path relative to the service root
     * @returns {{status:number, headers:Object, body:string}}
     */
    function handle(req) {
      if (req.path === "$batch" && req.method === "POST") {
        var ctype = (req.headers["content-type"] || "");
        if (/application\/json/i.test(ctype)) {
          var payload = JSON.parse(req.body), responses = [];
          payload.requests.forEach(function (r) {
            var sp = splitUrl(r.url);
            var res = handleOne(r.method, sp.path, sp.qs);
            responses.push({ id: r.id, status: res.status, headers: { "content-type": res.headers["content-type"], "odata-version": "4.0" },
              body: /json/.test(res.headers["content-type"]) && res.body ? JSON.parse(res.body) : res.body });
          });
          return jsonResponse(200, { responses: responses });
        }
        var bm = /boundary=([^;\s]+)/i.exec(ctype);
        if (!bm) { return errorResponse(ODataError(400, "Missing batch boundary")); }
        var boundary = bm[1].replace(/^"|"$/g, "");
        var resp = handleMultipartBatch(req.body, boundary).split("--RESP").join("--" + boundary);
        return { status: 200, headers: { "content-type": "multipart/mixed;boundary=" + boundary, "odata-version": "4.0" }, body: resp + "--" + boundary + "--\r\n" };
      }
      return handleOne(req.method, req.path, req.qs);
    }

    return { handle: handle, sets: sets };
  }

  function hash(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) { h = ((h << 5) + h + str.charCodeAt(i)) | 0; }
    return (h >>> 0).toString(36);
  }

  // ---------------------------------------------------------------- metadata helpers
  function entityTypeOf(xml, setName) {
    var m = new RegExp('<EntitySet Name="' + setName + '"\\s+EntityType="[^"]*?\\.(\\w+)"').exec(xml);
    return m ? m[1] : setName;
  }
  function parseMetadataTypes(xml) {
    var out = {}, re = /<EntityType Name="(\w+)"[^>]*>([\s\S]*?)<\/EntityType>/g, m;
    while ((m = re.exec(xml))) {
      var props = {}, pre = /<Property\s+([^>]*?)\/?>/g, pm;
      while ((pm = pre.exec(m[2]))) {
        var attrs = {}, are = /(\w+)="([^"]*)"/g, am;
        while ((am = are.exec(pm[1]))) { attrs[am[1]] = am[2]; }
        props[attrs.Name] = { type: attrs.Type, scale: attrs.Scale !== undefined && /^\d+$/.test(attrs.Scale) ? Number(attrs.Scale) : undefined };
      }
      out[m[1]] = props;
    }
    return out;
  }

  return { create: create, _parseExpr: parseExpr };
});
