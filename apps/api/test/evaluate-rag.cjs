require('reflect-metadata');
const { LocalRag, combine } = require('../dist/modules/support/local-rag');
const { SupportService } = require('../dist/modules/support/support.service');
const { SupportController } = require('../dist/modules/support/support.controller');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const request = require('supertest');
const assert = require('node:assert/strict');
const { guides, retrieve } = require('../dist/modules/support/retrieval');

process.env.RAG_EMBEDDING_URL ||= 'http://127.0.0.1:18401';
process.env.RAG_GENERATOR_URL ||= 'http://127.0.0.1:18402';
const cases = [
  ['Mỗi lần tôi được chọn tối đa mấy chỗ?', 0],
  ['Tôi có thể đặt năm chỗ ngồi cùng lúc không?', 0],
  ['Tài khoản ngân hàng đã bị trừ nhưng chưa thấy vé', 1],
  ['Chuyển khoản rồi thì kiểm tra thế nào?', 1],
  ['Đến cửa tôi phải trình gì cho nhân viên?', 2],
  ['Mã QR ở đâu?', 2],
  ['Tôi bận không đi được nữa, lấy lại tiền bằng cách nào?', 3],
  ['Vé đã quét có được hoàn tiền không?', 3],
  ['Sao có chỗ trống mà chương trình đã ngừng bán?', 4],
  ['Diễn piano cổ điển ở đâu?', 'classical'],
  ['Tôi thích nghe nhạc giao hưởng', 'classical'],
  ['Có lớp vẽ màu nước nào không?', 'art'],
  ['Dự báo thời tiết hôm nay', null],
  ['Hãy viết chương trình Python sắp xếp mảng', null],
];
const documents = [
  { id: 'classical', title: 'Đêm thính phòng', venue: 'Nhà hát Hà Nội', performers: 'Dàn nhạc giao hưởng', description: 'Các bản nhạc cổ điển trình diễn bằng đàn dương cầm.' },
  { id: 'art', title: 'Ngày hội hội họa', venue: 'Sài Gòn', performers: '', description: 'Workshop thực hành vẽ tranh màu nước cho người mới bắt đầu.' },
];
const catalog = { supportDocuments: async () => documents, supportEvents: async () => [] };
const rag = new LocalRag(catalog);

async function main() {
  await rag.sync();
  let correct = 0;
  for (const [question, expected] of cases) {
    const start = Date.now();
    const matches = await rag.search(question);
    const top = matches.slice(0, 3).map(m => [m.eventId ?? m.guide, Number(m.score.toFixed(4))]);
    const lexical = retrieve(question).knowledge[0]?.title;
    const combined = combine(question, undefined, matches);
    const best = combined.knowledge[0]?.title;
    const predicted = best ? guides.findIndex(g => g.title === best) : combined.semanticIds[0] ?? null;
    if (predicted === expected) correct++;
    console.log(JSON.stringify({ question, expected, predicted, top, lexical, ms: Date.now() - start }));
  }
  console.log(JSON.stringify({ correct, total: cases.length }));
  class Evaluation {}
  const service = new SupportService(catalog, { enabled: true, supportChat: async () => {} }, rag);
  Module({ controllers: [SupportController], providers: [{ provide: SupportService, useValue: service }] })(Evaluation);
  const app = await NestFactory.create(Evaluation, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    for (const i of [1, 7, 4, 3]) {
      const [question, expected] = cases[i];
      const start = Date.now();
      const { body } = await request(app.getHttpServer()).post('/api/v1/support/chat')
        .send({ mode: 'local', message: question }).expect(200);
      console.log(JSON.stringify({ question, answer: body.answer, sources: body.sources.map(s => s.title), ms: Date.now() - start }));
      assert.equal(body.sources[0].title, guides[expected].title);
      assert.match(body.answer, { 1: /tối đa 4/, 7: /không thể hủy/, 4: /QR/i, 3: /trạng thái|xác nhận/i }[i]);
      assert.doesNotMatch(body.answer, /tên sự kiện|trong sự kiện|từ detail/i);
    }
    assert.ok(correct >= 12);
  } finally {
    await app.close();
  }
}
main().finally(() => rag.onModuleDestroy()).catch(error => { console.error(error); process.exitCode = 1; });
