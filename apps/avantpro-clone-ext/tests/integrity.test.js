const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const source = (name) => readFileSync(path.join(__dirname, '../src', name), 'utf8');
const sales = source('search_sales.js');
const background = 'const importScripts = () => {};\n' + sales + '\n' + source('background.js');
const overlay = sales + '\n' + source('content_overlay.js');
const wait = () => new Promise(setImmediate);
const ok = (rows) => ({ ok: true, json: async () => rows });

function fixture(fetch, tracked = {}, configured = true, storefront) {
  let onWorkerMessage, onOverlayMessage, flush;
  let cache = JSON.stringify(tracked);
  const requests = [], replies = [], alerts = [], confirmations = [], outgoing = [];
  const listen = (addListener = () => {}) => ({ addListener });
  runInNewContext(background, {
    console: { log() {}, warn() {} },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return fetch(new URL(url), init);
    },
    chrome: {
      storage: { local: { get: async (key) => Array.isArray(key) && configured
        ? { backendUrl: 'https://backend.invalid', supabaseUrl: 'https://db.invalid', supabaseKey: 'fixture' }
        : {} } },
      alarms: { onAlarm: listen() },
      runtime: {
        onMessage: listen((fn) => { onWorkerMessage = fn; }),
        onMessageExternal: listen(), onStartup: listen(), onInstalled: listen()
      },
      tabs: { sendMessage: async (_id, msg) => { replies.push(msg); onOverlayMessage(msg); } }
    }
  });
  const pageListeners = [];
  const events = [];
  const window = {
    location: storefront && new URL('https://shopee.com.br/search?shop=400311012&sortBy=sales'),
    addEventListener: (_, listener) => pageListeners.push(listener),
    postMessage: (msg) => events.push(msg),
    alert: (message) => alerts.push(message),
    confirm: (message) => { confirmations.push(message); return true; }
  };
  function deliver() {
    while (events.length) {
      const data = events.shift();
      pageListeners.forEach((listener) => listener({ source: window, data }));
    }
  }
  if (storefront) {
    class XMLHttpRequest {
      open() {}
      addEventListener(_, listener) { this.load = listener; }
      send() { this.load.call(this); }
    }
    runInNewContext(source('interceptor.js'), {
      window, location: window.location, XMLHttpRequest, setTimeout() {}, setInterval() {},
      console: { log() {} }, localStorage: { removeItem() {} },
    });
    storefront.capture = (payload) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/v4/search/search_items?shopid=400311012');
      xhr.responseType = 'json';
      xhr.response = payload;
      xhr.status = 200;
      xhr.send();
      deliver();
    };
    if (storefront.early) storefront.capture(storefront.early);
  }
  runInNewContext(overlay, {
    document: { documentElement: {}, querySelectorAll: () => [], getElementById: () => null },
    window,
    URLSearchParams,
    MutationObserver: class { observe() {} },
    setTimeout() {}, setInterval(fn, ms) { if (ms === 5000) flush = fn; },
    localStorage: {
      getItem: (key) => key === 'ssp_tracked' ? cache : null,
      setItem: (key, value) => { if (key === 'ssp_tracked') cache = value; }
    },
    chrome: { runtime: {
      onMessage: listen((fn) => { onOverlayMessage = fn; }),
      sendMessage: (msg, cb) => {
        outgoing.push(msg);
        if (!storefront) return;
        if (msg.type === 'SSP_SWEEP_CONTEXT') cb({ shopId: '400311012' });
        if (msg.type === 'SSP_INGEST' || msg.type === 'SSP_INGEST_ITEMS') onWorkerMessage(msg, {});
      }
    } }
  });
  outgoing.length = 0;
  deliver();
  return {
    requests, replies, alerts, confirmations, outgoing,
    cache: () => JSON.parse(cache), flush,
    message: async (msg) => { onWorkerMessage(msg, { tab: { id: 1 } }); await wait(); }
  };
}

const floorCapture = () => ({ data: { items: [{
  item_basic: {}, item_data: { itemid: 18499299116, shopid: 400311012 },
  item_card_displayed_asset: { sold_count: { text: '1mil+ Vendido/Mês' } },
  item_card_display_sold_count: {
    historical_sold_count: 4453, display_sold_count: null,
    historical_sold_count_text: null, display_sold_count_text: ''
  }
}] } });

