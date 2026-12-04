const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const interceptor = readFileSync(path.join(__dirname, '../src/interceptor.js'), 'utf8');
const api = 'https://fixture.invalid/api/v4/item/get';
const page = 'https://fixture.invalid/page';

function fixture(hash, status = 200, location = { hash, pathname: '/shop/7/search', search: '?sortBy=sales' }) {
  const messages = [], responses = [], calls = [];
  let receive;
  class XMLHttpRequest {
    listeners = new Set();
    responseType = '';
    open() {}
    addEventListener(type, fn) {
      assert.equal(type, 'load');
      this.listeners.add(fn);
    }
    send() { this.listeners.forEach((fn) => fn.call(this)); }
  }
  const ctx = {
    XMLHttpRequest, console: { log() {} },
    fetch: async (input) => {
      calls.push(input);
      const response = { status, clone: () => ({
        json: async () => {
          if (calls.length === 4 || status === 503) throw Error('not JSON');
          return { itemid: calls.length };
        }
      }) };
      responses.push(response);
      return response;
    },
    localStorage: { removeItem() {} },
    setInterval() {},
    location,
    addEventListener(type, handler) { if (type === 'message') receive = handler; },
    postMessage: (msg) => messages.push(msg)
  };
  ctx.window = ctx;
  const win = runInNewContext(interceptor + '\nwindow;', ctx);
  return { ...ctx, calls, messages, responses, ready: () => receive({ data: { source: 'SSP_SWEEP_READY' }, source: win }) };
}

test('a reused XHR emits each API response once and ignores non-API or invalid JSON', () => {
  const browser = fixture();
  const xhr = new browser.XMLHttpRequest();
  for (const [url, body] of [
    [api, '{"itemid":1}'], [api, '{"itemid":2}'], [page, '{"itemid":3}'],
    [api, 'not JSON'], [api, '{"itemid":4}']
  ]) {
    xhr.open('GET', url);
    xhr.responseText = body;
    xhr.send();
  }
  assert.equal(xhr.listeners.size, 1);
  assert.deepEqual(browser.messages.map((m) => m.payload.itemid), [1, 2, 4]);
});

test('a shop search response can be captured passively from search_items', () => {
  const browser = fixture();
  const xhr = new browser.XMLHttpRequest();
  xhr.open('GET', 'https://fixture.invalid/api/v4/search/search_items?match_id=7&page_type=shop');
  xhr.responseText = '{"data":{"items":[{"item_basic":{"itemid":10,"shopid":7,"sold":38}}]}}';
  xhr.send();

  assert.equal(browser.messages.length, 1);
  assert.equal(browser.messages[0].route, '/api/v4/search/search_items');
  assert.equal(browser.messages[0].payload.data.items[0].item_basic.sold, 38);
  assert.equal(browser.calls.length, 0);
});

test('a sweep replays early API responses and reports errors without treating them as items', () => {
  const browser = fixture('#ssp-sweep');
  const xhr = new browser.XMLHttpRequest();
  xhr.open('GET', '/api/v4/shop/search_items');
  xhr.responseText = '{"error":90309999}';
  xhr.send();
  xhr.responseText = '{"data":{"items":[{"item_basic":{"itemid":10,"sold":0}}]}}';
  xhr.send();
  assert.equal(browser.messages.length, 2);
  assert.equal(browser.messages[1].diagnosticOnly, undefined);
  browser.ready();
  assert.equal(browser.messages.length, 4);
  assert.equal(browser.messages[2].error, 90309999);
  assert.equal(browser.messages[2].payload, null);
  assert.equal(browser.messages[3].diagnosticOnly, true);
  assert.equal(browser.messages[3].payload.data.items[0].item_basic.sold, 0);
  browser.ready();
  assert.equal(browser.messages.length, 4);
});

test('fetch accepts strings, Request and URL and returns the original response', async () => {
  const browser = fixture();
  const inputs = [api, new Request(api), new URL(api), new URL(api), new URL(page)];
  for (const [i, input] of inputs.entries()) {
    assert.equal(await browser.fetch(input), browser.responses[i]);
  }
  assert.deepEqual(browser.calls, inputs);
  assert.deepEqual(browser.messages.map((m) => m.payload.itemid), [1, 2, 3]);
});

test('a sweep captures HTTP failures even with no Shopee JSON error code', async () => {
  const browser = fixture('#ssp-sweep', 503);
  const search = '/api/v4/shop/search_items';
  const xhr = new browser.XMLHttpRequest();
  xhr.open('GET', search);
  xhr.status = 403;
  xhr.responseText = '{}';
  xhr.send();

  const response = await browser.fetch(search);
  await new Promise(setImmediate);
  assert.equal(response, browser.responses[0]);
  assert.deepEqual(browser.messages.map(({ route, payload, httpError }) => [route, payload, httpError]),
    [[search, null, 403], [search, null, 503]]);
});

