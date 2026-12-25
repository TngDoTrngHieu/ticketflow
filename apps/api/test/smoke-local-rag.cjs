require('reflect-metadata');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { GenericContainer } = require('testcontainers');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../dist/app.module');
const { LocalRag } = require('../dist/modules/support/local-rag');
const { CatalogService } = require('../dist/modules/catalog/catalog.service');
const { retrieve } = require('../dist/modules/support/retrieval');

async function smoke() {
  let postgres, redis, db, app;
  try {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    redis = await new GenericContainer('redis:7.4-alpine').withExposedPorts(6379).start();
    Object.assign(process.env, {
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`,
      RAG_EMBEDDING_URL: 'http://127.0.0.1:18401', RAG_GENERATOR_URL: 'http://127.0.0.1:18402',
      APP_ORIGIN: 'http://127.0.0.1:5173', AUTH_JWT_SECRET: 'test-only-local-rag-secret-for-fixtures',
    });
    delete process.env.GEMINI_API_KEY;
    execSync('pnpm db:migrate:deploy', { cwd: resolve(__dirname, '../../..'), stdio: 'pipe', timeout: 120_000 });
    db = new Pool({ connectionString: postgres.getConnectionUri() });
    await db.query(`WITH owner AS (
      INSERT INTO users(email_normalized,password_hash,role) VALUES ('test@example.test','disabled','ADMIN') RETURNING id
    ), hall AS (INSERT INTO venues(name) VALUES ('Nhà hát Hà Nội') RETURNING id)
    INSERT INTO events(venue_id,title,status,sale_starts_at,sale_ends_at,starts_at,price_minor,currency,created_by,performers,description)
    SELECT hall.id, 'Đêm thính phòng', 'PUBLISHED', now()-interval '1 hour', now()+interval '1 hour',
      now()+interval '2 hours', 180000, 'VND', owner.id, 'Dàn nhạc giao hưởng',
      'Các bản nhạc cổ điển trình diễn bằng đàn dương cầm.' FROM hall, owner`);
    app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    const question = 'Diễn piano cổ điển ở đâu?';
    const lexical = await app.get(CatalogService).supportEvents([], retrieve(question).terms, false);
    assert.equal(lexical.length, 0);
    const rag = app.get(LocalRag);
    const deadline = Date.now() + 150_000;
    while (!(await rag.search(question)).length) {
      assert.ok(Date.now() < deadline, 'Embedding index did not become ready');
      await delay(1000);
    }
    const http = request(app.getHttpServer());
    const path = '/api/v1/support/chat';
    const ask = mode => http.post(path).send({ mode, message: question }).expect(200);
    const { body } = await ask('local');
    console.log(JSON.stringify({ question, lexicalMatches: lexical.length, ...body }));
    assert.equal(body.sources[0]?.title, 'Đêm thính phòng');
    assert.match(body.answer, /Đêm thính phòng/i);
    assert.match(body.answer, /Hà Nội/i);
    await db.query("UPDATE events SET status = 'DRAFT'");
    const hidden = await ask('retrieval');
    assert.equal(hidden.body.sources.length, 0);
    console.log('Unpublished event excluded before vector refresh.');
  } finally {
    await app?.close();
    await db?.end();
    await Promise.all([postgres?.stop(), redis?.stop()]);
  }
}
smoke().catch(error => { console.error(error); process.exitCode = 1; });