for (const early of [true, false]) {
  test(`redirected storefront sends the floor to the RPC (${early ? 'early replay' : 'live capture'})`, async () => {
    const storefront = { early: early && floorCapture() };
    const browser = fixture(async () => ok([]), {}, true, storefront);
    if (!early) storefront.capture(floorCapture());
    browser.flush();
    await wait();
    assert.equal(browser.outgoing.some((item) => item.type === 'SSP_INGEST'), !early);
    const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
    assert.equal(rpc.length, early ? 1 : 2);
    for (const { init } of rpc) {
      const [item] = JSON.parse(init.body).payload.items;
      assert.deepEqual([item.itemid, item.sold_30_days, item.sold_30_days_floor, item.historical_sold],
        [18499299116, null, 1000, 4453]);
    }
  });
}

test('a pending optional backend does not block direct floor writes from either capture path', async () => {
  for (const early of [true, false]) {
    const storefront = { early: early && floorCapture() };
    const browser = fixture((url) => url.pathname === '/ingest/payload'
      ? new Promise(() => {}) : ok([]), {}, true, storefront);
    if (!early) storefront.capture(floorCapture());
    browser.flush();
    await wait();
    const backend = browser.requests.filter(({ url }) => url.endsWith('/ingest/payload'));
    const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
    assert.equal(backend.length, early ? 1 : 2);
    assert.equal(rpc.length, early ? 1 : 2);
    for (const { init } of rpc) {
      const [item] = JSON.parse(init.body).payload.items;
      assert.equal(item.sold_30_days_floor, 1000);
      assert.equal(item.sold_30_days, null);
    }
  }
});

test('raw and normalized ingest preserve monthly and historical sales', async () => {
  const browser = fixture(async () => ok([]));
  const items = [{ itemid: 1, sold: 38 }, { itemid: 2, models: [], sold: 510, sold_30_days: 44 }];
  await browser.message({ type: 'SSP_INGEST', payload: { data: { items } } });
  await browser.message({ type: 'SSP_INGEST_ITEMS', items });
  const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.equal(rpc.length, 2);
  for (const { init } of rpc) {
    assert.deepEqual(JSON.parse(init.body).payload.items.map((item) => [
      item.sold_30_days, item.historical_sold
    ]), [[38, null], [44, 510]]);
  }
  const count = browser.requests.length;
  await browser.message({ type: 'SSP_INGEST_ITEMS', items: [] });
  assert.equal(browser.requests.length, count);
});

test('shop search item_basic sales are sent to the RPC as monthly sales', async () => {
  const browser = fixture(async () => ok([]));
  const item = { itemid: 10, shopid: 7, sold: 38, historical_sold: 100 };
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: [{ item_basic: item }] } }
  });
  await browser.message({ type: 'SSP_INGEST_ITEMS', items: [item] });
  const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.deepEqual(rpc.map(({ init }) => {
    const [sent] = JSON.parse(init.body).payload.items;
    return [sent.itemid, sent.shopid, sent.sold_30_days, sent.historical_sold];
  }), [[10, 7, 38, 100], [10, 7, 38, 100]]);
});

test('shop search RPC reads only qualified card counts as monthly and preserves legacy sales', async () => {
  const browser = fixture(async () => ok([]));
  const wrap = (id, count) => ({
    item_basic: {}, item_data: { itemid: id, shopid: 7 },
    item_card_displayed_asset: { sold_count: count }
  });
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: [
      wrap(1, { historical_sold_count: 950, historical_sold_count_text: '1,2 mil Vendido/Mês' }),
      wrap(2, '42 vendidos'),
      wrap(3, undefined),
      wrap(4, '10mil+ Vendido/Mês'),
      { item_basic: { itemid: 5, shopid: 7, sold: 38, historical_sold: 100 },
        item_card_display_sold_count: { text: '940 Vendido/Mês' } },
      { item_basic: { itemid: 6, shopid: 7, sold: 38 },
        item_card_display_sold_count: 38 },
      wrap(7, { label: 'MÊS', display_sold_count: 0 }),
      { item_data: { itemid: 8, shopid: 7, item_card_display_sold_count: '1,001k /mês' } },
      wrap(9, { text: '948 Vendido/Mês' }),
      wrap(10, { label: 'mês', text: '54 vendidos' })
    ] } }
  });
  const rpc = browser.requests.find(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.deepEqual(JSON.parse(rpc.init.body).payload.items.map((i) =>
    [i.itemid, i.sold_30_days, i.historical_sold]), [
    [1, 1200, 950], [2, null, 42], [3, null, null], [4, null, null],
    [5, 38, 100], [6, 38, 38], [7, 0, null], [8, 1001, null], [9, 948, null], [10, 54, null]
  ]);
});

