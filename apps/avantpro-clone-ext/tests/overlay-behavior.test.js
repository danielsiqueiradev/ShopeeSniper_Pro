const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../src/search_sales.js'), 'utf8') + '\n' +
  readFileSync(path.join(__dirname, '../src/content_overlay.js'), 'utf8');
const overlay = source.replace(/\}\)\(\);\s*$/, `
  globalThis.state = { autoTrackOpportunities, decorateVisibleCards, exportCSV, isOppCandidate,
    items, maybeRenderDrawer, ratings, refreshTopBar };
})();`);
const product = (id) => 'https://fixture.invalid/product/1/' + id;

function fixture(paused = false, href = product(2), scripts = [], sweepContext) {
  let receive, reply, drawer, csv, flush;
  const messages = [], initial = [], posted = [], fields = new Map(), scrolls = [], intervals = new Map();
  const links = [{ href: product(2), innerText: '10mil+ Vendidos' }], pdpSold = [];
  const location = new URL(href);
  const bar = { querySelector: () => ({}) };
  const ctx = {
    console: { log() {}, warn() {} },
    Blob,
    URL: { createObjectURL: (blob) => { csv = blob; return 'blob:fixture'; }, revokeObjectURL() {} },
    URLSearchParams,
    location,
    window: { location, addEventListener: (_type, fn) => { receive = fn; },
      scrollTo: ({ top }) => scrolls.push(top), postMessage: (msg) => posted.push(msg) },
    localStorage: { getItem: (key) => key === 'ssp_tracker_on' && paused ? '0' : null, setItem() {} },
    document: {
      documentElement: { scrollHeight: 1000 },
      body: { innerText: '', appendChild: (node) => { drawer = node; } },
      getElementById: (id) => id === 'ssp-drawer' ? drawer : id === 'ssp-topbar' ? bar : null,
      querySelectorAll: (selector) => selector.startsWith('a[') ? links : selector === 'script' ? scripts :
        selector === 'div, span, button, section' ? pdpSold : [],
      createElement: (tag) => tag === 'a' ? { click() {} } : {
        dataset: {},
        querySelector: (selector) => fields.get(selector) || {},
        querySelectorAll: () => [],
        remove: () => { drawer = undefined; }
      }
    },
    chrome: { runtime: {
      onMessage: { addListener: (fn) => { reply = fn; } },
      sendMessage: (msg, cb) => {
        messages.push(msg);
        if (msg.type === 'SSP_SWEEP_CONTEXT' || msg.type === 'SSP_SWEEP_PDP_CONTEXT') sweepContext?.(cb);
      }
    } },
    MutationObserver: class { observe() {} },
    setInterval(fn, delay) {
      intervals.set(delay, fn);
      if (delay === 5000) flush = fn;
      return delay;
    },
    clearInterval: (timer) => intervals.delete(timer),
    setTimeout() {}
  };
  runInNewContext(overlay, ctx);
  initial.push(...messages);
  messages.length = 0;
  return {
    ...ctx.state, location, messages, initial, posted, reply, fields, links, bar, flush, scrolls, intervals, pdpSold,
    receive: (payload) => receive({ data: { source: 'SHOPEE_SNIPER_INTERCEPT', route: '/api/test', payload } }),
    observe: (payload, error, httpError, listingResult, unreadable, extra) => receive({ source: ctx.window,
      data: { source: 'SHOPEE_SNIPER_INTERCEPT', route: '/api/test?ignored=1', payload, error, httpError, listingResult, unreadable, ...extra } }),
    drawer: () => drawer, csv: () => csv.text()
  };
}

const shopSearch = 'https://fixture.invalid/shop/1/search?sortBy=sales';

