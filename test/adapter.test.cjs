'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { adapter: A, makeMessages, sampleMarkdown } = require('./support.cjs');

function scopeOf(messages, exclusions) {
  return A.buildScope(A.readChatMessages(messages), { exclusions: exclusions || [] });
}

function metaFor(scope, extra) {
  const meta = Object.assign({
    chatKey: 'solo:chat-a', kind: 'solo', persona: 'Kha', character: 'Miên',
    voice: '', exclusions: [],
  }, extra || {});
  meta.fingerprint = A.scopeFingerprint(scope, meta);
  return meta;
}

test('lõi nguyên trạng: đủ 8 hàm và chọn vùng đúng số gốc, bỏ system, giữ lỗ', () => {
  const core = A.core();
  assert.deepEqual(Object.keys(core).sort(),
    ['buildMessages', 'inject', 'manuallyHidden', 'parseResult', 'pathOf', 'select', 'validateMarkdown', 'windows']);

  const scope = scopeOf(makeMessages());
  assert.equal(scope.total, 61);
  assert.deepEqual(scope.hidden.map((h) => h.index), [42]);
  assert.equal(scope.pendingUser, null);

  const plan = A.planSelection(scope, { mode: 'replace', from: 31, to: 60 }, []);
  assert.equal(plan.eventCount, 29);
  assert.deepEqual(plan.selectedRanges, [[31, 41], [43, 60]]);
  assert.equal(plan.remaining, 31);
  assert.deepEqual(plan.skipped, [{ index: 42, reason: 'system' }]);
  assert.ok(!plan.selected.some((row) => row.index === 42));
});

test('bổ sung chỉ gửi phần thiếu, lặp lại bị từ chối, toàn bộ bỏ đúng tin system', () => {
  const scope = scopeOf(makeMessages());
  const first = A.planSelection(scope, { mode: 'replace', from: 1, to: 30 }, []);
  const sources = first.covered.map((row) => ({ index: row.index, id: row.id, hash: row.hash }));
  const ext = A.planSelection(scope, { mode: 'extend', from: 25, to: 45 }, sources);
  assert.equal(ext.eventCount, 14);
  assert.deepEqual(ext.selectedRanges, [[31, 41], [43, 45]]);
  assert.deepEqual(ext.oldRanges, [[1, 30]]);
  assert.equal(ext.covered.length, first.covered.length + ext.eventCount);

  const again = ext.covered.map((row) => ({ index: row.index, id: row.id, hash: row.hash }));
  assert.throws(() => A.planSelection(scope, { mode: 'extend', from: 25, to: 45 }, again), { code: 'NO_NEW_MESSAGES' });

  const all = A.planSelection(scope, { mode: 'replace' }, []);
  assert.equal(all.eventCount, 60);
  assert.equal(all.remaining, 0);
});

test('khoảng sai bị từ chối và lượt người dùng cuối không bao giờ được chọn', () => {
  const scope = scopeOf(makeMessages());
  for (const range of [{ from: 1 }, { to: 2 }, { from: 0, to: 2 }, { from: 9, to: 3 }, { from: 1, to: 62 }]) {
    assert.throws(() => A.planSelection(scope, Object.assign({ mode: 'replace' }, range), []), /INVALID_RANGE/);
  }
  const userLast = A.buildScope(A.readChatMessages([
    { is_user: false, mes: 'Chào.' },
    { is_user: true, mes: 'Câu hỏi mới.' },
  ]), {});
  assert.equal(userLast.pendingUser, 2);
  const plan = A.planSelection(userLast, { mode: 'replace' }, []);
  assert.deepEqual(plan.selected.map((r) => r.index), [1]);
  assert.deepEqual(plan.skipped, [{ index: 2, reason: 'pending_user' }]);
});

test('gói tin đã dựng là bất hoạt: không gửi, escape < > {{ và giữ nội dung sau JSON', () => {
  const messages = makeMessages();
  const scope = scopeOf(messages);
  const plan = A.planSelection(scope, { mode: 'replace', from: 1, to: 30 }, []);
  const meta = metaFor(scope);
  const req = A.planRequest({ plan, meta });

  assert.equal(req.provider, 'LOCKED');
  assert.equal(req.outbound, false);
  assert.equal(typeof req.messages[0].content, 'string');
  assert.equal(req.messages[0].role, 'system');

  const payload = req.messages[1].content;
  assert.equal(payload.includes('<'), false);
  assert.equal(payload.includes('{{'), false);
  assert.equal(payload.includes('"index":42'), false);

  const parsed = JSON.parse(payload);
  assert.equal(parsed.events.find((e) => e.index === 24).content, messages[23].mes);
  assert.deepEqual(parsed.events.map((e) => e.index), plan.selected.map((r) => r.index));
  assert.ok(req.bytes > 0);
  assert.equal(req.estimatedTokens, Math.ceil(new TextEncoder().encode(JSON.stringify(req.messages)).length / 3.35));

  const injected = A.core().inject('{{lastMessage}} #1', [[1, 2]]);
  assert.equal(injected.includes('{{'), false);
});

