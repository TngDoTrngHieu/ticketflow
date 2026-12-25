require('reflect-metadata');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const request = require('supertest');
const { AuthProblem, AuthProblemFilter } = require('../dist/modules/auth/auth-problem');
const { CatalogService } = require('../dist/modules/catalog/catalog.service');
const { RateLimitService } = require('../dist/modules/redis/rate-limit.service');
const { SupportController } = require('../dist/modules/support/support.controller');
const { SupportService } = require('../dist/modules/support/support.service');
const { LocalRag } = require('../dist/modules/support/local-rag');
const rag = { enabled: true, search: jest.fn(), generate: jest.fn() };
const { assertResponse } = require('./integration-support/contract.cjs');

const path = '/api/v1/support/chat';
const catalog = { supportEvents: jest.fn() };
const limiter = { enabled: true, supportChat: jest.fn() };
const savedKey = process.env.GEMINI_API_KEY;
const savedModel = process.env.GEMINI_SUPPORT_MODEL;
let app;
let http;

beforeAll(async () => {
  class TestSupportModule {}
  Module({ controllers: [SupportController], providers: [
    SupportService, { provide: LocalRag, useValue: rag }, { provide: CatalogService, useValue: catalog }, { provide: RateLimitService, useValue: limiter },
  ] })(TestSupportModule);
  app = await NestFactory.create(TestSupportModule, { logger: false });
  app.useGlobalFilters(new AuthProblemFilter());
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer());
});

beforeEach(() => {
  process.env.GEMINI_API_KEY = 'fixture-only';
  rag.search.mockReset().mockResolvedValue([]);
  rag.generate.mockReset();
  delete process.env.GEMINI_SUPPORT_MODEL;
  limiter.supportChat.mockReset().mockResolvedValue(undefined);
  catalog.supportEvents.mockReset().mockResolvedValue([{ title: 'Đêm nhạc thử nghiệm', availableSeats: 3,
    venueName: 'Hà Nội', priceMinor: '180000', startsAt: new Date('2030-02-01T12:00:00Z'),
    saleStartsAt: new Date(0), saleEndsAt: new Date('2030-02-01T11:00:00Z') }]);
});

afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  if (savedKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = savedKey;
  if (savedModel === undefined) delete process.env.GEMINI_SUPPORT_MODEL;
  else process.env.GEMINI_SUPPORT_MODEL = savedModel;
  await app.close();
});

test('chat status detects missing server keys and calls fall back safely', async () => {
  delete process.env.GEMINI_API_KEY;
  const status = await http.get(path).expect(200, { enabled: false, retrievalEnabled: true, localEnabled: true });
  await assertResponse('support.openapi.yaml', '/support/chat', 'get', status);
  await http.post(path).send({ message: 'Mua vé ở đâu?' }).expect(503);
  expect(limiter.supportChat).not.toHaveBeenCalled();
});

test('chat sends the TicketFlow prompt and server catalog, filters private history and returns text', async () => {
  const upstream = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ candidates: [
    { finishReason: 'STOP', content: { parts: [
      { thought: true, text: 'Fixture internal thought' }, { text: 'Sự kiện thử nghiệm còn 3 ghế.' },
    ] } },
  ] }));
  const message = 'Còn ghế không?';
  await http.get(path).expect(200, { enabled: true, retrievalEnabled: true, localEnabled: true });
  const response = await http.post(path).send({
    message, history: [{ role: 'user', text: 'OTP: 123456' }, { role: 'user', text: 'Tìm đêm nhạc' }],
  }).expect(200);
  expect(response.body.answer).toBe('Sự kiện thử nghiệm còn 3 ghế.');
  expect(response.body.sources[0].title).toBe('Đêm nhạc thử nghiệm');
  expect(catalog.supportEvents).toHaveBeenCalledWith([], ['dem', 'nhac'], false, []);
  await assertResponse('support.openapi.yaml', '/support/chat', 'post', response);
  const [url, options] = upstream.mock.calls[0];
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  expect(options.headers['x-goog-api-key']).toBe('fixture-only');
  const payload = JSON.parse(options.body);
  expect(payload.generationConfig).toMatchObject({ maxOutputTokens: 350, thinkingConfig: { thinkingLevel: 'minimal' } });
  expect(payload.system_instruction.parts[0].text).toContain('TicketFlow');
  expect(JSON.parse(payload.contents[0].parts[0].text)).toMatchObject({
    question: message,
    publishedEvents: [{ title: 'Đêm nhạc thử nghiệm', availableSeats: 3 }],
    history: [{ role: 'user', text: 'Tìm đêm nhạc' }],
  });
});

