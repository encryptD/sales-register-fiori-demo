# Sales Register: static demo (GitHub Pages)

**Live demo: https://encryptd.github.io/sales-register-fiori-demo/**

This is a static copy of the Sales Register app from the private repo
[`encryptD/sales-register-fiori-source`](https://github.com/encryptD/sales-register-fiori-source) (branch `feature/alp-app`).
The original is a SAP CAP (Node.js) service with a Fiori Elements (OData V4) app. This demo runs the same
UI with no backend, so it can be hosted on GitHub Pages.

> **Data notice:** the demo contains the **real FY 2025-26 sales register extract** of company code WESL
> (135 billing items): customer names, GSTINs, addresses and amounts. This repository is public on purpose.

![Sales Register Overview](docs/overview.png)

## What you can do

- **Overview dashboard** (landing page): Net Sales 70.46 L and Export Share 63.99 %, three **Invoice Qty tiles**
  (Distribution Channel, Region and Customer wise; 1,476 PC plus 275 WP, 60 TON, 1 KG, never added across units),
  Domestic vs Export bar, channel donut, **Product Wise Invoice Qty** bar chart, the Sales Bridge
  waterfall and the summary table. Lakhs/Crores switch, filter bar with an optional comparison period.
- **Drill-down:** click a channel donut slice to go Channel > Region > Customer > Billing Document. Any tile row, product bar,
  bridge step or summary row opens the filtered **Analytical List Page** (chart, visual filters, table).
  A row opens the **object page**.
- Everything is read-only.

## How it works without a backend

| Piece | What it is |
|---|---|
| `site/` | the Fiori Elements app (UI5 **1.145.0** from `https://ui5.sap.com`, Horizon theme), copied unchanged from `app/salesregister/webapp` except `index.html` and the relative service URL in `manifest.json` |
| `site/data/service-data.json` | the real `$metadata` and all entity sets exported from the CAP service (`tools/export-data.js`) |
| `site/mock/odata-engine.js` | a small OData V4 engine: `$metadata`, entity sets, key reads, `$count`, `$select`, `$filter`, `$orderby`, `$top/$skip`, `$search`, `$apply` (`filter`, `groupby`, `aggregate` incl. `countdistinct`/`max`, `concat`, ...) and multipart/JSON `$batch` |
| `site/mock/odata-mock.js` | patches `XMLHttpRequest` and `fetch` in the page so every call to `.../odata/v4/sales-register/` is answered by the engine. Nothing is sent to a server. |

`index.html` loads the data, installs the mock, and then bootstraps UI5. All paths are relative, so the app works
under any sub-path such as `https://encryptd.github.io/sales-register-fiori-demo/`.

### Checked against the real service

`tools/diff-vs-cap.js` replays 89 queries (everything the app sends while you click through it, plus extra
`$filter`/`$apply`/`$search` cases) against a running CAP server and against the engine. All 89 responses are
identical. `test/engine.test.js` checks the key totals offline (`npm test`), and the GitHub Action runs it before each deploy.

## Limitations

- It is a demo: only the queries the app issues (and the usual OData V4 read options) are supported. No writes, no
  `$expand`, no navigation properties. String functions such as `contains()` are case-sensitive, like the CAP/SQLite service.
- The page needs internet access to load UI5 from the SAP CDN.
- The CAP service in the private repo is the real application (authorization, HANA, BTP deployment); this repo has none of that.

## Run locally

```bash
npm test
npx http-server site -p 8080 -c-1      # http://localhost:8080
```

To refresh the data from a running CAP server: `npm run export-data` (default `http://localhost:4004/odata/v4/sales-register`, user `alice`).

## Deployment

`.github/workflows/pages.yml` runs the tests and deploys the `site/` folder with `actions/deploy-pages` on every push
to `main` (Settings > Pages > Source: GitHub Actions).
