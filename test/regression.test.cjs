'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const entry = require('../index.js');
const { adapter: A, makeHost, sampleMarkdown } = require('./support.cjs');

function setup(options) {
  const host = makeHost(options);
  const app = entry.createApp(host);
  app.refresh();
  app.setProfile('p-mem');
  return { host, app };
}

async function approveFirst({ app }) {
  app.setScope({ mode: 'replace', from: 0, to: 29 });
  await app.generate();
  await app.approve();
}

test('sửa nguồn đã duyệt ngừng chèn sổ và chặn bổ sung', async () => {
  const ctx = setup();
  await approveFirst(ctx);
  ctx.host.state.messages[4].mes += ' (đổi sau duyệt)';
  ctx.app.markSourcesChanged();
  ctx.app.setScope({ mode: 'extend', from: 25, to: 45 });
  await assert.rejects(ctx.app.generate(), { code: 'STALE' });
  assert.equal(ctx.host.calls.length, 1);
  assert.equal(ctx.app.view().status, 'stale');
  assert.equal(ctx.host.state.prompt, '');
});

test('bổ sung cho phép rút gọn câu cũ nhưng phải có bằng chứng cũ và mới', async () => {
  const ctx = setup();
  await approveFirst(ctx);
  const { app, host } = ctx;
  app.setScope({ mode: 'extend', from: 24, to: 44 });
  const request = host.request;
  const indices = Array.from({ length: 15 }, (_, i) => 30 + i).filter(i => i !== 41);
  host.request = async () => JSON.stringify({ indices, markdown: sampleMarkdown(30), complete: true });
  await assert.rejects(app.generate(), { code: 'EXTEND_DROPS_OLD' });
  host.request = async () => JSON.stringify({ indices, markdown: sampleMarkdown(0), complete: true });
  await assert.rejects(app.generate(), { code: 'INVALID_CITATION' });
  host.request = request;
  await app.generate();
  assert.match(app.view().draftText, /#30/);
  assert.match(app.view().draftText, /#0\)/);
  await app.approve();
  assert.equal(host.calls[1].doc.sources.length, 44);
});

test('sửa tay không thể trích dẫn tin ẩn hoặc vùng ngoài sổ', async () => {
  const { app } = setup();
  app.setScope({ mode: 'replace', from: 30, to: 49 });
  await app.generate();
  for (const cite of ['#0', '#40–42', '#41', '#50']) {
    assert.throws(() => app.setDraftManual('Edited ' + cite), { code: 'INVALID_CITATION' });
  }
  app.setDraftManual('Edited #30.');
  await app.approve();
  assert.equal(app.view().docAuthor, 'manual');
});

test('chat nhóm bị chặn vì thiếu ánh xạ người nói gốc', async () => {
  const ctx = setup({ kind: 'group' });
  assert.equal(ctx.app.view().buttons.generate.enabled, false);
  assert.match(ctx.app.view().notes.join('\n'), /Chat nhóm chưa hỗ trợ/);
  await assert.rejects(ctx.app.generate(), { code: 'GROUP_UNSUPPORTED' });
  assert.deepEqual(ctx.host.calls, []);
});

test('chỉ hỗ trợ Chat Completion, ưu tiên bản đồ API của ST', () => {
  for (const api of ['horde', '', 'koboldcpp']) {
    assert.equal(A.checkProfile('p', { profiles: [{ id: 'p', api }] }).code, 'PROFILE_UNSUPPORTED');
  }
  for (const api of ['oai', 'azure_openai', 'nanogpt', 'aimlapi', 'workers_ai']) {
    assert.equal(A.checkProfile('p', { profiles: [{ id: 'p', api }] }).ok, true);
  }
  assert.equal(A.checkProfile('p', { profiles: [{ id: 'p', api: 'future', chatCompletion: true }] }).ok, true);
  assert.equal(A.checkProfile('p', { profiles: [{ id: 'p', api: 'oai', chatCompletion: false }] }).ok, false);
});

test('khóa sổ theo avatar, không theo chỉ số mảng nhân vật', () => {
  const ctx = {
    extensionSettings: {}, chatMetadata: {}, getCurrentChatId: () => 'same', characterId: '0',
    characters: [{ name: 'Miên', avatar: 'mien.png' }], chat: [],
  };
  const bridge = entry.bridge(ctx);
  assert.equal(bridge.getChatMeta().chatKey, 'solo:char:mien.png:same');
  ctx.characterId = '1';
  ctx.characters.push({ name: 'Linh', avatar: 'linh.png' });
  assert.equal(bridge.getChatMeta().chatKey, 'solo:char:linh.png:same');
});

test('sổ mẫu hoặc thiếu nguồn của bản thử không trở thành ký ức thật', async () => {
  const ctx = setup();
  await approveFirst(ctx);
  const saved = ctx.app.state().doc;
  for (const changes of [{ schema: 1 }, { author: 'sample' }, { sources: [] }]) {
    ctx.host.docs.set('solo:chat-a', { ...saved, ...changes });
    ctx.app.refresh();
    assert.equal(ctx.app.view().hasDoc, false);
    assert.equal(ctx.host.state.prompt, '');
  }
});

test('giữ số phiên bản khi mở lại sổ từ lần thứ mười trở đi', async () => {
  const ctx = setup();
  await approveFirst(ctx);
  ctx.host.docs.get('solo:chat-a').revision = '19';
  ctx.app.refresh();
  await ctx.app.generate();
  assert.equal((await ctx.app.approve()).revision, '20');
});

test('swipe hoặc tạo lại tin cuối không được kể trước kết quả cũ', async () => {
  const { host, app } = setup();
  await app.generate();
  await app.approve();
  for (const type of ['swipe', 'regenerate']) {
    app.beforeGeneration(type);
    assert.equal(host.state.prompt, '');
    app.beforeGeneration('normal');
    assert.ok(host.state.prompt);
  }
});