test('retrieval works without a key, never calls Google and only returns matching guides', async () => {
  delete process.env.GEMINI_API_KEY;
  const upstream = jest.spyOn(global, 'fetch');
  const response = await http.post(path).send({ mode: 'retrieval', message: 'HUY VE va hoan tien?' })
    .expect('Cache-Control', 'no-store').expect(200);
  expect(response.body.sources).toEqual([{ kind: 'guide', title: 'Hủy vé và hoàn tiền', detail: response.body.answer }]);
  expect(response.body.answer).toContain('ban tổ chức');
  expect(limiter.supportChat).toHaveBeenCalledTimes(1);
  expect(catalog.supportEvents).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
  await assertResponse('support.openapi.yaml', '/support/chat', 'post', response);
});

test('only relevant guide chunks ground the Gemini request and source labels are server-owned', async () => {
  const upstream = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ candidates: [
    { finishReason: 'STOP', content: { parts: [{ text: 'Mở Vé của tôi.' }] } },
  ], sources: [{ title: 'Fake source' }] }));
  const response = await http.post(path).send({ message: 'Mã QR ở đâu?' }).expect(200);
  const context = JSON.parse(JSON.parse(upstream.mock.calls[0][1].body).contents[0].parts[0].text);
  expect(context.knowledge).toEqual([{ title: 'Vé của tôi và check-in', detail: expect.stringContaining('Hiện mã QR') }]);
  expect(context.publishedEvents).toEqual([]);
  expect(response.body.sources).toEqual([{ kind: 'guide', ...context.knowledge[0] }]);
});

test('an unmatched query asks for clarification without sending anything to Gemini', async () => {
  catalog.supportEvents.mockResolvedValueOnce([]);
  const upstream = jest.spyOn(global, 'fetch');
  const response = await http.post(path).send({ message: 'Orionzzz' }).expect(200);
  expect(response.body.sources).toEqual([]);
  expect(response.body.answer).toContain('chưa tìm thấy');
  expect(upstream).not.toHaveBeenCalled();
});

test('invalid, private and rate-limited messages never reach Gemini', async () => {
  const upstream = jest.spyOn(global, 'fetch');
  await http.post(path).send({ message: 'x'.repeat(241) }).expect(400);
  await http.post(path).send({ message: 'OTP: 123456' }).expect(400)
    .expect(({ body }) => expect(body.code).toBe('PRIVATE_CHAT_CONTENT'));
  await http.post(path).send({ message: 'AQ.fixture-secret-placeholder' }).expect(400)
    .expect(({ body }) => expect(body.code).toBe('PRIVATE_CHAT_CONTENT'));
  limiter.supportChat.mockRejectedValueOnce(new AuthProblem(429, 'RATE_LIMITED', 'Too many requests', 18));
  await http.post(path).send({ message: 'Tìm sự kiện' }).expect(429).expect('Retry-After', '18');
  expect(catalog.supportEvents).not.toHaveBeenCalled();
  expect(rag.search).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});

