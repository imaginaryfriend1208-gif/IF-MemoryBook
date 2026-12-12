'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const entry = require('../index.js');
const { makeHost, sampleMarkdown } = require('./support.cjs');

function setup(options) {
  const host = makeHost(options);
  const app = entry.createApp(host);
  app.refresh();
  return { host, app };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('entry thật: xuất createApp, mặc định khóa tuyến và không chạm host khi bấm gọi', () => {
  assert.equal(typeof entry.createApp, 'function');
  assert.equal(entry.routeLocked, true);
  const { host, app } = setup();
  assert.equal(app.version, '0.1.0-trial');
  const result = app.generate();
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ROUTE_LOCKED');
  assert.match(result.message, /khóa/);
  assert.deepEqual(host.calls, []);
  assert.equal(app.view().status, 'empty');
  assert.equal(app.view().profileId, '');
});

test('profile riêng: chọn Memory hợp lệ, trùng chat bị chặn, profile biến mất bị chặn', () => {
  const { host, app } = setup();
  app.setProfile('p-mem');
  assert.equal(app.view().profileOk, true);
  assert.match(app.view().profileText, /Profile Memory/);
  assert.equal(host.state.profileRef, 'p-mem');
  assert.equal(JSON.stringify(app.view()).includes('secret-id'), false);

  const reloaded = entry.createApp(host);
  reloaded.refresh();
  assert.equal(reloaded.view().profileId, 'p-mem');
  assert.equal(reloaded.view().profileOk, true);

  app.setProfile('p-chat');
  assert.equal(app.view().profileOk, false);
  assert.match(app.view().profileText, /trùng profile của chat/);

  app.setProfile('p-gone');
  assert.equal(app.view().profileOk, false);
  assert.match(app.view().profileText, /không còn/);

  host.state.profiles = 'throw';
  app.refresh();
  assert.equal(app.view().profileOk, false);
  assert.match(app.view().profileText, /Không đọc được danh sách profile/);
  assert.deepEqual(host.calls, []);
});

test('xem trước bằng dữ liệu mẫu không lưu, duyệt mới lưu đúng chat và không sửa tin', () => {
  const { host, app } = setup();
  const before = clone(host.state.messages);
  const ref = host.state.messages;
  app.setProfile('p-mem');
  app.setScope({ mode: 'replace', from: 31, to: 60 });

  const preview = app.previewSample();
  assert.equal(preview.plan.eventCount, 29);
  assert.equal(app.view().draftSource, 'sample');
  assert.equal(app.view().status, 'empty');
  assert.deepEqual(host.calls, []);
  assert.match(app.view().draftText, /## Còn mở/);
  assert.match(app.view().notes.join('\n'), /dữ liệu mẫu/);

  const saved = app.approve();
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, '1');
  assert.equal(app.view().status, 'ready');
  assert.equal(host.calls.length, 1);
  assert.equal(host.calls[0].key, 'solo:chat-a');
  const doc = host.calls[0].doc;
  assert.equal(doc.author, 'sample');
  assert.equal(doc.enabled, true);
  assert.equal(doc.sources.length, 29);
  assert.equal(doc.sources.some((s) => s.index === 42), false);
  assert.equal(JSON.stringify(doc).includes('secret'), false);
  assert.equal(JSON.stringify(doc).includes('url'), false);

  assert.equal(host.state.messages, ref);
  assert.deepEqual(host.state.messages, before);
});

test('mỗi chat một sổ: đổi chat thấy sổ riêng, quay lại khôi phục đúng sổ cũ', () => {
  const { host, app } = setup();
  app.setProfile('p-mem');
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  app.approve();
  const markdownA = app.view().currentMarkdown;
  assert.ok(markdownA.length > 0);

  host.setChat('chat-b');
  app.refresh();
  assert.equal(app.view().status, 'empty');
  assert.equal(app.view().currentMarkdown, '');
  assert.equal(app.view().chatLine.includes('chat-b'), true);

  host.setChat('chat-a');
  app.refresh();
  assert.equal(app.view().profileId, 'p-mem');
  assert.equal(app.view().status, 'ready');
  assert.equal(app.view().currentMarkdown, markdownA);
  assert.equal(host.calls.length, 1);
});

test('sửa nguồn sau xem trước làm nháp cũ và chặn duyệt, không ghi gì', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  assert.equal(app.view().draftSource, 'sample');

  host.state.messages[4].mes += ' (đã sửa)';
  app.markSourcesChanged();
  assert.equal(app.view().notes.some((n) => n.includes('Nguồn đã đổi')), true);
  assert.throws(() => app.approve(), { code: 'DRAFT_STALE' });
  assert.deepEqual(host.calls, []);
  assert.equal(app.view().status, 'empty');
});

test('đổi chat giữa lúc chờ kết quả: token cũ bị hủy, không ghi nhầm chat', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 31, to: 60 });
  const token = app.beginPreview();
  host.setChat('chat-b');
  app.refresh();
  assert.throws(() => app.finishPreview(token, '{"indices":[],"complete":true,"markdown":""}', 'sample'), { code: 'EPOCH_STALE' });
  assert.deepEqual(host.calls, []);
  assert.equal(app.view().hasDraft, false);
});

