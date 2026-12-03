import {SCALE, SHARE, CHUNK, decimal, format, sharesFor, ceilDiv, plan} from './decimal.mjs';
import {BrokerError, portfolio, rows} from './broker.mjs';
import {seal, unseal} from './ledger.mjs';

const defaultMode = () => ({executionEnabled: false, modeRevision: 0});
const modeOf = async tx => (await tx.get('mode')) ?? defaultMode();
const source = 'Chrome 확장 저장소';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function blocked(tx, account) {
  for (const state of ['RUNNING', 'STOPPING', 'UNKNOWN']) {
    if ((await tx.inState(state)).some(row => !account || row.preview.accountSeq === account))
      throw Error('실행 중이거나 결과 확인이 필요한 주문이 있습니다. 주문 기록을 확인해 주세요.');
  }
}

function stop(row) {
  row.state = 'STOPPED';
  row.message = '남은 주문 전송을 중단했습니다. 접수된 주문은 토스증권에서 확인해 주세요.';
}

export class DeskService {
  constructor({transaction, makeBroker, now = Date.now, delay = wait}) {
    this.tx = transaction;
    this.makeBroker = makeBroker;
    this.now = now;
    this.delay = delay;
    this.previews = new Map();
    this.ready = this.recover();
  }

  async recover() {
    await this.tx(async tx => {
      for (const state of ['RUNNING', 'STOPPING']) {
        for (const row of await tx.inState(state)) {
          row.state = row.pending ? 'UNKNOWN' : 'INTERRUPTED';
          row.message = row.pending ? '전송 결과를 확인해야 합니다. 자동 재전송하지 않습니다.' : '확장이 중단되어 남은 주문을 멈췄습니다.';
          if (row.pending) await tx.child({...row.pending, state: 'UNKNOWN'});
          await tx.save(row);
        }
      }
    }, true);
  }

  async broker() {
    const vault = await this.tx(tx => tx.get('vault'));
    if (!vault) throw Error('API 키 설정에서 토스증권 계좌를 연결해 주세요.');
    if (this.client?.revision !== vault.revision)
      this.client = {revision: vault.revision, broker: this.makeBroker(await unseal(vault), vault.revision)};
    return this.client.broker;
  }

  async credentials() {
    const revision = await this.tx(tx => tx.get('credentialRevision'));
    return {supported: true, configured: Boolean(revision), revision: revision || '', source};
  }

  async register({clientId, clientSecret, expectedRevision}) {
    for (const value of [clientId, clientSecret])
      if (typeof value !== 'string' || !/^[!-~]{1,1024}$/.test(value)) throw Error('API 키 두 값을 공백 없이 입력해 주세요.');
    if (this.registering) throw Error('다른 화면에서 키를 확인하고 있습니다.');
    this.registering = true;
    try {
      await this.tx(async tx => {
        await blocked(tx);
        if (((await tx.get('credentialRevision')) || '') !== expectedRevision) throw Error('API 키 설정을 다시 열어 주세요.');
        await tx.set('mode', {executionEnabled: false, modeRevision: (await modeOf(tx)).modeRevision + 1});
      }, true);
      const pair = {clientId, clientSecret}, revision = crypto.randomUUID();
      const broker = this.makeBroker(pair, revision, true);
      if (!(await broker.accounts()).length) throw Error('종합매매 계좌를 확인할 수 없습니다.');
      const encrypted = await seal(pair);
      await this.tx(async tx => {
        await tx.set('vault', {...encrypted, revision});
        await tx.set('credentialRevision', revision);
      }, true);
      this.client = {broker, revision};
      await broker.enableSessionCache();
      return {saved: true};
    } finally { this.registering = false; }
  }

  async mode(body) {
    if (!body) return this.tx(modeOf);
    return this.tx(async tx => {
      const current = await modeOf(tx);
      if (typeof body.enabled !== 'boolean' || current.modeRevision !== body.expectedRevision)
        throw Error('주문 모드가 변경되었습니다. 다시 확인해 주세요.');
      if (body.enabled && (this.registering || !await tx.get('credentialRevision')))
        throw Error('계좌 연결 후 실주문을 켜 주세요.');
      const next = {executionEnabled: body.enabled, modeRevision: current.modeRevision + 1};
      await tx.set('mode', next);
      return next;
    }, true);
  }

  async account(broker, seq) {
    const account = (await broker.accounts()).find(item => item.accountSeq === seq);
    if (!account) throw Error('종합매매 계좌를 선택해 주세요.');
    return account;
  }

  async funds(broker, account) {
    const data = await broker.call('buying-power', {account, query: {currency: 'USD'}});
    const funds = decimal(data.cashBuyingPower);
    if (data.currency !== 'USD' || funds < 0n) throw Error('달러 주문 가능 금액을 확인할 수 없습니다.');
    return funds;
  }

