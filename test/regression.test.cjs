'use strict';

// Hồi quy cho các lỗi đã xác minh: bổ sung trên sổ cũ, mất nội dung khi ghép,
// khóa sổ theo chỉ số, nhóm chưa có người nói, profile không hỗ trợ, nhãn mẫu.
const test = require('node:test');
const assert = require('node:assert/strict');
const entry = require('../index.js');
const { adapter: A, makeHost, sampleMarkdown } = require('./support.cjs');

function setup(options) {
  const host = makeHost(options);
  const app = entry.createApp(host);
  app.refresh();
  return { host, app };
}

function approveFirst({ host, app }, from, to) {
  app.setScope({ mode: 'replace', from, to });
  app.previewSample();
  app.approve();
  return host.calls[0].doc;
}

test('bổ sung bị chặn khi sổ đã Cũ (không tái duyệt nguồn đã đổi)', () => {
  const ctx = setup();
  approveFirst(ctx, 1, 30);
  ctx.host.state.messages[4].mes += ' (đổi sau duyệt)';
  ctx.app.markSourcesChanged();
  ctx.app.setScope({ mode: 'extend', from: 25, to: 45 });
  assert.throws(() => ctx.app.previewSample(), { code: 'STALE' });
  assert.equal(ctx.host.calls.length, 1);
  assert.equal(ctx.app.view().status, 'stale');
});

test('bổ sung giữ nguyên toàn bộ nội dung sổ cũ, không chỉ sự kiện mới', () => {
  const ctx = setup();
  approveFirst(ctx, 1, 30);
  const before = ctx.app.view().currentMarkdown;
  assert.match(before, /Mẫu tin 1:/);

  ctx.app.setScope({ mode: 'extend', from: 25, to: 45 });
  ctx.app.previewSample();
  const draft = ctx.app.view().draftText;
  assert.match(draft, /Mẫu tin 1:/);
  assert.match(draft, /Mẫu tin 31:/);
  ctx.app.approve();
  const doc = ctx.host.calls[1].doc;
  assert.match(doc.markdown, /Mẫu tin 1:/);
  assert.match(doc.markdown, /Mẫu tin 31:/);
  assert.equal(doc.sources.length, 44);
});

test('đổi tên chat chuyển sổ sang khóa mới và dọn khóa cũ', () => {
  const ctx = setup();
  ctx.app.setScope({ mode: 'replace', from: 1, to: 30 });
  ctx.app.previewSample();
  ctx.app.approve();
  const markdown = ctx.app.view().currentMarkdown;

  ctx.host.setChat('renamed');
  const moved = ctx.app.chatRenamed();
  assert.equal(moved.moved, true);
  assert.equal(ctx.app.view().status, 'ready');
  assert.equal(ctx.app.view().currentMarkdown, markdown);
  assert.equal(ctx.host.docs.has('solo:renamed'), true);
  assert.equal(ctx.host.docs.has('solo:chat-a'), false);
  assert.equal(ctx.host.calls.some((call) => call.type === 'remove' && call.key === 'solo:chat-a'), true);
});

test('chat nhóm bị chặn vì thiếu ánh xạ người nói gốc', () => {
  const ctx = setup({ kind: 'group' });
  assert.equal(ctx.app.view().buttons.preview.enabled, false);
  assert.match(ctx.app.view().notes.join('\n'), /Chat nhóm chưa hỗ trợ/);
  assert.throws(() => ctx.app.previewSample(), { code: 'GROUP_UNSUPPORTED' });
  assert.deepEqual(ctx.host.calls, []);
});

test('profile api ngoài tuyến Chat Completion hoặc rỗng bị coi là chưa hỗ trợ', () => {
  assert.equal(A.checkProfile('p-h', {
    profiles: [{ id: 'p-h', name: 'H', api: 'horde' }], chatProfileId: 'p-c',
  }).code, 'PROFILE_UNSUPPORTED');
  assert.equal(A.checkProfile('p-e', {
    profiles: [{ id: 'p-e', name: 'E', api: '' }], chatProfileId: 'p-c',
  }).code, 'PROFILE_UNSUPPORTED');

  const ctx = setup({
    profiles: [
      { id: 'p-chat', name: 'Chat', api: 'openai' },
      { id: 'p-mem', name: 'Memory', api: 'horde' },
    ],
  });
  ctx.app.setProfile('p-mem');
  assert.equal(ctx.app.view().profileOk, false);
  assert.match(ctx.app.view().profileText, /Chat Completion/);
});

test('khóa sổ theo avatar, không theo chỉ số mảng nhân vật', () => {
  const ctx = {
    extensionSettings: {},
    getCurrentChatId: () => 'same',
    characterId: '0',
    characters: [{ name: 'Miên', avatar: 'mien.png' }],
    chat: [],
    saveSettingsDebounced() {},
  };
  const bridge = entry.bridge(ctx);
  const first = bridge.getChatMeta();
  assert.equal(first.chatKey, 'solo:char:mien.png:same');
  ctx.characterId = '1';
  ctx.characters.push({ name: 'Linh', avatar: 'linh.png' });
  const second = bridge.getChatMeta();
  assert.equal(second.chatKey, 'solo:char:linh.png:same');
  assert.notEqual(first.chatKey, second.chatKey);
});

test('sổ mẫu được ghi rõ là bản mẫu, không phải kết quả model', () => {
  const ctx = setup();
  approveFirst(ctx, 1, 30);
  assert.equal(ctx.app.view().docAuthor, 'sample');
  assert.equal(ctx.app.view().isSample, true);
  assert.match(ctx.app.view().statusText, /bản mẫu/);
  assert.match(ctx.app.view().scopeLine, /Bản mẫu/);
  assert.equal(ctx.app.view().notes.some((note) => note.includes('chưa xác nhận')), true);
});
