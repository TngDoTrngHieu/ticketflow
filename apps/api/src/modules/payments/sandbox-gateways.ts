import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

export type PaymentProvider = 'simulator' | 'momo' | 'vnpay';
export type SandboxProvider = Exclude<PaymentProvider, 'simulator'>;
type Checkout = { providerRef: string; amountMinor: string; eventId: string; expiresAt: Date; createdAt: Date };
type GatewayResult = { providerRef: string; amountMinor: string; currency: 'VND'; status: 'SUCCEEDED' | 'FAILED'; eventId: string };

const momoOrigin = 'https://test-payment.momo.vn';
const vnpayOrigin = 'https://sandbox.vnpayment.vn';
const uuid = z.uuid();
const safeNumber = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const momoNotice = z.object({
  partnerCode: z.string(), orderId: uuid, requestId: uuid, amount: safeNumber,
  extraData: z.string(), message: z.string(), orderInfo: z.string(), orderType: z.string(),
  payType: z.string(), responseTime: safeNumber, resultCode: safeNumber, transId: safeNumber, signature: z.string(),
});
const momoResponse = z.object({
  partnerCode: z.string(), orderId: uuid, requestId: uuid, amount: safeNumber,
  responseTime: safeNumber, message: z.string(), resultCode: z.literal(0), payUrl: z.string(), signature: z.string().optional(),
});

