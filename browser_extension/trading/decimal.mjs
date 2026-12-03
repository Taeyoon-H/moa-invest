// Values share a fixed scale so money and shares never go through binary floats.
export const SCALE = 10n ** 18n;
export const CENT = SCALE / 100n;
export const SHARE = SCALE / 1_000_000n;
export const CHUNK = 9n * SCALE;

export function decimal(value) {
  const text = String(value);
  if (!/^-?\d{1,30}(?:\.\d{1,18})?$/.test(text)) throw Error('금액·수량 응답을 확인해 주세요.');
  const [integer, fraction = ''] = text.replace('-', '').split('.');
  const units = BigInt(integer) * SCALE + BigInt(fraction.padEnd(18, '0'));
  return text.startsWith('-') ? -units : units;
}

export function format(value) {
  const abs = value < 0n ? -value : value;
  const fraction = (abs % SCALE).toString().padStart(18, '0').replace(/0+$/, '');
  return (value < 0n ? '-' : '') + (abs / SCALE) + (fraction ? '.' + fraction : '');
}

export function input(value, step) {
  const amount = decimal(value);
  if (amount <= 0n || amount > 1_000_000_000n * SCALE || amount % step !== 0n)
    throw Error(step === CENT ? '총금액은 양수로 소수점 둘째 자리까지 입력해 주세요.' : '총수량은 양수로 소수점 여섯째 자리까지 입력해 주세요.');
  return amount;
}

export const ceilDiv = (a, b) => (a + b - 1n) / b;
export const sharesFor = (amount, price) => (amount * SCALE / price / SHARE) * SHARE;

export function plan(value, basis, side, price) {
  if (!['AMOUNT', 'QUANTITY'].includes(basis) || !['BUY', 'SELL'].includes(side) || price <= 0n)
    throw Error('주문 기준과 시세를 확인해 주세요.');
  const entered = input(value, basis === 'AMOUNT' ? CENT : SHARE);
  const amount = basis === 'AMOUNT' ? entered : ceilDiv(entered * price, SCALE * CENT) * CENT;
  input(format(amount), CENT);
  const exactQuantity = basis === 'QUANTITY' && side === 'SELL';
  const unit = exactQuantity ? sharesFor(CHUNK, price) : CHUNK;
  if (!unit) throw Error('현재가에서 $9 이하로 전송할 수 있는 수량이 없습니다.');
  const target = exactQuantity ? entered : amount;
  return {
    exactQuantity, totalOrderAmount: format(amount), estimatedQuantity: format(sharesFor(amount, price)),
    targetQuantity: basis === 'QUANTITY' ? format(entered) : null,
    split: {orderCount: Number(ceilDiv(target, unit)), fullOrderCount: Number(target / unit),
      perOrder: format(unit), remainder: format(target % unit)}
  };
}
