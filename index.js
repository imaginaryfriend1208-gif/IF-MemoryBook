'use strict';

// Bản thử extension SillyTavern: giao diện + điều phối trạng thái.
// Không có đường gửi model, không đổi profile toàn cục, không chèn prompt,
// không sửa tin nhắn. Mọi thứ nằm trong extensionSettings của chính extension.
(function (root) {
  const VERSION = '0.1.0-trial';
  const ROUTE_LOCKED = 'Bản thử chưa chứng minh được tuyến gọi profile riêng; nút gọi model bị khóa.';
  const ERROR_TEXT = {
    BUSY: 'Đang có một bản xem trước; chờ hoàn tất rồi thử lại.',
    DRAFT_STALE: 'Nguồn đã đổi sau khi xem trước; tạo lại bản xem trước trước khi duyệt.',
    EPOCH_STALE: 'Kết quả đến sau khi đổi chat hoặc nguồn; đã bỏ, không lưu.',
    STALE: 'Sổ hoặc nguồn không còn khớp; tải lại chat rồi xem trước lại.',
    INVALID_RANGE: 'Khoảng không hợp lệ: cần số nguyên từ 1 và Từ ≤ Đến.',
    INVALID_MODE: 'Chế độ chọn vùng không hợp lệ.',
    NO_NEW_MESSAGES: 'Không có tin mới trong vùng đã chọn.',
    REQUEST_TOO_LARGE: 'Gói tin dự kiến vượt 1 MiB; chọn vùng nhỏ hơn.',
    MARKDOWN_TOO_LARGE: 'Sổ vượt 12.000 ký tự hoặc ước lượng 3.000 token.',
    INVALID_MARKDOWN: 'Nội dung sổ không hợp lệ hoặc rỗng.',
    NO_DRAFT: 'Chưa có bản nháp để duyệt.',
    NO_PLAN: 'Cần bản xem trước để giữ nguyên phạm vi.',
    NO_SOURCE: 'Chưa có nguồn hợp lệ cho chat này.',
    SAVE_FAILED: 'Không lưu được vào settings của SillyTavern.',
    INVALID_RESULT: 'Kết quả mẫu không đúng cấu trúc mong đợi.',
    INVALID_CITATION: 'Kết quả mẫu dẫn chứng ngoài vùng đã chọn.',
    PROFILE_REQUIRED: 'Chưa chọn profile Memory.',
    PROFILE_MISSING: 'Profile đã chọn không còn trong danh sách.',
    PROFILE_SAME_AS_CHAT: 'Profile trùng profile của chat; chọn profile khác.',
    PROFILE_LIST_UNAVAILABLE: 'Không đọc được danh sách profile.',
    PROFILE_UNSUPPORTED: 'Profile không thuộc tuyến Chat Completion được hỗ trợ.',
    GROUP_UNSUPPORTED: 'Chat nhóm chưa hỗ trợ: thiếu ánh xạ người nói gốc.',
    EXTEND_DROPS_OLD: 'Bản bổ sung phải giữ nội dung sổ cũ.',
    EXTEND_MERGE_UNSUPPORTED: 'Không ghép được sổ cũ với phần mới (sai ba mục).',
  };

  function loadAdapter() {
    if (root.RoxieMemoryAdapter) return root.RoxieMemoryAdapter;
    if (typeof require === 'function') {
      try { return require('./lib/adapter.js'); } catch (err) { /* browser */ }
    }
    throw new Error('ADAPTER_MISSING');
  }

  function createApp(host) {
    const A = loadAdapter();
    const listeners = new Set();
    let epoch = 0;
    let tokenSeq = 0;
    const state = {
      meta: null,
      scope: null,
      profiles: [],
      listError: null,
      profileCheck: null,
      profileId: '',
      doc: null,
      status: 'empty',
      plan: null,
      draft: null,
      busy: null,
      notice: null,
      mode: 'replace',
      from: null,
      to: null,
      exclusions: [],
    };

    function emit() {
      const vm = view();
      for (const fn of listeners) {
        try { fn(vm); } catch (err) { console.error('[roxie-memory] listener', err); }
      }
      return vm;
    }

    function metaFrom(scope) {
      const base = host.getChatMeta() || {};
      const meta = {
        chatKey: String(base.chatKey || ''),
        kind: base.kind === 'group' ? 'group' : 'solo',
        label: String(base.label || 'chưa rõ chat'),
        persona: String(base.persona || ''),
        character: String(base.character || ''),
        voice: '',
        exclusions: state.exclusions.slice(),
      };
      meta.characterKey = String(base.characterKey || '');
      meta.fingerprint = A.scopeFingerprint(scope, meta);
      return meta;
    }

    function rebuildScope() {
      const messages = A.readChatMessages(host.readChat());
      state.scope = A.buildScope(messages, { exclusions: state.exclusions });
      state.meta = metaFrom(state.scope);
      state.groupBlocked = state.meta.kind === 'group';
      state.status = A.docStatus(state.doc, state.scope, state.meta);
    }

    function loadProfiles() {
      try {
        const list = host.getProfiles();
        state.profiles = (Array.isArray(list) ? list : []).map((p) => ({
          id: String(p.id || ''), name: String(p.name || ''), api: String(p.api || ''),
        })).filter((p) => p.id);
        state.listError = null;
      } catch (err) {
        state.profiles = [];
        state.listError = err || new Error('PROFILE_LIST_UNAVAILABLE');
      }
      state.profileCheck = A.checkProfile(state.profileId, {
        profiles: state.profiles,
        listError: state.listError,
        chatProfileId: typeof host.getChatProfileId === 'function' ? host.getChatProfileId() : null,
      });
    }

    function loadDoc(meta) {
      let doc = null;
      try { doc = A.sanitizeDoc(host.loadDoc(meta.chatKey)); } catch (err) { doc = null; }
      state.doc = doc;
      state.exclusions = doc ? doc.exclusions.slice() : [];
    }

    function invalidateDraft() {
      if (state.draft) state.draft.stale = true;
      state.plan = null;
    }

    function refresh() {
      epoch++;
      state.busy = null;
      state.draft = null;
      state.plan = null;
      state.notice = null;
      if (!state.profileId && typeof host.getProfileRef === 'function') {
        try {
          const saved = host.getProfileRef();
          if (typeof saved === 'string') state.profileId = saved;
        } catch (err) { /* tham chiếu hỏng không chặn tải chat */ }
      }
      const messages = A.readChatMessages(host.readChat());
      const base = host.getChatMeta() || {};
      const meta = {
        chatKey: String(base.chatKey || ''), kind: base.kind === 'group' ? 'group' : 'solo',
        label: String(base.label || 'chưa rõ chat'), persona: String(base.persona || ''),
        character: String(base.character || ''), voice: '', exclusions: [],
      };
      loadDoc(meta);
      rebuildScope();
      loadProfiles();
      return emit();
    }

    function scopeOptions() {
      return { mode: state.mode, from: state.from, to: state.to };
    }

    function priorSources() {
      return state.mode === 'extend' && state.doc ? state.doc.sources : [];
    }

    function assertExtendBase(scope, meta) {
      if (state.mode !== 'extend') return;
      if (!state.doc) throw A.fail('STALE', 409);
      const target = scope || state.scope;
      const targetMeta = meta || state.meta;
      const status = A.docStatus(state.doc, target, targetMeta);
      if (status !== 'ready' && status !== 'disabled') throw A.fail('STALE', 409);
      const rows = new Map(target.rows.map((row) => [row.index, row]));
      for (const source of state.doc.sources) {
        const row = rows.get(source.index);
        if (!row || row.id !== source.id || row.hash !== source.hash || row.hidden) throw A.fail('STALE', 409);
      }
      if (state.doc.fingerprint !== targetMeta.fingerprint) throw A.fail('STALE', 409);
    }

    function buildPlan(scope) {
      assertExtendBase(scope || state.scope, scope === undefined ? state.meta : undefined);
      return A.planSelection(scope || state.scope, scopeOptions(), priorSources());
    }

    function sampleResult(plan, oldMarkdown) {
      const indices = plan.selected.map((r) => r.index);
      if (!indices.length) throw A.fail('NO_NEW_MESSAGES');
      const at = (n) => indices[Math.min(n, indices.length - 1)];
      const markdown = [
        '## Giọng & quan hệ',
        'Mẫu tin ' + at(0) + ': cách gọi thay đổi theo người có mặt (#' + at(0) + ').',
        '## Diễn biến & bước ngoặt',
        'Mẫu tin ' + at(Math.floor(indices.length / 2)) + ': một sự kiện có hệ quả, giữ đúng vai người nói (#'
          + at(Math.floor(indices.length / 2)) + ').',
        '## Còn mở',
        'Mẫu tin ' + at(indices.length - 1) + ': một việc còn dở, chưa kết luận (#'
          + at(indices.length - 1) + ').',
      ].join('\n');
      let full = markdown;
      if (plan.mode === 'extend') {
        full = A.composeExtend(oldMarkdown, markdown);
        if (!full) throw A.fail('EXTEND_MERGE_UNSUPPORTED', 422);
      }
      const text = JSON.stringify({ indices, complete: true, markdown: full });
      A.core().parseResult(text, plan.selected, plan.oldRanges);
      return text;
    }

    function beginPreview() {
      if (state.busy) throw A.fail('BUSY', 429);
      if (!state.scope || !state.scope.total || !state.meta) throw A.fail('NO_SOURCE', 400);
      const token = { id: ++tokenSeq, epoch, fingerprint: state.meta.fingerprint };
      state.busy = token;
      emit();
      return token;
    }

    function finishPreview(token, text, source) {
      if (!token || state.busy !== token || token.epoch !== epoch) throw A.fail('EPOCH_STALE', 409);
      try {
        const freshScope = A.buildScope(A.readChatMessages(host.readChat()), { exclusions: state.exclusions });
        const freshMeta = metaFrom(freshScope);
        if (freshMeta.fingerprint !== token.fingerprint) throw A.fail('DRAFT_STALE', 409);
        state.scope = freshScope;
        state.meta = freshMeta;
        state.status = A.docStatus(state.doc, freshScope, freshMeta);
        const plan = buildPlan(freshScope);
        const markdown = A.core().parseResult(text, plan.selected, plan.oldRanges);
        state.plan = plan;
        state.draft = {
          text: String(text), markdown, source: source === 'manual' ? 'manual' : 'sample',
          stale: false, fingerprint: state.meta.fingerprint, mode: state.mode, from: state.from, to: state.to,
        };
      } finally {
        if (state.busy === token) state.busy = null;
      }
      return emit();
    }

    function previewSample() {
      if (state.groupBlocked) throw A.fail('GROUP_UNSUPPORTED', 400);
      const token = beginPreview();
      try {
        loadProfiles();
        const plan = buildPlan();
        const text = sampleResult(plan, state.doc ? state.doc.markdown : '');
        finishPreview(token, text, 'sample');
        state.notice = 'Đã tạo bản xem trước từ dữ liệu mẫu (không gọi model).';
        emit();
        return { ok: true, plan };
      } catch (err) {
        if (state.busy === token) state.busy = null;
        emit();
        throw err;
      }
    }

    function setDraftManual(text) {
      if (state.groupBlocked) throw A.fail('GROUP_UNSUPPORTED', 400);
      if (!state.plan) throw A.fail('NO_PLAN', 400);
      if (state.busy) throw A.fail('BUSY', 429);
      const markdown = A.core().validateMarkdown(String(text || ''), A.estimateTokens);
      if (state.mode === 'extend' && state.doc && !A.keepsOldContent(markdown, state.doc.markdown)) {
        throw A.fail('EXTEND_DROPS_OLD', 422);
      }
      state.draft = {
        text: String(text), markdown, source: 'manual', stale: false,
        fingerprint: state.meta.fingerprint, mode: state.mode, from: state.from, to: state.to,
      };
      state.notice = 'Bản sửa tay đã kiểm hình thức; không gọi model.';
      return emit();
    }

    function approve() {
      if (state.groupBlocked) throw A.fail('GROUP_UNSUPPORTED', 400);
      if (state.busy) throw A.fail('BUSY', 429);
      loadProfiles();
      const draft = state.draft;
      if (!draft) throw A.fail('NO_DRAFT', 400);
      if (draft.stale) throw A.fail('DRAFT_STALE', 409);
      const options = { mode: draft.mode, from: draft.from, to: draft.to };
      const scope = A.buildScope(A.readChatMessages(host.readChat()), { exclusions: state.exclusions });
      const meta = metaFrom(scope);
      if (meta.fingerprint !== draft.fingerprint) {
        draft.stale = true;
        emit();
        throw A.fail('DRAFT_STALE', 409);
      }
      if (options.mode === 'extend') {
        state.meta = meta;
        assertExtendBase(scope, meta);
      }
      if (options.mode === 'extend' && state.doc && !A.keepsOldContent(draft.markdown, state.doc.markdown)) {
        throw A.fail('EXTEND_DROPS_OLD', 422);
      }
      const plan = A.planSelection(scope, options, options.mode === 'extend' && state.doc ? state.doc.sources : []);
      const request = A.planRequest({
        plan, meta, markdown: options.mode === 'extend' && state.doc ? state.doc.markdown : '',
      });
      if (request.bytes > A.LIMITS.sourceBytes) throw A.fail('REQUEST_TOO_LARGE', 413);
      const doc = draft.source === 'manual'
        ? A.applyManualText(state.doc || A.emptyDoc(), plan, draft.text, meta)
        : A.applyResultText(state.doc || A.emptyDoc(), plan, draft.text, meta);
      host.saveDoc(meta.chatKey, doc);
      state.doc = doc;
      state.exclusions = doc.exclusions.slice();
      state.plan = null;
      state.draft = null;
      rebuildScope();
      state.notice = 'Đã duyệt. SillyTavern chưa xác nhận lưu trên đĩa.';
      emit();
      return { ok: true, revision: doc.revision };
    }

    function setEnabled(enabled) {
      const doc = state.doc;
      if (!doc) throw A.fail('NO_DOC', 400);
      const next = { ...doc, enabled: !!enabled };
      host.saveDoc(state.meta.chatKey, next);
      state.doc = next;
      rebuildScope();
      state.notice = enabled ? 'Đã bật lại sổ; nội dung giữ nguyên.' : 'Đã tắt sổ; nội dung và nguồn vẫn giữ, không đụng tin nhắn.';
      emit();
      return { ok: true, status: state.status };
    }

    function clear() {
      if (!state.doc) return { ok: false, code: 'NO_DOC' };
      const next = { ...A.emptyDoc(), revision: String(Number(state.doc.revision || 0) + 1) };
      host.saveDoc(state.meta.chatKey, next);
      state.doc = next;
      state.exclusions = [];
      state.plan = null;
      state.draft = null;
      rebuildScope();
      state.notice = 'Đã xóa sổ của chat; tin nhắn không bị ảnh hưởng.';
      emit();
      return { ok: true, status: state.status };
    }

    function markSourcesChanged() {
      epoch++;
      state.busy = null;
      invalidateDraft();
      rebuildScope();
      state.notice = 'Nguồn đã đổi; bản nháp (nếu có) cần xem trước lại.';
      return emit();
    }

    function refreshProfiles() {
      loadProfiles();
      return emit();
    }

    // Chỉ gọi từ CHAT_RENAMED: cùng nhân vật/nhóm, chỉ tên chat đổi.
    function chatRenamed() {
      const previous = state.meta
        ? { chatKey: state.meta.chatKey, kind: state.meta.kind, characterKey: state.meta.characterKey }
        : null;
      let oldDoc = null;
      if (previous) {
        try { oldDoc = A.sanitizeDoc(host.loadDoc(previous.chatKey)); } catch (err) { oldDoc = null; }
      }
      refresh();
      if (!previous || !oldDoc || !state.meta) return { moved: false };
      if (state.meta.chatKey === previous.chatKey || state.meta.kind !== previous.kind) return { moved: false };
      if (!previous.characterKey || state.meta.characterKey !== previous.characterKey) return { moved: false };
      if (state.doc) return { moved: false };
      state.doc = A.sanitizeDoc(oldDoc);
      state.exclusions = state.doc ? state.doc.exclusions.slice() : [];
      rebuildScope();
      // Khóa sổ đổi theo tên chat; nguồn không đổi nên buộc lại dấu vân tay mới.
      state.doc.fingerprint = state.meta.fingerprint;
      state.status = A.docStatus(state.doc, state.scope, state.meta);
      host.saveDoc(state.meta.chatKey, state.doc);
      if (typeof host.removeDoc === 'function') {
        try { host.removeDoc(previous.chatKey); } catch (err) { /* giữ sổ cũ nếu không xóa được */ }
      }
      loadProfiles();
      state.notice = 'Đã chuyển sổ theo tên chat mới.';
      emit();
      return { moved: true };
    }

    function setProfile(id) {
      state.profileId = typeof id === 'string' ? id : '';
      if (typeof host.saveProfileRef === 'function') {
        try { host.saveProfileRef(state.profileId); } catch (err) { /* chỉ là tham chiếu */ }
      }
      loadProfiles();
      return emit();
    }

    function setScope(next) {
      const opts = next || {};
      state.mode = opts.mode === 'extend' ? 'extend' : 'replace';
      const read = (v) => (v === '' || v == null ? null : Number(v));
      const from = read(opts.from);
      const to = read(opts.to);
      state.from = Number.isSafeInteger(from) && from > 0 ? from : null;
      state.to = Number.isSafeInteger(to) && to > 0 ? to : null;
      state.plan = null;
      state.draft = null;
      emit();
      return view();
    }

    function setExclusions(list) {
      state.exclusions = (Array.isArray(list) ? list : []).map(Number).filter(Number.isSafeInteger);
      rebuildScope();
      state.plan = null;
      state.draft = null;
      return emit();
    }

    // Không có đường gửi: trả lỗi khóa và tuyệt đối không chạm host.
    function generate() {
      return { ok: false, code: 'ROUTE_LOCKED', message: ROUTE_LOCKED };
    }

    function view() {
      return A.viewModel({
        groupBlocked: !!state.groupBlocked,
        meta: state.meta || {},
        scope: state.scope,
        profiles: state.profiles,
        listError: state.listError,
        profileCheck: state.profileCheck,
        profileId: state.profileId,
        doc: state.doc,
        status: state.status,
        plan: state.plan,
        draft: state.draft,
        busy: state.busy,
        notice: state.notice,
        mode: state.mode,
        from: state.from,
        to: state.to,
      });
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      fn(view());
      return () => listeners.delete(fn);
    }

    return {
      version: VERSION,
      routeLocked: true,
      refresh,
      view,
      subscribe,
      setProfile,
      setScope,
      setExclusions,
      previewSample,
      beginPreview,
      finishPreview,
      setDraftManual,
      approve,
      disable: () => setEnabled(false),
      enable: () => setEnabled(true),
      clear,
      markSourcesChanged,
      refreshProfiles,
      chatRenamed,
      generate,
      state: () => JSON.parse(JSON.stringify({
        profileId: state.profileId, status: state.status, mode: state.mode,
        from: state.from, to: state.to, doc: state.doc, hasDraft: !!state.draft,
        busy: !!state.busy, scopeTotal: state.scope ? state.scope.total : 0,
      })),
    };
  }

  // ---- Giao diện trong panel native của ST ----

  // Keep user content out of the markup. The standalone preview shares this renderer.
  function bindReader($) {
    const panes = $('panes');
    const draft = $('draft');
    let lastDraft = '', lastSaved = '', editing = false;
    const tools = $('tools');
    const expand = open => tools.setAttribute('aria-expanded', String(open));
    tools.addEventListener('click', () => expand(tools.getAttribute('aria-expanded') !== 'true'));
    function select(side) {
      panes.dataset.pane = side;
      $('savedTab').setAttribute('aria-pressed', String(side === 'saved'));
      $('draftTab').setAttribute('aria-pressed', String(side === 'draft'));
    }
    function paint(target, markdown) {
      target.textContent = '';
      for (const line of markdown.split('\n')) {
        const block = document.createElement('span');
        if (line.startsWith('## ')) {
          block.className = 'rmx-chapter';
          const marker = document.createElement('span');
          marker.hidden = true;
          marker.textContent = '## ';
          const heading = document.createElement('span');
          heading.textContent = line.slice(3);
          block.append(marker, heading);
        } else {
          block.textContent = line;
        }
        target.appendChild(block);
      }
    }
    function count() {
      const text = draft.value;
      $('count').textContent = [...text].length + ' ký tự · ~' + Math.ceil(new TextEncoder().encode(text).length / 3.35) + ' token';
    }
    function edit(on) {
      editing = on;
      draft.hidden = !on;
      draft.readOnly = !on;
      $('draftRead').hidden = on;
      $('edit').hidden = on;
      $('saveEdit').hidden = !on;
      $('approve').hidden = on;
      $('cancel').hidden = !on;
      if (on) {
        select('draft');
        draft.focus();
      }
    }
    $('savedTab').addEventListener('click', () => select('saved'));
    $('draftTab').addEventListener('click', () => select('draft'));
    $('edit').addEventListener('click', () => edit(true));
    $('cancel').addEventListener('click', () => {
      draft.value = lastDraft;
      edit(false);
      count();
    });
    draft.addEventListener('input', count);
    function update(saved, next, enabled) {
      $('brief').textContent = $('selection').textContent;
      if (!lastDraft && next) expand(false);
      if (!next && !saved) expand(true);
      const both = !!saved && !!next;
      $('tabs').hidden = !both;
      panes.dataset.both = both ? '1' : '0';
      $('savedPane').hidden = !saved;
      $('draftPane').hidden = !next;
      $('empty').hidden = !!(saved || next);
      if (lastSaved !== saved) paint($('old'), saved);
      if (lastDraft !== next || lastSaved !== saved || !panes.dataset.pane) {
        if (lastDraft !== next || !next) edit(false);
        select(next ? 'draft' : 'saved');
      }
      if (!editing) draft.value = next;
      if (lastDraft !== next) paint($('draftRead'), next);
      lastSaved = saved;
      lastDraft = next;
      count();
      $('edit').disabled = $('saveEdit').disabled = !enabled;
    }
    return { update, select, finish: () => edit(false), dirty: () => editing && draft.value !== lastDraft };
  }

  // Only constant UI markup; profile names, chat labels and notes are plain text.
  const panelMarkup = `
    <summary class="rmx-head">
      <svg class="rmx-book" viewBox="0 0 26 30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 2.5h17v23H5a3 3 0 0 0-3 3v-23a3 3 0 0 1 3-3Z"/><path d="M2 28h21M6 3v22M12 3v10l3-2 3 2V3"/>
      </svg>
      <span class="rmx-heading"><span class="rmx-title">Sổ ký ức</span><span class="rmx-chat" id="rmx-chat"></span></span>
      <span class="rmx-tag">Bản thử</span>
    </summary>
    <div class="rmx-body">
      <button class="rmx-tools" id="rmx-tools" type="button" aria-expanded="true" aria-controls="rmx-source">Nguồn &amp; profile <small id="rmx-brief"></small></button>
      <div class="rmx-source" id="rmx-source">
        <label class="rmx-field" for="rmx-profile">Profile Memory
          <select id="rmx-profile" aria-describedby="rmx-profileHint"></select>
        </label>
        <p class="rmx-hint" id="rmx-profileHint"></p>
        <div class="rmx-caption">Phạm vi <small id="rmx-total"></small></div>
        <div class="rmx-modes" role="radiogroup" aria-label="Cách cập nhật sổ">
          <label class="rmx-mode"><input type="radio" name="rmx-mode" value="replace" id="rmx-replace" checked><span>Viết lại</span></label>
          <label class="rmx-mode"><input type="radio" name="rmx-mode" value="extend" id="rmx-extend"><span>Bổ sung</span></label>
        </div>
        <div class="rmx-range">
          <label class="rmx-field">Từ tin<input type="number" id="rmx-from" inputmode="numeric" min="1" step="1" placeholder="Đầu"></label>
          <label class="rmx-field">Đến tin<input type="number" id="rmx-to" inputmode="numeric" min="1" step="1" placeholder="Cuối"></label>
          <button type="button" id="rmx-applyScope">Áp dụng</button>
        </div>
        <details class="rmx-info"><summary id="rmx-selection" aria-live="polite">Chi tiết nguồn</summary>
          <ul class="rmx-summary" id="rmx-summary"></ul>
          <p>Để trống cả hai ô để chọn toàn bộ. Số tin bắt đầu từ #1. Bổ sung chỉ đọc tin chưa có trong sổ.</p>
        </details>
        <button type="button" class="rmx-primary" id="rmx-preview">Xem trước mẫu</button>
        <p class="rmx-hint">Không gọi AI hoặc chèn vào chat.</p>
      </div>
      <div class="rmx-reader" id="rmx-compare">
        <p class="rmx-status" id="rmx-statusLine" aria-live="polite"></p>
        <div class="rmx-error" id="rmx-error" role="alert" hidden></div>
        <p class="rmx-empty" id="rmx-empty">Chọn phạm vi rồi xem trước để tạo bản nháp.</p>
        <div class="rmx-tabs" id="rmx-tabs" role="group" aria-label="So sánh ký ức" hidden>
          <button type="button" id="rmx-savedTab" aria-controls="rmx-savedPane">Sổ hiện tại</button>
          <button type="button" id="rmx-draftTab" aria-controls="rmx-draftPane">Bản nháp</button>
        </div>
        <div class="rmx-panes" id="rmx-panes">
          <div class="rmx-pane rmx-saved" id="rmx-savedPane" hidden>
            <h4>Sổ hiện tại</h4><div id="rmx-old" class="rmx-pre"></div>
          </div>
          <div class="rmx-pane rmx-new" id="rmx-draftPane" hidden>
            <h4>Bản nháp</h4><div id="rmx-draftRead" class="rmx-pre"></div>
            <textarea class="rmx-draft" id="rmx-draft" aria-label="Nội dung bản nháp Markdown" spellcheck="false" hidden readonly></textarea>
            <span class="rmx-count" id="rmx-count"></span>
            <div class="rmx-actions">
              <button type="button" id="rmx-edit">Sửa tay</button>
              <button type="button" id="rmx-cancel" hidden>Hủy sửa</button>
              <button type="button" id="rmx-saveEdit" class="rmx-primary" hidden>Lưu bản sửa</button>
              <button type="button" id="rmx-approve" class="rmx-primary" disabled>Duyệt sổ</button>
            </div>
          </div>
        </div>
        <div class="rmx-notes" id="rmx-notes" role="status" aria-live="polite"></div>
      </div>
    </div>
    <details class="rmx-more"><summary>Quản lý sổ</summary>
      <p class="rmx-status">Tối đa 12.000 ký tự và khoảng 3.000 token. Tắt sổ vẫn giữ nội dung.</p>
      <div class="rmx-actions">
        <button type="button" id="rmx-reload">Tải lại chat</button>
        <button type="button" id="rmx-disable">Tắt sổ</button>
        <button type="button" id="rmx-enable">Bật lại</button>
        <button type="button" id="rmx-clear" class="rmx-danger">Xóa sổ…</button>
        <button type="button" id="rmx-generate" disabled aria-disabled="true">Gọi AI (đã khóa)</button>
      </div>
    </details>`;

  function mountPanel(hostElement, app) {
    const section = document.createElement('details');
    section.className = 'rmx-panel';
    section.innerHTML = panelMarkup;
    hostElement.append(section);
    const $ = id => section.querySelector('#rmx-' + id);
    const reader = bindReader($);
    const from = $('from'), to = $('to'), profile = $('profile');
    let pendingRange = false;
    function run(fn) {
      $('error').hidden = true;
      try { fn(); } catch (err) {
        $('error').textContent = ERROR_TEXT[err.code] || err.message || 'Không thể cập nhật sổ.';
        $('error').hidden = false;
      }
    }
    function discard() {
      return !reader.dirty() || root.confirm('Bỏ thay đổi chưa lưu trong bản nháp?');
    }
    function lines(target, tag, values) {
      target.textContent = '';
      for (const text of values) {
        const item = document.createElement(tag);
        item.textContent = text;
        target.append(item);
      }
    }
    function render(vm) {
      $('chat').textContent = $('chat').title = vm.chatLine;
      $('statusLine').textContent = vm.scopeLine;
      if (profile.options.length !== vm.profileOptions.length + 1 || vm.profileOptions.some((p, i) =>
          profile.options[i + 1].value !== p.id || profile.options[i + 1].textContent !== p.label)) {
        profile.replaceChildren(new Option('Chọn profile riêng', ''));
        for (const p of vm.profileOptions) profile.append(new Option(p.label, p.id));
      }
      profile.value = vm.profileId;
      $('profileHint').textContent = vm.profileOk ? 'Dùng riêng cho ký ức.' : vm.profileText;
      $('profileHint').dataset.ok = vm.profileOk ? '1' : '0';
      $('replace').checked = vm.mode === 'replace';
      $('extend').checked = vm.mode === 'extend';
      if (!pendingRange) { from.value = vm.from; to.value = vm.to; }
      $('total').textContent = vm.total + ' tin';
      $('selection').textContent = pendingRange ? 'Phạm vi chưa áp dụng' : vm.selection;
      lines($('summary'), 'li', vm.lines);
      lines($('notes'), 'p', vm.notes.filter(n => n !== vm.profileText));
      $('preview').disabled = !vm.buttons.preview.enabled;
      $('preview').title = vm.buttons.preview.reason;
      $('generate').title = vm.buttons.generate.reason;
      $('approve').disabled = pendingRange || !vm.buttons.approve.enabled;
      $('approve').title = vm.buttons.approve.reason;
      $('disable').hidden = !vm.hasDoc || !vm.buttons.disable.enabled;
      $('enable').hidden = !vm.hasDoc || !vm.buttons.enable.enabled;
      $('clear').hidden = !vm.buttons.clear.enabled;
      reader.update(vm.currentMarkdown, vm.draftText, vm.buttons.manual.enabled);
    }
    function applyScope() {
      if (from.validity.badInput || to.validity.badInput || !from.validity.valid || !to.validity.valid ||
          (!from.value !== !to.value) || Number(from.value) > Number(to.value) || Number(to.value) > app.view().total) {
        throw new Error('Nhập đủ hai số tin theo thứ tự trong chat, hoặc để trống cả hai.');
      }
      const mode = $('extend').checked ? 'extend' : 'replace';
      if (mode === 'extend' && !app.view().hasDoc) throw new Error('Duyệt sổ đầu tiên trước khi bổ sung.');
      pendingRange = false;
      reader.finish();
      app.setScope({ mode, from: from.value, to: to.value });
    }
    profile.addEventListener('change', () => run(() => app.setProfile(profile.value)));
    for (const input of [from, to]) input.addEventListener('input', () => {
      pendingRange = true;
      $('selection').textContent = 'Phạm vi chưa áp dụng';
      $('approve').disabled = true;
    });
    for (const radio of [$('replace'), $('extend')]) radio.addEventListener('change', () => {
      run(() => { if (discard()) applyScope(); });
      render(app.view());
    });
    $('applyScope').addEventListener('click', () => run(() => { if (discard()) applyScope(); }));
    $('preview').addEventListener('click', () => run(() => {
      if (!discard()) return;
      if (pendingRange) applyScope();
      reader.finish();
      app.previewSample();
      reader.select('draft');
      $('compare').scrollIntoView({ block: 'nearest' });
    }));
    $('saveEdit').addEventListener('click', () => run(() => {
      app.setDraftManual($('draft').value);
      reader.finish();
      render(app.view());
    }));
    $('approve').addEventListener('click', () => run(() => {
      if (pendingRange || reader.dirty()) throw new Error('Áp dụng phạm vi và lưu bản sửa trước khi duyệt.');
      app.approve();
    }));
    $('reload').addEventListener('click', () => run(() => {
      if (discard()) { pendingRange = false; app.refresh(); }
    }));
    $('disable').addEventListener('click', () => run(() => app.disable()));
    $('enable').addEventListener('click', () => run(() => app.enable()));
    $('clear').addEventListener('click', () => run(() => {
      if (root.confirm('Xóa sổ và bản nháp của chat này? Tin nhắn vẫn được giữ.')) app.clear();
    }));
    const unsubscribe = app.subscribe(render);
    return () => { unsubscribe(); section.remove(); };
  }

  function bridge(context) {
    const c = context;
    const settings = () => {
      if (!c.extensionSettings.roxieMemoryTrial || typeof c.extensionSettings.roxieMemoryTrial !== 'object') {
        c.extensionSettings.roxieMemoryTrial = { docs: {} };
      }
      const slot = c.extensionSettings.roxieMemoryTrial;
      if (!slot.docs || typeof slot.docs !== 'object') slot.docs = {};
      return slot;
    };
    return {
      getChatMeta() {
        const chatId = typeof c.getCurrentChatId === 'function' ? String(c.getCurrentChatId() || '') : '';
        const kind = c.groupId ? 'group' : 'solo';
        const selected = kind === 'solo' && Array.isArray(c.characters) ? c.characters[c.characterId] : null;
        const character = kind === 'group'
          ? String((Array.isArray(c.groups) ? c.groups.find((g) => g.id === c.groupId) : null)?.name || 'Nhóm')
          : String(selected?.name || 'Nhân vật');
        const avatar = selected && typeof selected.avatar === 'string' ? selected.avatar : '';
        const characterKey = kind === 'group'
          ? 'group:' + String(c.groupId || '')
          : 'char:' + (avatar || character || 'unknown');
        return {
          chatKey: kind + ':' + characterKey + ':' + chatId,
          kind,
          characterKey,
          chatId,
          label: character + ' · ' + (chatId || 'chưa có tên chat'),
          persona: typeof c.name1 === 'string' ? c.name1 : '',
          character,
        };
      },
      readChat() {
        return Array.isArray(c.chat) ? c.chat : [];
      },
      getProfiles() {
        const disabled = c.extensionSettings && c.extensionSettings.disabledExtensions;
        if (Array.isArray(disabled) && disabled.includes('connection-manager')) {
          throw Object.assign(new Error('CM_OFF'), { code: 'CM_OFF' });
        }
        const list = c.extensionSettings?.connectionManager?.profiles;
        return (Array.isArray(list) ? list : []).map((p) => ({ id: p.id, name: p.name, api: p.api }));
      },
      getChatProfileId() {
        const id = c.extensionSettings?.connectionManager?.selectedProfile;
        return typeof id === 'string' && id ? id : null;
      },
      loadDoc(key) {
        return settings().docs[key] || null;
      },
      getProfileRef() {
        const id = settings().profileId;
        return typeof id === 'string' ? id : '';
      },
      saveProfileRef(id) {
        settings().profileId = typeof id === 'string' ? id : '';
        if (typeof c.saveSettingsDebounced === 'function') c.saveSettingsDebounced();
      },
      saveDoc(key, doc) {
        settings().docs[key] = doc;
        if (typeof c.saveSettingsDebounced === 'function') c.saveSettingsDebounced();
      },
      removeDoc(key) {
        if (settings().docs[key] !== undefined) {
          delete settings().docs[key];
          if (typeof c.saveSettingsDebounced === 'function') c.saveSettingsDebounced();
        }
      },
    };
  }

  async function boot() {
    if (typeof document === 'undefined') return;
    try {
      if (!root.RoxieMemoryCore) await import('./lib/core.js');
      if (!root.RoxieMemoryAdapter) await import('./lib/adapter.js');
    } catch (err) {
      console.error('[roxie-memory] không nạp được lõi/adapter', err);
      return;
    }
    let tries = 0;
    let app = null;
    let unmount = null;
    const start = () => {
      const c = root.SillyTavern && typeof root.SillyTavern.getContext === 'function' ? root.SillyTavern.getContext() : null;
      const hostElement = c ? (document.getElementById('extensions_settings2') || document.getElementById('extensions_settings')) : null;
      if (!c || !hostElement) {
        if (++tries < 40) root.setTimeout(start, 250);
        return;
      }
      if (app) return;
      app = createApp(bridge(c));
      unmount = mountPanel(hostElement, app);
      const onChat = () => app.refresh();
      const onMessages = () => app.markSourcesChanged();
      const chatEvents = ['CHAT_CHANGED', 'CHAT_CREATED', 'GROUP_CHAT_CREATED'];
      const messageEvents = ['MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED',
        'MESSAGE_SWIPE_DELETED', 'MESSAGE_SENT', 'MESSAGE_RECEIVED'];
      const profileEvents = ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED',
        'CONNECTION_PROFILE_DELETED', 'CONNECTION_PROFILE_LOADED'];
      if (c.eventSource && typeof c.eventSource.on === 'function' && c.eventTypes) {
        for (const name of chatEvents) {
          const type = c.eventTypes[name];
          if (type != null) c.eventSource.on(type, onChat);
        }
        for (const name of messageEvents) {
          const type = c.eventTypes[name];
          if (type != null) c.eventSource.on(type, onMessages);
        }
        for (const name of profileEvents) {
          const type = c.eventTypes[name];
          if (type != null) c.eventSource.on(type, () => app.refreshProfiles());
        }
        const renamed = c.eventTypes.CHAT_RENAMED;
        if (renamed != null) c.eventSource.on(renamed, () => app.chatRenamed());
      }
      app.refresh();
      root.RoxieMemoryTrial = { createApp, version: VERSION, routeLocked: true, instance: app, mountPanel, unmount: () => unmount && unmount() };
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }

  const api = { createApp, mountPanel, bridge, version: VERSION, routeLocked: true, ROUTE_LOCKED };
  if (typeof module !== 'undefined' && module.exports) {
    try { api.adapter = require('./lib/adapter.js'); } catch (err) { /* browser */ }
    module.exports = api;
  }
  root.RoxieMemoryTrial = api;

  if (typeof document !== 'undefined') {
    boot().catch((err) => console.error('[roxie-memory] khởi động lỗi', err));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