function httpOrigin(input: string | undefined, httpsOnly = false) {
  try {
    const url = new URL(input ?? '');
    if (url.href === `${url.origin}/` && !url.username && !url.password
      && (url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:'))) return url.origin;
  } catch { /* configuration is unavailable */ }
}

function momoCredentials() {
  const { MOMO_PARTNER_CODE: partnerCode, MOMO_ACCESS_KEY: accessKey, MOMO_SECRET_KEY: secret } = process.env;
  if (partnerCode && accessKey && secret) return { partnerCode, accessKey, secret };
}

function momoSettings() {
  const credentials = momoCredentials();
  const origin = httpOrigin(process.env.APP_ORIGIN);
  const local = process.env.MOMO_LOCAL_QUERY === 'true' && origin
    && ['127.0.0.1', 'localhost'].includes(new URL(origin).hostname);
  const callbackOrigin = httpOrigin(process.env.PAYMENT_SANDBOX_CALLBACK_ORIGIN, true)
    ?? (local ? origin : undefined);
  if (credentials && callbackOrigin && origin) return { ...credentials, callbackOrigin, origin };
}

function vnpayCredentials() {
  const { VNPAY_TMN_CODE: merchant, VNPAY_HASH_SECRET: secret } = process.env;
  if (merchant && secret) return { merchant, secret };
}

function vnpaySettings() {
  const credentials = vnpayCredentials();
  const origin = httpOrigin(process.env.APP_ORIGIN);
  const local = process.env.VNPAY_LOCAL_QUERY === 'true' && origin
    && ['127.0.0.1', 'localhost'].includes(new URL(origin).hostname);
  if (credentials && origin && (local || httpOrigin(process.env.PAYMENT_SANDBOX_CALLBACK_ORIGIN, true))) {
    return { ...credentials, origin };
  }
}

export function paymentMethods(): PaymentProvider[] {
  const methods: PaymentProvider[] = [];
  if (process.env.DEMO_PAYMENTS_ENABLED === 'true') methods.push('simulator');
  if (momoSettings()) methods.push('momo');
  if (vnpaySettings()) methods.push('vnpay');
  return methods;
}

export function validateSandboxAmount(provider: SandboxProvider, amountMinor: string) {
  const amount = BigInt(amountMinor);
  const valid = provider === 'momo' ? amount >= 1000n && amount <= 50_000_000n : amount >= 5000n && amount < 10_000_000_000n;
  if (!valid) throw new ApiProblem(400, 'INVALID_AMOUNT', 'Amount is outside the range allowed by this sandbox provider');
}

function unavailable() {
  return new ApiProblem(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Sandbox payment provider is unavailable');
}

function invalidSignature() {
  return new ApiProblem(401, 'INVALID_SIGNATURE', 'Invalid payment provider signature');
}

function validDigest(digest: Buffer, input: string) {
  return input.length === digest.length * 2 && /^[a-f0-9]+$/i.test(input)
    && timingSafeEqual(digest, Buffer.from(input, 'hex'));
}

function momoDigest(secret: string, fields: Record<string, string | number>) {
  const source = Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('&');
  return createHmac('sha256', secret).update(source).digest();
}

function vnpayQuery(fields: Record<string, string>) {
  return new URLSearchParams(Object.keys(fields).sort().map(key => [key, fields[key]])).toString();
}

function vnpayDate(date: Date) {
  return new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 19).replace(/\D/g, '');
}

function returnUrl(origin: string, eventId: string) {
  const url = new URL('/', origin);
  url.searchParams.set('event', eventId);
  return url.href;
}

export async function sandboxCheckout(provider: SandboxProvider, payment: Checkout, ip: string) {
  if (provider === 'vnpay') {
    const settings = vnpaySettings();
    if (!settings) throw unavailable();
    const source = vnpayQuery({
      vnp_Version: '2.1.0', vnp_Command: 'pay', vnp_TmnCode: settings.merchant, vnp_BankCode: 'NCB',
      vnp_CurrCode: 'VND', vnp_TxnRef: payment.providerRef.replaceAll('-', ''), vnp_OrderInfo: `TicketFlow ${payment.providerRef}`,
      vnp_Amount: (BigInt(payment.amountMinor) * 100n).toString(), vnp_OrderType: 'other', vnp_Locale: 'vn',
      vnp_CreateDate: vnpayDate(payment.createdAt), vnp_ExpireDate: vnpayDate(payment.expiresAt),
      vnp_IpAddr: isIP(ip.replace(/^::ffff:/, '')) ? ip.replace(/^::ffff:/, '') : '127.0.0.1',
      vnp_ReturnUrl: returnUrl(settings.origin, payment.eventId),
    });
    const sign = createHmac('sha512', settings.secret).update(source).digest('hex');
    return `${vnpayOrigin}/paymentv2/vpcpay.html?${source}&vnp_SecureHash=${sign}`;
  }

  const settings = momoSettings();
  if (!settings) throw unavailable();
  const amount = Number(payment.amountMinor);
  if (!Number.isSafeInteger(amount)) throw new ApiProblem(400, 'INVALID_AMOUNT', 'Invalid sandbox payment amount');
  const fields = {
    partnerCode: settings.partnerCode, requestId: payment.providerRef, orderId: payment.providerRef, amount,
    orderInfo: `TicketFlow ${payment.providerRef}`, requestType: 'captureWallet',
    redirectUrl: returnUrl(settings.origin, payment.eventId), extraData: '',
    ipnUrl: `${settings.callbackOrigin}/api/v1/payments/webhooks/momo`,
  };
  const signature = momoDigest(settings.secret, { accessKey: settings.accessKey, ...fields }).toString('hex');
  try {
    const response = await fetch(`${momoOrigin}/v2/gateway/api/create`, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...fields, signature, autoCapture: true, lang: 'vi' }), signal: AbortSignal.timeout(30_000),
    });
    const parsed = momoResponse.safeParse(await response.json());
    if (response.ok && parsed.success) {
      const { signature: received, ...signed } = parsed.data;
      const url = new URL(signed.payUrl);
      if (signed.orderId === fields.orderId && signed.requestId === fields.requestId
        && signed.partnerCode === settings.partnerCode && signed.amount === amount && url.origin === momoOrigin
        && !url.username && !url.password
        && (received === undefined || validDigest(momoDigest(settings.secret, { accessKey: settings.accessKey, ...signed }), received))) {
        return url.href;
      }
    }
  } catch { /* errors are mapped without exposing credentials or gateway response bodies */ }
  throw unavailable();
}

