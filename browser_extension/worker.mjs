import './protocol.js';
import './resolver.js';
import './background.js';
import {Broker} from './trading/broker.mjs';
import {openLedger} from './trading/ledger.mjs';
import {DeskService} from './trading/service.mjs';

const deskURL = chrome.runtime.getURL('desk.html');
let service;
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'desk') return false;
  const page = sender.url?.split('#')[0];
  if (sender.id !== chrome.runtime.id || (page !== deskURL && page !== deskURL + '?panel')) {
    respond({ok: false, error: '투자 화면에서 요청해 주세요.'});
    return false;
  }
  service ??= new DeskService({
    transaction: openLedger(),
    makeBroker: (credentials, revision) => new Broker(credentials, {revision, tokens: chrome.storage.session}),
    delay: async ms => {
      // Notify open desks after a child is committed, even if the initiating panel closed.
      await chrome.storage.session.set({lastOrderUpdate: Date.now()});
      await new Promise(resolve => setTimeout(resolve, ms));
    }
  });
  service.dispatch(message.path, message.body).then(
    value => respond({ok: true, value}),
    error => respond({ok: false, error: error.message})
  );
  return true;
});
