// Offline checks for the in-browser OData engine against the totals of the Excel / CAP service.
// Run: node --test test/
const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs'), path = require('path')
const Engine = require('../site/mock/odata-engine.js')
const engine = Engine.create(JSON.parse(fs.readFileSync(path.join(__dirname, '../site/data/service-data.json'), 'utf8')))
const get = (p, qs = '') => { const r = engine.handle({ method: 'GET', path: p, qs, headers: {}, body: '' }); return { status: r.status, json: r.headers['content-type'].includes('json') ? JSON.parse(r.body) : r.body } }
const q = s => encodeURIComponent(s)

describe('in-browser OData engine', () => {
  it('serves $metadata and the service document', () => {
    assert.ok(get('$metadata').json.includes('SalesRegisterItems'))
    assert.equal(get('').json.value.length, 12)
  })
  it('has all 135 items and the KPI totals (INR 70,46,422.91 net; 3,82,084.65 tax)', () => {
    assert.equal(get('SalesRegisterItems', '$count=true&$top=0').json['@odata.count'], 135)
    const [t] = get('SalesRegisterItems', '$apply=' + q('aggregate(NetValue,TotalTaxAmount,ItemCount,BillingDocument with countdistinct as Docs,Customer_ID with countdistinct as Customers,BillingDate with max as MaxBillingDate)')).json.value
    assert.deepEqual(t, { NetValue: 7046422.91, TotalTaxAmount: 382084.65, ItemCount: 135, Docs: 72, Customers: 6, MaxBillingDate: '2026-03-19' })
  })
  it('groups by billing type and reconciles the bridge', () => {
    const rows = get('SalesRegisterItems', '$apply=' + q('groupby((BillingType_code),aggregate(NetValue))')).json.value
    assert.deepEqual(rows.map(r => [r.BillingType_code, r.NetValue]), [['CBRE', -952300], ['F2', 7978692.91], ['G2', -64.2], ['L2', 20094.2]])
  })
  it('supports $filter, $orderby, $top/$skip, key reads, $search and $batch', () => {
    assert.equal(get('SalesRegisterItems', '$count=true&$filter=' + q("HasCGST eq 'Yes'")).json['@odata.count'], 7)
    assert.equal(get('SalesRegisterItems', '$orderby=NetValue&$top=1&$select=NetValue').json.value[0].NetValue, '-951716.00')
    assert.equal(get("SalesRegisterItems(BillingDocument='9102000003',BillingDocumentItem='000010')").json.CustomerName, 'XYD Export')
    assert.equal(get('SalesRegisterItems', '$count=true&$search=91020&$top=0').json['@odata.count'], 2)
    const b = '--b\r\nContent-Type:application/http\r\nContent-Transfer-Encoding:binary\r\n\r\nGET Plants?$top=1 HTTP/1.1\r\nAccept:application/json\r\n\r\n\r\n--b\r\nContent-Type:application/http\r\n\r\nGET Regions?$count=true&$top=0 HTTP/1.1\r\n\r\n\r\n--b--'
    const r = engine.handle({ method: 'POST', path: '$batch', qs: '', headers: { 'content-type': 'multipart/mixed;boundary=b' }, body: b })
    assert.equal(r.status, 200)
    assert.equal((r.body.match(/HTTP\/1.1 200 OK/g) || []).length, 2)
    assert.ok(r.body.includes('"@odata.count":5'))
  })
  it('invoiced quantity per unit matches the Excel (PC 1476, WP 275, TON 60, KG 1) and is never added across units', () => {
    const rows = get('SalesRegisterItems', '$apply=' + q('groupby((SalesUnit),aggregate(InvoicedQuantity))')).json.value
    assert.deepEqual(Object.fromEntries(rows.map(r => [r.SalesUnit, r.InvoicedQuantity])), { KG: 1, PC: 1476, TON: 60, WP: 275 })
    const ch = get('SalesRegisterItems', '$apply=' + q('groupby((DistributionChannel_code,SalesUnit),aggregate(InvoicedQuantity))')).json.value
    assert.deepEqual(ch.filter(r => r.DistributionChannel_code === '02').map(r => [r.SalesUnit, r.InvoicedQuantity]), [['PC', 49], ['WP', 46]])
    const mat = get('SalesRegisterItems', '$apply=' + q('groupby((Material_ID,SalesUnit),aggregate(InvoicedQuantity))')).json.value
    assert.equal(mat.length, 9)
  })
  it('is read-only', () => {
    assert.equal(engine.handle({ method: 'POST', path: 'SalesRegisterItems', qs: '', headers: {}, body: '{}' }).status, 405)
  })
})
