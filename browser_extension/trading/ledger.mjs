const result = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function openLedger() {
  const opening = indexedDB.open('moa-trading', 1);
  opening.onupgradeneeded = () => {
    const db = opening.result;
    db.createObjectStore('meta');
    const batches = db.createObjectStore('batches', {keyPath: 'batchId'});
    batches.createIndex('state', 'state');
    batches.createIndex('created', 'startedAt');
    db.createObjectStore('children', {keyPath: ['batchId', 'sequence']});
  };
  const database = result(opening);
  return async function transaction(work, write = false) {
    const db = await database;
    const tx = db.transaction(['meta', 'batches', 'children'], write ? 'readwrite' : 'readonly', {durability: 'strict'});
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || Error('주문 기록을 저장하지 못했습니다.'));
    });
    const meta = tx.objectStore('meta'), batches = tx.objectStore('batches');
    const api = {
      get: key => result(meta.get(key)),
      set: (key, value) => result(meta.put(value, key)),
      batch: id => result(batches.get(id)),
      save: row => result(batches.put(row)),
      child: row => result(tx.objectStore('children').put(row)),
      inState: state => result(batches.index('state').getAll(state)),
      history: () => new Promise((resolve, reject) => {
        const list = [], request = batches.index('created').openCursor(null, 'prev');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || list.length === 30) return resolve(list);
          list.push(cursor.value);
          cursor.continue();
        };
      })
    };
    try {
      // Work inside a transaction may await only IndexedDB requests.
      const value = await work(api);
      await done;
      return value;
    } catch (error) {
      try { tx.abort(); } catch { /* Already finished. */ }
      await done.catch(() => {});
      throw error;
    }
  };
}

export async function seal(credentials) {
  const key = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(credentials));
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, bytes);
  return {key, iv, ciphertext};
}

export async function unseal({key, iv, ciphertext}) {
  const bytes = await crypto.subtle.decrypt({name: 'AES-GCM', iv}, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(bytes));
}
