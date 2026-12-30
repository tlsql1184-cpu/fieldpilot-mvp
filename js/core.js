/* ==========================================================================
 * FieldPilot — core.js
 * Pure, dependency-free logic: PII masking, Korean case-note parser,
 * time-window scheduler, disruption re-planner and report builder.
 * Works from file:// (no build step) and in test/tests.html.
 * ========================================================================== */
(function (global) {
  'use strict';

  var DAY = 1440;

  /* ------------------------------------------------------------------ *
   *  Time helpers (minutes since midnight)
   * ------------------------------------------------------------------ */
  function toMin(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    var m = String(v).trim().match(/^(\d{1,2})\s*(?::|시)\s*(\d{0,2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + (m[2] ? parseInt(m[2], 10) : 0);
  }
  function fmt(min) {
    if (min == null || isNaN(min)) return '—';
    min = Math.round(min);
    var d = Math.floor(min / DAY);
    var mm = ((min % DAY) + DAY) % DAY;
    var h = Math.floor(mm / 60), m = mm % 60;
    var s = (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
    return d > 0 ? '익일 ' + s : s;
  }
  function fmtDur(min) {
    if (min == null) return '—';
    min = Math.round(min);
    var h = Math.floor(min / 60), m = min % 60;
    if (h && m) return h + '시간 ' + m + '분';
    if (h) return h + '시간';
    return m + '분';
  }

  /* ------------------------------------------------------------------ *
   *  Geography & travel time (offline estimate: haversine x road factor)
   * ------------------------------------------------------------------ */
  var ROAD_FACTOR = 1.3;
  var AVG_KMH = 22;
  var PARK_MIN = 2;

  function haversineKm(a, b) {
    if (!a || !b || a.lat == null || b.lat == null) return 0;
    var R = 6371.0, rad = Math.PI / 180;
    var la1 = a.lat * rad, la2 = b.lat * rad;
    var dLat = la2 - la1;
    var dLng = (b.lng - a.lng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function roadKm(a, b) { return haversineKm(a, b) * ROAD_FACTOR; }
  function travelMinutes(a, b) {
    var km = roadKm(a, b);
    if (km < 0.3) return 2;
    return Math.max(3, Math.round(km / AVG_KMH * 60) + PARK_MIN);
  }
  function travelInfo(a, b) {
    var km = roadKm(a, b);
    return {
      min: travelMinutes(a, b),
      km: Math.round(km * 10) / 10
    };
  }

  /* ------------------------------------------------------------------ *
   *  PII masking (runs BEFORE parsing / any LLM call)
   * ------------------------------------------------------------------ */
  function maskPII(text) {
    var count = 0, hits = {};
    function bump(kind) { hits[kind] = (hits[kind] || 0) + 1; count++; }
    var out = String(text == null ? '' : text);
    out = out.replace(/(\d{6})\s*[-–]\s*([1-4]\d{6})/g, function () { bump('주민등록번호'); return '[주민번호]'; });
    out = out.replace(/(^|[^0-9])(01[016789])[-.\s]?(\d{3,4})[-.\s]?(\d{4})(?![0-9])/g, function (m, p1) { bump('휴대폰'); return p1 + '[전화번호]'; });
    out = out.replace(/(^|[^0-9])(0\d{1,2})[-.\s](\d{3,4})[-.\s](\d{4})(?![0-9])/g, function (m, p1) { bump('전화번호'); return p1 + '[전화번호]'; });
    out = out.replace(/(^|[^0-9])(\d{2,6}-\d{2,6}-\d{4,8})(?![0-9])/g, function (m, p1) { bump('계좌번호'); return p1 + '[계좌번호]'; });
    out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, function () { bump('이메일'); return '[이메일]'; });
    return { masked: out, count: count, hits: hits };
  }

  /* ------------------------------------------------------------------ *
   *  Facility knowledge base (public Gwangju facilities, demo data)
   *  Hours were collected from public listings in Dec 2026 — re-check
   *  before a real visit. Coordinates are approximate (schematic map).
   * ------------------------------------------------------------------ */
  var FACILITIES = [
    { key: 'gjd', name: '광주기독병원', aliases: ['기독병원', '광주기독'], address: '광주 남구 양림로 37', lat: 35.1350, lng: 126.9120, open: 540, close: 1020, lunch: [750, 810], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'jnu', name: '전남대학교병원', aliases: ['전남대병원', '전남대'], address: '광주 동구 제봉로 42', lat: 35.1425, lng: 126.9215, open: 510, close: 1050, lunch: [750, 840], docs: ['진료기록 사본'], fee: 4500 },
    { key: 'cnu', name: '조선대학교병원', aliases: ['조선대병원', '조대병원', '조선대'], address: '광주 동구 필문대로 365', lat: 35.1360, lng: 126.9310, open: 540, close: 1020, lunch: [750, 810], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'sh', name: '서울휴병원', aliases: ['서울휴'], address: '광주 서구 운천로 207', lat: 35.1548, lng: 126.8400, open: 540, close: 1080, lunch: [750, 810], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'kyu', name: '김용욱정형외과', aliases: ['김용욱정형외과의원', '김용욱'], address: '광주 남구 입하길 12-1', lat: 35.1310, lng: 126.8860, open: 540, close: 1050, lunch: [750, 840], lastStart: 1020, docs: ['진료기록 사본'], fee: 2000 },
    { key: 'bh', name: '광주보훈병원', aliases: ['보훈병원', '보훈'], address: '광주 광산구 첨단월봉로 99', lat: 35.2090, lng: 126.8480, open: 510, close: 1050, lunch: [750, 810], lastStart: 1020, docs: ['진료기록 사본'], fee: 0 },
    { key: 'ks', name: 'KS병원', aliases: ['KS'], address: '광주 서구', lat: 35.1520, lng: 126.8290, open: 540, close: 1020, lunch: [750, 810], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'dongah', name: '동아병원', aliases: ['동아'], address: '광주 남구 대남대로 238', lat: 35.1240, lng: 126.9040, open: 540, close: 1050, lunch: [780, 840], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'hong', name: '홍상훈신경과', aliases: ['홍상훈신경과의원', '홍상훈'], address: '광주 남구 방림동', lat: 35.1390, lng: 126.8930, open: 540, close: 1020, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'hyundai', name: '광주현대병원', aliases: ['현대병원'], address: '광주 북구', lat: 35.1680, lng: 126.8870, open: 540, close: 1050, lunch: [750, 810], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'best', name: '베스트이비인후과', aliases: ['베스트이비인후과의원', '베스트'], address: '광주 남구 월산동', lat: 35.1430, lng: 126.8830, open: 540, close: 1020, lunch: [720, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'medifill', name: '메디필마취통증의학과', aliases: ['메디필'], address: '광주 서구', lat: 35.1510, lng: 126.8440, open: 540, close: 1050, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'seoulgap', name: '서울갑유외과', aliases: ['서울갑유'], address: '광주 서구', lat: 35.1511, lng: 126.8442, open: 540, close: 1050, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'sojoong', name: '더소중한건강의원', aliases: ['더소중한건강', '소중한건강'], address: '광주 서구 금호동 화개1로79번길 7', lat: 35.1540, lng: 126.8600, open: 540, close: 1050, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'hmedical', name: '에이치메디컬의원', aliases: ['에이치메디컬'], address: '광주 북구 서암대로 187', lat: 35.1600, lng: 126.9050, open: 540, close: 990, lunch: [750, 840], lastStart: 990, docs: ['진료기록 사본'], fee: 2500 },
    { key: 'choi', name: '최경상내과', aliases: ['최경상내과의원', '최경상'], address: '광주 북구 서암대로 39', lat: 35.1630, lng: 126.9070, open: 540, close: 1080, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'yun', name: '연세민치과', aliases: ['연세민치과의원', '연세민'], address: '광주 서구 금화로 88', lat: 35.1560, lng: 126.8570, open: 570, close: 1080, lunch: [750, 840], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'seonun', name: '선운우리정형외과', aliases: ['선운우리정형외과의원', '선운우리'], address: '광주 광산구 선운중앙로 65', lat: 35.1830, lng: 126.8240, open: 540, close: 1110, lunch: [750, 840], docs: ['진료기록 사본'], fee: 2500 },
    { key: 'sangmu', name: '상무병원', aliases: [], address: '광주 서구', lat: 35.1510, lng: 126.8500, open: 540, close: 1050, lunch: [780, 840], docs: ['진료기록 사본'], fee: 3000 },
    { key: 'happyview', name: '해피뷰병원', aliases: ['해피뷰'], address: '광주 서구', lat: 35.1500, lng: 126.8460, open: 540, close: 1050, lunch: [780, 840], docs: ['진료기록 사본'], fee: 3000 }
  ];

  var START_DEFAULT = { name: '상무역 사무실', lat: 35.1522, lng: 126.8487 };

  /* ------------------------------------------------------------------ *
   *  Korean case-note parser (deterministic, offline rule engine)
   * ------------------------------------------------------------------ */
  var DOC_PATTERNS = [
    [/진료\s*기록\s*사본|진료기록\s*사본/g, '진료기록 사본'],
    [/진료\s*기록(?!\s*사본)/g, '진료기록'],
    [/소견서/g, '소견서'],
    [/영상\s*CD|MRI\s*CD|CT\s*CD/gi, '영상 CD'],
    [/진단서/g, '진단서'],
    [/처방전/g, '처방전'],
    [/수술\s*기록/g, '수술기록'],
    [/검사\s*결과/g, '검사결과'],
    [/입[·,\s]?퇴원\s*확인서/g, '입퇴원확인서'],
    [/통원\s*확인서/g, '통원확인서']
  ];

  function findFacility(line) {
    var best = null;
    for (var i = 0; i < FACILITIES.length; i++) {
      var f = FACILITIES[i];
      var names = [f.name].concat(f.aliases || []);
      for (var j = 0; j < names.length; j++) {
        var n = names[j];
        var idx = line.indexOf(n);
        if (idx !== -1 && (!best || n.length > best.match.length)) {
          best = { fac: f, match: n, idx: idx };
        }
      }
    }
    if (best) return { fac: best.fac, known: true, name: best.fac.name };
    var m = line.match(/([가-힣A-Za-z0-9]{2,14}(?:병원|의원|치과의원|치과|한의원|정형외과|신경과|이비인후과|마취통증의학과|내과|외과|보건소|보건지소|주민센터|경찰서|법원|등기소|세무서|우체국))/);
    if (m) return { fac: null, known: false, name: m[1] };
    return null;
  }

  function extractDocs(line) {
    var found = [];
    for (var i = 0; i < DOC_PATTERNS.length; i++) {
      var re = DOC_PATTERNS[i][0];
      var name = DOC_PATTERNS[i][1];
      re.lastIndex = 0;
      var m;
      while ((m = re.exec(line))) {
        found.push({ name: name, idx: m.index, len: m[0].length });
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    }
    found.sort(function (a, b) { return a.idx - b.idx || b.len - a.len; });
    var docs = [];
    var hasCopy = found.some(function (f) { return f.name === '진료기록 사본'; });
    for (var k = 0; k < found.length; k++) {
      var nm = found[k].name;
      if (nm === '진료기록' && hasCopy) continue;
      if (docs.indexOf(nm) === -1) docs.push(nm);
    }
    return docs;
  }

  function parseTaskLine(rawLine, index) {
    var line = String(rawLine).replace(/^\s*(?:\d+\s*[.)]|[-•*·])\s*/, '').trim();
    var facInfo = findFacility(line);
    if (!facInfo) return null;
    var fac = facInfo.fac;

    var task = {
      id: 't' + (index || 1),
      facility: fac ? fac.name : facInfo.name,
      address: fac ? fac.address : '',
      lat: fac ? fac.lat : null,
      lng: fac ? fac.lng : null,
      known: !!fac,
      documents: [],
      serviceMinutes: 20,
      open: fac ? fac.open : 540,
      close: fac ? fac.close : 1080,
      lunch: fac && fac.lunch ? fac.lunch.slice() : null,
      lastStart: fac && fac.lastStart != null ? fac.lastStart : null,
      readyFrom: null,
      docReady: null,
      dayOffset: 0,
      priority: 'normal',
      fee: fac && fac.fee != null ? fac.fee : null,
      contact: null,
      rawLine: String(rawLine).trim(),
      conf: {}
    };
    var conf = { facility: facInfo.known ? 0.98 : 0.72 };

    /* --- address in parentheses --- */
    var parens = line.match(/\(([^()]+)\)/g) || [];
    for (var p = 0; p < parens.length; p++) {
      var inner = parens[p].slice(1, -1).trim();
      if (/이후|마감|가능|소요|예상|전화|연락/.test(inner)) continue;
      if (/\d{1,2}:\d{2}/.test(inner)) continue;
      if (/(남구|동구|서구|북구|광산구|로|길|동)/.test(inner)) {
        if (!task.address) task.address = (fac ? fac.address : inner);
        conf.address = facInfo.known ? 0.9 : 0.82;
        break;
      }
    }

    /* --- documents --- */
    var docs = extractDocs(line);
    if (docs.length) {
      task.documents = docs;
      conf.docs = 0.93;
    } else if (fac && fac.docs) {
      task.documents = fac.docs.slice();
      conf.docs = 0.7;
    } else {
      conf.docs = 0.5;
    }

    /* --- ready-from ("14:00 이후 수령 가능") --- */
    var readyRx = /(\d{1,2})(?::(\d{2})|시)\s*이후/g;
    var rm, readyFrom = null, docReady = null;
    while ((rm = readyRx.exec(line))) {
      var rf = parseInt(rm[1], 10) * 60 + (rm[2] ? parseInt(rm[2], 10) : 0);
      if (readyFrom == null || rf < readyFrom) {
        readyFrom = rf;
        var pre = line.slice(Math.max(0, rm.index - 28), rm.index);
        var pick = null, pickIdx = -1;
        for (var d = 0; d < DOC_PATTERNS.length; d++) {
          var dre = new RegExp(DOC_PATTERNS[d][0].source, 'g');
          var dm;
          while ((dm = dre.exec(pre))) {
            if (dm.index > pickIdx && DOC_PATTERNS[d][1] !== '진료기록') {
              pickIdx = dm.index;
              pick = DOC_PATTERNS[d][1];
            }
          }
        }
        docReady = { doc: pick, time: rf };
      }
    }
    if (readyFrom != null) {
      task.readyFrom = readyFrom;
      task.docReady = docReady;
      conf.readyFrom = 0.9;
    }

    /* --- lunch --- */
    var lunch = fac && fac.lunch ? fac.lunch.slice() : null;
    var lunchExplicit = false, lunchMatch = null;
    if (/점심\s*(?:시간)?\s*(?:없|미운영|없음)/.test(line)) {
      lunch = null; lunchExplicit = true;
    } else {
      lunchMatch = line.match(/점심\s*(?:시간)?\s*(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/) ||
                   line.match(/(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})\s*점심/);
      if (lunchMatch) {
        lunch = [toMin(lunchMatch[1]), toMin(lunchMatch[2])];
        lunchExplicit = true;
      }
    }
    task.lunch = lunch;
    conf.lunch = lunchExplicit ? 0.93 : (lunch ? 0.78 : 0.8);

    /* --- opening hours / close / last acceptance --- */
    var hline = line;
    if (lunchMatch) hline = hline.replace(lunchMatch[0], ' ');
    var hoursExplicit = false;
    var range = hline.match(/(\d{1,2}:\d{2})\s*[~\-–]\s*(\d{1,2}:\d{2})/);
    if (range) {
      task.open = toMin(range[1]);
      task.close = toMin(range[2]);
      hoursExplicit = true;
    } else if (!fac) {
      task.open = 540; task.close = 1080;
    }
    var acc = hline.match(/접수\s*(\d{1,2}:\d{2})\s*마감/);
    if (acc) {
      task.lastStart = toMin(acc[1]);
      conf.lastStart = 0.9;
    } else if (!range) {
      var cm = hline.match(/(\d{1,2}:\d{2})\s*마감/);
      if (cm) { task.close = toMin(cm[1]); hoursExplicit = true; }
    }
    conf.hours = hoursExplicit ? 0.95 : (fac ? 0.78 : 0.55);

    /* --- priority --- */
    if (/우선|긴급|급건|최우선|먼저\s*처리/.test(line)) { task.priority = 'high'; conf.priority = 0.86; }

    /* --- fee --- */
    if (/수수료\s*(?:없음|무료)/.test(line)) { task.fee = 0; conf.fee = 0.95; }
    else {
      var fm = line.match(/수수료\s*([\d,]+)\s*원/);
      if (fm) { task.fee = parseInt(fm[1].replace(/,/g, ''), 10); conf.fee = 0.95; }
    }

    /* --- service duration --- */
    var sm = line.match(/약?\s*(\d+)\s*분\s*(?:소요|예상)/);
    if (sm) { task.serviceMinutes = parseInt(sm[1], 10); conf.service = 0.85; }

    /* --- day (내일 방문 지정) --- */
    if (/내일|명일|익일/.test(line)) { task.dayOffset = 1; conf.day = 0.9; }

    var keys = Object.keys(conf).filter(function (k) { return k !== 'address' && k !== 'priority' && k !== 'fee' && k !== 'service' && k !== 'lastStart' && k !== 'day' && k !== 'readyFrom'; });
    var sum = 0; keys.forEach(function (k) { sum += conf[k]; });
    task.conf = conf;
    task.confidence = Math.round((sum / keys.length) * 100) / 100;
    return task;
  }

  function parseMemo(maskedText) {
    var lines = String(maskedText == null ? '' : maskedText).split(/\r?\n/);
    var tasks = [], skipped = [];
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l) continue;
      if (/^\[/.test(l)) continue;
      if (/^(※|참고|연락처|메모|비고)\s*[:：]?/.test(l)) continue;
      var t = parseTaskLine(l, tasks.length + 1);
      if (t) tasks.push(t); else skipped.push(l);
    }
    return { tasks: tasks, skipped: skipped };
  }

  /* ------------------------------------------------------------------ *
   *  Time-window scheduler
   * ------------------------------------------------------------------ */
  function scheduleVisit(task, arrival) {
    var dur = task.serviceMinutes || 20;
    var open = task.open != null ? task.open : 540;
    var close = task.close != null ? task.close : 1080;
    var lastStart = task.lastStart != null ? task.lastStart : close;
    var readyFrom = task.readyFrom != null ? task.readyFrom : 0;
    var effOpen = Math.max(open, readyFrom);

    var start = Math.max(arrival, effOpen);
    var waitReason = null;
    if (start > arrival) {
      waitReason = (readyFrom > open && arrival < readyFrom) ? 'ready' : 'open';
    }
    if (task.lunch && task.lunch[1] > task.lunch[0]) {
      var ls = task.lunch[0], le = task.lunch[1];
      if (start < ls && start + dur > ls) {
        start = Math.max(le, effOpen);
        waitReason = 'lunch';
      } else if (start >= ls && start < le) {
        start = Math.max(le, effOpen);
        waitReason = 'lunch';
      }
    }
    if (start > lastStart) return { feasible: false, reason: 'lastStart' };
    if (start + dur > close) return { feasible: false, reason: 'close' };
    return {
      feasible: true,
      arrival: arrival,
      start: start,
      depart: start + dur,
      waitMin: start - arrival,
      waitReason: waitReason
    };
  }

  function urgency(t) {
    var close = t.close != null ? t.close : 1080;
    var ls = t.lastStart != null ? t.lastStart + (t.serviceMinutes || 20) : close;
    return Math.min(close, ls);
  }

  function explainVisit(v, pos, pool, sched) {
    var t = pool[v.idx];
    var prevName = pos === 0 ? '출발지' : pool[sched[pos - 1].idx].facility;
    var later = sched.slice(pos + 1).map(function (x) { return pool[x.idx]; });

    if (v.waitReason === 'ready' && t.readyFrom != null) {
      var label = t.docReady && t.docReady.doc ? t.docReady.doc : '서류';
      return label + ' ' + fmt(t.readyFrom) + ' 이후 발급 가능 → ' + fmt(v.start) + '부터 처리 (대기 ' + v.waitMin + '분)';
    }
    if (v.waitReason === 'lunch') {
      return '점심 ' + fmt(t.lunch[0]) + '~' + fmt(t.lunch[1]) + ' 회피 → ' + fmt(v.start) + '부터 처리';
    }
    if (v.waitReason === 'open') {
      return '개점 ' + fmt(t.open) + ' 전 도착 → ' + v.waitMin + '분 대기 후 처리';
    }
    if (t.priority === 'high') return '우선 처리 지정된 기관 → 먼저 방문';
    if (later.length) {
      var mine = urgency(t);
      var minOther = Math.min.apply(null, later.map(urgency));
      if (mine <= minOther) {
        var tail = t.lunch ? ' · 점심 ' + fmt(t.lunch[0]) + ' 마감' : '';
        return '창구 마감 ' + fmt(t.close) + tail + ' → 남은 곳 중 가장 빠른 마감';
      }
    }
    if (pos === 0) return '출발지에서 이동 ' + v.travelMin + '분 — 첫 방문 ' + fmt(v.start) + ' 처리 시작';
    if (!later.length) return '마지막 방문 — ' + prevName + '에서 이동 ' + v.travelMin + '분 후 사무실 복귀';
    return prevName + '에서 이동 ' + v.travelMin + '분 — 동선 최적 순서';
  }

  function suggestionFor(task, code) {
    var earliest = Math.max(task.open != null ? task.open : 540, task.readyFrom != null ? task.readyFrom : 0);
    var out = { task: task, code: code || 'window', reason: '', suggestions: [] };
    if (task.dayOffset > 0) {
      out.code = 'tomorrow';
      out.reason = '메모에서 내일 방문으로 지정됨';
      out.suggestions = ['내일 ' + fmt(earliest) + ' 개점 직후 첫 방문으로 배치', '방문 전 전화로 발급 가능 시간 재확인'];
      return out;
    }
    if (code === 'closed') {
      out.reason = '창구 닫힘 — 당일 처리 불가';
      out.suggestions = ['내일 ' + fmt(earliest) + ' 개점 직후 재방문', '전화로 당일 다른 창구·발급 시간 확인'];
    } else if (code === 'not-ready') {
      out.reason = '서류 미준비 — 당일 재수령 시간 부족';
      out.suggestions = ['내일 ' + fmt(earliest) + ' 개점 직후 재방문', '발급 완료 전화 확인 후 재방문'];
    } else if (code === 'queue') {
      out.reason = '대기 20분 추가로 창구 마감 초과';
      out.suggestions = ['내일 ' + fmt(earliest) + ' 개점 직후 첫 방문으로 이동', '다른 기관 처리 후 마감 전 재확인'];
    } else {
      out.reason = '오늘 남은 시간창에 맞출 수 없음';
      out.suggestions = ['내일 ' + fmt(earliest) + ' 개점 직후 첫 방문으로 이동', '전화로 마감 전 발급 가능 여부 확인', '가까운 다른 지점 이용 검토'];
    }
    return out;
  }

  /**
   * Find the best feasible order (max stops → priority → earliest completion
   * incl. return to start → least waiting) by exhaustive DFS (n ≤ 10).
   */
  function optimize(tasks, start, departMin, opts) {
    opts = opts || {};
    start = start || START_DEFAULT;
    departMin = departMin != null ? departMin : 540;
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    var eligible = (tasks || []).filter(function (t) { return t && !(t.dayOffset > 0); });
    var excluded = (tasks || []).filter(function (t) { return t && (t.dayOffset > 0); });
    var n = Math.min(eligible.length, opts.maxStops || 10);
    var pool = eligible.slice(0, n);
    var PRI = { high: 3, normal: 1, low: 0 };
    var returnToStart = opts.returnToStart !== false;
    var returnTo = opts.returnTo || start;
    var best = null;
    var used = new Array(n).fill(false);
    var nodes = 0;

    function better(a, b) {
      if (a.count !== b.count) return a.count > b.count;
      if (a.priority !== b.priority) return a.priority > b.priority;
      if (a.completion !== b.completion) return a.completion < b.completion;
      return a.wait < b.wait;
    }

    function dfs(loc, time, order, sched, waitSum, priSum) {
      nodes++;
      var back = returnToStart ? travelInfo(loc, returnTo) : { min: 0, km: 0 };
      var completion = time + back.min;
      var cand = { count: order.length, priority: priSum, completion: completion, wait: waitSum };
      if (!best || better(cand, best)) {
        best = {
          order: order.slice(), sched: sched.slice(), count: cand.count, priority: cand.priority,
          completion: cand.completion, wait: cand.wait, backMin: back.min, backKm: back.km || 0
        };
      }
      if (order.length >= n) return;
      if (best && order.length + (n - used.filter(Boolean).length) < best.count) return;
      for (var i = 0; i < n; i++) {
        if (used[i]) continue;
        var t = pool[i];
        var tr = travelInfo(loc, t);
        var arrival = time + tr.min;
        var slot = scheduleVisit(t, arrival);
        if (!slot.feasible) continue;
        used[i] = true; order.push(i);
        sched.push({ idx: i, travelMin: tr.min, travelKm: tr.km, arrival: slot.arrival, start: slot.start, depart: slot.depart, waitMin: slot.waitMin, waitReason: slot.waitReason });
        dfs(t, slot.depart, order, sched, waitSum + slot.waitMin, priSum + (PRI[t.priority] || 1));
        used[i] = false; order.pop(); sched.pop();
      }
    }
    dfs(start, departMin, [], [], 0, 0);

    var visits = [], scheduledIdx = {};
    var b = best || { order: [], sched: [], backMin: 0, backKm: 0, completion: departMin, wait: 0 };
    for (var k = 0; k < b.sched.length; k++) {
      var s = b.sched[k];
      var t2 = pool[s.idx];
      scheduledIdx[s.idx] = true;
      visits.push({
        order: k + 1,
        taskId: t2.id,
        idx: s.idx,
        facility: t2.facility,
        address: t2.address,
        lat: t2.lat, lng: t2.lng,
        task: t2,
        travelMin: s.travelMin, travelKm: s.travelKm,
        arrival: s.arrival, start: s.start, depart: s.depart,
        waitMin: s.waitMin, waitReason: s.waitReason,
        reason: '',
        status: 'planned',
        docsCollected: (t2.documents || []).map(function () { return false; }),
        fee: t2.fee != null ? t2.fee : 0,
        note: '',
        disruption: null,
        replanned: false
      });
    }
    for (var v = 0; v < visits.length; v++) visits[v].reason = explainVisit(b.sched[v], v, pool, b.sched);

    var unscheduled = [];
    excluded.forEach(function (t) { unscheduled.push(suggestionFor(t, 'tomorrow')); });
    for (var u = 0; u < pool.length; u++) if (!scheduledIdx[u]) unscheduled.push(suggestionFor(pool[u], 'window'));

    var totalTravelMin = 0, totalKm = 0;
    visits.forEach(function (vv) { totalTravelMin += vv.travelMin; totalKm += vv.travelKm; });
    totalTravelMin += b.backMin; totalKm += b.backKm;

    var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    return {
      visits: visits,
      unscheduled: unscheduled,
      nodes: nodes,
      metrics: {
        departMin: departMin,
        stops: visits.length,
        candidates: eligible.length,
        returnMin: b.completion,
        totalSpanMin: b.completion - departMin,
        totalWaitMin: b.wait,
        totalTravelMin: totalTravelMin,
        totalKm: Math.round(totalKm * 10) / 10,
        returnFromLastMin: b.backMin,
        violations: 0,
        planMs: Math.round((t1 - t0) * 10) / 10
      }
    };
  }

  /**
   * Re-plan the remaining tasks after a disruption.
   * tasks: remaining task objects; loc: {lat,lng}; time: minute of day.
   */
  function replanRemaining(tasks, loc, time, office, opts) {
    opts = opts || {};
    // The first leg starts at `loc` (current position), and completion
    // includes the drive back to the office.
    var res = optimize(tasks, loc, time, {
      returnToStart: opts.returnToStart !== false,
      returnTo: office || START_DEFAULT,
      maxStops: opts.maxStops || 10
    });
    res.metrics.departMin = time;
    res.metrics.totalSpanMin = res.metrics.returnMin - time;
    return res;
  }

  /* ------------------------------------------------------------------ *
   *  Disruption helpers (pure; used by app.js and tests)
   * ------------------------------------------------------------------ */

  /** Apply a queue delay to a visit. Returns {feasible, visit} */
  function applyQueueDelay(visit, minutes) {
    var t = visit.task;
    var slot = scheduleVisit(t, visit.arrival + minutes);
    // scheduleVisit re-checks windows/lunch from arrival+delay
    if (!slot.feasible) return { feasible: false };
    return {
      feasible: true,
      start: slot.start, depart: slot.depart, waitMin: slot.waitMin, waitReason: slot.waitReason,
      addedMin: slot.start - visit.start
    };
  }

  /* ------------------------------------------------------------------ *
   *  Report builder
   * ------------------------------------------------------------------ */
  function statusLabel(status) {
    if (status === 'done') return '방문 완료';
    if (status === 'skipped') return '미방문';
    return '예정';
  }

  function buildReport(state) {
    var visits = state.visits || [];
    var unscheduled = state.unscheduled || [];
    var rows = [];
    var docsCollected = 0, docsMissing = 0, fees = 0;
    var doneCount = 0, skippedCount = 0, plannedCount = 0;

    visits.forEach(function (v, i) {
      var docs = v.task && v.task.documents ? v.task.documents : [];
      var collected = [], missing = [];
      if (v.status === 'done') {
        doneCount++;
        docs.forEach(function (d, di) {
          if (v.docsCollected && v.docsCollected[di]) collected.push(d); else missing.push(d);
        });
        docsCollected += collected.length;
        docsMissing += missing.length;
        fees += Number(v.fee) || 0;
      } else if (v.status === 'skipped') {
        skippedCount++;
      } else {
        plannedCount++;
      }
      rows.push({
        seq: i + 1,
        facility: v.facility,
        address: v.address,
        arrival: v.arrival,
        start: v.start,
        depart: v.depart,
        status: v.status,
        statusText: statusLabel(v.status),
        documents: docs,
        collected: collected,
        missing: missing,
        fee: v.status === 'done' ? (Number(v.fee) || 0) : null,
        note: v.note || (v.disruption ? v.disruption.label : ''),
        reason: v.reason,
        replanned: !!v.replanned
      });
    });

    var nextActions = [];
    rows.forEach(function (r) {
      if (r.status === 'done' && r.missing.length) {
        nextActions.push(r.facility + ': ' + r.missing.join(', ') + ' 미수령 → 재방문 또는 발급 완료 전화 확인');
      }
      if (r.status === 'skipped') {
        var s = (unscheduled.filter(function (u) { return u.task && u.task.facility === r.facility; })[0] || { suggestions: [] });
        nextActions.push(r.facility + ': ' + (r.note || '미방문') + ' → ' + (s.suggestions[0] || '내일 개점 직후 재방문'));
      }
    });
    unscheduled.forEach(function (u) {
      var already = rows.some(function (r) { return r.facility === u.task.facility && r.status === 'skipped'; });
      if (already) return;
      nextActions.push(u.task.facility + ': ' + u.reason + ' → ' + (u.suggestions[0] || '일정 재검토'));
    });

    var events = state.events || [];
    var narrativeLines = [];
    narrativeLines.push('[현장 방문 보고서] ' + (state.meta && state.meta.dateLabel ? state.meta.dateLabel : '') + ' — ' + (state.meta && state.meta.caseRef ? state.meta.caseRef : ''));
    narrativeLines.push('· 방문 완료 ' + doneCount + '곳 / 미방문 ' + skippedCount + '곳 / 예정 ' + plannedCount + '곳 (전체 ' + visits.length + '곳)');
    rows.forEach(function (r) {
      if (r.status === 'done') {
        var got = r.collected.length ? r.collected.join(', ') : '없음';
        var miss = r.missing.length ? ' / 미수령: ' + r.missing.join(', ') : '';
        narrativeLines.push(r.seq + '. ' + fmt(r.arrival) + '~' + fmt(r.depart) + ' ' + r.facility + ' — ' + got + miss + (r.fee != null ? ' (수수료 ' + r.fee.toLocaleString('ko-KR') + '원)' : ''));
      } else if (r.status === 'skipped') {
        narrativeLines.push(r.seq + '. ' + r.facility + ' — 미방문 (' + (r.note || '돌발 상황') + ')');
      } else {
        narrativeLines.push(r.seq + '. ' + r.facility + ' — 예정 (' + fmt(r.start) + '~' + fmt(r.depart) + ')');
      }
    });
    unscheduled.forEach(function (u) {
      narrativeLines.push('· 일정 제외: ' + u.task.facility + ' — ' + u.reason + ' → ' + u.suggestions[0]);
    });
    narrativeLines.push('· 수수료 합계: ' + fees.toLocaleString('ko-KR') + '원');
    if (nextActions.length) narrativeLines.push('· 다음 할 일: ' + nextActions.join(' | '));

    return {
      meta: state.meta || {},
      summary: {
        doneCount: doneCount, skippedCount: skippedCount, plannedCount: plannedCount,
        totalVisits: visits.length, docsCollected: docsCollected, docsMissing: docsMissing,
        feesTotal: fees, events: events.length,
        totalKm: state.metrics ? state.metrics.totalKm : null,
        totalSpanMin: state.metrics ? state.metrics.totalSpanMin : null,
        departMin: state.metrics ? state.metrics.departMin : null,
        returnMin: state.metrics ? state.metrics.returnMin : null
      },
      rows: rows,
      nextActions: nextActions,
      narrative: narrativeLines.join('\n'),
      events: events
    };
  }

  var api = {
    toMin: toMin, fmt: fmt, fmtDur: fmtDur,
    haversineKm: haversineKm, roadKm: roadKm, travelMinutes: travelMinutes, travelInfo: travelInfo,
    maskPII: maskPII,
    FACILITIES: FACILITIES, START_DEFAULT: START_DEFAULT,
    parseMemo: parseMemo, parseTaskLine: parseTaskLine,
    scheduleVisit: scheduleVisit,
    optimize: optimize, replanRemaining: replanRemaining, applyQueueDelay: applyQueueDelay,
    suggestionFor: suggestionFor,
    buildReport: buildReport
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.FPCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
