// Exports the real service data + $metadata from a running CAP server into site/data/service-data.json.
// Usage: node tools/export-data.js [serviceUrl]   (default http://localhost:4004/odata/v4/sales-register, user alice)
const fs = require('fs'), path = require('path')
const base = (process.argv[2] || 'http://localhost:4004/odata/v4/sales-register').replace(/\/$/, '')
const auth = 'Basic ' + Buffer.from('alice:').toString('base64')
const get = async p => { const r = await fetch(base + p, { headers: { authorization: auth } }); if (!r.ok) throw new Error(p + ' ' + r.status); return r }
;(async () => {
  const metadata = await (await get('/$metadata')).text()
  const root = await (await get('/')).json()
  const sets = {}
  for (const e of root.value) sets[e.name] = (await (await get('/' + e.url + '?$top=100000')).json()).value
  const out = path.join(__dirname, '../site/data/service-data.json')
  fs.writeFileSync(out, JSON.stringify({ metadata, sets }))
  console.log('wrote', out, Object.entries(sets).map(([k, v]) => k + ':' + v.length).join(' '))
})()