function result(provider: SandboxProvider, ref: string, amountMinor: string, status: GatewayResult['status'], transaction: string) {
  const digest = createHash('sha256').update(JSON.stringify([provider, ref, transaction, status])).digest('hex');
  const eventId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const event: GatewayResult = { eventId, providerRef: ref, amountMinor, currency: 'VND', status };
  const hash = createHash('sha256').update(JSON.stringify(event)).digest('hex');
  return { event, hash };
}

const queryResponse = z.object({
  partnerCode: z.string(), orderId: uuid, requestId: uuid, amount: safeNumber,
  transId: safeNumber, resultCode: safeNumber,
});

export async function queryMoMo(orderId: string, amountMinor: string) {
  const credentials = momoCredentials();
  if (!credentials) throw unavailable();
  const fields = { partnerCode: credentials.partnerCode, orderId, requestId: randomUUID() };
  const signature = momoDigest(credentials.secret, { accessKey: credentials.accessKey, ...fields }).toString('hex');
  const response = await fetch(`${momoOrigin}/v2/gateway/api/query`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, signature, lang: 'vi' }), signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw unavailable();
  const parsed = queryResponse.safeParse(await response.json());
  if (!parsed.success) throw unavailable();
  const data = parsed.data;
  if (data.partnerCode !== fields.partnerCode || data.orderId !== orderId
    || data.requestId !== fields.requestId || String(data.amount) !== amountMinor) throw unavailable();
  if (data.resultCode === 0 && data.transId > 0) {
    return result('momo', orderId, amountMinor, 'SUCCEEDED', String(data.transId));
  }
  if ([1001, 1002, 1003, 1004, 1006, 1007, 1017].includes(data.resultCode)) {
    return result('momo', orderId, amountMinor, 'FAILED', String(data.transId));
  }
}

export function momoCallback(body: unknown) {
  const credentials = momoCredentials();
  if (!credentials) throw unavailable();
  const parsed = momoNotice.safeParse(body);
  if (!parsed.success) throw new ApiProblem(400, 'INVALID_PAYLOAD', 'Invalid MoMo callback');
  const { signature, ...fields } = parsed.data;
  if (fields.partnerCode !== credentials.partnerCode || fields.requestId !== fields.orderId
    || !validDigest(momoDigest(credentials.secret, { accessKey: credentials.accessKey, ...fields }), signature)) throw invalidSignature();
  if (fields.resultCode === 0 && fields.transId > 0 && fields.orderType === 'momo_wallet') {
    return result('momo', fields.orderId, String(fields.amount), 'SUCCEEDED', String(fields.transId));
  }
  if ([1001, 1002, 1003, 1004, 1005, 1006, 1007, 1017].includes(fields.resultCode)) {
    return result('momo', fields.orderId, String(fields.amount), 'FAILED', String(fields.transId));
  }
}

const queryDrKeys = [
  'ResponseId', 'Command', 'ResponseCode', 'Message', 'TmnCode', 'TxnRef', 'Amount',
  'BankCode', 'PayDate', 'TransactionNo', 'TransactionType', 'TransactionStatus',
  'OrderInfo', 'PromotionCode', 'PromotionAmount',
];

