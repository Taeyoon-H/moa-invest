import test from 'node:test';
import assert from 'node:assert/strict';
import {createIndexReader, parseIndex} from '../browser_extension/sentiment.mjs';

const asOf = '2026-12-02T21:00:00Z';
const value = {score: 52.6, rating: 'neutral', timestamp: asOf};
const now = Date.parse(asOf) + 1000;

test('validates the CNN observation and retains the source time', () => {
  assert.deepEqual(parseIndex({fear_and_greed:value}, now), {score:53, rating:'중립', asOf:Date.parse(asOf)});
  for (const invalid of [{score:null}, {score:101}, {score:-1}, {timestamp:'invalid'}, {timestamp:'2030-01-01'}, {rating:'unexpected'}])
    assert.throws(() => parseIndex({fear_and_greed:{...value, ...invalid}}, now));
});

test('coalesces public requests, omits account data, and labels the prior observation after a failure', async () => {
  let time = now, state = {}, calls = 0;
  const storage = {get: async () => state, set: async data => Object.assign(state, data)};
  const reader = createIndexReader(storage, async (url, options) => {
    assert.equal(url, 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.equal(options.body, undefined);
    return ++calls === 1 ? Response.json({fear_and_greed:value}) : new Response(null, {status:418});
  }, () => time);
  const [a, b] = await Promise.all([reader(), reader()]);
  assert.deepEqual(a, b); assert.equal(calls, 1);
  assert.equal((await reader()).unavailable, false);
  time += 16 * 60000;
  const fallback = await reader();
  assert.equal(fallback.unavailable, true);
  assert.deepEqual(fallback.value, a.value);
  await reader(); assert.equal(calls, 2);
  state = {};
  assert.equal((await reader()).value, null);
});
