'use strict';

// Chạy mã nhúng của preview.html trong một DOM giả tối thiểu (không trình duyệt,
// không tài nguyên ngoài) để kiểm thao tác thật của trang xem trước.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'preview.html'), 'utf8');
const SCRIPT = HTML.match(/<script>([\s\S]*)<\/script>/)[1];

function makeElement(tag) {
  const element = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    value: '',
    className: '',
    title: '',
    href: '',
    type: '',
    min: '',
    step: '',
    readOnly: false,
    disabled: false,
    hidden: false,
    open: false,
    checked: false,
    name: '',
    spellcheck: true,
    dataset: {},
    children: [],
    handlers: {},
    _text: '',
    appendChild(child) {
      this.children.push(child);
      this._text += child && child._text ? child._text : '';
      return child;
    },
    append(...nodes) { nodes.forEach((node) => this.appendChild(node)); },
    addEventListener(type, fn) {
      if (!this.handlers[type]) this.handlers[type] = [];
      this.handlers[type].push(fn);
    },
    setAttribute() {},
    focus() { sandbox.document.activeElement = this; },
    blur() { if (sandbox.document.activeElement === this) sandbox.document.activeElement = null; },
    click() { (this.handlers.click || []).forEach((fn) => fn({ preventDefault() {} })); },
    querySelector(selector) {
      const tag = selector.replace(/[^a-z]/gi, '').toUpperCase();
      return this.children.find((child) => child.tagName === tag) || null;
    },
    querySelectorAll() { return []; },
  };
  Object.defineProperty(element, 'textContent', {
    get() { return this._text; },
    set(value) {
      this._text = String(value);
      if (this._text === '') this.children = [];
    },
  });
  return element;
}

const ids = Array.from(HTML.matchAll(/id="([^"]+)"/g), (m) => m[1]);
const byId = {};
for (const id of ids) byId[id] = makeElement('div');
byId.from.value = '31';
byId.to.value = '60';
byId.profile.value = '';
byId.draft.value = '';

const radioReplace = makeElement('input');
radioReplace.type = 'radio';
radioReplace.name = 'mode';
radioReplace.value = 'replace';
radioReplace.checked = true;
const radioExtend = makeElement('input');
radioExtend.type = 'radio';
radioExtend.name = 'mode';
radioExtend.value = 'extend';
radioExtend.checked = false;

const sandbox = {
  TextEncoder,
  JSON,
  Math,
  Set,
  Array,
  String,
  Number,
  Object,
  RegExp,
  Error,
  confirm: () => true,
  console,
  document: {
    activeElement: null,
    getElementById(id) { return byId[id] || null; },
    createElement(tag) { return makeElement(tag); },
    querySelectorAll(selector) {
      if (selector === 'input[name="mode"]') return [radioReplace, radioExtend];
      return [];
    },
    querySelector(selector) {
      if (selector === 'input[name="mode"]:checked') {
        return radioReplace.checked ? radioReplace : radioExtend.checked ? radioExtend : null;
      }
      return null;
    },
    addEventListener() {},
    readyState: 'complete',
  },
};
vm.createContext(sandbox);
vm.runInContext(SCRIPT, sandbox);

function fire(element, type) {
  (element.handlers[type] || []).forEach((fn) => fn({ preventDefault() {} }));
}

function summaryText() { return byId.summary.textContent; }

test('trang xem trước: số liệu mặc định khớp lõi (29 tin, bỏ #41, còn 31)', () => {
  const text = summaryText();
  assert.match(text, /Tổng 61 tin · bỏ 1 tin/);
  assert.match(text, /Chọn 29 tin · #30–40, #42–59 · còn 31 tin ngoài vùng/);
  assert.match(byId.statusLine.textContent, /Chưa có sổ/);
  assert.equal(byId.generate.disabled, true);
});

test('trang xem trước: Auto Hide mặc định giữ 10 tin, cho phép 0 và tắt', () => {
  assert.equal(byId.autoHide.checked, true);
  assert.equal(byId.keepRecent.value, '10');
  byId.keepRecent.value = '0';
  fire(byId.keepRecent, 'change');
  byId.autoHide.checked = false;
  fire(byId.autoHide, 'change');
  assert.equal(byId.keepRecent.disabled, true);
  byId.autoHide.checked = true;
  fire(byId.autoHide, 'change');
  assert.equal(byId.keepRecent.disabled, false);
  assert.equal(byId.keepRecent.value, '0');
  assert.equal(byId.generate.disabled, true);
});

test('trang xem trước: xem trước rồi duyệt cập nhật sổ, không đụng gì khác', () => {
  byId.preview.click();
  assert.match(byId.draft.value, /## Voice & Ties/);
  assert.equal(byId.approve.disabled, false);

  byId.approve.click();
  assert.match(byId.statusLine.textContent, /Sẵn sàng/);
  assert.match(byId.old.textContent, /## Open & Off-Page/);
  assert.equal(byId.clear.disabled, false);
});

test('trang xem trước: profile trùng chat bị cảnh báo, không ảnh hưởng nút gọi bị khóa', () => {
  byId.profile.value = 'p-chat';
  fire(byId.profile, 'change');
  assert.match(byId.profileHint.textContent, /trùng profile của chat/);
  assert.match(byId.profileHint.className, /bad/);
  assert.equal(byId.generate.disabled, true);
  assert.match(byId.generate.title, /khóa/);

  byId.profile.value = 'p-mem';
  fire(byId.profile, 'change');
  assert.match(byId.profileHint.textContent, /Profile Memory/);
});

test('trang xem trước: sổ quá dài bị từ chối khi lưu bản sửa', () => {
  byId.preview.click();
  const before = byId.old.textContent;
  byId.draft.value = 'x'.repeat(12001);
  byId.saveEdit.click();
  assert.match(byId.error.textContent, /12\.000 ký tự/);
  byId.approve.click();
  assert.match(byId.error.textContent, /chưa lưu/);
  assert.equal(byId.old.textContent, before);
});

test('trang xem trước: khoảng ngược bị từ chối, bổ sung chỉ thêm tin thiếu', () => {
  byId.draft.value = '';
  byId.from.value = '5';
  byId.to.value = '3';
  byId.applyScope.click();
  assert.match(byId.error.textContent, /Từ phải nhỏ hơn hoặc bằng Đến/);

  // Sau lần duyệt trước đó, sổ đang phủ #30–40 và #42–59.
  radioExtend.checked = true;
  radioReplace.checked = false;
  byId.from.value = '0';
  byId.to.value = '29';
  byId.applyScope.click();
  assert.match(summaryText(), /Chọn 30 tin/);
  byId.preview.click();
  byId.approve.click();
  assert.match(byId.statusLine.textContent, /phủ 59 tin/);
});

test('trang xem trước: tắt giữ nội dung, bật lại, xóa sổ có xác nhận', () => {
  const markdown = byId.old.textContent;
  assert.ok(markdown.length > 0);
  byId.disable.click();
  assert.match(byId.statusLine.textContent, /Đang tắt/);
  assert.equal(byId.old.textContent, markdown);
  byId.enable.click();
  assert.match(byId.statusLine.textContent, /Sẵn sàng/);
  byId.clear.click();
  assert.match(byId.statusLine.textContent, /Chưa có sổ/);
  assert.equal(byId.disable.disabled, true);
});

test('trang xem trước: khoảng chỉ có một đầu bị từ chối như lõi', () => {
  radioReplace.checked = true;
  radioExtend.checked = false;
  byId.from.value = '5';
  byId.to.value = '';
  byId.applyScope.click();
  assert.match(byId.error.textContent, /cả Từ và Đến/);
});