export async function queryVnpay(ref: string, amountMinor: string, createdAt: Date) {
  const credentials = vnpayCredentials();
  if (!credentials) throw unavailable();
  const compact = ref.replaceAll('-', '');
  const fields = {
    vnp_RequestId: randomUUID().replaceAll('-', ''), vnp_Version: '2.1.0', vnp_Command: 'querydr',
    vnp_TmnCode: credentials.merchant, vnp_TxnRef: compact, vnp_TransactionDate: vnpayDate(createdAt),
    vnp_CreateDate: vnpayDate(new Date()), vnp_IpAddr: '127.0.0.1', vnp_OrderInfo: `Truy van giao dich ${compact}`,
  };
  const sign = (source: string) => createHmac('sha512', credentials.secret).update(source).digest();
  const vnp_SecureHash = sign(Object.values(fields).join('|')).toString('hex');
  const response = await fetch(`${vnpayOrigin}/merchant_webapi/api/transaction`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, vnp_SecureHash }), signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw unavailable();
  const parsed = z.record(z.string(), z.union([z.string(), safeNumber, z.null()])).safeParse(await response.json());
  if (!parsed.success) throw unavailable();
  const data = parsed.data;
  const values = queryDrKeys.map(key => String(data[`vnp_${key}`] ?? ''));
  if (values.some(value => value.includes('|')) || typeof data.vnp_SecureHash !== 'string'
    || !validDigest(sign(values.join('|')), data.vnp_SecureHash)) throw invalidSignature();
  if (data.vnp_Command !== 'querydr' || data.vnp_ResponseCode !== '00'
    || data.vnp_TmnCode !== credentials.merchant || data.vnp_TxnRef !== compact
    || String(data.vnp_Amount) !== (BigInt(amountMinor) * 100n).toString()
    || data.vnp_TransactionType !== '01' || data.vnp_BankCode !== 'NCB') throw unavailable();
  const transaction = String(data.vnp_TransactionNo);
  if (!/^[1-9]\d{0,14}$/.test(transaction)) return;
  if (data.vnp_TransactionStatus === '00' || data.vnp_TransactionStatus === '02') {
    return result('vnpay', ref, amountMinor, data.vnp_TransactionStatus === '00' ? 'SUCCEEDED' : 'FAILED', transaction);
  }
}

export function vnpayCallback(query: string) {
  const credentials = vnpayCredentials();
  if (!credentials) throw unavailable();
  const parameters = new URLSearchParams(query);
  const fields: Record<string, string> = {};
  let sign: string | undefined;
  for (const [key, value] of parameters) {
    if (!/^vnp_[A-Za-z]+$/.test(key) || parameters.getAll(key).length !== 1) throw invalidSignature();
    if (key === 'vnp_SecureHash') sign = value;
    else if (key !== 'vnp_SecureHashType') fields[key] = value;
  }
  if (!sign || fields.vnp_TmnCode !== credentials.merchant
    || !validDigest(createHmac('sha512', credentials.secret).update(vnpayQuery(fields)).digest(), sign)) throw invalidSignature();
  const compactRef = fields.vnp_TxnRef ?? '';
  const ref = uuid.safeParse(compactRef.replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/, '$1-$2-$3-$4-$5'));
  if (!/^[0-9a-f]{32}$/.test(compactRef) || !ref.success
    || !/^[1-9]\d{0,11}$/.test(fields.vnp_Amount) || !fields.vnp_Amount.endsWith('00')
    || !/^\d{2}$/.test(fields.vnp_ResponseCode) || !/^\d{2}$/.test(fields.vnp_TransactionStatus)
    || !/^\d{1,15}$/.test(fields.vnp_TransactionNo)) {
    throw new ApiProblem(400, 'INVALID_PAYLOAD', 'Invalid VNPAY callback');
  }
  if (fields.vnp_TransactionStatus === '01') return;
  const success = fields.vnp_ResponseCode === '00' && fields.vnp_TransactionStatus === '00';
  if (success && (fields.vnp_BankCode !== 'NCB' || fields.vnp_TransactionNo === '0')) {
    throw new ApiProblem(400, 'INVALID_PAYLOAD', 'Unexpected sandbox bank or transaction');
  }
  return result('vnpay', ref.data, fields.vnp_Amount.slice(0, -2), success ? 'SUCCEEDED' : 'FAILED', fields.vnp_TransactionNo);
}
