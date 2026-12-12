'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const entry = require('../index.js');
const { makeMessages, sampleMarkdown } = require('./support.cjs');

function fixture() {
  const requests = [], prompts = [], saves = [];
  const manager = { selectedProfile: 'main', profiles: ['main', 'memory'].map(id => ({
    id, name: id, mode: 'cc', api: 'oai', model: 'mock', 'secret-id': 'ref-' + id,
  })) };
  let ctx = {
    extensionSettings: { connectionManager: manager, disabledExtensions: [] },
    CONNECT_API_MAP: { oai: { selected: 'openai', source: 'openai' }, custom: { selected: 'openai', source: 'custom' } },
    name1: 'Kha', characterId: '0', characters: [{ name: 'Miên', avatar: 'mien.png' }],
    chatMetadata: { integrity: 'a' }, chat: makeMessages(5, { systemAt: 2 }), chatId: 'first',
    getCurrentChatId() { return ctx.chatId; },
    saveSettingsDebounced() {},
    async saveMetadata() { saves.push(structuredClone(ctx.chatMetadata)); },
    setExtensionPrompt(...args) { prompts.push(args); },
    ConnectionManagerRequestService: {
      async sendRequest(...args) {
        requests.push(args);
        const { events, oldRanges } = JSON.parse(args[1][1].content);
        const indices = events.map(e => e.index);
        const previous = oldRanges.length ? ` Previous obligation settled (#${oldRanges[0][0]}).` : '';
        return { content: JSON.stringify({ indices, markdown: sampleMarkdown(indices[0]) + previous, complete: true }) };
      },
    },
  };
  const host = entry.bridge(() => ctx);
  const app = entry.createApp(host);
  app.refresh();
  app.setProfile('memory');
  return { app, manager, requests, saves, get ctx() { return ctx; }, get prompt() { return prompts.at(-1); },
    switchTo(next) { ctx = { ...ctx, ...next }; app.refresh(); } };
}

test('ST: gửi đúng profile, không gửi tin ẩn, chỉ chèn bản đã duyệt và giữ nó khi có tin mới', async () => {
  const f = fixture();
  const chat = structuredClone(f.ctx.chat);
  await f.app.generate();
  assert.equal(f.requests.length, 1);
  const [profile, messages, limit, options] = f.requests[0];
  assert.equal(profile, 'memory');
  assert.ok(limit > 3000);
  assert.equal(options.includePreset, false);
  assert.equal(options.stream, false);
  assert.deepEqual(JSON.parse(messages[1].content).events.map(e => e.index), [0, 2, 3, 4]);
  assert.equal(f.prompt[1], '');
  assert.equal(f.saves.length, 0);
  await f.app.approve();
  assert.equal(f.saves.length, 1);
  assert.deepEqual(f.ctx.chat, chat);
  assert.equal(f.manager.selectedProfile, 'main');
  assert.equal(f.prompt[2], 0);
  assert.equal(f.prompt[4], false);
  assert.deepEqual(JSON.parse(f.prompt[1].split('\n')[1]).ranges, [[0, 0], [2, 4]]);
  assert.doesNotMatch(JSON.stringify(f.saves), /ref-memory|Tin mẫu số/);
  f.ctx.chat.push({ is_user: true, mes: 'new question' });
  f.app.markSourcesChanged();
  assert.ok(f.prompt[1]);
  f.ctx.chat.push({ mes: 'new reply' });
  f.app.markSourcesChanged();
  f.app.setScope({ mode: 'extend' });
  await f.app.generate();
  const data = JSON.parse(f.requests[1][1][1].content);
  assert.equal(data.markdown, sampleMarkdown(0));
  assert.deepEqual(data.events.map(e => e.index), [5, 6]);
  await f.app.approve();
  assert.equal(f.app.state().doc.sources.length, 6);
  await f.app.disable();
  assert.equal(f.prompt[1], '');
  await f.app.enable();
  assert.ok(f.prompt[1]);
  f.ctx.chat[2].is_system = true;
  f.app.beforeGeneration();
  assert.equal(f.prompt[1], '');
  assert.equal(f.app.view().status, 'stale');
  await f.app.clear();
  assert.equal(f.app.view().hasDoc, false);
});

test('ST: ngữ cảnh mới, đổi tên, nhánh trước/sau nguồn, chat tạm và nhóm', async () => {
  const f = fixture();
  await f.app.generate();
  await f.app.approve();
  const parent = f.ctx;
  const snapshot = structuredClone(f.saves[0]);
  f.switchTo({ chatId: 'renamed', chatMetadata: structuredClone(snapshot) });
  assert.ok(f.prompt[1]);
  f.switchTo({ chatId: 'branch', chatMetadata: { ...structuredClone(snapshot), main_chat: 'renamed', integrity: 'b' }, chat: parent.chat.slice(0, 3) });
  assert.equal(f.prompt[1], '');
  assert.equal(f.app.view().currentMarkdown, '');
  f.switchTo({ chatId: 'other swipe', chatMetadata: { ...structuredClone(snapshot), integrity: 'c' }, chat: [...parent.chat.slice(0, 4), { mes: 'other' }] });
  assert.equal(f.app.view().hasDoc, false);
  f.switchTo({ chatId: 'full branch', chatMetadata: { ...structuredClone(snapshot), integrity: 'd' }, chat: structuredClone(parent.chat) });
  assert.ok(f.prompt[1]);
  await f.app.clear();
  f.switchTo(parent);
  assert.ok(f.prompt[1]);
  f.switchTo({ chatId: undefined, characterId: undefined });
  assert.equal(f.prompt[1], '');
  assert.equal(f.app.view().hasDoc, false);
  await assert.rejects(f.app.generate(), { code: 'NO_SOURCE' });
  f.switchTo({ ...parent, groupId: 'group' });
  assert.equal(f.prompt[1], '');
  await assert.rejects(f.app.generate(), { code: 'GROUP_UNSUPPORTED' });
  assert.equal(f.requests.length, 1);
});