test('only an authorized PDP sweep scrolls and it stops if the product page changes', () => {
  const ordinary = fixture(false, product(2), [], (cb) => cb({ allowed: false }));
  assert.equal(ordinary.intervals.has(900), false);

  const swept = fixture(false, 'https://fixture.invalid/Produto-i.1.2', [], (cb) => cb({ allowed: true }));
  assert.ok(swept.initial.some(({ type }) => type === 'SSP_SWEEP_PDP_CONTEXT'));
  for (let step = 0; step < 10; step++) swept.intervals.get(900)();
  assert.deepEqual(swept.scrolls, [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.equal(swept.intervals.has(900), false);

  const interrupted = fixture(false, product(2) + '#ssp-sweep', [], (cb) => cb({ allowed: true }));
  interrupted.intervals.get(900)();
  interrupted.location.pathname = '/verify/traffic';
  interrupted.intervals.get(900)();
  assert.deepEqual(interrupted.scrolls, [100]);
  assert.equal(interrupted.intervals.has(900), false);
});

test('only a marked shop search reports DOM matches, API sales, and errors', () => {
  const href = shopSearch + '#ssp-sweep';
  const browser = fixture(false, href);
  const initial = browser.initial.find((msg) => msg.type === 'SSP_SWEEP_OBSERVED');
  assert.equal(initial.items[0].id, '2');
  assert.equal(initial.items[0].sold, undefined);
  assert.equal(browser.posted[0].source, 'SSP_SWEEP_READY');
  browser.observe(null, 90309999, 403);
  assert.equal(browser.messages[0].route, '/api/test');
  assert.equal(browser.messages[0].error, 90309999);
  assert.equal(browser.messages[0].httpError, 403);
  browser.observe({ data: { items: [{ item_basic: { itemid: 10, sold_30_days: 0 } }] } });
  assert.equal(browser.messages[1].items[0].sold_30_days, 0);
  browser.observe(null, 0, undefined, 'empty');
  assert.equal(browser.messages[3].listingResult, 'empty');
  browser.location.href = shopSearch;
  browser.observe(null, 90309999);
  assert.equal(browser.messages.length, 4);
  assert.equal(fixture(false, shopSearch).posted.length, 0);
});

test('an unreadable response is forwarded as a sweep diagnostic without ingest', () => {
  const browser = fixture(false, shopSearch + '#ssp-sweep');
  browser.observe(null, undefined, undefined, undefined, true);
  assert.equal(browser.messages.length, 1);
  assert.equal(browser.messages[0].type, 'SSP_SWEEP_OBSERVED');
  assert.equal(browser.messages[0].route, '/api/test');
  assert.equal(browser.messages[0].unreadable, true);
  assert.equal(browser.messages[0].items.length, 0);
});

test('an early shop search card supplies monthly sales and reports only recognized sales fields', () => {
  const browser = fixture(false, shopSearch + '#ssp-sweep');
  const payload = { data: { items: [{
    item_basic: {}, item_data: { itemid: 10, shopid: 1, name: 'Not diagnostic data' },
    item_card_displayed_asset: { sold_count: {
      text: '948 Vendido/Mês', label: 'Bearer fixture-sensitive', token: 'fixture-sensitive'
    } }
  }, { item_data: { itemid: 11, shopid: 1 }, item_card_display_sold_count: '42 vendidos' }] } };
  browser.observe(payload, undefined, undefined, 'items', undefined,
    { route: '/api/v4/search/search_items', diagnosticOnly: true });
  const [observation] = browser.messages;
  assert.equal(observation.items[0].sold_30_days, 948);
  assert.deepEqual(Object.entries(observation.items[0].searchSalesFields).sort(), [
    ['item_card_displayed_asset.sold_count.label', null],
    ['item_card_displayed_asset.sold_count.text', '948 Vendido/Mês']
  ]);
  assert.doesNotMatch(JSON.stringify(observation), /fixture-sensitive|Not diagnostic data/);
  browser.flush();
  const ingest = browser.messages.find(({ type }) => type === 'SSP_INGEST_ITEMS');
  assert.equal(ingest.items[0].sold_30_days, 948);
  assert.equal(ingest.items[0].searchSalesFields, undefined);
  assert.equal(ingest.items[1].historical_sold, 42);
  assert.equal(ingest.items[1].sold_30_days, undefined);
});

test('an early search floor survives an HTML reread and yields to a later exact count', () => {
  const script = JSON.stringify({ data: { items: [{
    itemid: 2, name: 'Produto sem vendas mensais no HTML inicial da página de busca'
  }] } });
  const browser = fixture(false, shopSearch + '#ssp-sweep', [{ textContent: script }]);
  const observe = (text, diagnosticOnly, structured = {}) => browser.observe({ data: { items: [{
    item_data: { itemid: 2, shopid: 1, ...structured },
    item_card_displayed_asset: { sold_count: { text } }
  }] } }, undefined, undefined, 'items', undefined,
  { route: '/api/v4/search/search_items', diagnosticOnly });
  const ingested = () => browser.messages.filter(({ type }) => type === 'SSP_INGEST_ITEMS').at(-1).items[0];

  observe('1mil+ Vendido/Mês', true);
  browser.intervals.get(10000)();
  browser.flush();
  assert.equal(ingested().sold_30_days_floor, 1000);
  assert.equal(ingested().sold_30_days, undefined);
  assert.equal(browser.messages[0].items[0].sold_30_days, undefined);
  assert.equal(browser.messages[0].items[0].sold_30_days_floor, 1000);

  observe('224 Vendido/Mês', false);
  browser.flush();
  assert.equal(ingested().sold_30_days, 224);
  assert.equal(ingested().sold_30_days_floor, undefined);

  observe('1mil+ Vendido/Mês', false, { sold: 38, historical_sold: 4453 });
  browser.flush();
  assert.equal(ingested().sold_30_days, 38);
  assert.equal(ingested().sold_30_days_floor, undefined);
});

test('exact sales from late HTML replace a queued monthly floor, including zero', () => {
  const scripts = [];
  const browser = fixture(false, shopSearch + '#ssp-sweep', scripts);
  browser.observe({ data: { items: [2, 3].map((itemid) => ({
    item_data: { itemid, shopid: 1 },
    item_card_displayed_asset: { sold_count: { text: '1mil+ Vendido/Mês' } }
  })) } }, undefined, undefined, 'items', undefined,
  { route: '/api/v4/search/search_items', diagnosticOnly: true });
  browser.flush();
  const batches = () => browser.messages.filter(({ type }) => type === 'SSP_INGEST_ITEMS');
  assert.deepEqual(Array.from(batches()[0].items, (item) => item.sold_30_days_floor), [1000, 1000]);

  scripts.push({ textContent: JSON.stringify({ data: { items: [
    { itemid: 2, sold_30_days: 224, name: 'Produto com contagem mensal no HTML hidratado' },
    { itemid: 3, sold: 0, historical_sold: 0, name: 'Produto sem vendas no HTML hidratado' }
  ] } }) });
  browser.intervals.get(10000)();
  browser.flush();
  assert.equal(batches().length, 2);
  assert.deepEqual(Array.from(batches()[1].items, (item) =>
    [item.sold_30_days, item.sold_30_days_floor]), [[224, undefined], [0, undefined]]);
});

test('structured monthly sales in the initial HTML are reported without any API response', () => {
  const script = JSON.stringify({ data: { items: [{
    itemid: 2, sold_30_days: 0, name: 'Produto com vendas de 30 dias no HTML inicial'
  }] } });
  const browser = fixture(false, shopSearch + '#ssp-sweep', [{ textContent: script }]);
  assert.ok(browser.initial.some((msg) => msg.type === 'SSP_SWEEP_OBSERVED' &&
    msg.items.some((item) => item.id === 2 && item.sold_30_days === 0)));
});

test('a marked shop search scrolls without clicking the overlay and queues a lazy result by item ID', () => {
  const browser = fixture(false, shopSearch + '#ssp-sweep');
  assert.ok(browser.intervals.has(900));
  browser.intervals.get(900)();
  assert.deepEqual(browser.scrolls, [100]);
  assert.deepEqual(browser.messages, []);
  browser.receive({ data: { results: [{ item_basic: { itemid: 10, shopid: 1, sold: 38 } }] } });
  for (let i = 1; i < 11; i++) browser.intervals.get(900)?.();
  assert.deepEqual(browser.scrolls, [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.equal(browser.intervals.has(900), false);
  assert.deepEqual(browser.messages.map(({ type }) => type), ['SSP_INGEST']);
  browser.flush();
  const batch = browser.messages.find((msg) => msg.type === 'SSP_INGEST_ITEMS');
  assert.deepEqual(Array.from(batch.items, (item) => [item.itemid, item.shopid, item.sold]), [[10, 1, 38]]);
});

test('manual shop searches, product sweeps and verification pages do not auto-scroll', () => {
  for (const url of [shopSearch, product(2) + '#ssp-sweep',
    'https://fixture.invalid/shop/1/search?keyword=%20#ssp-sweep',
    'https://fixture.invalid/verify/traffic?keyword=fixture#ssp-sweep']) {
    assert.equal(fixture(false, url).intervals.has(900), false, url);
  }

  const browser = fixture(false, shopSearch + '#ssp-sweep');
  browser.intervals.get(900)();
  browser.location.pathname = '/verify/traffic';
  browser.intervals.get(900)();
  assert.deepEqual(browser.scrolls, [100]);
  assert.equal(browser.intervals.has(900), false);
});

test('a same-shop navigation to /search keeps an active scroll and diagnostics', () => {
  const browser = fixture(false, shopSearch + '#ssp-sweep');
  browser.location.pathname = '/search';
  browser.location.search = '?sortBy=sales&shop=1';
  browser.location.hash = '';
  browser.intervals.get(900)();
  assert.deepEqual(browser.scrolls, [100]);
  browser.observe(null, 90309999);
  assert.equal(browser.messages[0].route, '/api/test');
  browser.location.search += '&extra=1';
  browser.intervals.get(900)();
  assert.equal(browser.intervals.has(900), false);
  assert.deepEqual(browser.scrolls, [100]);
});

test('a hashless storefront starts only after a same-shop worker authorization', () => {
  const url = 'https://fixture.invalid/search?shop=1&sortBy=sales';
  const manual = fixture(false, url, [], (respond) => respond({ shopId: null }));
  assert.equal(manual.initial[0].type, 'SSP_TRACK_LIST');
  assert.ok(manual.initial.some((msg) => msg.type === 'SSP_SWEEP_CONTEXT'));
  assert.equal(manual.intervals.has(900), false);
  assert.equal(manual.posted.length, 0);

  let authorize;
  const browser = fixture(false, url, [], (respond) => { authorize = respond; });
  assert.equal(browser.intervals.has(900), false);
  authorize({ shopId: '1' });
  assert.equal(browser.posted[0].source, 'SSP_SWEEP_READY');
  browser.intervals.get(900)();
  browser.location.pathname = '/buyer/login';
  browser.intervals.get(900)();
  assert.deepEqual(browser.scrolls, [100]);
  assert.equal(browser.intervals.has(900), false);
});

test('repeated rating payloads keep one entry per review key', () => {
  const browser = fixture();
  const a = { itemid: 2, rating_star: 1, comment: 'rasgou', rkey: 'a' };
  const b = { itemid: 2, rating_star: 2, comment: 'atrasou', userid: 3, ctime: 5 };
  browser.receive({ data: { ratings: [] } });
  assert.equal(browser.ratings.size, 0);
  browser.receive({ data: { ratings: [a] } });
  browser.receive({ data: { ratings: [a, null, b, b] } });
  assert.deepEqual(Array.from(browser.ratings.get('2')), [a, b]);
});

test('drawer disappears during navigation without a payload and ignores other items’ stats', () => {
  const browser = fixture();
  browser.items.set('2', { itemid: 2, price: 20 });
  browser.maybeRenderDrawer();
  assert.equal(browser.drawer().dataset.itemid, '2');
  const stock = { textContent: '—' };
  browser.fields.set('#ssp-pd-stock', stock);
  browser.location.href = product(3);
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 2, stats: { stock: 15 } });
  assert.equal(stock.textContent, '—');
  browser.maybeRenderDrawer();
  assert.equal(browser.drawer(), undefined);

  browser.items.set('3', { itemid: 3, price: 30 });
  browser.maybeRenderDrawer();
  assert.equal(browser.drawer().dataset.itemid, '3');
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 2, stats: { stock: 30 } });
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 3, stats: null });
  assert.equal(stock.textContent, '—');
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 3, stats: { stock: 12 } });
  assert.equal(stock.textContent, '12');
});