test('nhận kết quả qua finishPreview: kiểm lại nguồn, đúng chỉ số, duyệt được', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 31, to: 60 });
  const indices = [];
  for (let i = 31; i <= 60; i++) if (i !== 42) indices.push(i);
  const text = JSON.stringify({ indices, complete: true, markdown: sampleMarkdown(31) });
  const token = app.beginPreview();
  app.finishPreview(token, text, 'sample');
  assert.equal(app.view().draftSource, 'sample');
  assert.match(app.view().draftText, /## Còn mở/);
  assert.equal(app.approve().revision, '1');
  assert.equal(host.calls[0].doc.sources.length, 29);
});

test('nguồn đổi ngầm giữa lúc chờ: finishPreview từ chối trước khi tạo nháp', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  const indices = [];
  for (let i = 1; i <= 30; i++) indices.push(i);
  const text = JSON.stringify({ indices, complete: true, markdown: sampleMarkdown(1) });
  const token = app.beginPreview();
  host.state.messages[4].mes += ' (sửa ngầm)';
  assert.throws(() => app.finishPreview(token, text, 'sample'), { code: 'DRAFT_STALE' });
  assert.equal(app.view().hasDraft, false);
  assert.deepEqual(host.calls, []);
});

test('chặn hai bản xem trước đồng thời trong cùng một app', () => {
  const { app } = setup();
  app.setScope({ mode: 'replace', from: 31, to: 60 });
  const token = app.beginPreview();
  assert.throws(() => app.beginPreview(), { code: 'BUSY' });
  assert.throws(() => app.previewSample(), { code: 'BUSY' });
  assert.equal(app.view().busy, true);
  assert.ok(token.id > 0);
});

test('sửa tay phải lưu trước khi duyệt và được đánh dấu nguồn manual', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  const manual = sampleMarkdown(2);
  app.setDraftManual(manual);
  assert.equal(app.view().draftSource, 'manual');
  const saved = app.approve();
  assert.equal(saved.ok, true);
  const doc = host.calls[0].doc;
  assert.equal(doc.author, 'manual');
  assert.equal(doc.markdown, manual);
  assert.equal(doc.sources.length, 30);
});

test('tắt giữ nội dung, bật lại dùng lại, xóa rỗng nhưng không đụng tin nhắn', () => {
  const { host, app } = setup();
  const before = clone(host.state.messages);
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  app.approve();
  const markdown = app.view().currentMarkdown;

  app.disable();
  assert.equal(app.view().status, 'disabled');
  assert.equal(app.view().currentMarkdown, markdown);
  assert.equal(host.calls[1].doc.enabled, false);
  assert.equal(host.calls[1].doc.markdown, markdown);

  app.enable();
  assert.equal(app.view().status, 'ready');

  app.clear();
  assert.equal(app.view().status, 'empty');
  assert.equal(app.view().currentMarkdown, '');
  assert.equal(host.calls[3].doc.revision, '2');
  assert.deepEqual(host.state.messages, before);
});

test('lưu lỗi không đổi trạng thái trong bộ nhớ và không tạo sổ dở', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  host.state.failSave = true;
  assert.throws(() => app.approve(), { code: 'SAVE_FAILED' });
  assert.equal(app.view().status, 'empty');
  assert.equal(app.view().hasDraft, true);
  assert.equal(host.calls.length, 0);
});

test('gói tin dự kiến vượt 1 MiB bị chặn trước khi lưu', () => {
  const big = [];
  big.push({ is_user: false, is_system: false, mes: 'A'.repeat(400000), extra: {}, swipe_id: 0 });
  big.push({ is_user: true, is_system: false, mes: 'B'.repeat(400000), extra: {}, swipe_id: 0 });
  big.push({ is_user: false, is_system: false, mes: 'C'.repeat(400000), extra: {}, swipe_id: 0 });
  const { host, app } = setup({ messages: big });
  app.setScope({ mode: 'replace' });
  app.previewSample();
  assert.throws(() => app.approve(), { code: 'REQUEST_TOO_LARGE' });
  assert.deepEqual(host.calls, []);
});

test('bổ sung vùng dùng sổ đã duyệt làm nguồn trước và chỉ thêm tin thiếu', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'replace', from: 1, to: 30 });
  app.previewSample();
  app.approve();
  const firstDoc = host.calls[0].doc;

  app.setScope({ mode: 'extend', from: 25, to: 45 });
  const preview = app.previewSample();
  assert.equal(preview.plan.eventCount, 14);
  assert.deepEqual(preview.plan.addedRanges, [[31, 41], [43, 45]]);
  assert.equal(app.approve().revision, '2');
  const doc = host.calls[1].doc;
  assert.equal(doc.sources.length, firstDoc.sources.length + 14);
  assert.equal(doc.sources.filter((s) => s.index === 42).length, 0);
});

test('bổ sung khi chưa có sổ bị từ chối, không ghi', () => {
  const { host, app } = setup();
  app.setScope({ mode: 'extend', from: 1, to: 30 });
  assert.throws(() => app.previewSample(), { code: 'STALE' });
  assert.deepEqual(host.calls, []);
});
