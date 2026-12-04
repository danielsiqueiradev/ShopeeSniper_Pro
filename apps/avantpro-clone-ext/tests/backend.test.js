const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const background = 'const importScripts = () => {};\n' +
  readFileSync(path.join(__dirname, '../src/search_sales.js'), 'utf8') + '\n' +
  readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');

test('the backend request sends a key only when configured in extension storage', async () => {
  const settings = { backendUrl: 'https://backend.example.test' };
  const requests = [];
  const event = { addListener() {} };
  const ctx = {
    chrome: {
      storage: {
        local: {
          get: async (keys) => Object.fromEntries(
            Object.keys(settings).filter((key) => keys.includes(key))
              .map((key) => [key, settings[key]])
          )
        }
      },
      runtime: { onMessage: event, onMessageExternal: event, onStartup: event, onInstalled: event },
      alarms: { onAlarm: event }
    },
    fetch: async (url, opts) => { requests.push({ url, ...opts }); }
  };
  runInNewContext(background, ctx);

  const body = { route: 'test', payload: {} };
  await ctx.postBackend(body);
  assert.equal(requests[0].url, 'https://backend.example.test/ingest/payload');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers['Content-Type'], 'application/json');
  assert.equal(requests[0].headers['X-API-Key'], undefined);
  assert.deepEqual(JSON.parse(requests[0].body), { ...body, price_unit: 'brl' });

  settings.backendApiKey = 'offline-test-key';
  await ctx.postBackend(body);
  assert.equal(requests[1].headers['X-API-Key'], settings.backendApiKey);
});
