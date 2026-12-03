// MOA_CHROME points to a Chromium / Chrome for Testing executable.
// DevTools uses inherited pipes and a fresh profile. DNS is disabled for this run.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {once} from 'node:events';
import test from 'node:test';

test('packaged pages, worker, and IndexedDB operate in an isolated Chrome profile',
  {skip: !process.env.MOA_CHROME, timeout: 120000}, async () => {
    const profile = await mkdtemp(join(tmpdir(), 'moa-chrome-'));
    const folder = resolve(process.env.MOA_EXTENSION || 'browser_extension');
    const browser = spawn(process.env.MOA_CHROME, [
      '--headless=new', '--no-first-run', '--disable-sync', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      '--user-data-dir=' + profile, 'about:blank'
    ], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']});
    let diagnostics = '';
    browser.stderr.setEncoding('utf8').on('data', chunk => {diagnostics = (diagnostics + chunk).slice(-3000);});
    const exited = once(browser, 'exit');
    let failure;
    const failPending = error => {
      failure = error;
      for (const receive of pending.values()) receive({error:{message:error.message}});
      pending.clear();
    };
    const pending = new Map();
    const orders = [], unexpected = [], routes = [];
    function respondToBroker(request) {
      const url = new URL(request.url), path = url.pathname;
      routes.push(request.method + ' ' + path);
      if (url.origin === 'https://production.dataviz.cnn.io') {
        const headers = Object.keys(request.headers).map(key=>key.toLowerCase());
        if (request.method !== 'GET' || request.postData || headers.some(key => ['authorization','cookie','x-tossinvest-account'].includes(key))) throw Error('private data in market index request');
        return {fear_and_greed:{score:62.1, rating:'greed', timestamp:new Date().toISOString()}};
      }
      if (url.origin === 'https://wts-info-api.tossinvest.com') {
        const code = path.split('/').at(-1);
        const symbol = ({mockA:'AAPL', mockB:'MSFT', AAPL:'AAPL', MSFT:'MSFT'})[code];
        if (!symbol) throw Error('unknown test symbol');
        return {result:{symbol, code:symbol === 'AAPL' ? 'mockA' : 'mockB'}};
      }
      if (url.origin !== 'https://openapi.tossinvest.com') throw Error('unexpected test origin');
      if (path === '/oauth2/token') return {access_token: 'offline-fixture', expires_in: 3600};
      const fixtures = {
        accounts: [{accountSeq: 1, accountType: 'BROKERAGE', accountNo: '00000001'}],
        holdings: {items: [{symbol:'AAPL', name:'Apple', marketCountry:'US', currency:'USD', quantity:'1',
          lastPrice:'200', marketValue:{amount:'200',purchaseAmount:'190'}, profitLoss:{amount:'10'}}]},
        'buying-power': {currency:'USD',cashBuyingPower:'1000'},
        stocks: [{symbol:'AAPL', name:'Apple', currency:'USD', status:'ACTIVE'}],
        prices: [{symbol:'AAPL', lastPrice:'200'}], 'stocks/AAPL/warnings': [], commissions: []
      };
      if (path === '/api/v1/orders' && request.method === 'POST') {
        orders.push(JSON.parse(request.postData)); return {result: {orderId:'mock-' + orders.length}};
      }
      const name = path.slice('/api/v1/'.length);
      if (!Object.hasOwn(fixtures, name)) throw Error('unexpected test route');
      return {result: fixtures[name]};
    }
    browser.stdio[3].on('error', failPending);
    browser.stdio[4].on('error', failPending);
    browser.on('exit', (code, signal) => failPending(Error('Chrome exited (' + (signal || code) + ')')));
    let sequence = 0, received = '';
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      if (failure) {reject(failure);return;}
      const id = ++sequence;
      const timer = setTimeout(() => {pending.delete(id); reject(Error('Chrome timed out on ' + method));}, 30000);
      pending.set(id, message => {
        clearTimeout(timer);
        if (message.error) reject(Error(method + ': ' + message.error.message)); else resolve(message.result);
      });
      browser.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
    });
    browser.stdio[4].setEncoding('utf8').on('data', chunk => {
      received += chunk;
      let boundary;
      while ((boundary = received.indexOf('\0')) >= 0) {
        const message = JSON.parse(received.slice(0, boundary));
        received = received.slice(boundary + 1);
        if (message.method === 'Fetch.requestPaused') {
          const {requestId, request} = message.params;
          let body, responseCode = 200;
          const tossPage = new URL(request.url).origin === 'https://www.tossinvest.com';
          try { body = tossPage ? '<!doctype html><title>Offline Toss fixture</title>' : respondToBroker(request); } catch (error) { unexpected.push(error.message); body = {}; responseCode = 400; }
          void send('Fetch.fulfillRequest', {requestId, responseCode,
            responseHeaders:[{name:'Content-Type',value:tossPage ? 'text/html' : 'application/json'}],
            body:Buffer.from(tossPage ? body : JSON.stringify(body)).toString('base64')}, message.sessionId).catch(error => unexpected.push(error.message));
        }
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      }
    });
    try {
      // A hosted runner can take several seconds to initialize a cold browser profile.
      await send('Browser.getVersion');
      const {id} = await send('Extensions.loadUnpacked', {path: folder});
      const origin = 'chrome-extension://' + id + '/';
      async function page(path) {
        const {targetId} = await send('Target.createTarget', {url: origin + path});
        const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
        const evaluate = async expression => {
          const response = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, sessionId);
          if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
          return response.result.value;
        };
        await until(() => evaluate("location.href === " + JSON.stringify(origin + path) + " && document.readyState === 'complete'"), true);
        return evaluate;
      }
      async function until(read, expected) {
        for (let i = 0; i < 100; i++) {
          if (await read() === expected) return;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal(await read(), expected, String(read));
      }
      const desk = await page('desk.html');
      await until(() => desk("document.getElementById('mode')?.textContent"), '미리보기 전용');
      assert.equal(await desk("document.getElementById('preview-button').disabled"), true);
      await desk("document.getElementById('guide-button').click()");
      await until(() => desk("document.getElementById('save-credentials')?.disabled"), false);
      // Exercise the actual profile vault and durable transactions with synthetic data.
      assert.equal(await desk("(async()=>{const m=await import('./trading/ledger.mjs');const tx=m.openLedger();const saved=await m.seal({fixture:'roundtrip'});await tx(s=>s.set('smoke',saved),true);const loaded=await tx(s=>s.get('smoke'));return !loaded.key.extractable && (await m.unseal(loaded)).fixture==='roundtrip'})()"), true);
      const {targetInfos} = await send('Target.getTargets');
      const worker = targetInfos.find(t => t.url === origin + 'worker.mjs' && t.type === 'service_worker');
      assert.ok(worker);
      const {sessionId: workerSession} = await send('Target.attachToTarget', {targetId:worker.targetId,flatten:true});
      await desk("chrome.runtime.sendMessage({type:'desk',path:'/api/market-index'})");
      await send('Fetch.enable', {patterns:[{urlPattern:'https://production.dataviz.cnn.io/*'},{urlPattern:'https://openapi.tossinvest.com/*'},{urlPattern:'https://wts-info-api.tossinvest.com/*'}]}, workerSession);
      await desk("chrome.storage.session.remove('cnnMarketIndex').then(()=>refreshMarketIndex())");
      assert.equal(await desk("document.getElementById('market-index').textContent"), '62 / 100 · 탐욕');
      const options = await page('options.html');
      await options("globalThis.sawKey=false;chrome.runtime.onMessage.addListener(m=>{if(m?.body?.clientSecret || m?.credentials?.clientSecret) globalThis.sawKey=true})");
      await desk("document.getElementById('client-id').value='fixture';document.getElementById('client-secret').value='fixture';document.getElementById('credential-form').requestSubmit()");
      try {
        await until(() => desk("document.querySelector('.holding-row')?.dataset.symbol"), 'AAPL');
      } catch (error) {
        console.error({routes, unexpected, status: await desk("['credential-status','connection-copy','holdings-list','toast'].map(id=>document.getElementById(id).textContent)")});
        throw error;
      }
      await desk("document.querySelector('.holding-row').click();document.getElementById('mode-toggle').click()");
      await until(() => desk("document.getElementById('mode')?.textContent"), '실주문 모드');
      await desk("document.getElementById('amount').value='10';document.getElementById('order-form').requestSubmit()");
      await until(() => desk("document.getElementById('review')?.open"), true);
      assert.deepEqual(orders, []);
      await desk("document.getElementById('ack').click();document.getElementById('submit-order').click()");
      await until(() => desk("document.querySelector('.history-state')?.textContent"), '모두 접수');
      assert.deepEqual(orders.map(order => order.orderAmount), ['9','1']);
      assert.equal(new Set(orders.map(order => order.clientOrderId)).size, 2);
      assert.equal(await desk("chrome.tabs.query({}).then(tabs=>tabs.some(t=>t.url===location.href))"), true);
      const {targetId: tossTab} = await send('Target.createTarget', {url:'about:blank'});
      const {sessionId: tossSession} = await send('Target.attachToTarget', {targetId:tossTab,flatten:true});
      await send('Fetch.enable', {patterns:[{urlPattern:'https://www.tossinvest.com/*'}]}, tossSession);
      await send('Page.navigate', {url:'https://www.tossinvest.com/stocks/mockB/order'}, tossSession);
      await until(() => desk("chrome.runtime.sendMessage({type:'moa-status'}).then(()=>document.getElementById('symbol').value)"), 'MSFT');
      await desk("document.getElementById('symbol').value='AAPL';document.getElementById('symbol').dispatchEvent(new Event('change'))");
      try {
        await until(async () => (await send('Runtime.evaluate',{expression:'location.pathname',returnByValue:true},tossSession)).result.value, '/stocks/mockA/order');
      } catch (error) {
        console.error({routes, sync:await desk("Promise.all([chrome.storage.session.get('pair'),document.getElementById('symbol').value,document.getElementById('symbol-sync-status').textContent])")});
        throw error;
      }
      assert.equal(orders.length, 2);
      const panel = await page('sidepanel.html');
      await until(() => panel("document.querySelector('#desk')?.contentDocument?.querySelector('#mode')?.textContent"), '실주문 모드');
      await until(() => panel("document.querySelector('#offline')?.hidden"), true);
      const child = "document.querySelector('#desk').contentDocument";
      await panel(child + ".getElementById('guide-button').click()");
      await until(() => panel(child + ".getElementById('save-credentials').disabled"), false);
      await panel("(()=>{const doc=" + child + ";doc.getElementById('client-id').value='panel-fixture';doc.getElementById('client-secret').value='panel-fixture';doc.getElementById('credential-form').requestSubmit()})()");
      await until(() => panel(child + ".getElementById('guide').open"), false);
      await until(() => panel(child + ".getElementById('mode').textContent"), '미리보기 전용');
      assert.equal(orders.length, 2);
      const demo = await page('demo.html');
      await until(() => demo("document.getElementById('plan')?.textContent.includes('12회')"), true);
      assert.deepEqual(unexpected, []);
      assert.equal(await options("globalThis.sawKey"), false);
      assert.equal(await desk("document.getElementById('client-secret').value"), '');
      assert.equal(await options("chrome.runtime.sendMessage({type:'desk',path:'/api/setup'}).then(r=>r.ok)"), false);
    } catch (error) {
      console.error(diagnostics);
      throw error;
    } finally {
      if (browser.exitCode === null) {
        const shutdown = setTimeout(() => browser.kill(), 2500);
        try {
          await send('Browser.close').catch(() => {});
          await exited;
        } finally { clearTimeout(shutdown); }
      }
      assert.equal(dirname(resolve(profile)), resolve(tmpdir()));
      await rm(profile, {recursive: true, force: true, maxRetries: 6, retryDelay: 300});
    }
  });