test('paused tracker does not pin eligible products automatically', () => {
  const productData = { itemid: 2, shopid: 1, name: 'Fixture', price: 30, sold: 42,
    item_rating: { rating_star: 4.3 } };
  const paused = fixture(true);
  paused.items.set('2', productData);
  assert.equal(paused.autoTrackOpportunities(), 0);
  assert.deepEqual(paused.messages, []);

  const enabled = fixture();
  assert.equal(enabled.autoTrackOpportunities(), 0);
  enabled.items.set('2', productData);
  assert.equal(enabled.autoTrackOpportunities(), 1);
  assert.equal(enabled.messages[0].item.itemid, '2');
});

test('CSV exports monthly sales, falling back to sold while preserving zero and missing values', async () => {
  const browser = fixture();
  browser.items.set('1', { itemid: 1, sold_30_days: 0, sold: 99 });
  browser.items.set('2', { itemid: 2, sold_30_days: 23 });
  browser.items.set('3', { itemid: 3, sold: 15 });
  browser.items.set('4', { itemid: 4, historical_sold: 100 });
  browser.exportCSV();
  const [header, ...rows] = (await browser.csv()).split('\n');
  const col = header.split(';').indexOf('vendidos_30d');
  assert.notEqual(col, -1);
  assert.deepEqual(rows.map((row) => row.split(';')[col]), ['0', '23', '15', '']);
});

