/* ==========================================================================
 * FieldPilot — app.js
 * State, rendering and interaction for the 4-step flow:
 *   1 Intake → 2 Plan → 3 Live re-plan → 4 Report
 * ========================================================================== */
(function () {
  'use strict';

  var C = window.FPCore;
  var SAMPLES = window.FP_SAMPLES;
  var LS_LLM = 'fp_llm_settings_v1';

  /* ------------------------------------------------------------------ *
   *  State
   * ------------------------------------------------------------------ */
  var state = {
    view: 'intake',
    rawMemo: '',
    maskedMemo: '',
    pii: { count: 0, hits: {} },
    tasks: [],
    engine: 'rule',
    start: { name: C.START_DEFAULT.name, lat: C.START_DEFAULT.lat, lng: C.START_DEFAULT.lng },
    departMin: 540,
    caseRef: '사건 외근',
    dateLabel: '2026-12-31 (목)',
    plan: null,
    live: null,
    lastReport: null
  };

  /* ------------------------------------------------------------------ *
   *  Small helpers
   * ------------------------------------------------------------------ */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 3200);
  }
  function confClass(c) { return c >= 0.9 ? 'high' : c >= 0.78 ? 'mid' : 'low'; }
  function matchFacilityName(name) {
    name = String(name || '').trim();
    for (var i = 0; i < C.FACILITIES.length; i++) {
      var f = C.FACILITIES[i];
      if (f.name === name || (f.aliases || []).indexOf(name) !== -1) return f;
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   *  View routing
   * ------------------------------------------------------------------ */
  function showView(name) {
    state.view = name;
    $$('.view').forEach(function (v) { v.hidden = (v.id !== 'view-' + name); });
    $$('#stepNav .step').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-nav') === name); });
    if (name === 'plan') renderPlan();
    if (name === 'live') renderLive();
    if (name === 'report') renderReport();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
  }

  /* ------------------------------------------------------------------ *
   *  STEP 1 — Intake
   * ------------------------------------------------------------------ */
  function piiText(m) {
    if (!m.count) return '<span class="pii-ok">PII 마스킹: 감지된 개인정보 없음</span>';
    var parts = Object.keys(m.hits).map(function (k) { return k + ' ' + m.hits[k] + '건'; }).join(' · ');
    return '<span class="pii-hit">PII 마스킹 ' + m.count + '건 적용</span> — ' + esc(parts);
  }

  function updateMaskedPreview() {
    var raw = $('#memoInput').value;
    var m = C.maskPII(raw);
    var pv = $('#maskedPreview');
    pv.hidden = false;
    pv.textContent = m.masked;
    $('#piiStatus').innerHTML = piiText(m);
    return m;
  }

  function invalidatePlan() {
    state.plan = null;
    state.live = null;
    state.lastReport = null;
  }

  function loadSample(key) {
    var s = SAMPLES[key];
    if (!s) return;
    $('#memoInput').value = s.text;
    $('#departTime').value = s.depart;
    state.departMin = C.toMin(s.depart);
    state.caseRef = s.caseRef;
    state.dateLabel = '2026-12-31 (목)';
    $('#maskedPreview').hidden = true;
    $('#piiStatus').textContent = 'PII 마스킹: 대기';
    state.tasks = [];
    invalidatePlan();
    renderTaskList();
    updateConfirmStatus();
    $$('.chip').forEach(function (c) { c.classList.toggle('active', c.getAttribute('data-sample') === key); });
    runExtract();
  }

  function loadLlmSettings() {
    try { return JSON.parse(localStorage.getItem(LS_LLM) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveLlmSettings(s) {
    try { localStorage.setItem(LS_LLM, JSON.stringify(s)); } catch (e) { /* ignore */ }
  }

  function runExtract() {
    var raw = $('#memoInput').value.trim();
    if (!raw) { toast('사건 메모를 입력하세요'); return; }
    var m = C.maskPII(raw);
    state.rawMemo = raw;
    state.maskedMemo = m.masked;
    state.pii = { count: m.count, hits: m.hits };
    $('#piiStatus').innerHTML = piiText(m);

    var settings = loadLlmSettings();
    var btn = $('#btnExtract');

    function finish(tasks, engine, note) {
      state.engine = engine;
      state.tasks = tasks.map(function (t) { t.confirmed = false; return t; });
      invalidatePlan();
      $('#enginePill').textContent = engine === 'llm'
        ? 'AI 추출 · ' + (settings.model || window.FPLLM.DEFAULT_MODEL)
        : '오프라인 규칙 엔진';
      renderTaskList();
      updateConfirmStatus();
      if (note) toast(note);
      if (!tasks.length) toast('추출된 과제가 없습니다 — 메모 형식을 확인하세요');
    }

    if (settings.useLlm && settings.apiKey && window.FPLLM) {
      btn.disabled = true;
      btn.textContent = 'AI 추출 중…';
      window.FPLLM.extract(m.masked, settings).then(function (tasks) {
        btn.disabled = false; btn.textContent = '① 과제 추출 →';
        finish(tasks, 'llm');
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '① 과제 추출 →';
        var res = C.parseMemo(m.masked);
        finish(res.tasks, 'rule', 'LLM 호출 실패(' + (err && err.message ? err.message : '오류') + ') → 오프라인 규칙 엔진으로 대체');
      });
    } else {
      var res = C.parseMemo(m.masked);
      finish(res.tasks, 'rule');
    }
  }

  function fieldConfChips(t) {
    var c = t.conf || {};
    var bits = [];
    if (c.facility != null) bits.push('기관 ' + Math.round(c.facility * 100) + '%');
    if (c.hours != null) bits.push('시간창 ' + Math.round(c.hours * 100) + '%');
    if (c.docs != null) bits.push('서류 ' + Math.round(c.docs * 100) + '%');
    if (c.lunch != null) bits.push('점심 ' + Math.round(c.lunch * 100) + '%');
    if (c.readyFrom != null) bits.push('준비시각 ' + Math.round(c.readyFrom * 100) + '%');
    return bits.map(function (b) { return '<span class="conf-chip">' + esc(b) + '</span>'; }).join('');
  }

  function taskCardHTML(t, i) {
    var lunch = t.lunch ? C.fmt(t.lunch[0]) + '–' + C.fmt(t.lunch[1]) : '없음/미확인';
    var docs = (t.documents || []).map(function (d) { return '<span class="doc-chip">' + esc(d) + '</span>'; }).join(' ') || '<span class="muted">서류 미상</span>';
    var rfv = t.readyFrom != null ? C.fmt(t.readyFrom) : '';
    var fee = t.fee != null ? t.fee.toLocaleString('ko-KR') + '원' : '미상';
    return '' +
      '<article class="task-card' + (t.confirmed ? ' confirmed' : '') + '" data-idx="' + i + '">' +
        '<div class="task-top">' +
          '<label class="confirm-check" title="확인 완료">' +
            '<input type="checkbox" data-confirm="' + i + '"' + (t.confirmed ? ' checked' : '') + '>' +
            '<span class="check-ui"></span>' +
          '</label>' +
          '<div class="task-main">' +
            '<div class="task-title-row">' +
              '<h3>' + esc(t.facility) + '</h3>' +
              '<span class="conf-badge ' + confClass(t.confidence) + '">신뢰도 ' + Math.round(t.confidence * 100) + '%</span>' +
              (t.priority === 'high' ? '<span class="tag warn">우선 처리</span>' : '') +
              (t.dayOffset > 0 ? '<span class="tag gray">내일 방문</span>' : '') +
              (t.extractedBy === 'llm' ? '<span class="tag blue">LLM</span>' : '') +
            '</div>' +
            '<p class="task-addr">' + esc(t.address || '주소 미확인') + '</p>' +
            '<div class="task-facts">' +
              '<span class="fact"><b>서류</b> ' + docs + '</span>' +
              '<span class="fact"><b>창구</b> ' + C.fmt(t.open) + '–' + C.fmt(t.close) + (t.lastStart != null ? ' <i>(접수 ~' + C.fmt(t.lastStart) + ')</i>' : '') + '</span>' +
              '<span class="fact"><b>점심</b> ' + lunch + '</span>' +
              (rfv ? '<span class="fact accent"><b>준비</b> ' + esc(t.docReady && t.docReady.doc ? t.docReady.doc : '서류') + ' ' + rfv + ' 이후</span>' : '') +
              '<span class="fact"><b>수수료</b> ' + fee + '</span>' +
              '<span class="fact"><b>처리</b> ' + (t.serviceMinutes || 20) + '분</span>' +
            '</div>' +
            '<div class="task-conf-row">' + fieldConfChips(t) + '</div>' +
            '<details class="task-edit">' +
              '<summary>값 직접 수정</summary>' +
              '<div class="edit-grid">' +
                '<label>기관 <input data-edit="facility" data-i="' + i + '" value="' + esc(t.facility) + '"></label>' +
                '<label>서류(쉼표 구분) <input data-edit="docs" data-i="' + i + '" value="' + esc((t.documents || []).join(', ')) + '"></label>' +
                '<label>개점 <input type="time" data-edit="open" data-i="' + i + '" value="' + C.fmt(t.open) + '"></label>' +
                '<label>폐점 <input type="time" data-edit="close" data-i="' + i + '" value="' + C.fmt(t.close) + '"></label>' +
                '<label>점심 시작 <input type="time" data-edit="lunchStart" data-i="' + i + '" value="' + (t.lunch ? C.fmt(t.lunch[0]) : '') + '"></label>' +
                '<label>점심 종료 <input type="time" data-edit="lunchEnd" data-i="' + i + '" value="' + (t.lunch ? C.fmt(t.lunch[1]) : '') + '"></label>' +
                '<label>준비 시각 <input type="time" data-edit="readyFrom" data-i="' + i + '"" value="' + rfv + '"></label>' +
                '<label>접수 마감 <input type="time" data-edit="lastStart" data-i="' + i + '" value="' + (t.lastStart != null ? C.fmt(t.lastStart) : '') + '"></label>' +
                '<label>처리(분) <input type="number" min="5" step="5" data-edit="serviceMinutes" data-i="' + i + '" value="' + (t.serviceMinutes || 20) + '"></label>' +
                '<label>우선순위 <select data-edit="priority" data-i="' + i + '"><option value="normal"' + (t.priority !== 'high' ? ' selected' : '') + '>일반</option><option value="high"' + (t.priority === 'high' ? ' selected' : '') + '>우선</option></select></label>' +
                '<label>수수료(원) <input type="number" min="0" step="500" data-edit="fee" data-i="' + i + '" value="' + (t.fee != null ? t.fee : '') + '"></label>' +
              '</div>' +
            '</details>' +
          '</div>' +
        '</div>' +
      '</article>';
  }

  function renderTaskList() {
    var list = $('#taskList');
    if (!state.tasks.length) {
      list.innerHTML = '<div class="empty-state"><div class="empty-icon" aria-hidden="true">📝</div>' +
        '<p>왼쪽에 메모를 붙여넣고 <strong>과제 추출</strong>을 누르면<br>기관·서류·시간창·우선순위를 구조화합니다.</p>' +
        '<p class="empty-sub">또는 위의 <strong>샘플 사건 메모</strong>를 눌러 바로 시연해 보세요.</p></div>';
      return;
    }
    list.innerHTML = state.tasks.map(taskCardHTML).join('');
  }

  function updateConfirmStatus() {
    var total = state.tasks.length;
    var confirmed = state.tasks.filter(function (t) { return t.confirmed; }).length;
    $('#taskCount').textContent = total;
    $('#confirmStatus').textContent = '확인된 과제 ' + confirmed + ' / ' + total + '건';
    $('#btnGoPlan').disabled = !(total > 0 && confirmed === total);
    $('#btnConfirmAll').disabled = total === 0 || confirmed === total;
  }

  function applyEdit(idx, field, value) {
    var t = state.tasks[idx];
    if (!t) return;
    if (field === 'facility') {
      var nm = value.trim();
      if (!nm) return;
      t.facility = nm;
      var f = matchFacilityName(nm);
      if (f) {
        t.address = f.address; t.lat = f.lat; t.lng = f.lng; t.known = true;
        t.open = f.open; t.close = f.close;
        t.lunch = f.lunch ? f.lunch.slice() : null;
        t.lastStart = f.lastStart != null ? f.lastStart : null;
        if (t.fee == null) t.fee = f.fee;
      }
    } else if (field === 'docs') {
      t.documents = String(value).split(/[,，·]/).map(function (s) { return s.trim(); }).filter(Boolean);
    } else if (field === 'open') {
      var o = C.toMin(value); if (o != null) t.open = o;
    } else if (field === 'close') {
      var c = C.toMin(value); if (c != null) t.close = c;
    } else if (field === 'lunchStart' || field === 'lunchEnd') {
      var ls = field === 'lunchStart' ? C.toMin(value) : (t.lunch ? t.lunch[0] : null);
      var le = field === 'lunchEnd' ? C.toMin(value) : (t.lunch ? t.lunch[1] : null);
      t.lunch = (ls != null && le != null) ? [ls, le] : null;
    } else if (field === 'readyFrom') {
      t.readyFrom = C.toMin(value);
      if (t.readyFrom != null) {
        var d = t.docReady && t.docReady.doc ? t.docReady.doc : (t.documents[t.documents.length - 1] || null);
        t.docReady = { doc: d, time: t.readyFrom };
      } else { t.docReady = null; }
    } else if (field === 'lastStart') {
      t.lastStart = C.toMin(value);
    } else if (field === 'serviceMinutes') {
      t.serviceMinutes = Math.max(5, parseInt(value, 10) || 20);
    } else if (field === 'priority') {
      t.priority = value === 'high' ? 'high' : 'normal';
    } else if (field === 'fee') {
      t.fee = value === '' ? null : Number(value);
    }
    // human-edited values are treated as fully confirmed
    t.confidence = 1;
    t.conf = { facility: 1, hours: 1, docs: 1, lunch: 1 };
    invalidatePlan();
    renderTaskList();
    updateConfirmStatus();
  }

  function bindIntake() {
    var memo = $('#memoInput');
    memo.addEventListener('input', function () {
      $('#piiStatus').textContent = 'PII 마스킹: 대기 (과제 추출 시 적용)';
      $('#maskedPreview').hidden = true;
    });
    $('#btnMaskPreview').addEventListener('click', function () {
      if (!memo.value.trim()) { toast('먼저 사건 메모를 입력하세요'); return; }
      updateMaskedPreview();
    });
    $('#btnExtract').addEventListener('click', runExtract);

    $$('.chip[data-sample]').forEach(function (chip) {
      chip.addEventListener('click', function () { loadSample(chip.getAttribute('data-sample')); });
    });

    $('#taskList').addEventListener('change', function (e) {
      var el = e.target;
      if (el.matches('[data-confirm]')) {
        var i = parseInt(el.getAttribute('data-confirm'), 10);
        state.tasks[i].confirmed = el.checked;
        var card = el.closest('.task-card');
        if (card) card.classList.toggle('confirmed', el.checked);
        invalidatePlan();
        updateConfirmStatus();
      } else if (el.matches('[data-edit]')) {
        applyEdit(parseInt(el.getAttribute('data-i'), 10), el.getAttribute('data-edit'), el.value);
      }
    });

    $('#btnConfirmAll').addEventListener('click', function () {
      state.tasks.forEach(function (t) { t.confirmed = true; });
      renderTaskList();
      updateConfirmStatus();
      toast('모든 과제를 확인했습니다');
    });

    $('#btnGoPlan').addEventListener('click', function () {
      var d = C.toMin($('#departTime').value);
      state.departMin = d != null ? d : 540;
      if (computePlan()) showView('plan');
    });
  }

  /* ------------------------------------------------------------------ *
   *  STEP 2 — Plan
   * ------------------------------------------------------------------ */
  function computePlan() {
    var confirmed = state.tasks.filter(function (t) { return t.confirmed; });
    if (!confirmed.length) { toast('확인된 과제가 없습니다'); return false; }
    var res = C.optimize(confirmed, state.start, state.departMin, { returnToStart: true, returnTo: state.start });
    state.plan = res;
    state.live = null;
    state.lastReport = null;
    return true;
  }

  function renderMetrics(plan) {
    var m = plan.metrics;
    var uns = plan.unscheduled.length;
    var cards = [
      { label: '방문 가능', value: m.stops + ' / ' + m.candidates + '곳', sub: '일정 제외 ' + uns + '곳' },
      { label: '총 소요', value: C.fmtDur(m.totalSpanMin), sub: C.fmt(m.departMin) + ' 출발 → ' + C.fmt(m.returnMin) + ' 복귀' },
      { label: '창구 마감 위반', value: m.violations + '건', sub: '점심·접수 마감·준비 시각 반영', good: true },
      { label: '총 대기', value: C.fmtDur(m.totalWaitMin), sub: '준비 시각·점심 대기 포함' },
      { label: '총 주행', value: m.totalKm + ' km', sub: '차량 · ' + C.fmtDur(m.totalTravelMin) + ' (오프라인 추정)' },
      { label: '계산 시간', value: m.planMs + ' ms', sub: plan.nodes.toLocaleString('ko-KR') + '회 탐색 · 완전탐색 최적화' }
    ];
    $('#planMetrics').innerHTML = cards.map(function (c) {
      return '<div class="metric-card' + (c.good ? ' good' : '') + '"><span class="metric-label">' + esc(c.label) + '</span>' +
        '<strong class="metric-value">' + esc(c.value) + '</strong><span class="metric-sub">' + esc(c.sub) + '</span></div>';
    }).join('');
  }

  function timelineCardHTML(v, compact) {
    var t = v.task || {};
    var statusCls = v.status || 'planned';
    var badge = statusCls === 'done' ? '✓' : statusCls === 'skipped' ? '✕' : v.order;
    var statusTxt = statusCls === 'done' ? '방문 완료' : statusCls === 'skipped' ? '미방문' : '예정';
    var bits = [];
    if (t.open != null) bits.push('창구 ' + C.fmt(t.open) + '–' + C.fmt(t.close));
    if (t.lastStart != null) bits.push('접수 ~' + C.fmt(t.lastStart));
    if (t.lunch) bits.push('점심 ' + C.fmt(t.lunch[0]) + '–' + C.fmt(t.lunch[1]));
    if (t.readyFrom != null) bits.push((t.docReady && t.docReady.doc ? t.docReady.doc : '서류') + ' ' + C.fmt(t.readyFrom) + ' 이후');
    var note = (v.status === 'skipped' && v.note) ? '<p class="tl-note">' + esc(v.note) + '</p>' : '';
    return '' +
      '<article class="tl-card status-' + statusCls + (v.replanned ? ' replanned' : '') + (compact ? ' compact-card' : '') + '">' +
        '<div class="tl-badge">' + badge + '</div>' +
        '<div class="tl-body">' +
          '<div class="tl-head">' +
            '<h3>' + esc(v.facility) + '</h3>' +
            '<div class="tl-head-right">' +
              (v.replanned ? '<span class="tag blue">재계획</span>' : '') +
              '<span class="status-pill ' + statusCls + '">' + statusTxt + '</span>' +
              '<span class="tl-time">' + C.fmt(v.start) + '–' + C.fmt(v.depart) + '</span>' +
            '</div>' +
          '</div>' +
          '<p class="tl-meta">' + esc(v.address || '주소 미확인') + ' · 도착 ' + C.fmt(v.arrival) + ' · 이동 ' + v.travelMin + '분' +
            (v.waitMin ? ' · 대기 ' + v.waitMin + '분' : '') + ' · 처리 ' + (t.serviceMinutes || 20) + '분' +
            (v.status === 'done' && v.fee != null ? ' · 수수료 ' + Number(v.fee).toLocaleString('ko-KR') + '원' : '') + '</p>' +
          '<p class="tl-why"><span>왜?</span> ' + esc(v.reason || '') + '</p>' +
          note +
          '<p class="tl-windows">' + esc(bits.join(' · ')) + '</p>' +
        '</div>' +
      '</article>';
  }

  function renderPlanTimeline(plan) {
    var html = '<div class="tl-row tl-start"><span class="tl-pin start"></span>' +
      '<div class="tl-row-body"><strong>' + esc(state.start.name) + '</strong> 출발 <span class="tl-strong">' + C.fmt(plan.metrics.departMin) + '</span></div></div>';
    if (!plan.visits.length) {
      html += '<div class="empty-state"><p>오늘 배치 가능한 방문이 없습니다.<br>왼쪽의 <strong>대안 제안</strong>을 확인하세요.</p></div>';
    } else {
      plan.visits.forEach(function (v) { html += timelineCardHTML(v, false); });
      html += '<div class="tl-row tl-return"><span class="tl-pin return"></span>' +
        '<div class="tl-row-body"><strong>' + esc(state.start.name) + '</strong> 복귀 예상 <span class="tl-strong">' + C.fmt(plan.metrics.returnMin) + '</span>' +
        ' <span class="muted">(마지막 기관에서 ' + plan.metrics.returnFromLastMin + '분)</span></div></div>';
    }
    $('#planTimeline').innerHTML = html;
  }

  function renderUnscheduled(el, list) {
    if (!list || !list.length) { el.innerHTML = ''; return; }
    var codeLabel = { tomorrow: '내일 방문', window: '시간창 초과', closed: '창구 닫힘', 'not-ready': '서류 미준비', queue: '대기 초과' };
    el.innerHTML = '<div class="uns-head"><h3>일정 제외 &amp; 대안 제안 <span class="count-badge warn">' + list.length + '</span></h3></div>' +
      '<div class="uns-list">' + list.map(function (u) {
        return '<div class="uns-item">' +
          '<div class="uns-top"><strong>' + esc(u.task.facility) + '</strong><span class="tag gray">' + esc(codeLabel[u.code] || '일정 제외') + '</span></div>' +
          '<p class="uns-reason">' + esc(u.reason) + '</p>' +
          '<ul>' + u.suggestions.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul>' +
        '</div>';
      }).join('') + '</div>';
  }

  function renderPlan() {
    var plan = state.plan;
    if (!plan) {
      $('#planMetrics').innerHTML = '';
      $('#planMap').innerHTML = '<div class="map-empty">아직 계산된 일정이 없습니다.</div>';
      $('#planUnscheduled').innerHTML = '';
      $('#planTimeline').innerHTML = '<div class="empty-state"><p>먼저 <strong>메모 정리</strong>에서 과제를 추출·확인한 뒤<br><strong>일정 계산</strong>을 눌러 주세요.</p>' +
        '<button type="button" class="ghost-btn" data-go="intake">① 메모 정리로 가기</button></div>';
      $('#btnStartLive').disabled = true;
      return;
    }
    $('#departTime').value = C.fmt(plan.metrics.departMin);
    renderMetrics(plan);
    renderMap($('#planMap'), { visits: plan.visits, mode: 'plan' });
    renderUnscheduled($('#planUnscheduled'), plan.unscheduled);
    renderPlanTimeline(plan);
    $('#btnStartLive').disabled = plan.visits.length === 0;
  }

  function bindPlan() {
    function recalcFromInput() {
      var d = C.toMin($('#departTime').value);
      if (d == null) { toast('출발 시각을 확인하세요'); return; }
      state.departMin = d;
      if (computePlan()) renderPlan();
    }
    $('#btnReplan2').addEventListener('click', recalcFromInput);
    $('#departTime').addEventListener('change', recalcFromInput);
    $('#btnStartLive').addEventListener('click', function () {
      if (!state.plan) return;
      state.live = { events: [], undo: [] };
      showView('live');
    });
  }

  /* ------------------------------------------------------------------ *
   *  SVG schematic map (offline, no tiles or API keys)
   * ------------------------------------------------------------------ */
  function renderMap(container, opts) {
    if (!container) return;
    opts = opts || {};
    var visits = opts.visits || [];
    var currentIdx = opts.currentIdx != null ? opts.currentIdx : -1;
    var office = state.start;
    var W = 760, H = 430, pad = 58;

    var nodes = [{ lat: office.lat, lng: office.lng }];
    visits.forEach(function (v) { if (v.lat != null) nodes.push({ lat: v.lat, lng: v.lng }); });

    var lats = nodes.map(function (p) { return p.lat; });
    var lngs = nodes.map(function (p) { return p.lng; });
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var minLng = Math.min.apply(null, lngs), maxLng = Math.max.apply(null, lngs);
    var lat0 = (minLat + maxLat) / 2 * Math.PI / 180;
    var kx = Math.cos(lat0) * 111.32, ky = 110.57;
    var xs = nodes.map(function (p) { return p.lng * kx; });
    var ys = nodes.map(function (p) { return p.lat * ky; });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    var spanX = Math.max(maxX - minX, 2.2), spanY = Math.max(maxY - minY, 2.2);
    var scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    var spareX = (W - 2 * pad) - spanX * scale, spareY = (H - 2 * pad) - spanY * scale;
    function proj(lat, lng) {
      return {
        x: pad + spareX / 2 + (lng * kx - minX) * scale,
        y: pad + spareY / 2 + (maxY - lat * ky) * scale
      };
    }

    var route = [proj(office.lat, office.lng)];
    visits.forEach(function (v) { if (v.lat != null) route.push({ x: proj(v.lat, v.lng).x, y: proj(v.lat, v.lng).y, v: v }); });
    var routeD = route.map(function (p, i) { return (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1); }).join(' ');
    var lastPt = route[route.length - 1];
    var officePt = route[0];
    var returnD = route.length > 1 ? 'M' + lastPt.x.toFixed(1) + ' ' + lastPt.y.toFixed(1) + ' L' + officePt.x.toFixed(1) + ' ' + officePt.y.toFixed(1) : '';

    var svg = [];
    svg.push('<svg viewBox="0 0 ' + W + ' ' + H + '" class="map-svg" role="img" aria-label="방문 동선 도식 지도">');
    svg.push('<defs>' +
      '<linearGradient id="fpMapBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef4ff"/><stop offset="1" stop-color="#f8fafc"/></linearGradient>' +
      '<pattern id="fpDots" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="#cbd5e1"/></pattern>' +
      '</defs>');
    svg.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="18" fill="url(#fpMapBg)"/>');
    svg.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="18" fill="url(#fpDots)" opacity=".65"/>');
    svg.push('<text x="18" y="28" class="map-caption">광주 · 도식 지도 (오프라인 추정)</text>');

    if (route.length > 1) {
      svg.push('<path d="' + routeD + '" fill="none" stroke="#93c5fd" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>');
      svg.push('<path d="' + routeD + '" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity=".85"/>');
      svg.push('<path d="' + returnD + '" fill="none" stroke="#94a3b8" stroke-width="2.2" stroke-dasharray="4 7" stroke-linecap="round"/>');
    }

    var SHORT = {
      '전남대학교병원': '전남대병원', '조선대학교병원': '조선대병원', '광주보훈병원': '보훈병원',
      '광주기독병원': '기독병원', '광주현대병원': '현대병원', '메디필마취통증의학과': '메디필의원',
      '선운우리정형외과': '선운우리', '에이치메디컬의원': '에이치메디컬', '베스트이비인후과': '베스트이비인후과'
    };
    function shortName(n) { return SHORT[n] || n; }

    var visitPts = visits.map(function (v) { return v.lat != null ? proj(v.lat, v.lng) : null; });
    var placed = [];
    // reserve marker boxes first so labels never sit on top of a marker
    placed.push({ x: officePt.x - 15, y: officePt.y - 15, w: 30, h: 30 });
    visitPts.forEach(function (p) { if (p) placed.push({ x: p.x - 16, y: p.y - 16, w: 32, h: 32 }); });

    function placeLabel(cx, cy, text, fill, bold) {
      var w = text.length * 11.5 + 14, h = 20;
      var cands = [
        { x: cx + 20, y: cy - 10 }, { x: cx - 20 - w, y: cy - 10 },
        { x: cx - w / 2, y: cy + 22 }, { x: cx - w / 2, y: cy - 22 - h },
        { x: cx + 14, y: cy + 18 }, { x: cx - 14 - w, y: cy + 18 },
        { x: cx + 24, y: cy - 28 }, { x: cx - 24 - w, y: cy + 26 }
      ];
      var pick = null;
      for (var i = 0; i < cands.length; i++) {
        var r = { x: cands[i].x, y: cands[i].y, w: w, h: h };
        if (r.x < 4 || r.y < 4 || r.x + w > W - 4 || r.y + h > H - 4) continue;
        var hit = placed.some(function (p) { return !(r.x + w < p.x || p.x + p.w < r.x || r.y + h < p.y || p.y + p.h < r.y); });
        if (!hit) { pick = r; break; }
      }
      if (!pick) { pick = { x: Math.min(W - w - 4, cx + 18), y: Math.max(4, cy - 12), w: w, h: h }; }
      placed.push(pick);
      return '<g class="map-label"><rect x="' + pick.x.toFixed(1) + '" y="' + pick.y.toFixed(1) + '" width="' + w + '" height="' + h + '" rx="6" fill="#ffffff" fill-opacity=".92" stroke="#dbe4f0"/>' +
        '<text x="' + (pick.x + 7).toFixed(1) + '" y="' + (pick.y + 14).toFixed(1) + '" font-size="11.5" font-weight="' + (bold ? 700 : 600) + '" fill="' + fill + '">' + esc(text) + '</text></g>';
    }

    // office marker
    svg.push('<g class="map-office"><rect x="' + (officePt.x - 12).toFixed(1) + '" y="' + (officePt.y - 12).toFixed(1) + '" width="24" height="24" rx="7" fill="#0f172a" stroke="#fff" stroke-width="2.5"/>' +
      '<path d="M' + (officePt.x - 5).toFixed(1) + ' ' + (officePt.y + 1).toFixed(1) + ' L' + officePt.x.toFixed(1) + ' ' + (officePt.y - 5).toFixed(1) + ' L' + (officePt.x + 5).toFixed(1) + ' ' + (officePt.y + 1).toFixed(1) + '" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<rect x="' + (officePt.x - 2.2).toFixed(1) + '" y="' + (officePt.y + 1).toFixed(1) + '" width="4.4" height="4.4" fill="#fff"/></g>');

    // visit markers
    visits.forEach(function (v, i) {
      if (v.lat == null) return;
      var p = visitPts[i];
      var color = v.status === 'done' ? '#059669' : v.status === 'skipped' ? '#94a3b8' : '#2563eb';
      if (i === currentIdx) {
        svg.push('<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="20.5" fill="none" stroke="#f59e0b" stroke-width="3.5"><animate attributeName="r" values="19;22;19" dur="1.8s" repeatCount="indefinite"/></circle>');
      }
      svg.push('<g class="map-stop status-' + v.status + '">' +
        '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="14" fill="' + color + '" stroke="#ffffff" stroke-width="2.5"/>' +
        '<text x="' + p.x.toFixed(1) + '" y="' + (p.y + 4.5).toFixed(1) + '" text-anchor="middle" font-size="12.5" font-weight="800" fill="#ffffff">' + (v.status === 'done' ? '✓' : v.status === 'skipped' ? '✕' : v.order) + '</text>' +
        '</g>');
    });

    // labels after all markers so collision checks know every marker box
    svg.push(placeLabel(officePt.x, officePt.y, state.start.name, '#0f172a', true));
    visits.forEach(function (v, i) {
      if (v.lat == null || !visitPts[i]) return;
      svg.push(placeLabel(visitPts[i].x, visitPts[i].y, v.order + '. ' + shortName(v.facility), v.status === 'skipped' ? '#64748b' : '#0f172a', false));
    });

    svg.push('</svg>');
    container.innerHTML = svg.join('');
  }

  /* ------------------------------------------------------------------ *
   *  STEP 3 — Live re-plan
   * ------------------------------------------------------------------ */
  function firstPlannedIndex() {
    if (!state.plan) return -1;
    for (var i = 0; i < state.plan.visits.length; i++) {
      if (state.plan.visits[i].status === 'planned') return i;
    }
    return -1;
  }

  function pushUndo() {
    if (!state.live) state.live = { events: [], undo: [] };
    state.live.undo.push(JSON.stringify({
      visits: state.plan.visits,
      unscheduled: state.plan.unscheduled,
      metrics: state.plan.metrics,
      events: state.live.events
    }));
    if (state.live.undo.length > 25) state.live.undo.shift();
  }

  function logEvent(time, type, typeLabel, text) {
    if (!state.live) state.live = { events: [], undo: [] };
    state.live.events.push({ time: Math.round(time), type: type, typeLabel: typeLabel, text: text });
  }

  function recalcMetrics() {
    var visits = state.plan.visits;
    var km = 0, travel = 0, wait = 0;
    visits.forEach(function (v) { km += v.travelKm || 0; travel += v.travelMin || 0; wait += v.waitMin || 0; });
    var back = visits.length ? C.travelInfo(visits[visits.length - 1], state.start) : { km: 0, min: 0 };
    var m = state.plan.metrics;
    m.totalKm = Math.round((km + back.km) * 10) / 10;
    m.totalTravelMin = travel + back.min;
    m.totalWaitMin = wait;
    m.returnMin = visits.length ? visits[visits.length - 1].depart + back.min : m.departMin;
    m.totalSpanMin = m.returnMin - m.departMin;
  }

  function replanAfter(processed, restTasks, loc, time) {
    if (restTasks.length) {
      var res = C.replanRemaining(restTasks, loc, time, state.start);
      res.visits.forEach(function (v) { v.replanned = true; });
      state.plan.visits = processed.concat(res.visits);
      res.unscheduled.forEach(function (u) { state.plan.unscheduled.push(u); });
    } else {
      state.plan.visits = processed;
    }
    state.plan.visits.forEach(function (v, i) { v.order = i + 1; });
    recalcMetrics();
  }

  function liveComplete() {
    if (!state.plan) return;
    var idx = firstPlannedIndex();
    if (idx < 0) return;
    pushUndo();
    var v = state.plan.visits[idx];
    var checks = $$('#liveCurrent [data-doc-check]');
    v.docsCollected = (v.task.documents || []).map(function (_, di) {
      var el = checks[di];
      return el ? el.checked : true;
    });
    var feeEl = $('#liveFee');
    if (feeEl) v.fee = Number(feeEl.value) || 0;
    v.status = 'done';
    v.note = '';
    var docs = v.task.documents || [];
    var got = docs.filter(function (_, di) { return v.docsCollected[di]; });
    var miss = docs.filter(function (_, di) { return !v.docsCollected[di]; });
    logEvent(v.depart, 'done', '완료', v.facility + ' — ' + (got.join(', ') || '수령 없음') +
      (miss.length ? ' / 미수령: ' + miss.join(', ') : '') + (v.fee ? ' (수수료 ' + Number(v.fee).toLocaleString('ko-KR') + '원)' : ''));
    renderLive();
  }

  function liveDisrupt(type) {
    if (!state.plan) return;
    var idx = firstPlannedIndex();
    if (idx < 0) return;
    pushUndo();
    var visits = state.plan.visits;
    var v = visits[idx];
    var t = v.task;
    var now = v.arrival;
    var loc = { name: v.facility, lat: v.lat, lng: v.lng };
    var processed = visits.slice(0, idx + 1);
    var restTasks = visits.slice(idx + 1).map(function (x) { return x.task; });

    if (type === 'queue') {
      var q = C.applyQueueDelay(v, 20);
      if (q.feasible) {
        var add = q.start - v.start;
        v.start = q.start; v.depart = q.depart; v.waitMin = q.waitMin; v.waitReason = q.waitReason;
        v.delayMin = (v.delayMin || 0) + 20;
        v.status = 'done';
        v.docsCollected = (t.documents || []).map(function () { return true; });
        v.fee = t.fee != null ? t.fee : 0;
        logEvent(q.start, 'delay', '대기', v.facility + ' — 대기 20분 추가 → ' + C.fmt(q.start) + ' 처리 완료 (+' + add + '분) · 남은 일정 재계산');
        replanAfter(processed, restTasks, loc, v.depart);
      } else {
        v.status = 'skipped';
        v.disruption = { type: 'queue', label: '대기 20분으로 마감 초과' };
        v.note = '대기 20분으로 창구 마감 초과';
        v.reason = '대기 20분 추가 → 창구 마감 초과로 일정 제외';
        logEvent(now + 20, 'alert', '돌발', v.facility + ' — 대기 20분으로 창구 마감 초과 → 일정 제외 · 남은 일정 재계산');
        state.plan.unscheduled.push(C.suggestionFor(t, 'queue'));
        replanAfter(processed, restTasks, loc, now + 20);
      }
    } else if (type === 'closed') {
      v.status = 'skipped';
      v.disruption = { type: 'closed', label: '창구 닫힘' };
      v.note = '창구 닫힘';
      v.reason = '현장 확인 결과 창구 닫힘 → 일정 제외';
      logEvent(now + 10, 'alert', '돌발', v.facility + ' — 창구 닫힘 확인(10분 소요) → 일정 제외 · 남은 일정 재계산');
      state.plan.unscheduled.push(C.suggestionFor(t, 'closed'));
      replanAfter(processed, restTasks, loc, now + 10);
    } else if (type === 'not-ready') {
      v.status = 'skipped';
      v.disruption = { type: 'not-ready', label: '서류 미준비' };
      v.note = '서류 미준비 — 재수령 대기';
      var newReady = Math.ceil((now + 45) / 5) * 5;
      var t2 = clone(t);
      t2.readyFrom = Math.max(t2.readyFrom || 0, newReady);
      t2.docReady = { doc: (t.docReady && t.docReady.doc) || (t.documents && t.documents[0]) || '서류', time: t2.readyFrom };
      v.reason = '서류 미준비 → ' + C.fmt(t2.readyFrom) + ' 이후 재수령 가능으로 조정(재계획에 재포함)';
      logEvent(now + 10, 'alert', '돌발', v.facility + ' — 서류 미준비 → ' + C.fmt(t2.readyFrom) + ' 이후 재수령으로 조정 · 남은 일정 재계산');
      replanAfter(processed, restTasks.concat([t2]), loc, now + 10);
    }
    renderLive();
  }

  function undoLive() {
    if (!state.live || !state.live.undo.length) { toast('되돌릴 작업이 없습니다'); return; }
    var snap = JSON.parse(state.live.undo.pop());
    state.plan.visits = snap.visits;
    state.plan.unscheduled = snap.unscheduled;
    state.plan.metrics = snap.metrics;
    state.live.events = snap.events;
    renderLive();
  }

  function currentCardHTML(v, idx) {
    var t = v.task || {};
    var docs = t.documents || [];
    var docsHtml = docs.map(function (d, di) {
      return '<label class="doc-check"><input type="checkbox" data-doc-check="' + di + '" checked><span>' + esc(d) + '</span></label>';
    }).join('');
    var lunchTxt = t.lunch ? C.fmt(t.lunch[0]) + '–' + C.fmt(t.lunch[1]) : '없음';
    return '' +
      '<div class="current-card">' +
        '<div class="current-head">' +
          '<span class="current-tag">▶ 지금 처리할 곳 · ' + (idx + 1) + '번째</span>' +
          '<span class="status-pill planned">예정</span>' +
        '</div>' +
        '<h2>' + esc(v.facility) + '</h2>' +
        '<p class="cur-addr">' + esc(v.address || '주소 미확인') + '</p>' +
        '<div class="cur-facts">' +
          '<div><span>도착</span><b>' + C.fmt(v.arrival) + '</b></div>' +
          '<div><span>처리</span><b>' + C.fmt(v.start) + '–' + C.fmt(v.depart) + '</b></div>' +
          '<div><span>창구</span><b>' + C.fmt(t.open) + '–' + C.fmt(t.close) + '</b></div>' +
          '<div><span>점심</span><b>' + lunchTxt + '</b></div>' +
        '</div>' +
        '<p class="tl-why"><span>왜?</span> ' + esc(v.reason || '') + '</p>' +
        '<div class="cur-docs">' +
          '<span class="cur-doc-label">수령 서류 확인 <small>(체크 해제 = 미수령)</small></span>' +
          '<div class="doc-checks">' + docsHtml + '</div>' +
        '</div>' +
        '<div class="cur-fee"><label>수수료 <input type="number" id="liveFee" min="0" step="500" value="' + (v.fee != null ? v.fee : 0) + '"> 원</label></div>' +
        '<div class="cur-actions">' +
          '<button type="button" class="primary-btn big" data-live="done">✓ 정상 처리</button>' +
          '<button type="button" class="warn-btn" data-live="queue">⏱ 대기 김 (+20분)</button>' +
          '<button type="button" class="danger-btn" data-live="closed">✕ 창구 닫힘</button>' +
          '<button type="button" class="danger-btn" data-live="not-ready">📄 서류 미준비</button>' +
        '</div>' +
      '</div>';
  }

  function doneCardHTML(done, skipped, unsched) {
    return '<div class="done-card">' +
      '<div class="done-mark">✓</div>' +
      '<h2>오늘 현장 일정 처리 완료</h2>' +
      '<p>방문 완료 <b>' + done + '</b>곳 · 미방문 <b>' + skipped + '</b>곳 · 일정 제외 <b>' + unsched + '</b>곳</p>' +
      '<div class="done-actions">' +
        '<button type="button" class="primary-btn big" data-go="report">④ 보고서 만들기 →</button>' +
        '<button type="button" class="ghost-btn" data-go="plan">일정 화면 보기</button>' +
      '</div>' +
    '</div>';
  }

  function miniTimelineHTML(v) {
    return '<div class="mini-card' + (v.replanned ? ' replanned' : '') + '">' +
      '<span class="mini-num">' + v.order + '</span>' +
      '<div class="mini-body"><strong>' + esc(v.facility) + '</strong>' +
      '<span class="mini-meta">' + C.fmt(v.start) + '–' + C.fmt(v.depart) + ' · 이동 ' + v.travelMin + '분' + (v.waitMin ? ' · 대기 ' + v.waitMin + '분' : '') +
      (v.replanned ? ' · <i class="re-badge">재계획</i>' : '') + '</span>' +
      '<p>' + esc(v.reason || '') + '</p></div>' +
      '<span class="status-pill planned">예정</span>' +
    '</div>';
  }

  function renderLive() {
    var plan = state.plan;
    if (!plan) {
      $('#liveMap').innerHTML = '<div class="map-empty">아직 계산된 일정이 없습니다.</div>';
      $('#liveCurrent').innerHTML = '<div class="empty-state"><p>먼저 <strong>일정</strong> 단계에서 경로를 계산하세요.</p>' +
        '<button type="button" class="ghost-btn" data-go="intake">① 메모 정리로 가기</button></div>';
      $('#liveUpcoming').innerHTML = '';
      $('#liveLog').innerHTML = '<li class="log-empty">기록 없음</li>';
      $('#liveSummaryHint').textContent = '';
      return;
    }
    if (!state.live) state.live = { events: [], undo: [] };
    var visits = plan.visits;
    var idx = firstPlannedIndex();
    var done = visits.filter(function (v) { return v.status === 'done'; }).length;
    var skipped = visits.filter(function (v) { return v.status === 'skipped'; }).length;
    var remaining = idx < 0 ? 0 : visits.slice(idx).filter(function (v) { return v.status === 'planned'; }).length;
    $('#liveSummaryHint').textContent = '완료 ' + done + ' · 미방문 ' + skipped + ' · 남은 일정 ' + remaining + '곳';

    renderMap($('#liveMap'), { visits: visits, currentIdx: idx, mode: 'live' });

    if (idx >= 0) {
      $('#liveCurrent').innerHTML = currentCardHTML(visits[idx], idx);
    } else {
      $('#liveCurrent').innerHTML = doneCardHTML(done, skipped, plan.unscheduled.length);
    }

    var upcoming = idx >= 0 ? visits.slice(idx + 1).filter(function (v) { return v.status === 'planned'; }) : [];
    $('#liveUpcoming').innerHTML = upcoming.length
      ? upcoming.map(miniTimelineHTML).join('')
      : '<div class="upcoming-empty">' + (idx >= 0 ? '현재 기관이 마지막 일정입니다.' : '남은 일정이 없습니다.') + '</div>';

    var log = state.live.events;
    $('#liveLog').innerHTML = log.length
      ? log.slice().reverse().map(function (e) {
          return '<li class="log-item log-' + e.type + '"><span class="log-time">' + C.fmt(e.time) + '</span>' +
            '<span class="log-type">' + esc(e.typeLabel || e.type) + '</span><span class="log-text">' + esc(e.text) + '</span></li>';
        }).join('')
      : '<li class="log-empty">아직 돌발 상황이 없습니다. 위 버튼으로 시연해 보세요.</li>';
  }

  function bindLive() {
    $('#liveCurrent').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-live]');
      if (!btn) return;
      var type = btn.getAttribute('data-live');
      if (type === 'done') liveComplete();
      else liveDisrupt(type);
    });
    $('#btnUndoLive').addEventListener('click', undoLive);
  }

  /* ------------------------------------------------------------------ *
   *  STEP 4 — Report
   * ------------------------------------------------------------------ */
  function reportInput() {
    return {
      visits: state.plan ? state.plan.visits : [],
      unscheduled: state.plan ? state.plan.unscheduled : [],
      metrics: state.plan ? state.plan.metrics : null,
      events: state.live ? state.live.events : [],
      meta: {
        caseRef: state.caseRef,
        dateLabel: state.dateLabel,
        preparedBy: '신비 · FieldPilot',
        engine: state.engine === 'llm' ? 'LLM + 스키마 검증' : '오프라인 규칙 엔진',
        piiCount: state.pii.count
      }
    };
  }

  function reportHTML(rep) {
    var s = rep.summary;
    var now = new Date();
    var stamp = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    var m = state.plan.metrics;
    var nothingYet = s.doneCount === 0 && s.skippedCount === 0;

    var metricCards = [
      { l: '방문 완료', v: s.doneCount + ' / ' + s.totalVisits + '곳', sub: '미방문 ' + s.skippedCount + '곳' },
      { l: '수령 서류', v: s.docsCollected + '건', sub: '미수령 ' + s.docsMissing + '건' },
      { l: '수수료 합계', v: s.feesTotal.toLocaleString('ko-KR') + '원', sub: '방문 완료 기준' },
      { l: '총 주행', v: (m.totalKm != null ? m.totalKm : '—') + ' km', sub: C.fmtDur(m.totalTravelMin) },
      { l: '총 소요', v: C.fmtDur(m.totalSpanMin), sub: C.fmt(m.departMin) + ' → ' + C.fmt(m.returnMin) },
      { l: '돌발 이벤트', v: s.events + '건', sub: '재계획 기록 포함' }
    ];

    var rowsHtml = rep.rows.map(function (r) {
      var cls = 'row-' + r.status;
      var collected = r.status === 'done' ? (r.collected.length ? esc(r.collected.join(', ')) : '—') : '—';
      var missing = r.status === 'done' ? (r.missing.length ? r.missing.map(function (d) { return '<span class="miss">' + esc(d) + '</span>'; }).join(', ') : '없음') : '—';
      var fee = r.fee != null ? r.fee.toLocaleString('ko-KR') + '원' : '—';
      var note = [r.note, r.replanned ? '재계획 반영' : ''].filter(Boolean).join(' · ');
      return '<tr class="' + cls + '">' +
        '<td class="c">' + r.seq + '</td>' +
        '<td><strong>' + esc(r.facility) + '</strong><small>' + esc(r.address || '') + '</small></td>' +
        '<td class="nowrap">' + C.fmt(r.arrival) + '–' + C.fmt(r.depart) + '</td>' +
        '<td><span class="status-pill ' + r.status + '">' + esc(r.statusText) + '</span></td>' +
        '<td>' + collected + '</td>' +
        '<td>' + missing + '</td>' +
        '<td class="num">' + fee + '</td>' +
        '<td>' + esc(note || '—') + '</td>' +
      '</tr>';
    }).join('');

    var nextHtml = rep.nextActions.length
      ? '<ul class="next-actions">' + rep.nextActions.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>'
      : '<p class="none-text">후속 조치 없음 — 모든 서류 수령 완료</p>';

    var eventsHtml = rep.events.length
      ? '<section class="report-section"><h2>현장 이벤트 로그</h2><ol class="report-events">' + rep.events.map(function (e) {
          return '<li><b>' + C.fmt(e.time) + '</b> <span class="ev-type ev-' + e.type + '">' + esc(e.typeLabel || e.type) + '</span> ' + esc(e.text) + '</li>';
        }).join('') + '</ol></section>'
      : '';

    return '' +
      (nothingYet ? '<div class="report-banner no-print">ℹ️ 아직 현장 기록이 없습니다 — <strong>3 현장 재계획</strong>에서 방문 완료/돌발을 기록하면 이 보고서가 채워집니다.</div>' : '') +
      '<header class="report-head">' +
        '<div>' +
          '<span class="report-brand">FIELDPILOT · VISIT REPORT</span>' +
          '<h1>현장 방문 보고서</h1>' +
          '<p class="report-sub">' + esc(rep.meta.caseRef || '') + ' · ' + esc(rep.meta.dateLabel || '') + '</p>' +
        '</div>' +
        '<div class="report-meta">' +
          '<span>작성 ' + esc(stamp) + '</span>' +
          '<span>담당 ' + esc(rep.meta.preparedBy || '') + '</span>' +
          '<span>추출 엔진 ' + esc(rep.meta.engine || '') + '</span>' +
          '<span>PII 마스킹 ' + (rep.meta.piiCount || 0) + '건</span>' +
        '</div>' +
      '</header>' +
      '<section class="report-metrics">' + metricCards.map(function (c) {
        return '<div class="rm-card"><span>' + esc(c.l) + '</span><strong>' + esc(c.v) + '</strong><small>' + esc(c.sub) + '</small></div>';
      }).join('') + '</section>' +
      '<section class="report-section">' +
        '<h2>방문 기록</h2>' +
        '<div class="table-wrap"><table class="report-table">' +
          '<thead><tr><th>#</th><th>기관</th><th>도착–출발</th><th>상태</th><th>수령 서류</th><th>미수령</th><th>수수료</th><th>비고</th></tr></thead>' +
          '<tbody>' + (rowsHtml || '<tr><td colspan="8" class="c muted">기록 없음</td></tr>') + '</tbody>' +
        '</table></div>' +
      '</section>' +
      '<section class="report-section">' +
        '<h2>다음 할 일</h2>' + nextHtml +
      '</section>' +
      eventsHtml +
      '<section class="report-section">' +
        '<h2>사내 시스템 붙여넣기용 문안</h2>' +
        '<pre class="narrative" id="reportNarrative">' + esc(rep.narrative) + '</pre>' +
      '</section>' +
      '<footer class="report-foot">' +
        'FieldPilot MVP · 모든 처리는 이 브라우저 안에서 이루어졌습니다(서버 저장 없음). AI는 서류·시간·순서만 다루며 보험금·과실 판단을 하지 않습니다.' +
      '</footer>';
  }

  function renderReport() {
    var root = $('#reportRoot');
    if (!state.plan) {
      root.innerHTML = '<div class="empty-state report-empty"><div class="empty-icon" aria-hidden="true">📄</div>' +
        '<p>아직 일정이 없습니다. <strong>메모 정리 → 일정</strong>을 먼저 진행하세요.</p>' +
        '<button type="button" class="ghost-btn" data-go="intake">① 메모 정리로 가기</button></div>';
      state.lastReport = null;
      return;
    }
    var rep = C.buildReport(reportInput());
    state.lastReport = rep;
    root.innerHTML = reportHTML(rep);
  }

  function buildExport() {
    var rep = state.lastReport || C.buildReport(reportInput());
    var m = state.plan.metrics;
    return {
      app: 'FieldPilot',
      version: '0.1.0-mvp',
      generatedAt: new Date().toISOString(),
      meta: {
        caseRef: state.caseRef,
        dateLabel: state.dateLabel,
        start: state.start.name,
        depart: C.fmt(m.departMin),
        returnEstimate: C.fmt(m.returnMin),
        engine: state.engine === 'llm' ? 'llm+schema' : 'offline-rule-engine',
        piiMasked: state.pii.count,
        piiHits: state.pii.hits
      },
      metrics: m,
      report: {
        summary: rep.summary,
        rows: rep.rows.map(function (r) {
          return {
            seq: r.seq, facility: r.facility, address: r.address,
            arrival: C.fmt(r.arrival), departure: C.fmt(r.depart),
            status: r.status, collected: r.collected, missing: r.missing,
            fee: r.fee, note: r.note, reason: r.reason, replanned: r.replanned
          };
        }),
        unscheduled: state.plan.unscheduled.map(function (u) {
          return { facility: u.task.facility, reason: u.reason, suggestions: u.suggestions };
        }),
        nextActions: rep.nextActions,
        narrative: rep.narrative
      },
      events: rep.events
    };
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function bindReport() {
    $('#btnRefreshReport').addEventListener('click', function () { renderReport(); toast('보고서를 새로 만들었습니다'); });
    $('#btnPrintPdf').addEventListener('click', function () {
      if (!state.plan) { toast('먼저 일정을 만들고 보고서를 여세요'); return; }
      try { window.print(); } catch (e) { toast('인쇄 창을 열 수 없습니다'); }
    });
    $('#btnExportJson').addEventListener('click', function () {
      if (!state.plan) { toast('내보낼 보고서가 없습니다'); return; }
      renderReport();
      var payload = buildExport();
      download('fieldpilot-report-' + state.dateLabel.slice(0, 10).replace(/[^0-9]/g, '') + '.json', JSON.stringify(payload, null, 2));
      toast('JSON 보고서를 내보냈습니다');
    });
    $('#btnCopyNarrative').addEventListener('click', function () {
      if (!state.lastReport) renderReport();
      if (!state.lastReport) { toast('복사할 문안이 없습니다'); return; }
      copyText(state.lastReport.narrative).then(function (ok) {
        toast(ok ? '사내 시스템용 문안을 복사했습니다' : '복사가 차단되었습니다 — 문안을 직접 선택해 복사하세요');
      });
    });
  }

  /* ------------------------------------------------------------------ *
   *  Global bindings
   * ------------------------------------------------------------------ */
  function bindGlobal() {
    $$('#stepNav .step').forEach(function (btn) {
      btn.addEventListener('click', function () { showView(btn.getAttribute('data-nav')); });
    });
    $('#brandHome').addEventListener('click', function (e) { e.preventDefault(); showView('intake'); });

    document.addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]');
      if (go) showView(go.getAttribute('data-go'));
    });

    $('#btnTextSize').addEventListener('click', function () {
      var on = document.body.classList.toggle('large-text');
      this.textContent = on ? '가-' : '가+';
    });

    $('#btnReset').addEventListener('click', function () {
      state.rawMemo = ''; state.maskedMemo = ''; state.pii = { count: 0, hits: {} };
      state.tasks = []; state.engine = 'rule'; invalidatePlan();
      state.departMin = 540;
      $('#memoInput').value = '';
      $('#departTime').value = '09:00';
      $('#maskedPreview').hidden = true;
      $('#piiStatus').textContent = 'PII 마스킹: 대기';
      $('#enginePill').textContent = '오프라인 규칙 엔진';
      $$('.chip').forEach(function (c) { c.classList.remove('active'); });
      renderTaskList(); updateConfirmStatus();
      showView('intake');
      toast('처음 상태로 초기화했습니다');
    });

    // LLM settings dialog
    var dialog = $('#llmDialog');
    $('#btnLlm').addEventListener('click', function () {
      var s = loadLlmSettings();
      $('#llmUse').checked = !!s.useLlm;
      $('#llmKey').value = s.apiKey || '';
      $('#llmModel').value = s.model || (window.FPLLM ? window.FPLLM.DEFAULT_MODEL : 'gemini-2.0-flash');
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
    });
    $('#llmCancel').addEventListener('click', function () {
      if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
    });
    $('#llmSave').addEventListener('click', function () {
      var s = {
        useLlm: $('#llmUse').checked,
        apiKey: $('#llmKey').value.trim(),
        model: $('#llmModel').value.trim() || (window.FPLLM ? window.FPLLM.DEFAULT_MODEL : 'gemini-2.0-flash')
      };
      saveLlmSettings(s);
      if (dialog.close) dialog.close(); else dialog.removeAttribute('open');
      $('#enginePill').textContent = (s.useLlm && s.apiKey) ? 'AI 추출 · ' + s.model + ' (다음 추출부터)' : '오프라인 규칙 엔진';
      toast(s.useLlm && s.apiKey ? 'AI 추출 설정을 저장했습니다' : '오프라인 규칙 엔진을 사용합니다');
    });
  }

  /* ------------------------------------------------------------------ *
   *  Service worker (PWA; only over http/https)
   * ------------------------------------------------------------------ */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline still works from cache-less file */ });
    });
  }

  /* ------------------------------------------------------------------ *
   *  Init
   * ------------------------------------------------------------------ */
  function init() {
    bindGlobal();
    bindIntake();
    bindPlan();
    bindLive();
    bindReport();
    updateConfirmStatus();
    showView('intake');
    registerSW();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // expose a tiny handle for automated screenshot / test tooling
  window.FPApp = {
    state: state,
    showView: showView,
    loadSample: loadSample,
    runExtract: runExtract,
    computePlan: computePlan,
    renderPlan: renderPlan,
    renderLive: renderLive,
    renderReport: renderReport,
    liveComplete: liveComplete,
    liveDisrupt: liveDisrupt,
    undoLive: undoLive,
    buildExport: buildExport
  };
})();