test('shop search sends monthly floors separately to the RPC and the backend', async () => {
  const browser = fixture(async () => ok([]));
  const samples = [
    ['1mil+ Vendido/Mês', null, 1000],
    ['10mil+ Vendido/Mês', null, 10000],
    ['1,2mil+ Vendido/Mês', null, 1200],
    ['500+ Vendido/Mês', null, 500],
    ['224 Vendido/Mês', 224, null],
    ['500+', null, null],
    [undefined, null, null],
    [{ count: 1001, text: '1mil+', label: 'mês' }, null, 1000],
    [{ value: 1001, text: '1mil+' }, null, null],
    [{ value: 1001, text: '1mil+ Vendido/Mês' }, null, 1000],
    ['10mil+ Vendido/Mês', 17, null, { sold: 17 }],
    ['1mil+ Vendido/Mês', 0, null, { sold_30_days: 0 }],
    ['2147483648+ Vendido/Mês', null, null]
  ];
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: samples.map(([sold_count, , , structured], index) => ({
      item_basic: {}, item_data: { itemid: index + 1, shopid: 7, ...structured },
      item_card_displayed_asset: { sold_count }
    })) } }
  });
  const [backend, rpc] = browser.requests.map(({ init }) => JSON.parse(init.body).payload);
  for (const items of [backend.data.items, rpc.items]) {
    assert.deepEqual(items.map((i) => [i.sold_30_days ?? null, i.sold_30_days_floor ?? null]),
      samples.map(([, exact, floor]) => [exact, floor]));
    assert.equal(items[8].historical_sold ?? null, null);
  }
});

test('explicit historical card counts win over display counts and unqualified plus text', async () => {
  const browser = fixture(async () => ok([]));
  const wrap = (id, block, display) => ({
    item_data: { itemid: id, shopid: 7 },
    item_card_display_sold_count: block,
    item_card_displayed_asset: { sold_count: display }
  });
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: [
      wrap(1, { historical_sold_count: 4453, historical_sold_count_text: '224 Vendido/Mês', display_sold_count: 224 }),
      wrap(2, { historical_sold_count: 4453, historical_sold_count_text: '1mil+' }, '42 vendidos'),
      wrap(3, { historical_sold_count: 0, display_sold_count: 42 }),
      wrap(4, { historical_sold_count_text: '1mil+' }),
      wrap(5, { historical_sold_count: 4453, historical_sold_count_text: '1mil+ Vendido/Mês' })
    ] } }
  });
  const [backend, rpc] = browser.requests.map(({ init }) => JSON.parse(init.body).payload);
  for (const items of [backend.data.items, rpc.items]) {
    assert.deepEqual(items.map((i) => [
      i.sold_30_days ?? null, i.historical_sold ?? null, i.sold_30_days_floor ?? null
    ]), [
      [224, 4453, null], [null, 4453, null], [null, 0, null], [null, null, null], [null, 4453, 1000]
    ]);
  }
});

test('an explicitly labeled exact count wins over a plus label in the same counter', async () => {
  const browser = fixture(async () => ok([]));
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: [
      {
        item_data: { itemid: 1, shopid: 7 },
        item_card_display_sold_count: {
          historical_sold_count_text: '1mil+ Vendido/Mês',
          historical_sold_count: '1.234 Vendido/Mês'
        }
      },
      {
        item_data: { itemid: 2, shopid: 7 },
        item_card_displayed_asset: { sold_count: { text: '+', count: '224/mês' } }
      }
    ] } }
  });
  const rpc = browser.requests.find(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.deepEqual(JSON.parse(rpc.init.body).payload.items.map((item) =>
    [item.sold_30_days, item.sold_30_days_floor]), [[1234, null], [224, null]]);
});

