const { createHmac } = require('node:crypto');
const { momoCallback, paymentMethods, queryMoMo, queryVnpay, sandboxCheckout, validateSandboxAmount } = require('../dist/modules/payments/sandbox-gateways');

const config = {
  APP_ORIGIN: 'http://127.0.0.1:5173',
  PAYMENT_SANDBOX_CALLBACK_ORIGIN: 'https://hooks.example.test',
  MOMO_PARTNER_CODE: 'MOMO_TEST_FIXTURE',
  MOMO_ACCESS_KEY: 'fixture-access',
  MOMO_SECRET_KEY: 'fixture-signing-key',
  MOMO_LOCAL_QUERY: 'false',
  VNPAY_TMN_CODE: 'TFTEST01',
  VNPAY_HASH_SECRET: 'fixture-vnpay-secret',
  VNPAY_LOCAL_QUERY: 'false',
};
const providerRef = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';

function sign(fields) {
  const source = Object.entries({ accessKey: config.MOMO_ACCESS_KEY, ...fields }).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`).join('&');
  return createHmac('sha256', config.MOMO_SECRET_KEY).update(source).digest('hex');
}

let previous;
beforeEach(() => {
  previous = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  Object.assign(process.env, config);
});

afterEach(() => {
  jest.restoreAllMocks();
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('VNPAY local QueryDr requires loopback and rejects a forged success', async () => {
  delete process.env.PAYMENT_SANDBOX_CALLBACK_ORIGIN;
  expect(paymentMethods()).not.toContain('vnpay');
  process.env.VNPAY_LOCAL_QUERY = 'true';
  expect(paymentMethods()).toContain('vnpay');
  process.env.APP_ORIGIN = 'https://shop.example.test';
  expect(paymentMethods()).not.toContain('vnpay');
  jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({
    vnp_Command: 'querydr', vnp_TmnCode: config.VNPAY_TMN_CODE, vnp_ResponseCode: '00',
    vnp_TransactionStatus: '00', vnp_TransactionType: '01', vnp_TxnRef: providerRef.replaceAll('-', ''),
    vnp_Amount: '15000000', vnp_BankCode: 'NCB', vnp_TransactionNo: '12345', vnp_SecureHash: '0'.repeat(128),
  }));
  await expect(queryVnpay(providerRef, '150000', new Date())).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
});

test('MoMo query fallback requires explicit opt-in and loopback', () => {
  delete process.env.PAYMENT_SANDBOX_CALLBACK_ORIGIN;
  expect(paymentMethods()).not.toContain('momo');
  process.env.MOMO_LOCAL_QUERY = 'true';
  expect(paymentMethods()).toContain('momo');
  process.env.APP_ORIGIN = 'https://shop.example.test';
  expect(paymentMethods()).not.toContain('momo');
});

test('MoMo signs a fresh query and accepts only a captured, matching transaction', async () => {
  const requests = new Set();
  let override = {};
  jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
    expect(url).toBe('https://test-payment.momo.vn/v2/gateway/api/query');
    const { signature, lang, ...fields } = JSON.parse(options.body);
    expect(lang).toBe('vi');
    expect(signature).toBe(sign(fields));
    requests.add(fields.requestId);
    return Response.json({ ...fields, amount: 150000, resultCode: 0, transId: 12345, ...override });
  });
  const check = () => queryMoMo(providerRef, '150000');
  for (override of [{ resultCode: 1000 }, { resultCode: 9000 }, { transId: 0 }]) await expect(check()).resolves.toBeUndefined();
  for (override of [{ amount: 1 }, { partnerCode: 'wrong' }, { orderId: eventId }, { requestId: eventId }]) {
    await expect(check()).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE' });
  }
  override = {};
  await expect(check()).resolves.toMatchObject({ event: { status: 'SUCCEEDED', providerRef, amountMinor: '150000' } });
  expect(requests.size).toBe(8);
});

test('MoMo uses the same order and request IDs on retry and accepts only a sandbox redirect', async () => {
  const payUrl = 'https://test-payment.momo.vn/v2/gateway/pay?t=fixture';
  const fixtureResponse = { partnerCode: config.MOMO_PARTNER_CODE, orderId: providerRef, requestId: providerRef,
    amount: 150000, responseTime: 1797300000000, message: 'OK', resultCode: 0, payUrl };
  const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json(fixtureResponse));
  const intent = { providerRef, eventId, amountMinor: '150000', expiresAt: new Date(), createdAt: new Date() };
  await expect(sandboxCheckout('momo', intent, '127.0.0.1')).resolves.toBe(payUrl);
  await expect(sandboxCheckout('momo', intent, '127.0.0.1')).resolves.toBe(payUrl);
  const [first, second] = fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
  expect(first).toEqual(second);
  const { signature, autoCapture, lang, ...fields } = first;
  expect(fields).toMatchObject({ orderId: providerRef, requestId: providerRef, requestType: 'captureWallet',
    ipnUrl: `${config.PAYMENT_SANDBOX_CALLBACK_ORIGIN}/api/v1/payments/webhooks/momo` });
  expect(signature).toBe(sign(fields));
  expect(autoCapture).toBe(true);
  expect(lang).toBe('vi');
  fetch.mockResolvedValueOnce(Response.json({ ...fixtureResponse, payUrl: 'https://payment.momo.vn/production' }));
  await expect(sandboxCheckout('momo', intent, '127.0.0.1')).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_UNAVAILABLE' });
});

test('MoMo callback authenticates the amount and ignores an authorization without capture', () => {
  const fields = { partnerCode: config.MOMO_PARTNER_CODE, orderId: providerRef, requestId: providerRef,
    amount: 150000, extraData: '', message: 'OK', orderInfo: 'TicketFlow', orderType: 'momo_wallet',
    payType: 'qr', responseTime: 1797300000000, resultCode: 0, transId: 100 };
  const body = { ...fields, signature: sign(fields) };
  expect(momoCallback(body).event).toMatchObject({ providerRef, status: 'SUCCEEDED', amountMinor: '150000' });
  expect(() => momoCallback({ ...body, amount: 1 })).toThrow('Invalid payment provider signature');
  const authorized = { ...fields, resultCode: 9000 };
  expect(momoCallback({ ...authorized, signature: sign(authorized) })).toBeUndefined();
});

test('VNPAY checkout enforces the minimum of 5,000 VND before creating a payment link', () => {
  expect(() => validateSandboxAmount('vnpay', '4999')).toThrow('Amount is outside the range allowed by this sandbox provider');
  expect(() => validateSandboxAmount('vnpay', '5000')).not.toThrow();
});