  async resources(broker, p, amount, quantity, price) {
    if (p.side === 'BUY') {
      if ((await this.funds(broker, p.accountSeq)) < amount) throw Error('달러 주문 가능 금액이 부족합니다.');
    } else {
      const data = await broker.call('sellable-quantity', {account: p.accountSeq, query: {symbol: p.symbol}});
      const needed = quantity ?? ceilDiv(amount * SCALE, price * SHARE) * SHARE;
      if (decimal(data.sellableQuantity) < needed) throw Error('매도 가능 수량이 부족합니다.');
    }
  }

  async preview({symbol, value, side, basis, accountSeq}) {
    symbol = typeof symbol === 'string' ? symbol.trim().toUpperCase() : '';
    if (!/^[A-Z][A-Z0-9.-]{0,19}$/.test(symbol)) throw Error('미국 주식 티커를 확인해 주세요.');
    const mode = await this.mode(), broker = await this.broker(), account = await this.account(broker, accountSeq);
    const stocks = rows(await broker.call('stocks', {query: {symbols: symbol}}));
    const stock = stocks.find(item => item.symbol === symbol && item.currency === 'USD' && item.status === 'ACTIVE');
    if (!stock) throw Error('거래 가능한 미국 USD 종목이 아닙니다.');
    const price = await broker.price(symbol);
    const p = {...mode, ...plan(value, basis, side, price), symbol, side, basis, accountSeq, accountLabel: account.label,
      stockName: stock.name || stock.englishName || symbol, lastPrice: format(price), batchId: crypto.randomUUID(),
      quantityNotice: '시세에 따라 체결 수량과 금액이 달라질 수 있습니다.',
      feeNotice: '$9는 분할 기준입니다. 실제 수수료와 제비용은 체결 내역에서 확인해 주세요.'};
    await this.resources(broker, p, decimal(p.totalOrderAmount), p.exactQuantity ? decimal(p.targetQuantity) : null, price);
    p.warnings = rows(await broker.call('stocks/' + symbol + '/warnings'));
    p.commissions = rows(await broker.call('commissions', {account: accountSeq}));
    if (mode.modeRevision !== (await this.mode()).modeRevision) throw Error('모드가 변경되었습니다. 다시 미리보기해 주세요.');
    p.expiresTimestamp = this.now() / 1000 + 120;
    for (const [id, item] of this.previews)
      if (item.expiresTimestamp <= this.now() / 1000) this.previews.delete(id);
    this.previews.set(p.batchId, p);
    return p;
  }

  async start({batchId, acknowledged}) {
    if (acknowledged !== true) throw Error('분할 주문 안내를 확인해 주세요.');
    const existing = await this.tx(tx => tx.batch(batchId));
    if (existing) return existing;
    const p = this.previews.get(batchId);
    if (!p || p.expiresTimestamp <= this.now() / 1000) throw Error('미리보기를 다시 확인해 주세요.');
    const broker = await this.broker();
    await this.resources(broker, p, decimal(p.totalOrderAmount), p.exactQuantity ? decimal(p.targetQuantity) : null,
      p.side === 'SELL' ? await broker.price(p.symbol) : null);
    const claimed = await this.tx(async tx => {
      if (await tx.batch(batchId)) return false;
      const mode = await modeOf(tx);
      if (!mode.executionEnabled || mode.modeRevision !== p.modeRevision || this.registering || p.expiresTimestamp <= this.now() / 1000)
        throw Error('실주문 모드와 미리보기를 다시 확인해 주세요.');
      await blocked(tx, p.accountSeq);
      await tx.save({batchId, preview: p, startedAt: this.now(), state: 'RUNNING', message: '순차 전송 중입니다.',
        submittedOrderCount: 0, submittedAmount: '0', submittedQuantity: '0', pending: null});
      return true;
    }, true);
    this.previews.delete(batchId);
    if (claimed) void this.run(batchId, broker).catch(() => {
      // Storage failed. A durable reservation still blocks this account; recover on next worker start.
    });
    return this.tx(tx => tx.batch(batchId));
  }