test('local RAG retrieves a paraphrase without Gemini and preserves sources on generation failure', async () => {
  const upstream = jest.spyOn(global, 'fetch');
  catalog.supportEvents.mockResolvedValue([]);
  rag.search.mockResolvedValue([{ guide: 2, score: 0.51 }]);
  rag.generate.mockResolvedValueOnce('Đưa mã QR tại cổng.').mockRejectedValueOnce(new Error('internal'));
  const ask = () => http.post(path).send({ mode: 'local', message: 'Đến cửa phải trình gì?' }).expect(200);
  const reply = await ask();
  expect(reply.body.answer).toBe('Đưa mã QR tại cổng.');
  expect(reply.body.sources[0].title).toBe('Vé của tôi và check-in');
  await assertResponse('support.openapi.yaml', '/support/chat', 'post', reply);
  const failed = await ask();
  expect(failed.body.sources).toEqual(reply.body.sources);
  expect(failed.body.answer).toContain('chưa trả lời được');
  expect(upstream).not.toHaveBeenCalled();
});

test('Gemini errors are translated without returning the upstream body', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ message: 'fixture upstream detail' }, { status: 401 }));
  await http.post(path).send({ message: 'Tìm sự kiện' }).expect(503)
    .expect(({ body }) => {
      expect(body.code).toBe('SUPPORT_AI_UNAVAILABLE');
      expect(JSON.stringify(body)).not.toContain('fixture upstream detail');
    });
});

test('a misleading seat limit never reaches a generator even when vectors are unavailable', async () => {
  catalog.supportEvents.mockResolvedValue([]);
  rag.search.mockRejectedValue(new Error('offline'));
  const upstream = jest.spyOn(global, 'fetch');
  for (const mode of ['local', 'gemini']) {
    const { body } = await http.post(path).send({ mode, message: 'Tôi có thể đặt năm chỗ ngồi cùng lúc không?' }).expect(200);
    expect(body.answer).toContain('tối đa 4 ghế');
  }
  expect(rag.generate).not.toHaveBeenCalled();
  expect(upstream).not.toHaveBeenCalled();
});

test('local RAG sends a late matching passage only while the public event still contains it', async () => {
  const passage = 'Độc tấu piano cuối chương trình';
  rag.search.mockResolvedValue([{ eventId: 'concert', passage, score: 0.67 }]);
  rag.generate.mockResolvedValue('Đêm nhạc.');
  const event = { id: 'concert', title: 'Đêm nhạc', priceMinor: '200000', venueName: 'Hà Nội',
    startsAt: new Date(), performers: '', description: 'a'.repeat(600) + passage, availableSeats: 1 };
  catalog.supportEvents.mockResolvedValue([event]);
  const ask = () => http.post(path).send({ mode: 'local', message: 'Piano' }).expect(200);
  await ask();
  const [, sources, context] = rag.generate.mock.calls[0];
  expect(context.get(sources[0])).toBe(passage);
  event.description = 'Nội dung đã thay đổi';
  await ask();
  expect(rag.generate.mock.calls[1][2].size).toBe(0);
});

test('semantic index reuses unchanged vectors, handles edits, and removes unpublished documents', async () => {
  const url = process.env.RAG_EMBEDDING_URL;
  process.env.RAG_EMBEDDING_URL = 'http://localhost:18401';
  let docs = [{ id: 'test', title: 'Live', venue: 'Hall', performers: '', description: 'Piano' }];
  const index = new LocalRag({ supportDocuments: async () => docs });
  const embed = jest.spyOn(global, 'fetch').mockImplementation(async (_, options) => {
    const { input } = JSON.parse(options.body);
    return Response.json({ data: input.map((_, index) => ({ index, embedding: Array(1024).fill(1) })) });
  });
  try {
    await index.sync();
    embed.mockClear();
    await index.sync();
    expect(embed).not.toHaveBeenCalled();
    docs[0].description = 'Guitar';
    await index.sync();
    expect(embed).toHaveBeenCalledTimes(1);
    const results = await index.search('Music');
    expect(results.find(result => result.eventId === 'test').text).toContain('Guitar');
    docs = [];
    await index.sync();
    expect((await index.search('Music')).some(result => result.eventId)).toBe(false);
  } finally {
    index.onModuleDestroy();
    if (url === undefined) delete process.env.RAG_EMBEDDING_URL;
    else process.env.RAG_EMBEDDING_URL = url;
  }
});
