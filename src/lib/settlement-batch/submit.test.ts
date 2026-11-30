import test from 'node:test';
import assert from 'node:assert/strict';
import { submitSettlementDocument } from './submit';

const file = new File(['%PDF example'], '정산서.pdf', { type: 'application/pdf' });
const files = [{ file, documentType: 'OTHER' }];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const makeFetch = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) => fn as typeof fetch;

test('성공: 생성 한 번 + 첨부 업로드, settlementLinked 전달', async () => {
  const urls: string[] = []; let created = '';
  const result = await submitSettlementDocument({
    payload: { title: '브랜드 10월 정산 - 니코트' }, files,
    onCreated: (id) => { created = id; },
    fetcher: makeFetch((url, init) => {
      urls.push(url);
      if (url === '/api/expenses') return json({ data: { id: 'e1', settlementLinked: true } }, 201);
      assert.equal((init?.body as FormData).get('expenseId'), 'e1');
      assert.equal((init?.body as FormData).get('documentType'), 'OTHER');
      return json({ data: { id: 'a1' } }, 201);
    }),
  });
  assert.deepEqual(result, { status: 'done', expenseId: 'e1', settlementLinked: true });
  assert.equal(created, 'e1');
  assert.deepEqual(urls, ['/api/expenses', '/api/attachments/upload']);
});

test('5xx와 네트워크 오류는 unknown, 두 번째 POST 없음', async () => {
  for (const fetcher of [makeFetch(() => json({}, 500)), makeFetch(() => { throw new TypeError('network'); })]) {
    let posts = 0;
    const wrapped = makeFetch((url, init) => { posts++; return (fetcher as unknown as (u: string, i?: RequestInit) => Response)(url, init); });
    const r = await submitSettlementDocument({ payload: {}, files, onCreated: () => {}, fetcher: wrapped });
    assert.equal(r.status, 'unknown');
    assert.equal(posts, 1);
  }
});

test('400 중복 안내는 failed로 메시지를 그대로 둔다', async () => {
  const r = await submitSettlementDocument({ payload: {}, files, onCreated: () => {}, fetcher: makeFetch(() => json({ error: { code: 'VALIDATION_ERROR', message: '니코트 2026-10 정산은 이미 올라가 있습니다.' } }, 400)) });
  assert.deepEqual(r, { status: 'failed', message: '니코트 2026-10 정산은 이미 올라가 있습니다.' });
});

test('첨부 실패는 attachment-failed로 생성 id를 보관한다', async () => {
  const r = await submitSettlementDocument({ payload: {}, files, onCreated: () => {}, fetcher: makeFetch(url => url === '/api/expenses' ? json({ data: { id: 'e1' } }, 201) : json({}, 500)) });
  assert.equal(r.status, 'attachment-failed');
  assert.equal('expenseId' in r && r.expenseId, 'e1');
});

test('첨부 재시도는 이미 붙은 파일을 건너뛰고 생성하지 않는다', async () => {
  const urls: string[] = [];
  const r = await submitSettlementDocument({ payload: {}, files, expenseId: 'existing', onCreated: () => { throw new Error('must not create'); }, fetcher: makeFetch(url => { urls.push(url); return json({ data: { attachments: [{ fileName: file.name, fileSize: file.size, documentType: 'OTHER' }] } }); }) });
  assert.equal(r.status, 'done');
  assert.deepEqual(urls, ['/api/expenses/existing']);
});

test('부분 첨부 실패 재시도는 남은 파일만 올린다', async () => {
  const bank = new File(['bank'], '통장.pdf', { type: 'application/pdf' }); let uploads = 0;
  const r = await submitSettlementDocument({ payload: {}, files: [...files, { file: bank, documentType: 'BANK_COPY' }], expenseId: 'existing', onCreated: () => {}, fetcher: makeFetch(url => { if (url.includes('/existing')) return json({ data: { attachments: [{ fileName: file.name, fileSize: file.size, documentType: 'OTHER' }] } }); uploads++; return json({ data: { id: 'a2' } }, 201); }) });
  assert.equal(r.status, 'done');
  assert.equal(uploads, 1);
});

test('파일이 없으면 요청하지 않는다', async () => {
  let calls = 0;
  const r = await submitSettlementDocument({ payload: {}, files: [], onCreated: () => {}, fetcher: makeFetch(() => { calls++; return json({}); }) });
  assert.equal(r.status, 'failed'); assert.equal(calls, 0);
});
