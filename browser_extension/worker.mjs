import './protocol.js';
import './resolver.js';
import './background.js';
import {Broker} from './trading/broker.mjs';
import {openLedger} from './trading/ledger.mjs';
import {DeskService} from './trading/service.mjs';
import {createIndexReader} from './sentiment.mjs';

const marketIndex = createIndexReader(chrome.storage.session);
const deskURL = chrome.runtime.getURL('desk.html');
const isDesk = url => {
  const page = url?.split('#')[0];
  return page === deskURL || page === deskURL + '?panel';
};
let service;
function deskService() {
  return service ??= new DeskService({
    transaction: openLedger(),
    makeBroker: (pair, revision, provisional = false) => new Broker(pair, {revision, provisional, tokens: chrome.storage.session}),
    delay: async ms => {
      await chrome.storage.session.set({lastOrderUpdate: Date.now()});
      await new Promise(resolve => setTimeout(resolve, ms));
    }
  });
}

// A service-worker message with a transferred reply port reaches only this worker.
self.addEventListener('message', event => {
  if (event.data?.type !== 'register-credentials') return;
  const port = event.ports[0];
  if (!port) return;
  event.waitUntil((async () => {
    try {
      if (event.origin !== self.location.origin || event.source?.type !== 'window' || !isDesk(event.source.url))
        throw Error('투자 화면에서 요청해 주세요.');
      const desk = deskService();
      await desk.ready;
      await desk.register(event.data.credentials);
      port.postMessage({ok: true});
    } catch (error) {
      port.postMessage({ok: false, error: error.message});
    } finally { port.close(); }
  })());
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'desk') return false;
  if (sender.id !== chrome.runtime.id || !isDesk(sender.url)) {
    respond({ok: false, error: '투자 화면에서 요청해 주세요.'});
    return false;
  }
  const response = message.path === '/api/market-index' ? marketIndex() : deskService().dispatch(message.path, message.body);
  response.then(
    value => respond({ok: true, value}),
    error => respond({ok: false, error: error.message})
  );
  return true;
});
