/* ==========================================================================
 * FieldPilot — llm-adapter.js (OPTIONAL)
 * A single, swappable LLM adapter with two tightly-scoped prompts:
 *   intake  — extract structured visit tasks from a PII-masked case note
 * The demo runs fully offline with the deterministic rule engine (core.js).
 * If the user configures a Gemini API key in "AI 설정", intake tasks are
 * requested from the model with a strict JSON schema; any failure falls
 * back to the rule engine. Personal identifiers are masked BEFORE this
 * file is ever called.
 * ========================================================================== */
(function (global) {
  'use strict';

  var DEFAULT_MODEL = 'gemini-2.0-flash';

  var INTAKE_SYSTEM = [
    'You are FieldPilot, an intake parser for field document-collection runs in South Korea.',
    'You read a Korean case note and return ONLY a JSON object describing visit tasks.',
    'Personal identifiers were replaced with placeholders like [주민번호], [전화번호], [계좌번호] — ignore them.',
    'Never invent opening hours, lunch breaks, fees or addresses: use null when the note does not state them.',
    'Times are 24-hour "HH:MM" strings. lunch is ["HH:MM","HH:MM"] or null.',
    'dayOffset is 1 when the note says the visit should happen tomorrow (내일), otherwise 0.',
    'priority is "high" when the note marks the stop as urgent/first (우선, 긴급, 먼저), otherwise "normal".',
    'confidence is your own 0-1 estimate for the line.'
  ].join('\n');

  var INTAKE_SCHEMA = {
    type: 'OBJECT',
    properties: {
      tasks: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            facility: { type: 'STRING' },
            address: { type: 'STRING' },
            documents: { type: 'ARRAY', items: { type: 'STRING' } },
            open: { type: 'STRING', nullable: true },
            close: { type: 'STRING', nullable: true },
            lunch: { type: 'ARRAY', items: { type: 'STRING' }, nullable: true },
            lastStart: { type: 'STRING', nullable: true },
            readyFrom: { type: 'STRING', nullable: true },
            readyDoc: { type: 'STRING', nullable: true },
            priority: { type: 'STRING' },
            fee: { type: 'NUMBER', nullable: true },
            serviceMinutes: { type: 'NUMBER', nullable: true },
            dayOffset: { type: 'NUMBER' },
            confidence: { type: 'NUMBER' }
          },
          required: ['facility', 'documents']
        }
      }
    },
    required: ['tasks']
  };

  function toMin(v) {
    if (v == null || v === '') return null;
    var m = String(v).match(/^(\d{1,2}):?(\d{2})$/);
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  }

  function matchFacility(name) {
    var list = (global.FPCore && global.FPCore.FACILITIES) || [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (f.name === name || (f.aliases || []).indexOf(name) !== -1) return f;
      if (name && (name.indexOf(f.name) !== -1 || f.name.indexOf(name) !== -1)) return f;
    }
    return null;
  }

  function normalize(parsed) {
    var raw = (parsed && parsed.tasks) || [];
    var out = [];
    raw.forEach(function (r, i) {
      if (!r || !r.facility) return;
      var f = matchFacility(String(r.facility).trim());
      var docs = Array.isArray(r.documents) ? r.documents.filter(Boolean).map(String) : [];
      var conf = typeof r.confidence === 'number' ? Math.max(0.4, Math.min(0.99, r.confidence)) : 0.86;
      var open = toMin(r.open), close = toMin(r.close);
      var lunch = Array.isArray(r.lunch) && r.lunch.length === 2 ? [toMin(r.lunch[0]), toMin(r.lunch[1])] : null;
      if (lunch && (lunch[0] == null || lunch[1] == null)) lunch = null;
      var readyFrom = toMin(r.readyFrom);
      out.push({
        id: 't' + (i + 1),
        facility: f ? f.name : String(r.facility).trim(),
        address: (r.address && String(r.address).trim()) || (f ? f.address : ''),
        lat: f ? f.lat : null, lng: f ? f.lng : null,
        known: !!f,
        documents: docs.length ? docs : (f ? f.docs.slice() : []),
        serviceMinutes: typeof r.serviceMinutes === 'number' && r.serviceMinutes > 0 ? r.serviceMinutes : 20,
        open: open != null ? open : (f ? f.open : 540),
        close: close != null ? close : (f ? f.close : 1080),
        lunch: lunch || (f ? (f.lunch ? f.lunch.slice() : null) : null),
        lastStart: toMin(r.lastStart) != null ? toMin(r.lastStart) : (f && f.lastStart != null ? f.lastStart : null),
        readyFrom: readyFrom,
        docReady: readyFrom != null ? { doc: r.readyDoc || null, time: readyFrom } : null,
        dayOffset: Number(r.dayOffset) > 0 ? 1 : 0,
        priority: r.priority === 'high' ? 'high' : 'normal',
        fee: typeof r.fee === 'number' ? r.fee : (f && f.fee != null ? f.fee : null),
        contact: null,
        rawLine: '',
        conf: { facility: f ? 0.95 : 0.75, hours: 0.86, docs: 0.86, lunch: 0.8 },
        confidence: Math.round(conf * 100) / 100,
        extractedBy: 'llm'
      });
    });
    return out;
  }

  async function extract(maskedNote, settings) {
    if (!settings || !settings.apiKey) throw new Error('API 키 없음');
    var model = settings.model || DEFAULT_MODEL;
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(settings.apiKey);
    var body = {
      systemInstruction: { parts: [{ text: INTAKE_SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: maskedNote }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: INTAKE_SCHEMA
      }
    };
    var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    var res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var data = await res.json();
    var parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    var text = parts.map(function (p) { return p.text || ''; }).join('');
    if (!text) throw new Error('빈 응답');
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    var parsed = JSON.parse(text);
    var tasks = normalize(parsed);
    if (!tasks.length) throw new Error('추출 결과 없음');
    return tasks;
  }

  global.FPLLM = { extract: extract, normalize: normalize, DEFAULT_MODEL: DEFAULT_MODEL, INTAKE_SYSTEM: INTAKE_SYSTEM };
})(typeof window !== 'undefined' ? window : globalThis);
