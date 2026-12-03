const feed = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata';
const ratings = new Map([
  ['extreme fear', '극단적 공포'], ['fear', '공포'], ['neutral', '중립'],
  ['greed', '탐욕'], ['extreme greed', '극단적 탐욕']
]);

export function parseIndex(payload, now) {
  const raw = payload?.fear_and_greed;
  const rating = ratings.get(raw?.rating?.toLowerCase());
  const asOf = typeof raw?.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN;
  if (!Number.isFinite(raw?.score) || raw.score < 0 || raw.score > 100 || !rating ||
      !Number.isFinite(asOf) || asOf <= 0 || asOf > now + 5 * 60000)
    throw Error('CNN 지수 응답을 확인할 수 없습니다.');
  return {score: Math.round(raw.score), rating, asOf};
}

export function createIndexReader(storage, request = globalThis.fetch.bind(globalThis), now = Date.now) {
  let pending;
  async function read() {
    const key = 'cnnMarketIndex';
    const previous = (await storage.get(key))[key];
    if (previous && now() < previous.refreshAfter) return previous;
    let current;
    try {
      const response = await request(feed, {method: 'GET', credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(8000)});
      if (!response.ok) throw Error('CNN 지수 조회 실패');
      current = {value: parseIndex(await response.json(), now()), unavailable: false, refreshAfter: now() + 15 * 60000};
    } catch {
      current = {value: previous?.value ?? null, unavailable: true, refreshAfter: now() + 5 * 60000};
    }
    await storage.set({[key]: current});
    return current;
  }
  return () => pending ??= read().finally(() => {pending = null;});
}
