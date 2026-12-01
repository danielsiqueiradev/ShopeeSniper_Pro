const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const interceptor = readFileSync(path.join(__dirname, '../src/interceptor.js'), 'utf8');
const api = 'https://fixture.invalid/api/v4/item/get';
const page = 'https://fixture.invalid/page';

function fixture() {
  const messages = [], responses = [], calls = [];
  class XMLHttpRequest {
    listeners = new Set();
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
      const response = { clone: () => ({
        json: async () => {
          if (calls.length === 4) throw Error('not JSON');
          return { itemid: calls.length };
        }
      }) };
      responses.push(response);
      return response;
    },
    localStorage: { removeItem() {} },
    setInterval() {},
    addEventListener() {},
    postMessage: (msg) => messages.push(msg)
  };
  ctx.window = ctx;
  runInNewContext(interceptor, ctx);
  return { ...ctx, calls, messages, responses };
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

test('fetch accepts strings, Request and URL and returns the original response', async () => {
  const browser = fixture();
  const inputs = [api, new Request(api), new URL(api), new URL(api), new URL(page)];
  for (const [i, input] of inputs.entries()) {
    assert.equal(await browser.fetch(input), browser.responses[i]);
  }
  assert.deepEqual(browser.calls, inputs);
  assert.deepEqual(browser.messages.map((m) => m.payload.itemid), [1, 2, 3]);
});