test('CSV prefers passive sales to the PDP snapshot regardless of arrival order', async () => {
  const browser = fixture();
  const capture = (id, sold) => browser.receive({ data: { item: { itemid: id, sold } } });
  const snapshot = (id) => browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: id,
    stats: { sold_30_days: 10 } });
  capture(1, 20);
  snapshot(1);
  capture(2);
  snapshot(2);
  capture(2, 30);
  capture(3);
  snapshot(3);
  browser.exportCSV();
  const rows = (await browser.csv()).split('\n').slice(1);
  assert.deepEqual(rows.map((row) => row.split(';')[4]), ['20', '30', '10']);
});

test('unqualified DOM sold counts are not queued or exported as monthly sales', async () => {
  const browser = fixture();
  const card = (id, innerText) => ({
    href: product(id), innerText, closest: () => null, matches: () => true,
    querySelector: (selector) => selector === '.ssp-badge' ? {} : null,
    classList: { remove() {} }
  });
  browser.links.splice(0, 1,
    card(1, 'Fixture\nR$ 20,00'),
    card(2, 'Fixture\n0 Vendidos'),
    card(3, 'Fixture\n7 Vendidos'),
    card(4, 'Fixture\n5 Vendidos'),
    card(5, 'Fixture\nR$ 20,00\n10mil+ Vendidos'));
  browser.items.set('4', { itemid: 4, sold_30_days: 0 });
  browser.decorateVisibleCards();
  browser.exportCSV();
  const sales = Object.fromEntries((await browser.csv()).split('\n').slice(1).map((row) => {
    const columns = row.split(';');
    return [columns[0], columns[4]];
  }));
  assert.deepEqual(sales, { 1: '', 2: '', 3: '', 4: '0', 5: '' });
  browser.flush();
  const batch = browser.messages.find((msg) => msg.type === 'SSP_INGEST_ITEMS');
  assert.deepEqual(Array.from(batch.items, (item) => [String(item.itemid), item.sold, item.sold_30_days]),
    [['1', undefined, undefined], ['2', undefined, undefined], ['3', undefined, undefined],
      ['4', undefined, 0], ['5', undefined, undefined]]);
});

