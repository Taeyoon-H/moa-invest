import {decimal, format} from './decimal.mjs';

const ORIGIN = 'https://openapi.tossinvest.com';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function rows(data) {
  if (Array.isArray(data) && data.every(item => item && typeof item === 'object')) return data;
  for (const key of ['items', 'orders', 'prices', 'stocks', 'warnings', 'commissions']) {
    if (Array.isArray(data?.[key])) return rows(data[key]);
  }
  throw Error('토스증권 목록 응답을 확인할 수 없습니다.');
}

async function jsonResponse(response) {
  try { return await response.json(); }
  catch { throw Error('토스증권 JSON 응답을 확인할 수 없습니다.'); }
}

export class BrokerError extends Error {
  constructor(status) {
    super('토스증권 요청을 처리하지 못했습니다 (HTTP ' + status + ').');
    this.status = status;
  }
}

export class Broker {
  constructor(credentials, {request = globalThis.fetch.bind(globalThis), tokens, revision, provisional = false} = {}) {
    this.credentials = credentials;
    this.request = request;
    this.tokens = tokens;
    this.provisional = provisional;
    this.revision = revision;
  }

  async fetch(path, options) {
    try {
      return await this.request(ORIGIN + path, {...options, credentials: 'omit', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000)});
    } catch {
      throw Error('토스증권 연결을 확인해 주세요.');
    }
  }

  async token(rejected) {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.issueToken(rejected);
    try { return await this.refreshing; } finally { this.refreshing = null; }
  }

  async issueToken(rejected) {
    const cached = this.cachedToken ?? (this.provisional ? null : (await this.tokens?.get('brokerToken'))?.brokerToken);
    if (cached && cached.revision === this.revision && cached.value !== rejected && cached.expires > Date.now() + 30000)
      return cached.value;
    const response = await this.fetch('/oauth2/token', {method: 'POST', body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: this.credentials.clientId, client_secret: this.credentials.clientSecret
    })});
    if (!response.ok) throw new BrokerError(response.status);
    const data = await jsonResponse(response);
    if (typeof data.access_token !== 'string' || !data.access_token || !(Number(data.expires_in) > 0))
      throw Error('토스증권 인증 응답을 확인할 수 없습니다.');
    this.cachedToken = {revision: this.revision, value: data.access_token, expires: Date.now() + 1000 * Number(data.expires_in)};
    if (!this.provisional) await this.tokens?.set({brokerToken: this.cachedToken});
    return this.cachedToken.value;
  }

  async enableSessionCache() {
    this.provisional = false;
    // Registration has already committed. A session-cache failure only costs a future token refresh.
    if (this.cachedToken && this.tokens) await this.tokens.set({brokerToken: this.cachedToken}).catch(() => {});
  }

  async call(path, {account, query, order} = {}) {
    const method = order ? 'POST' : 'GET';
    let token = await this.token();
    let refreshed = false;
    let retries = 0;
    for (;;) {
      const headers = {Authorization: 'Bearer ' + token};
      if (account) headers['X-Tossinvest-Account'] = account;
      if (order) headers['Content-Type'] = 'application/json';
      const response = await this.fetch('/api/v1/' + path + (query ? '?' + new URLSearchParams(query) : ''),
        {method, headers, body: order ? JSON.stringify(order) : undefined});
      if (!order && response.status === 401 && !refreshed) {
        refreshed = true;
        token = await this.token(token);
        continue;
      }
      if (!order && response.status === 429 && retries++ < 2) {
        const seconds = Number(response.headers.get('Retry-After') || 1);
        await pause(1000 * Math.min(5, Math.max(0.2, Number.isFinite(seconds) ? seconds : 1)));
        continue;
      }
      if (!response.ok) throw new BrokerError(response.status);
      const data = await jsonResponse(response);
      if (!data || data.error || !Object.hasOwn(data, 'result')) throw Error('토스증권 응답을 확인할 수 없습니다.');
      return data.result;
    }
  }

  async accounts() {
    if (this.accountCache?.expires > Date.now()) return this.accountCache.rows;
    const accounts = rows(await this.call('accounts')).filter(row => row.accountType === 'BROKERAGE' && row.accountSeq != null)
      .map(row => ({accountSeq: String(row.accountSeq), label: '종합매매 · ' + String(row.accountNo || '----').slice(-4)}));
    this.accountCache = {expires: Date.now() + 30000, rows: accounts};
    return accounts;
  }

  async price(symbol) {
    const result = rows(await this.call('prices', {query: {symbols: symbol}}));
    const price = decimal(result.find(item => item.symbol === symbol)?.lastPrice);
    if (price <= 0n) throw Error('현재가를 확인할 수 없습니다.');
    return price;
  }
}

export function portfolio(data, accountSeq) {
  const maybe = (v, signed = false) => {
    if (v == null) return null;
    const n = decimal(v);
    if (!signed && n < 0n) throw Error('보유 종목의 평가 정보를 확인해 주세요.');
    return format(n);
  };
  const rate = (profit, cost) => profit != null && Number(cost) > 0 ? Number(profit) / Number(cost) : null;
  const items = rows(data.items).map(item => {
    if (typeof item.symbol !== 'string') throw Error('보유 종목의 티커를 확인해 주세요.');
    const profit = maybe(item.profitLoss?.amount, true), cost = maybe(item.marketValue?.purchaseAmount);
    return {symbol: item.symbol, name: item.name || item.symbol, currency: item.currency, marketCountry: item.marketCountry,
      quantity: maybe(item.quantity), averagePurchasePrice: maybe(item.averagePurchasePrice), lastPrice: maybe(item.lastPrice),
      marketValue: maybe(item.marketValue?.amount), purchaseAmount: cost, profitLoss: profit, profitLossRate: rate(profit, cost),
      orderable: item.currency === 'USD' && item.marketCountry === 'US'};
  });
  const summary = {};
  for (const currency of ['USD', 'KRW']) {
    const group = items.filter(row => row.currency === currency);
    const sum = key => group.some(row => row[key] == null) ? null : format(group.reduce((n, row) => n + decimal(row[key]), 0n));
    const profit = sum('profitLoss');
    summary[currency] = {count: group.length, marketValue: sum('marketValue'), profitLoss: profit, profitLossRate: rate(profit, sum('purchaseAmount'))};
  }
  return {items, accountSeq, summary, asOf: new Date().toISOString(), costBasis: 'BEFORE_COST'};
}