  async run(id, broker) {
    try {
      for (;;) {
        const row = await this.tx(tx => tx.batch(id)), p = row.preview;
        if (row.state !== 'RUNNING' || (await this.mode()).modeRevision !== p.modeRevision) {
          await this.finish(id, stop);
          return;
        }
        const price = p.side === 'SELL' ? await broker.price(p.symbol) : null;
        const remaining = p.exactQuantity ? decimal(p.targetQuantity) - decimal(row.submittedQuantity)
          : decimal(p.totalOrderAmount) - decimal(row.submittedAmount);
        const unit = p.exactQuantity ? sharesFor(CHUNK, price) : CHUNK;
        const next = unit < remaining ? unit : remaining;
        if (next <= 0n) throw Error('현재가에서 전송할 수 있는 소수점 수량이 없습니다.');
        const quantity = p.exactQuantity ? next : null;
        const amount = p.exactQuantity ? next * price / SCALE : next;
        await this.resources(broker, p, amount, quantity, price);
        const sequence = row.submittedOrderCount + 1;
        const payload = {clientOrderId: crypto.randomUUID(), symbol: p.symbol, side: p.side, orderType: 'MARKET',
          confirmHighValueOrder: false, ...(p.exactQuantity ? {quantity: format(next)} : {orderAmount: format(next)})};
        const child = {batchId: id, sequence, payload};
        const reserved = await this.tx(async tx => {
          const current = await tx.batch(id), mode = await modeOf(tx);
          if (current.state !== 'RUNNING' || !mode.executionEnabled || mode.modeRevision !== p.modeRevision) {
            stop(current); await tx.save(current); return false;
          }
          current.pending = child;
          await tx.child({...child, state: 'SUBMITTING'});
          await tx.save(current);
          return true;
        }, true);
        if (!reserved) return;
        const result = await broker.call('orders', {account: p.accountSeq, order: payload});
        if (typeof result?.orderId !== 'string' || !result.orderId) throw Error('접수 번호를 확인하지 못했습니다.');
        await this.tx(async tx => {
          const current = await tx.batch(id);
          current.submittedOrderCount = sequence;
          current.submittedAmount = format(decimal(current.submittedAmount) + amount);
          if (quantity) current.submittedQuantity = format(decimal(current.submittedQuantity) + quantity);
          current.pending = null;
          if (remaining === next) {
            current.state = 'SUBMITTED';
            current.message = '모든 분할 주문을 접수했습니다. 체결 여부는 토스증권에서 확인해 주세요.';
          }
          await tx.child({...child, state: 'SUBMITTED', orderId: result.orderId});
          await tx.save(current);
        }, true);
        if (remaining === next) return;
        await this.delay(500);
      }
    } catch (error) {
      await this.finish(id, async (row, tx) => {
        if (row.pending) {
          const rejected = error instanceof BrokerError && error.status >= 400 && error.status < 500 && ![408, 409].includes(error.status);
          row.state = rejected ? 'REJECTED' : 'UNKNOWN';
          await tx.child({...row.pending, state: row.state});
          if (rejected) row.pending = null;
        } else stop(row);
        row.message = row.state === 'UNKNOWN' ? '주문 접수 여부를 확인해야 합니다. 자동 재전송하지 않습니다.' : error.message;
      });
    }
  }

  async finish(id, update) {
    return this.tx(async tx => {
      const row = await tx.batch(id);
      if (!row) throw Error('분할 주문을 찾을 수 없습니다.');
      if (['RUNNING', 'STOPPING'].includes(row.state)) {
        await update(row, tx);
        await tx.save(row);
      }
      return row;
    }, true);
  }

  async dispatch(path, body) {
    await this.ready;
    const [route, search] = path.split('?'), query = new URLSearchParams(search), account = query.get('account');
    switch (route) {
      case '/api/credentials':
        if (body !== undefined && body !== null) throw Error('키 등록 화면에서 다시 시도해 주세요.');
        return this.credentials();
      case '/api/execution-mode': return this.mode(body);
      case '/api/setup': {
        const status = await this.credentials(), mode = await this.mode();
        const accounts = status.configured ? await (await this.broker()).accounts() : [];
        return {...mode, accounts, configured: status.configured, credentialSource: source,
          selectedAccountSeq: accounts.length === 1 ? accounts[0].accountSeq : ''};
      }
      case '/api/batches/preview': return this.preview(body);
      case '/api/batches/start': return this.start(body);
      case '/api/batches/stop': return this.finish(body.batchId, row => {
        row.state = 'STOPPING'; row.message = '남은 주문 중단을 요청했습니다.';
      });
      case '/api/batches/history': return {items: await this.tx(tx => tx.history())};
    }
    const broker = await this.broker();
    await this.account(broker, account);
    switch (route) {
      case '/api/balances': return {buyingPowerUSD: format(await this.funds(broker, account))};
      case '/api/holdings': return portfolio(await broker.call('holdings', {account}), account);
      case '/api/orders': {
        const status = query.get('status');
        if (!['OPEN', 'CLOSED'].includes(status)) throw Error('주문 상태를 확인해 주세요.');
        return {orders: rows(await broker.call('orders', {account, query: {status, limit: '20'}}))};
      }
      default: throw Error('지원하지 않는 요청입니다.');
    }
  }
}