test('a zero lifetime count preserves structured monthly sales in search and overlay ingest', async () => {
  const browser = fixture(async () => ok([]));
  const items = [30, 0, undefined].map((sold, index) => ({
    itemid: index + 1, shopid: 7, historical_sold: 0, sold
  }));
  await browser.message({
    type: 'SSP_INGEST', route: '/api/v4/search/search_items',
    payload: { data: { items: items.map((item_basic) => ({ item_basic })) } }
  });
  await browser.message({ type: 'SSP_INGEST_ITEMS', items });
  assert.equal(browser.requests.length, 4);
  for (const { init } of browser.requests) {
    const { payload } = JSON.parse(init.body);
    assert.deepEqual((payload.data || payload).items.map((i) => [
      i.sold_30_days ?? null, i.historical_sold
    ]), [[30, 0], [0, 0], [null, 0]]);
  }
});

test('PDP stats fill only missing lifetime sales from the latest snapshot with a count', async () => {
  const latest = { snapshot_date: '2026-12-02', price: 20, stock: 5, sold_30_days: 3, historical_sold: null };
  const older = { snapshot_date: '2026-12-01', price: 18, stock: 10, sold_30_days: 2, historical_sold: 40 };
  const browser = fixture(async (url) => ok([
    ...(url.searchParams.has('historical_sold') ? [] : [latest]), older
  ].slice(0, Number(url.searchParams.get('limit')))));
  await browser.message({ type: 'SSP_ITEM_STATS', itemid: '2' });
  const queries = browser.requests.map(({ url }) => new URL(url).searchParams);
  assert.deepEqual(queries.map((q) => [q.get('item_id'), q.get('order'), q.get('limit'), q.get('historical_sold')]), [
    ['eq.2', 'snapshot_date.desc', '1', null],
    ['eq.2', 'snapshot_date.desc', '1', 'not.is.null']
  ]);
  assert.equal(browser.replies[0].type, 'SSP_ITEM_STATS_RESULT');
  assert.deepEqual({ ...browser.replies[0].stats }, { ...latest, historical_sold: 40 });
});

test('PDP stats keep zero as a known count and preserve latest fields if the fallback fails', async () => {
  for (const count of [0, null]) {
    const latest = { snapshot_date: '2026-12-02', stock: 5, historical_sold: count };
    const browser = fixture(async (url) => {
      if (url.searchParams.has('historical_sold')) throw Error('offline');
      return ok([latest]);
    });
    await browser.message({ type: 'SSP_ITEM_STATS', itemid: '2' });
    assert.equal(browser.requests.length, count == null ? 2 : 1);
    assert.deepEqual({ ...browser.replies[0].stats }, latest);
  }
});

test('tracker leaves the local cache alone on HTTP, network or configuration failure', async () => {
  const pins = { 1: { name: 'old', at: 1 }, 2: { name: 'recent', at: Date.now() } };
  for (const [fetch, configured] of [
    [async () => ({ ok: false }), true],
    [async () => { throw Error('offline'); }, true],
    [async () => assert.fail('unconfigured tracker fetched'), false]
  ]) {
    const browser = fixture(fetch, pins, configured);
    await browser.message({ type: 'SSP_TRACK_LIST' });
    assert.equal(browser.replies[0].items, null);
    assert.deepEqual(browser.cache(), pins);
    assert.deepEqual(browser.outgoing, []);
  }
  const browser = fixture(async () => ok([]), pins);
  await browser.message({ type: 'SSP_TRACK_LIST' });
  assert.deepEqual(browser.cache(), { 2: pins[2] });
  assert.equal(browser.outgoing[0].item.itemid, '2');
});

test('a failed score batch cannot delete pins; a complete empty result can be reconciled', async () => {
  const pins = { 101: { at: 1 } };
  const ids = Array.from({ length: 101 }, (_, i) => i + 1);
  for (const failingBatch of [async () => ({ ok: false }), async () => { throw Error('offline'); }]) {
    let batch = 0;
    const browser = fixture(() => ++batch === 1 ? ok([{ item_id: 1, sinal: 'OK' }]) : failingBatch(), pins);
    await browser.message({ type: 'SSP_TRACK_SCORES', itemids: ids });
    assert.equal(batch, 2);
    assert.equal(browser.alerts.length, 1);
    assert.deepEqual(browser.confirmations, []);
    assert.deepEqual(browser.cache(), pins);
    assert.deepEqual(browser.outgoing, []);
  }
  const browser = fixture(async () => ok([]), pins);
  await browser.message({ type: 'SSP_TRACK_SCORES', itemids: ids });
  assert.equal(browser.confirmations.length, 1);
  assert.equal(browser.outgoing[0].item.tracked, false);
  assert.deepEqual(browser.cache(), {});
});

