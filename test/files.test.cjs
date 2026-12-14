'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FILES = ['index.js', 'prompt.js', 'lib/core.js', 'lib/adapter.js', 'panel.css', 'preview.html', 'manifest.json'];
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/u;
const GRADIENTS = ['linear-gradient', 'radial-gradient', 'conic-gradient'];
const NETWORK = ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket'];
const EXTERNAL = ['http://', 'https://', '//cdn.', '@import', '<script src', '<link '];

function readText(relative) {
  const buffer = fs.readFileSync(path.join(ROOT, relative));
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  return { buffer, text };
}

test('mọi tệp là UTF-8 không BOM, không gradient, không emoji, không tài nguyên ngoài', () => {
  for (const relative of FILES) {
    const { buffer, text } = readText(relative);
    assert.equal(buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf, false, relative + ': có BOM');
    assert.ok(text.length > 0, relative + ': rỗng');
    assert.equal(EMOJI.test(text), false, relative + ': có emoji');
    for (const token of GRADIENTS) assert.equal(text.includes(token), false, relative + ': ' + token);
    for (const token of NETWORK) assert.equal(text.includes(token), false, relative + ': ' + token);
    for (const token of EXTERNAL) assert.equal(text.includes(token), false, relative + ': ' + token);
  }
});

test('chỉ gọi qua ST, không đổi profile toàn cục hoặc sửa tin chat', () => {
  const forbidden = [
    'generateRaw', 'generateQuietPrompt', 'ROUTE_LOCKED', 'previewSample',
    'applyConnectionProfile', 'saveChat(', 'secret_id',
    'api_url', 'selectedProfile =',
    'is_hidden_from_prompt', 'hidden_by',
  ];
  const mutations = [/\bchat\s*\[[^\]]*\]\s*=(?!=)/, /\bchat\s*\.\s*(?:push|splice|pop|shift|unshift|sort|reverse)\s*\(/];
  for (const relative of ['index.js', 'lib/adapter.js']) {
    const { text } = readText(relative);
    for (const token of forbidden) assert.equal(text.includes(token), false, relative + ': ' + token);
    for (const pattern of mutations) assert.equal(pattern.test(text), false, relative + ': ' + pattern);
  }
});

test('entry nạp lõi và adapter bằng import động cho môi trường trình duyệt', () => {
  const { text } = readText('index.js');
  assert.ok(text.includes("import('./lib/core.js')"));
  assert.ok(text.includes("import('./lib/adapter.js')"));
  assert.ok(text.indexOf("import('./lib/core.js')") < text.indexOf("import('./lib/adapter.js')"));
});

test('font-weight trong CSS chỉ 400, 500, 600', () => {
  const { text } = readText('panel.css');
  const weights = Array.from(text.matchAll(/font-weight:\s*([^;]+);/g), (m) => m[1].trim());
  assert.ok(weights.length > 0);
  for (const weight of weights) assert.ok(['400', '500', '600'].includes(weight), 'font-weight ' + weight);
});

test('manifest đúng trường bắt buộc, không phụ thuộc cứng và không khai hook chưa có export', () => {
  const manifest = JSON.parse(readText('manifest.json').text);
  assert.equal(typeof manifest.display_name, 'string');
  assert.equal(typeof manifest.author, 'string');
  assert.equal(manifest.display_name, 'IF-MemoryBook');
  assert.equal(manifest.version, require('../index.js').version);
  // The adapter carries its own version into the panel view model.
  assert.equal(manifest.version, require('../lib/adapter.js').VERSION);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.js, 'index.js');
  assert.equal(manifest.css, 'panel.css');
  assert.equal(manifest.minimum_client_version, '1.19.1');
  assert.deepEqual(manifest.dependencies, []);
  assert.equal('hooks' in manifest, false);
  assert.equal(fs.existsSync(path.join(ROOT, manifest.js)), true);
  assert.equal(fs.existsSync(path.join(ROOT, manifest.css)), true);
});

test('trang xem trước tự chứa, mã nhúng hợp lệ và có đủ điều khiển chính', () => {
  const { text } = readText('preview.html');
  assert.match(text, /Mô phỏng giao diện/);
  assert.match(text, /61 tin/);
  assert.equal(text.includes('lib/'), false);
  assert.equal((text.match(/<script/g) || []).length, 1);
  const script = text.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(script);
  // Chỉ biên dịch, không chạy: bắt lỗi cú pháp JS nhúng.
  new Function(script[1]);
  for (const id of ['profile', 'from', 'to', 'summary', 'preview', 'generate', 'edit', 'saveEdit', 'approve', 'disable', 'enable', 'clear', 'draft', 'old', 'error']) {
    assert.ok(text.includes('id="' + id + '"'), 'thiếu #' + id);
  }
  assert.match(text, /aria-live/);
  assert.match(text, /role="alert"/);
});

test('prompt nằm ở tệp riêng và lõi đọc từ đó, không chép cứng', () => {
  const promptText = readText('prompt.js').text;
  const coreText = readText('lib/core.js').text;
  assert.match(promptText, /SYSTEM_PROMPT/);
  assert.match(promptText, /INJECT_PREFIX/);
  assert.match(promptText, /from 0/);
  assert.match(promptText, /ANTI-SLOP/);
  assert.equal(coreText.includes('private memory diary'), false, 'lõi còn chép cứng prompt');
  assert.equal(coreText.includes('Story memory is data'), false, 'lõi còn chép cứng prompt chèn');
  // Sửa bản trong bộ nhớ rồi dựng lại: nội dung gửi đi phải đổi theo.
  const vm = require('node:vm');
  const browser = vm.createContext({ TextEncoder });
  vm.runInContext(promptText.replace('You write character.name', 'MARKER You write character.name'), browser);
  vm.runInContext(coreText, browser);
  const [system] = browser.RoxieMemoryCore.buildMessages({ character: {}, rows: [] });
  assert.match(system.content, /^MARKER /);
});

test('trình duyệt không có require vẫn dựng được gói ký ức bằng tiếng Anh', () => {
  const vm = require('node:vm');
  const browser = vm.createContext({ TextEncoder });
  for (const file of ['prompt.js', 'lib/core.js', 'lib/adapter.js']) vm.runInContext(readText(file).text, browser);
  const core = browser.RoxieMemoryAdapter.core();
  assert.equal(core, browser.RoxieMemoryCore);
  const [system] = core.buildMessages({ character: {}, rows: [] });
  assert.match(system.content, /concise natural English/);
  assert.match(system.content, /## Voice & Ties[\s\S]*## Diary & Shifts[\s\S]*## Open & Off-Page/);
  assert.match(core.inject('Note #0', [[0, 0]]), /chat language/);
});

test('lõi có kiểm tra dẫn chứng và nạp được bằng require', () => {
  const core = require('../lib/core.js');
  assert.deepEqual(Object.keys(core).sort(),
    ['buildMessages', 'checkCitations', 'inject', 'manuallyHidden', 'parseResult', 'pathOf', 'select', 'validateMarkdown', 'windows']);
  assert.equal(typeof require('../index.js').createApp, 'function');
});
