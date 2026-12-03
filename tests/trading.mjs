import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {DeskService} from '../browser_extension/trading/service.mjs';
import {Broker, BrokerError, portfolio} from '../browser_extension/trading/broker.mjs';
import {decimal, plan} from '../browser_extension/trading/decimal.mjs';

function ledger() {
  let state = {meta: new Map(), batches: new Map(), children: new Map()}, tail = Promise.resolve();
  return (work, write = false) => {
    const run = tail.then(async () => {
      const draft = structuredClone(state);
      const value = await work({
        get: key => draft.meta.get(key), set: (key, value) => draft.meta.set(key, value),
        batch: id => draft.batches.get(id), save: row => draft.batches.set(row.batchId, row),
        child: row => draft.children.set(row.batchId + '/' + row.sequence, row),
        inState: s => [...draft.batches.values()].filter(row => row.state === s),
        history: () => [...draft.batches.values()].reverse()
      });
      if (write) state = draft;
      return structuredClone(value);
    });
    tail = run.catch(() => {});
    return run;
  };
}

function desk() {
  let time = Date.now();
  const transaction = ledger(), sent = [], hooks = {};
  const broker = {
    enableSessionCache: async () => {},
    accounts: async () => [{accountSeq: '1', label: '종합매매 · 0001'}],
    price: async () => decimal(hooks.price || '200.0001'),
    call: async (route, options) => {
      if (route === 'stocks') return [{symbol: 'AAPL', status: 'ACTIVE', currency: 'USD'}];
      if (route === 'buying-power') return {currency: 'USD', cashBuyingPower: hooks.funds ?? '10000'};
      if (route === 'sellable-quantity') return {sellableQuantity: '10'};
      if (route === 'stocks/AAPL/warnings' || route === 'commissions') return [];
      if (route === 'orders' && options.order) {
        sent.push(options.order);
        return hooks.post ? hooks.post() : {orderId: 'order-' + sent.length};
      }
      throw Error('unexpected broker route');
    }
  };
  const create = () => new DeskService({transaction, makeBroker: () => broker, now: () => time,
    delay: async () => {if (hooks.delay) await hooks.delay();}});
  const service = create();
  const api = (path, body) => service.dispatch('/api/' + path, body);
  const register = async () => service.register({clientId: 'fixture', clientSecret: 'fixture-secret',
    expectedRevision: (await api('credentials')).revision});
  const enable = async () => api('execution-mode', {enabled: true, expectedRevision: (await api('execution-mode')).modeRevision});
  const preview = (extra = {}) => api('batches/preview', {side: 'BUY', basis: 'AMOUNT', value: '19.01', symbol: 'AAPL', accountSeq: '1', ...extra});
  const start = p => api('batches/start', {batchId: p.batchId, acknowledged: true});
  async function state(expected) {
    for (let i = 0; i < 100; i++) {
      const row = (await api('batches/history')).items[0];
      if (row?.state === expected) return row;
      await tick();
    }
    assert.fail('expected ' + expected);
  }
  return {service, create, transaction, api, register, enable, preview, start, state, sent, hooks, broker, advance: ms => {time += ms;}};
}

test('credentials are validated and encrypted, survive a worker restart, and never return from settings', async () => {
  const d = desk();
  assert.equal((await d.api('setup')).configured, false);
  await d.register();
  const vault = await d.transaction(tx => tx.get('vault'));
  assert.equal(vault.key.extractable, false);
  assert.ok(vault.ciphertext instanceof ArrayBuffer);
  assert.doesNotMatch(JSON.stringify(await d.api('credentials')), /fixture/);
  assert.equal((await d.create().dispatch('/api/setup')).selectedAccountSeq, '1');
  await d.enable();
  const p = await d.preview();
  d.broker.accounts = async () => [];
  await assert.rejects(d.register(), /계좌/);
  assert.equal((await d.api('execution-mode')).executionEnabled, false);
  assert.equal((await d.transaction(tx => tx.get('vault'))).revision, vault.revision);
  await assert.rejects(d.start(p));
  assert.deepEqual(d.sent, []);
});

test('the four plans preserve cents, exact sell shares, and sub-cent quotes', () => {
  const price = decimal('200.0001');
  assert.deepEqual(plan('100.00', 'AMOUNT', 'BUY', price).split, {
    fullOrderCount: 11, orderCount: 12, perOrder: '9', remainder: '1'});
  assert.equal(plan('0.000001', 'QUANTITY', 'BUY', price).totalOrderAmount, '0.01');
  assert.equal(plan('9.01', 'AMOUNT', 'SELL', price).split.remainder, '0.01');
  const sell = plan('0.1', 'QUANTITY', 'SELL', price);
  assert.deepEqual(sell.split, {perOrder: '0.044999', fullOrderCount: 2, remainder: '0.010002', orderCount: 3});
  for (const value of ['-1', 'NaN', '1e12', '1000000001', '0.001']) assert.throws(() => plan(value, 'AMOUNT', 'BUY', price));
  assert.throws(() => plan('1.0000001', 'QUANTITY', 'SELL', price));
});

test('live mode, confirmation, expiry, funds and mode revision gate starts', async () => {
  const d = desk(); await d.register();
  await assert.rejects(d.start(await d.preview()));
  await d.enable(); const p = await d.preview();
  await assert.rejects(d.api('batches/start', {batchId: p.batchId, acknowledged: false}));
  d.advance(120000); await assert.rejects(d.start(p), /미리보기/);
  const fresh = await d.preview();
  d.hooks.funds = '9';
  await assert.rejects(d.start(fresh), /부족/);
  assert.deepEqual(d.sent, []);
});