test('bộ lọc profile: thiếu, lạ, trùng chat, danh sách lỗi và không lộ trường khác', () => {
  const profiles = [
    { id: 'p-chat', name: 'Chat', api: 'openai', 'secret-id': 'S1' },
    { id: 'p-mem', name: 'Memory', api: 'openai', 'secret-id': 'S2' },
  ];
  const base = { profiles, chatProfileId: 'p-chat' };
  assert.equal(A.checkProfile('', base).code, 'PROFILE_REQUIRED');
  assert.equal(A.checkProfile('p-gone', base).code, 'PROFILE_MISSING');
  assert.equal(A.checkProfile('p-chat', base).code, 'PROFILE_SAME_AS_CHAT');
  assert.equal(A.checkProfile('p-mem', { profiles, listError: new Error('x') }).code, 'PROFILE_LIST_UNAVAILABLE');
  const ok = A.checkProfile('p-mem', base);
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok.profile).sort(), ['api', 'id', 'name']);
  assert.equal(JSON.stringify(ok).includes('S2'), false);
});

test('duyệt kết quả mẫu, tắt/bật giữ nội dung, nguồn đổi thành cũ, sanitize bỏ trường lạ', () => {
  const scope = scopeOf(makeMessages());
  const meta = metaFor(scope);
  const plan = A.planSelection(scope, { mode: 'replace', from: 1, to: 30 }, []);
  const text = JSON.stringify({ indices: plan.selected.map((r) => r.index), complete: true, markdown: sampleMarkdown(1) });
  const doc = A.applyResultText(A.emptyDoc(), plan, text, meta);
  assert.equal(doc.enabled, true);
  assert.equal(doc.author, 'sample');
  assert.equal(doc.sources.length, 30);
  assert.equal(A.docStatus(doc, scope, meta), 'ready');

  const off = Object.assign({}, doc, { enabled: false });
  assert.equal(A.docStatus(off, scope, meta), 'disabled');

  const changed = scopeOf(makeMessages(61, { systemAt: 42, editAt: 5 }));
  const changedMeta = metaFor(changed);
  assert.equal(A.docStatus(doc, changed, changedMeta), 'stale');

  const cleaned = A.sanitizeDoc(Object.assign({}, doc, { key: 'secret', url: 'http://x', api_key: 'k' }));
  assert.equal('key' in cleaned, false);
  assert.equal('url' in cleaned, false);
  assert.equal('api_key' in cleaned, false);
});

test('sửa tay giữ phạm vi, không gọi AI, chỉ kiểm Markdown', () => {
  const scope = scopeOf(makeMessages());
  const meta = metaFor(scope);
  const plan = A.planSelection(scope, { mode: 'replace', from: 1, to: 30 }, []);
  const manual = A.applyManualText(A.emptyDoc(), plan, sampleMarkdown(2), meta);
  assert.equal(manual.author, 'manual');
  assert.equal(manual.markdown, sampleMarkdown(2));
  assert.equal(manual.sources.length, 30);
  assert.throws(() => A.applyManualText(A.emptyDoc(), plan, '   ', meta), { code: 'INVALID_MARKDOWN' });
  assert.throws(() => A.applyManualText(A.emptyDoc(), plan, 'x'.repeat(12001), meta), { code: 'MARKDOWN_TOO_LARGE' });
});

test('giới hạn sổ đo bằng ký tự và ước lượng byte/3.35, không phải tokenizer model', () => {
  assert.equal(A.estimateTokens('a'.repeat(335)), 100);
  assert.equal(A.estimateTokens(''), 0);
  assert.equal(A.LIMITS.markdownChars, 12000);
  assert.equal(A.LIMITS.markdownTokens, 3000);
  const core = A.core();
  assert.throws(() => core.validateMarkdown('a'.repeat(11001), A.estimateTokens), { code: 'MARKDOWN_TOO_LARGE' });
  assert.equal(core.validateMarkdown('a'.repeat(9000), A.estimateTokens).length, 9000);
});

test('tin hiển thị khác nội dung gốc được đếm cảnh báo, sổ vẫn dùng nội dung gốc', () => {
  const messages = makeMessages(10, { displayAt: 3 });
  const scope = scopeOf(messages);
  assert.equal(scope.displayMismatch, 1);
  const plan = A.planSelection(scope, { mode: 'replace' }, []);
  const meta = metaFor(scope);
  const req = A.planRequest({ plan, meta });
  const payload = JSON.parse(req.messages[1].content);
  assert.equal(payload.events.find((e) => e.index === 3).content, 'Tin mẫu số 3.');
  assert.equal(payload.events.some((e) => e.content.includes('Bản hiển thị')), false);
});

test('bỏ tin theo lựa chọn của sổ là dữ liệu của sổ, không phải cờ ẩn của chat', () => {
  const messages = makeMessages();
  const scope = scopeOf(messages, [10]);
  assert.deepEqual(scope.hidden.map((h) => [h.index, h.reason]), [[10, 'excluded'], [42, 'system']]);
  const plan = A.planSelection(scope, { mode: 'replace', from: 1, to: 30 }, []);
  assert.ok(!plan.selected.some((row) => row.index === 10));
  assert.ok(plan.skipped.some((row) => row.index === 10 && row.reason === 'excluded'));
  assert.equal(messages[9].is_hidden_from_prompt, undefined);
});