test('ST: từ chối profile không tách biệt, thiếu cấu hình, bị tắt hoặc thay đổi giữa chừng', async () => {
  const f = fixture();
  f.manager.selectedProfile = 'memory';
  await assert.rejects(f.app.generate(), { code: 'PROFILE_SAME_AS_CHAT' });
  f.manager.selectedProfile = 'main';
  const profile = f.manager.profiles[1];
  profile.api = 'custom';
  await assert.rejects(f.app.generate(), { code: 'PROFILE_INCOMPLETE' });
  profile.api = 'oai';
  f.ctx.extensionSettings.disabledExtensions.push('connection-manager');
  await assert.rejects(f.app.generate(), { code: 'PROFILE_LIST_UNAVAILABLE' });
  f.ctx.extensionSettings.disabledExtensions.length = 0;
  assert.equal(f.requests.length, 0);
  await f.app.generate();
  f.manager.profiles.pop();
  f.app.refreshProfiles();
  assert.equal(f.app.view().buttons.approve.enabled, false);
  await assert.rejects(f.app.approve());
  assert.equal(f.saves.length, 0);
});

test('ST: chỉ nhận JSON hoàn chỉnh, không để lỗi nhà cung cấp lọt ra UI, không tự gọi lại', async () => {
  const f = fixture();
  const service = f.ctx.ConnectionManagerRequestService;
  let calls = 0;
  service.sendRequest = async () => { calls++; throw new Error('private detail'); };
  await assert.rejects(f.app.generate(), { code: 'REQUEST_FAILED', message: 'REQUEST_FAILED' });
  assert.equal(calls, 1);
  service.sendRequest = async () => ({ content: '{"complete":false}' });
  await assert.rejects(f.app.generate(), { code: 'INVALID_RESULT' });
  assert.equal(f.app.view().busy, false);
  assert.equal(f.app.view().hasDraft, false);
  assert.equal(f.saves.length, 0);
});

test('ST: giữ lại phản hồi hỏng để chỉ đúng chỗ cắt, và xoá khi thử lại', async () => {
  const f = fixture();
  const service = f.ctx.ConnectionManagerRequestService;
  const indices = [0, 2, 3, 4];
  const truncated = '{"indices":[0,2,3,4],"markdown":"## Giọng & quan hệ\\nA part';
  service.sendRequest = async () => ({ content: truncated });
  await assert.rejects(f.app.generate(), { code: 'INVALID_RESULT' });
  const diag = f.app.view().diagnostic;
  assert.equal(diag.code, 'INVALID_RESULT');
  assert.equal(diag.shape, 'JSON hỏng giữa chừng');
  assert.equal(diag.truncated, true);
  assert.equal(diag.chars, truncated.length);
  assert.equal(diag.expected, indices.length);
  assert.match(diag.head, /^\{"indices"/);
  assert.equal(diag.lines.some(l => /thiếu "complete": true/.test(l)), true);

  service.sendRequest = async () => ({ content: JSON.stringify({ indices, markdown: sampleMarkdown(0), complete: true }) });
  await f.app.generate();
  assert.equal(f.app.view().diagnostic, null);
  assert.equal(f.app.view().hasDraft, true);
});

test('ST: báo rõ khi model trả lời bằng lời thay vì JSON', async () => {
  const f = fixture();
  f.ctx.ConnectionManagerRequestService.sendRequest = async () => ({ content: 'I cannot help with that.' });
  await assert.rejects(f.app.generate(), { code: 'INVALID_RESULT' });
  const diag = f.app.view().diagnostic;
  assert.equal(diag.shape, 'không phải JSON');
  assert.equal(diag.indices, null);
  assert.match(diag.head, /cannot help/);
});

test('ST: không dùng lại prompt trong lúc tắt sổ, khôi phục sổ khi lưu thất bại', async () => {
  const f = fixture();
  await f.app.generate();
  await f.app.approve();
  const saved = f.prompt[1];
  const pending = Promise.withResolvers();
  f.ctx.saveMetadata = () => pending.promise;
  const disabling = f.app.disable();
  assert.equal(f.prompt[1], '');
  f.app.beforeGeneration('normal');
  assert.equal(f.prompt[1], '');
  pending.reject(new Error('storage unavailable'));
  await assert.rejects(disabling, { code: 'SAVE_FAILED' });
  assert.equal(f.prompt[1], saved);
  assert.equal(f.ctx.chatMetadata.ifMemoryBook.enabled, true);
});

test('ST: không dùng ghi chú của chat khác dù đổi chat không phát sự kiện', async () => {
  const f = fixture();
  await f.app.generate();
  await f.app.approve();
  f.ctx.chatMetadata = { integrity: 'unrelated' };
  await assert.rejects(f.app.disable(), { code: 'DRAFT_STALE' });
  assert.equal(f.ctx.chatMetadata.ifMemoryBook, undefined);
  assert.equal(f.prompt[1], '');
});

test('ST: phản hồi muộn không thể thay bản nháp ở chat khác', async () => {
  const f = fixture();
  const service = f.ctx.ConnectionManagerRequestService;
  const reply = Promise.withResolvers();
  service.sendRequest = () => reply.promise;
  const pending = f.app.generate();
  f.switchTo({ chatId: 'second', chatMetadata: { integrity: 'second' } });
  reply.resolve({ content: '{}' });
  await assert.rejects(pending, { code: 'EPOCH_STALE' });
  assert.equal(f.app.view().hasDraft, false);
  assert.equal(f.prompt[1], '');
});