test('tracker hydrates EAN and only includes it in upserts when known', async () => {
  const browser = fixture(async (url, init) => {
    if (init.method) return ok([]);
    assert.match(url.searchParams.get('select'), /(?:^|,)ean(?:,|$)/);
    return ok([{ item_id: 1, ean: '0123456789012' }]);
  }, { 1: { at: 1 } });
  await browser.message({ type: 'SSP_TRACK_LIST' });
  assert.equal(browser.cache()[1].ean, '0123456789012');
  await browser.message({ type: 'SSP_TRACK', item: { itemid: 1, tracked: true, ean: null } });
  await browser.message({ type: 'SSP_TRACK', item: { itemid: 1, tracked: true, ean: '0123456789012' } });
  assert.equal(Object.hasOwn(JSON.parse(browser.requests[1].init.body), 'ean'), false);
  assert.equal(JSON.parse(browser.requests[2].init.body).ean, '0123456789012');
});

test('cleanup cannot remove an old pin synced after the score request began', async () => {
  let completeScores;
  const scores = new Promise((resolve) => { completeScores = resolve; });
  const browser = fixture(async (url) => {
    if (url.pathname.endsWith('/vw_breach_opportunities')) {
      assert.equal(url.searchParams.get('item_id'), 'in.(1)');
      return scores;
    }
    return ok([{ item_id: 1 }, { item_id: 2, created_at: new Date(1).toISOString() }]);
  }, { 1: { at: 1 } });
  await browser.message({ type: 'SSP_TRACK_SCORES', itemids: ['1'] });
  await browser.message({ type: 'SSP_TRACK_LIST' });
  assert.deepEqual(Object.keys(browser.cache()), ['1', '2']);
  completeScores(ok([]));
  await wait();
  assert.deepEqual(Object.keys(browser.cache()), ['2']);
  assert.deepEqual(browser.outgoing.map(({ item }) => item.itemid), ['1']);
});

test('PDP ingest extracts stock from normal_stock, stock_info or models and historical_sold from product_review', async () => {
  const browser = fixture(async () => ok([]));
  await browser.message({
    type: 'SSP_INGEST',
    route: '/api/v4/pdp/get_pc',
    payload: {
      data: {
        item: {
          item_id: 101,
          shop_id: 7,
          price: 49.9,
          models: [
            { modelid: 1, name: 'P', price: 49.9, normal_stock: 12 },
            { modelid: 2, name: 'M', price: 49.9, stock_info: { seller_stock: [{ stock: 8 }] } }
          ]
        },
        product_review: { historical_sold: 340, rating_star: 4.7, total_rating_count: 85 }
      }
    }
  });
  await browser.message({
    type: 'SSP_INGEST_ITEMS',
    items: [
      { itemid: 102, shopid: 7, normal_stock: 0, models: [{ modelid: 3, stock: 0 }] },
      { itemid: 103, shopid: 7, stock_info: { total_stock: 25 } },
      { itemid: 104, shopid: 7, models: [{ modelid: 4, name: 'sem estoque' }] }
    ]
  });
  const rpc = browser.requests.filter(({ url }) => url.endsWith('/ingest_shopee_batch'));
  assert.equal(rpc.length, 2);
  const [pdpItem] = JSON.parse(rpc[0].init.body).payload.items;
  assert.equal(pdpItem.itemid, 101);
  assert.equal(pdpItem.stock, 20);
  assert.equal(pdpItem.historical_sold, 340);
  assert.equal(pdpItem.rating_star, 4.7);
  assert.equal(pdpItem.rating_count, 85);
  assert.deepEqual(pdpItem.models.map((m) => m.stock), [12, 8]);

  const normalized = JSON.parse(rpc[1].init.body).payload.items;
  assert.deepEqual(normalized.map((i) => [i.itemid, i.stock]), [
    [102, 0], [103, 25], [104, null]
  ]);
});