test('search volume and opportunity eligibility use the fallback loaded on a PDP', () => {
  const browser = fixture();
  const item = { itemid: 2, shopid: 1, price: 20, item_rating: { rating_star: 4.3 } };
  browser.items.set('2', item);
  assert.equal(browser.isOppCandidate(item), false);
  browser.maybeRenderDrawer();
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 2, stats: { sold_30_days: 45 } });

  browser.location.href = 'https://fixture.invalid/search';
  browser.links.push(...[3, 4, 5].map((id) => ({ href: product(id) })));
  browser.refreshTopBar();
  assert.match(browser.bar.innerHTML, /<b>45<\/b><i>Vol\. 30d<\/i>/);
  assert.equal(browser.isOppCandidate(item), true);

  browser.receive({ data: { item: { itemid: 2, sold: 0 } } });
  browser.refreshTopBar();
  assert.match(browser.bar.innerHTML, /<b>0<\/b><i>Vol\. 30d<\/i>/);
  assert.equal(browser.isOppCandidate(item), false);
});

test('PDP renders measured zero in volume, revenue and pace instead of the older snapshot', () => {
  const browser = fixture();
  browser.items.set('2', { itemid: 2, price: 20, sold: 0 });
  browser.maybeRenderDrawer();
  const expected = { vol: '0', rev: 'R$ 0,00', vel: '0.0' };
  for (const [field, value] of Object.entries(expected)) {
    assert.ok(browser.drawer().innerHTML.includes('id="ssp-pd-' + field + '">' + value + '</b>'));
    browser.fields.set('#ssp-pd-' + field, { textContent: '—' });
  }
  browser.reply({ type: 'SSP_ITEM_STATS_RESULT', itemid: 2, stats: { sold_30_days: 45 } });
  for (const [field, value] of Object.entries(expected)) {
    assert.equal(browser.fields.get('#ssp-pd-' + field).textContent, value);
  }

  browser.location.href = product(3);
  browser.items.set('3', { itemid: 3, price: 20 });
  browser.maybeRenderDrawer();
  for (const field of Object.keys(expected)) {
    assert.ok(browser.drawer().innerHTML.includes('id="ssp-pd-' + field + '">—</b>'));
  }
});