test('concurrent starts submit each child once and a repeated start returns its stored state', async () => {
  const d = desk(); await d.register(); await d.enable();
  const p = await d.preview();
  await Promise.all([d.start(p), d.start(p)]);
  const row = await d.state('SUBMITTED');
  assert.equal(row.submittedAmount, '19.01');
  assert.deepEqual(d.sent.map(o => o.orderAmount), ['9', '9', '1.01']);
  assert.equal(new Set(d.sent.map(o => o.clientOrderId)).size, 3);
  assert.equal((await d.start(p)).state, 'SUBMITTED');
});

test('quantity sells refresh the price before every child and conserve shares', async () => {
  const d = desk(); await d.register(); await d.enable();
  d.hooks.price = '200';
  const p = await d.preview({basis: 'QUANTITY', side: 'SELL', value: '0.1'});
  d.hooks.delay = () => {d.hooks.price = '100';};
  await d.start(p);
  const row = await d.state('SUBMITTED');
  assert.equal(row.submittedQuantity, '0.1');
  assert.deepEqual(d.sent.map(o => o.quantity), ['0.045', '0.055']);
});

test('stop during an in-flight order records its result and suppresses the next child', async () => {
  const d = desk(); await d.register(); await d.enable();
  let release, entered;
  const pending = new Promise(resolve => {entered = resolve;});
  d.hooks.post = () => {entered();return new Promise(resolve => {release = resolve;});};
  const p = await d.preview(), second = await d.preview();
  await d.start(p); await pending;
  await assert.rejects(d.start(second), /실행 중/);
  await assert.rejects(d.register(), /실행 중/);
  await d.api('batches/stop', {batchId: p.batchId});
  release({orderId: 'first'});
  assert.equal((await d.state('STOPPED')).submittedOrderCount, 1);
  assert.equal(d.sent.length, 1);
});

test('ambiguous order results block the account after restart without replay', async () => {
  const d = desk(); await d.register(); await d.enable();
  d.hooks.post = () => { throw new BrokerError(503); };
  await d.start(await d.preview());
  assert.ok((await d.state('UNKNOWN')).pending.payload.clientOrderId);
  const restarted = d.create(), body = {symbol:'AAPL', side:'BUY', basis:'AMOUNT', value:'10', accountSeq:'1'};
  const p = await restarted.dispatch('/api/batches/preview', body);
  await assert.rejects(restarted.dispatch('/api/batches/start', {batchId:p.batchId, acknowledged:true}), /확인/);
  assert.equal(d.sent.length, 1);
});

test('worker recovery distinguishes a pending reservation from an unsent remainder', async () => {
  const d = desk(); await d.service.ready;
  for (const pending of [null, {batchId:'pending', sequence:1, payload:{clientOrderId:'synthetic'}}])
    await d.transaction(tx => tx.save({batchId: pending ? 'pending':'unsent', state:'RUNNING', pending}), true);
  await d.create().ready;
  const history = (await d.api('batches/history')).items;
  assert.deepEqual(history.map(row => row.state), ['UNKNOWN','INTERRUPTED']);
  assert.deepEqual(d.sent, []);
});

test('holdings keep native currency totals and missing valuations distinct', () => {
  const data = portfolio({items:[
    {symbol:'AAPL', marketCountry:'US', currency:'USD', marketValue:{purchaseAmount:'20',amount:'22'}, profitLoss:{amount:'2'}},
    {symbol:'005930', marketCountry:'KR', currency:'KRW', marketValue:{amount:null}}]}, '1');
  assert.equal(data.summary.USD.marketValue, '22');
  assert.equal(data.summary.USD.profitLossRate, 0.1);
  assert.equal(data.summary.KRW.marketValue, null);
  assert.equal(data.items[1].orderable, false);
});

test('broker credentials go only to the fixed OAuth endpoint, and order failures never retry', async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push({url, options});
    return url.endsWith('/oauth2/token') ? Response.json({access_token:'fixture-token', expires_in:600})
      : url.endsWith('/accounts') ? Response.json({result:[{accountType:'BROKERAGE',accountSeq:1,accountNo:'00001234'}]})
      : new Response(null, {status: 401});
  };
  const broker = new Broker({clientId:'fixture-id',clientSecret:'fixture-secret'},{request, revision:'one'});
  assert.deepEqual(await broker.accounts(), [{accountSeq:'1',label:'종합매매 · 1234'}]);
  assert.equal(calls[0].options.body.get('grant_type'), 'client_credentials');
  await assert.rejects(broker.call('orders', {account:'1',order:{clientOrderId:'fixture'}}), BrokerError);
  assert.equal(calls.length, 3);
  for (const {url, options} of calls) {
    assert.equal(new URL(url).origin, 'https://openapi.tossinvest.com');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
  }
  assert.equal(calls[2].options.headers['X-Tossinvest-Account'], '1');
});

test('validation tokens remain in memory until the verified credentials commit', async () => {
  const writes = [];
  const tokens = {get: async () => assert.fail('unregistered keys must not read the shared token'), set: async value => writes.push(value)};
  const broker = new Broker({clientId:'fixture', clientSecret:'fixture'}, {revision:'new', provisional:true, tokens,
    request: async url => url.endsWith('/oauth2/token') ? Response.json({access_token:'example', expires_in:3600}) : Response.json({result:[]})});
  assert.deepEqual(await broker.accounts(), []);
  assert.equal(writes.length, 0);
  await broker.enableSessionCache();
  assert.equal(writes[0].brokerToken.revision, 'new');
  assert.equal(writes.length, 1);
});

test('desk RPC only returns credential status and rejects a registration body', async () => {
  const d = desk();
  await assert.rejects(d.api('credentials', {clientId:'fixture', clientSecret:'fixture', expectedRevision:''}), /등록 화면/);
  assert.equal((await d.api('credentials')).configured, false);
});
