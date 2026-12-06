// Differential test: replays queries against a live CAP server and against the in-browser engine,
// and reports any difference. Usage: node tools/diff-vs-cap.js [serviceUrl]
const fs = require('fs'), path = require('path')
const Engine = require('../site/mock/odata-engine.js')
const base = (process.argv[2] || 'http://localhost:4004/odata/v4/sales-register').replace(/\/$/, '')
const auth = 'Basic ' + Buffer.from('alice:').toString('base64')
const engine = Engine.create(JSON.parse(fs.readFileSync(path.join(__dirname, '../site/data/service-data.json'), 'utf8')))
const q = s => encodeURIComponent(s)
const synthetic = [
  "SalesRegisterItems?$count=true&$top=0",
  "SalesRegisterItems?$top=3&$skip=2",
  "SalesRegisterItems?$filter=" + q("Customer_ID eq '3100000001' and NetValue gt 1000") + "&$count=true&$select=BillingDocument,NetValue",
  "SalesRegisterItems?$filter=" + q("(Customer_ID eq '3100000001' or Customer_ID eq '3200000001') and BillingDate ge 2025-06-01 and BillingDate le 2025-12-31") + "&$count=true&$top=5",
  "SalesRegisterItems?$filter=" + q("contains(CustomerName,'roy')") + "&$count=true",
  "SalesRegisterItems?$filter=" + q("startswith(BillingDocument,'91') and not (BillingType_code eq 'F2')") + "&$count=true",
  "SalesRegisterItems?$filter=" + q("Region_code in ('24','19')") + "&$count=true",
  "SalesRegisterItems?$filter=" + q("HasCGST eq 'Yes'") + "&$count=true",
  "SalesRegisterItems?$filter=" + q("CancellationFlag eq null") + "&$count=true&$top=1",
  "SalesRegisterItems?$orderby=" + q("NetValue desc,BillingDocument") + "&$top=10&$select=BillingDocument,BillingDocumentItem,NetValue",
  "SalesRegisterItems?$orderby=" + q("CustomerName asc,BillingDate desc") + "&$top=10&$select=BillingDocument,BillingDocumentItem,CustomerName,BillingDate",
  "SalesRegisterItems?$search=roy&$count=true&$top=3&$select=BillingDocument",
  "SalesRegisterItems?$search=" + q("roy gujarat") + "&$count=true&$top=3&$select=BillingDocument",
  "SalesRegisterItems?$search=91020&$count=true&$top=3&$select=BillingDocument",
  "SalesRegisterItems(BillingDocument='9102000003',BillingDocumentItem='000010')",
  "SalesRegisterItems(BillingDocument='9102000003',BillingDocumentItem='000010')?$select=NetValue,CustomerName",
  "SalesRegisterItems(BillingDocument='nope',BillingDocumentItem='000010')",
  "SalesRegisterItems/$count",
  "SalesRegisterItems?$apply=" + q("aggregate(NetValue)"),
  "SalesRegisterItems?$apply=" + q("aggregate(NetValue with sum as S,ItemCount with sum as N,NetValue with average as A,NetValue with min as Mn,NetValue with max as Mx,$count as C)"),
  "SalesRegisterItems?$apply=" + q("filter(BillingType_code eq 'NOPE')/aggregate(NetValue,TotalTaxAmount,ItemCount,BillingDocument with countdistinct as Docs)"),
  "SalesRegisterItems?$apply=" + q("filter(BillingType_code eq 'NOPE')/groupby((Region_code),aggregate(NetValue))"),
  "SalesRegisterItems?$apply=" + q("groupby((FiscalYear,CalendarYearMonth),aggregate(NetValue,TotalTaxAmount))"),
  "SalesRegisterItems?$apply=" + q("groupby((CalendarYearMonth),aggregate(CGSTAmount,SGSTAmount,IGSTAmount,TCSAmount))") + "&$orderby=CalendarYearMonth",
  "SalesRegisterItems?$apply=" + q("groupby((Customer_ID,CustomerName),aggregate(NetValue,ItemCount))") + "&$orderby=" + q("NetValue desc") + "&$top=3&$count=true",
  "SalesRegisterItems?$apply=" + q("filter(DistributionChannel_code eq '02' and Region_code eq '24')/groupby((Customer_ID,CustomerName),aggregate(NetValue))"),
  "SalesRegisterItems?$apply=" + q("filter(BillingDate ge 2025-04-01 and BillingDate le 2025-09-30)/aggregate(NetValue,TotalTaxAmount,ItemCount,BillingDocument with countdistinct as Docs,Customer_ID with countdistinct as Customers,BillingDate with max as MaxBillingDate)"),
  "SalesRegisterItems?$apply=" + q("filter(HasIGST eq 'Yes')/aggregate(IGSTAmount)"),
  "SalesRegisterItems?$apply=" + q("groupby((BillingDocument,BillingDocumentItem,ReferenceDocumentNumber),aggregate(NetValue))") + "&$orderby=NetValue&$top=5",
  "SalesRegisterItems?$apply=" + q("aggregate(NetValue with sum as sumNet,TotalTaxAmount with sum as sumTax)"),
  "SalesRegisterItems?$apply=" + q("concat(aggregate(NetValue),groupby((Region_code),aggregate(NetValue)))"),
  "SalesRegisterItems?$apply=" + q("groupby((Region_code,RegionName),aggregate(NetValue))") + "&$search=gujarat",
  "SalesRegisterItems?$apply=" + q("filter(contains(CustomerName,'ROY'))/groupby((FiscalPeriod_code),aggregate(NetValue))"),
  "Customers?$top=100", "Customers?$filter=" + q("contains(name,'roy')") + "&$count=true",
  "Customers('3100000001')", "BillingTypes?$orderby=code&$select=code,name&$skip=0&$top=100",
  "Regions?$search=guj&$count=true", "Plants?$filter=" + q("code eq 'WE01'"),
  "DistributionChannels?$orderby=name desc"
]
const captured = JSON.parse(fs.readFileSync(path.join(__dirname, '../test/captured-queries.json'), 'utf8'))
const extra = fs.existsSync(path.join(__dirname, '../test/more-queries.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, '../test/more-queries.json'), 'utf8')) : []

function norm (v) {
  if (Array.isArray(v)) return v.map(norm)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).filter(k => !k.startsWith('@odata.metadataEtag')).sort().map(k => [k, norm(v[k])]))
  if (typeof v === 'number') return Math.round(v * 1e4) / 1e4
  return v
}
;(async () => {
  let ok = 0, bad = 0
  for (const u of [...new Set([...captured, ...extra, ...synthetic])]) {
    const r = await fetch(base + '/' + u, { headers: { authorization: auth } })
    const text = await r.text()
    const mine = engine.handle({ method: 'GET', path: decodeURIComponent(u.split('?')[0]), qs: u.includes('?') ? u.slice(u.indexOf('?') + 1) : '', headers: {}, body: '' })
    let a, b
    try { a = r.headers.get('content-type').includes('json') ? norm(JSON.parse(text)) : text; b = mine.headers['content-type'].includes('json') ? norm(JSON.parse(mine.body)) : mine.body } catch (e) { a = text; b = mine.body }
    const sa = JSON.stringify(a), sb = JSON.stringify(b)
    if (r.status !== mine.status || sa !== sb) {
      bad++
      console.log('DIFF', decodeURIComponent(u).slice(0, 220), '\n  CAP', r.status, sa.slice(0, 400), '\n  MY ', mine.status, sb.slice(0, 400))
    } else ok++
  }
  console.log(`${ok} identical, ${bad} different`)
  process.exit(bad ? 1 : 0)
})()