test('PDP DOM ingestion ignores monthly labels and still accepts the lifetime label', () => {
  const browser = fixture(false, product(2) + '#ssp-sweep');
  browser.receive({ data: { item: { itemid: 2, price: 20 } } });
  browser.pdpSold.push({ innerText: '212 Vendido/Mês' });
  browser.maybeRenderDrawer();
  browser.flush();
  const batches = () => browser.messages.filter((msg) => msg.type === 'SSP_INGEST_ITEMS');
  assert.equal(batches().length, 1);
  assert.equal(batches()[0].items[0].historical_sold, undefined);

  browser.pdpSold.push({ innerText: '42.443 Vendidos' });
  browser.maybeRenderDrawer();
  browser.flush();
  assert.equal(batches().length, 2);
  assert.equal(batches()[1].items[0].historical_sold, 42443);
});

test('a PDP snapshot is display-only and does not block a late current sales observation', () => {
  const browser = fixture(false, product(2) + '#ssp-sweep');
  browser.fields.set('#ssp-pd-vlife', { textContent: '—' });
  browser.receive({ data: { item: { itemid: 2, price: 20, age_days: 10 } } });
  browser.maybeRenderDrawer();
  assert.ok(browser.messages.some((msg) => msg.type === 'SSP_ITEM_STATS' && msg.itemid === '2'));
  const snapshot = { type: 'SSP_ITEM_STATS_RESULT', itemid: '2', stats: { historical_sold: 40 } };
  browser.reply(snapshot);
  assert.equal(browser.fields.get('#ssp-pd-vlife').textContent, '4.0');

  browser.flush();
  const batches = () => browser.messages.filter((msg) => msg.type === 'SSP_INGEST_ITEMS');
  assert.equal(batches().length, 1);
  assert.equal(batches()[0].items[0].historical_sold, undefined);

  browser.pdpSold.push({ innerText: '50 Vendidos' });
  browser.maybeRenderDrawer();
  browser.flush();
  assert.equal(batches().length, 2);
  assert.equal(batches()[1].items[0].historical_sold, 50);
  assert.match(browser.drawer().innerHTML, /id="ssp-pd-vlife">5\.0<\/b>/);
  browser.reply(snapshot);
  assert.equal(browser.fields.get('#ssp-pd-vlife').textContent, '5.0');
});