test('a sweep records a listing route even when its item array is empty', () => {
  const browser = fixture('#ssp-sweep');
  const xhr = new browser.XMLHttpRequest();
  const shop = '/api/v4/shop/search_items?match_id=7';
  const global = '/api/v4/search/search_items';
  for (const [route, status, body] of [
    [shop, 200, { data: { items: [] } }],
    [global, 200, { data: { items: [{ item_basic: { itemid: 10 } }] } }],
    [shop, 200, { error: 90309999, data: { items: [] } }],
    [shop, 403, { data: { items: [] } }],
    [shop, 200, { data: {} }],
    ['/api/v4/account/subaccount', 200, { data: { items: [] } }]
  ]) {
    xhr.open('GET', route);
    xhr.status = status;
    xhr.responseText = JSON.stringify(body);
    xhr.send();
  }
  assert.equal(browser.messages[0].route, shop);
  assert.equal(browser.messages[0].payload, null);
  assert.deepEqual(browser.messages.map(({ listingResult }) => listingResult),
    ['empty', 'items', undefined, undefined, undefined, undefined]);
});

test('a sweep reads populated, empty and failed JSON-mode XHRs without touching responseText', () => {
  const browser = fixture('#ssp-sweep');
  const route = '/api/v4/shop/search_items';
  const xhr = new browser.XMLHttpRequest();
  xhr.responseType = 'json';
  Object.defineProperty(xhr, 'responseText', { get() { throw Error('InvalidStateError'); } });
  for (const [status, body] of [
    [200, { data: { items: [{ itemid: 10, sold_30_days: 0 }] } }],
    [200, { data: { items: [] } }],
    [403, { error: 90309999 }]
  ]) {
    xhr.open('GET', route);
    xhr.status = status;
    xhr.response = body;
    xhr.send();
  }
  assert.deepEqual(browser.messages.map(({ listingResult, error, httpError, unreadable }) =>
    [listingResult, error, httpError, unreadable]), [
    ['items', NaN, undefined, undefined], ['empty', NaN, undefined, undefined],
    [undefined, 90309999, 403, undefined]
  ]);
  assert.equal(browser.messages[0].payload.data.items[0].sold_30_days, 0);
  assert.equal(browser.messages[1].payload, null);
});

test('a sweep reports unreadable API XHRs without ingesting or losing HTTP errors', () => {
  const browser = fixture('#ssp-sweep');
  const route = '/api/v4/shop/search_items';
  const xhr = new browser.XMLHttpRequest();
  for (const [responseType, status, url] of [
    ['json', 200, route], ['json', 503, route], ['text', 200, route],
    ['blob', 200, route], ['arraybuffer', 200, route], ['json', 200, page]
  ]) {
    xhr.open('GET', url);
    Object.assign(xhr, { responseType, status, response: null, responseText: 'not JSON' });
    xhr.send();
  }
  const expected = [undefined, 503, undefined, undefined, undefined].map((status) =>
    [route, null, true, status]);
  const diagnostics = () => browser.messages.map(({ route, payload, unreadable, httpError }) =>
    [route, payload, unreadable, httpError]);
  assert.deepEqual(diagnostics(), expected);
  browser.ready();
  assert.deepEqual(diagnostics(), [...expected, ...expected]);
});

test('a sweep reports an API fetch whose successful response is not JSON', async () => {
  const browser = fixture('#ssp-sweep');
  for (let i = 0; i < 4; i++) {
    assert.equal(await browser.fetch(api), browser.responses[i]);
  }
  await new Promise(setImmediate);
  const unreadable = browser.messages.filter((message) => message.unreadable === true);
  assert.equal(unreadable.length, 1);
  assert.equal(unreadable[0].route, '/api/v4/item/get');
  assert.equal(unreadable[0].payload, null);
  assert.equal(unreadable[0].httpError, undefined);
});

test('a hashless storefront buffers its early API diagnostics until the overlay is ready', () => {
  const location = new URL('https://fixture.invalid/search?sortBy=sales&shop=7');
  const browser = fixture(undefined, 200, location);
  const xhr = new browser.XMLHttpRequest();
  xhr.open('GET', '/api/v4/shop/search_items');
  xhr.status = 200;
  xhr.responseText = '{"data":{"items":[]}}';
  xhr.send();
  assert.equal(browser.messages.length, 0);
  browser.ready();
  assert.equal(browser.messages.length, 1);
  assert.equal(browser.messages[0].listingResult, 'empty');
  assert.equal(browser.messages[0].diagnosticOnly, true);
  location.pathname = '/buyer/login';
  xhr.send();
  assert.equal(browser.messages.length, 1);
});
