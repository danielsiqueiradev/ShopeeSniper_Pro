const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../src/search_sales.js'), 'utf8') + '\n' +
  readFileSync(path.join(__dirname, '../src/content_overlay.js'), 'utf8');
const overlay = source.replace(/\}\)\(\);\s*$/, `
  globalThis.render = { renderTrackedPanel, badgeHTML, skuTableHTML, sellerCardHTML,
    mediaHTML, entryPlanHTML, painMinerHTML, maybeRenderDrawer, items };
})();`);

function fixture(tracked = {}, body = '', drawer = null) {
  let receive;
  const messages = [];
  const ctx = {
    URL, console,
    document: {
      documentElement: {}, body: { innerText: body }, querySelectorAll: () => [],
      getElementById: () => drawer
    },
    location: { href: 'https://fixture.invalid/product/1/2' },
    window: { addEventListener: (_type, fn) => { receive = fn; } },
    localStorage: { getItem: (key) => key === 'ssp_tracked' ? JSON.stringify(tracked) : null },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage: (msg) => messages.push(msg) } },
    MutationObserver: class { observe() {} },
    setInterval() {}, setTimeout() {}
  };
  runInNewContext(overlay, ctx);
  messages.length = 0;
  return { ...ctx.render, messages, receive };
}

test('tracked names and product details render as text while preserving the markup', () => {
  const name = 'Kit <P> & "M"';
  const escaped = 'Kit &lt;P&gt; &amp; &quot;M&quot;';
  const render = fixture({ 2: { name, shopid: 1 } }, '1 Estrela (5 & 6)');
  const panel = { querySelector: () => null, querySelectorAll: () => [] };
  render.renderTrackedPanel(panel);
  assert.ok(panel.innerHTML.includes(
    '<a href="https://shopee.com.br/product/1/2" target="_blank" rel="noopener">' + escaped + '</a>'));
  assert.ok(render.skuTableHTML({ models: [{ name, stock: 10 }] }).includes('<td>' + escaped + '</td>'));
  assert.ok(render.sellerCardHTML({ shop_location: name }).includes('<b>' + escaped + '</b>'));
  const it = { itemid: 2, price: 20, created_date: name };
  assert.ok(render.badgeHTML(it).includes(escaped));
  assert.ok(render.entryPlanHTML(it, 2).includes(escaped));
  assert.match(render.painMinerHTML(2), /1★ 5 &amp; 6/);
});

test('media preserves valid links and omits non-HTTP(S) or malformed video URLs', () => {
  const { mediaHTML } = fixture();
  const html = mediaHTML({
    images: ['hash'],
    video_info_list: [
      { default_format: { url: 'https://fixture.invalid/v?a=1&b=2' }, vid: 'a&b' },
      { default_format: { url: 'http://fixture.invalid/v' } },
      { default_format: { url: 'ftp://fixture.invalid/v' } },
      { default_format: { url: 'not a URL' } },
      null
    ]
  });
  assert.match(html, /Mídia \(3\)/);
  assert.match(html, /data-url="https:\/\/cf\.shopee\.com\.br\/file\/hash" data-name="img_hash\.jpg"/);
  assert.match(html, /data-url="https:\/\/fixture\.invalid\/v\?a=1&amp;b=2" data-name="video_a&amp;b\.mp4"/);
  assert.match(html, /data-url="http:\/\/fixture\.invalid\/v"/);
  assert.doesNotMatch(html, /ftp:|not a URL/);
  assert.match(mediaHTML({}), /Mídia \(0\).*ssp-media">—/);
});

test('passive messages need a string route and a structured payload', () => {
  const { receive, messages } = fixture();
  const source = 'SHOPEE_SNIPER_INTERCEPT';
  for (const data of [null, { source, route: '/api/test', payload: null },
    { source, route: {}, payload: {} }, { source, route: '/api/test', payload: 'text' }]) {
    receive({ data });
  }
  assert.deepEqual(messages, []);
  receive({ data: { source, route: '/api/test', payload: { data: {} } } });
  assert.equal(messages[0].type, 'SSP_INGEST');
});

test('media click checks the URL again before dispatching a download', () => {
  const media = { dataset: { name: 'video.mp4', url: 'https://fixture.invalid/v' } };
  const drawer = { dataset: {}, querySelector: () => ({}), querySelectorAll: () => [media] };
  const render = fixture({}, '', drawer);
  render.items.set('2', { itemid: 2 });
  render.maybeRenderDrawer();
  render.messages.length = 0;
  media.onclick();
  assert.equal(render.messages[0].url, 'https://fixture.invalid/v');
  media.dataset.url = 'ftp://fixture.invalid/v';
  media.onclick();
  assert.equal(render.messages.length, 1);
});
