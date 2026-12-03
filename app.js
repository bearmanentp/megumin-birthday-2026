/* 2026 메구밍 생일 특전 나눔 이벤트 — app.js */
(function () {
  'use strict';

  /* =========================================================
   * 0. 기본 설정 / 상태
   * ======================================================= */
  var CFG = Object.assign(
    { apiUrl: '', deadline: '2026-12-04T23:59', winnerCount: 10 },
    window.MEGUMIN_CONFIG || {}
  );

  var LS_API = 'mg2026.apiUrl';
  var LS_APPS = 'mg2026.demoApplicants';
  var LS_SET = 'mg2026.demoSettings';
  var WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
  var HANDLE_RE = /^[a-z0-9._]{1,30}$/;

  var state = {
    mode: 'demo',
    deadline: null,
    winnerCount: 10,
    applicantCount: 0,
    applicants: [],
    lastDraw: null,
    password: null,
    authed: false,
    serverOffset: 0,
    open: true,
    submitted: false,
    drawing: false
  };

  var dom = {};

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutBack(p) {
    var c1 = 1.70158, c3 = c1 + 1, q = p - 1;
    return 1 + c3 * q * q * q + c1 * q * q;
  }
  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'form-msg' + (kind ? ' ' + kind : '');
  }

  /* =========================================================
   * 1. 시간 처리 (KST 기준)
   * ======================================================= */
  function parseKst(value) {
    if (!value) return new Date(NaN);
    var v = String(value).trim().replace(' ', 'T');
    var hasZone = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(v);
    if (!hasZone) {
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) v += ':00';
      v += '+09:00';
    }
    return new Date(v);
  }

  var FMT_CACHE = {};
  function kstParts(date) {
    var key = 'en-CA';
    if (!FMT_CACHE[key]) {
      FMT_CACHE[key] = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short'
      });
    }
    var out = {};
    FMT_CACHE[key].formatToParts(date).forEach(function (p) { out[p.type] = p.value; });
    if (out.hour === '24') out.hour = '00';
    return out;
  }

  function fmtFull(date) {
    if (!date || isNaN(date.getTime())) return '—';
    var p = kstParts(date);
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ' KST';
  }
  function fmtShort(date) {
    if (!date || isNaN(date.getTime())) return '—';
    var p = kstParts(date);
    var wd = WEEKDAY[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)];
    return p.month + '.' + p.day + ' (' + (wd || '?') + ') ' + p.hour + ':' + p.minute;
  }
  function toInputValue(date) {
    if (!date || isNaN(date.getTime())) return '';
    var p = kstParts(date);
    return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute;
  }
  function fmtDateTimeShort(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return fmtShort(d);
  }
  function stamp() {
    var p = kstParts(new Date());
    return p.year + p.month + p.day + '-' + p.hour + p.minute;
  }

  /* =========================================================
   * 2. API (Apps Script / 데모 모드)
   * ======================================================= */
  function apiUrl() {
    var saved = '';
    try { saved = localStorage.getItem(LS_API) || ''; } catch (e) { saved = ''; }
    var url = (saved || CFG.apiUrl || '').trim();
    return url;
  }
  function hasServer() { return !!apiUrl(); }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 저장 불가 환경 무시 */ }
  }

  function demoApplicants() {
    var list = readJson(LS_APPS, []);
    return Array.isArray(list) ? list : [];
  }
  function demoSaveApplicants(list) { writeJson(LS_APPS, list); }
  function demoSettings() {
    var s = readJson(LS_SET, {}) || {};
    return {
      deadline: s.deadline || CFG.deadline,
      winnerCount: typeof s.winnerCount === 'number' ? s.winnerCount : CFG.winnerCount,
      lastDraw: s.lastDraw || null
    };
  }
  function demoSaveSettings(s) { writeJson(LS_SET, s); }

  function makeId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function normHandle(value) {
    return String(value == null ? '' : value)
      .trim()
      .replace(/^@+/, '')
      .replace(/\s+/g, '')
      .toLowerCase();
  }
  function validHandle(h) { return HANDLE_RE.test(h); }
  function cleanNickname(value) {
    return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function demoCall(action, payload) {
    payload = payload || {};
    var settings = demoSettings();
    var list = demoApplicants();
    var now = Date.now();

    function status() {
      var dl = parseKst(settings.deadline);
      return {
        ok: true,
        code: 'ok',
        data: {
          deadline: settings.deadline,
          winnerCount: settings.winnerCount,
          applicantCount: list.length,
          isOpen: now < dl.getTime(),
          serverTime: new Date().toISOString(),
          lastDraw: settings.lastDraw
        }
      };
    }

    if (action === 'status') return status();

    if (action === 'apply') {
      var nickname = cleanNickname(payload.nickname);
      var handle = normHandle(payload.instagram);
      var dlApply = parseKst(settings.deadline);
      if (now >= dlApply.getTime()) {
        return { ok: false, code: 'closed', message: '신청이 마감되었습니다.' };
      }
      if (nickname.length < 1 || nickname.length > 20) {
        return { ok: false, code: 'invalid', message: '닉네임은 1~20자로 입력해 주세요.' };
      }
      if (!validHandle(handle)) {
        return { ok: false, code: 'invalid', message: '인스타그램 아이디 형식이 올바르지 않습니다.' };
      }
      var dup = list.some(function (a) { return normHandle(a.instagram) === handle; });
      if (dup) {
        return { ok: false, code: 'duplicate', message: '이미 신청된 인스타그램 계정입니다.' };
      }
      list.push({ id: makeId(), nickname: nickname, instagram: '@' + handle, appliedAt: new Date().toISOString() });
      demoSaveApplicants(list);
      return { ok: true, code: 'applied', data: { applicantCount: list.length, instagram: '@' + handle } };
    }

    if (action === 'admin_login') {
      if (!payload.password) return { ok: false, code: 'unauthorized', message: '비밀번호를 입력해 주세요.' };
      return {
        ok: true,
        code: 'ok',
        data: { settings: settings, applicants: list, applicantCount: list.length, demo: true }
      };
    }

    if (action === 'admin_update_settings') {
      var wc = parseInt(payload.winnerCount, 10);
      var dlStr = String(payload.deadline || '').trim();
      var dlDate = parseKst(dlStr);
      if (!(wc >= 1 && wc <= 200)) return { ok: false, code: 'invalid', message: '당첨 인원은 1~200명으로 설정해 주세요.' };
      if (isNaN(dlDate.getTime())) return { ok: false, code: 'invalid', message: '마감 일시 형식이 올바르지 않습니다.' };
      settings.winnerCount = wc;
      settings.deadline = dlStr;
      demoSaveSettings(settings);
      return { ok: true, code: 'ok', data: { settings: settings, applicants: list, applicantCount: list.length } };
    }

    if (action === 'admin_delete_applicant') {
      var id = payload.id;
      var next = list.filter(function (a) { return a.id !== id; });
      if (next.length === list.length) return { ok: false, code: 'not_found', message: '해당 신청자를 찾을 수 없습니다.' };
      demoSaveApplicants(next);
      return { ok: true, code: 'ok', data: { applicants: next, applicantCount: next.length } };
    }

    if (action === 'admin_save_draw') {
      var winners = Array.isArray(payload.winners) ? payload.winners : [];
      settings.lastDraw = { at: payload.at || new Date().toISOString(), winners: winners };
      demoSaveSettings(settings);
      return { ok: true, code: 'ok', data: { lastDraw: settings.lastDraw } };
    }

    return { ok: false, code: 'unknown_action', message: '알 수 없는 요청입니다.' };
  }

  // Apps Script가 CORS 헤더를 주지 않는 환경(드물게)을 위한 GET 전용 대체 경로.
  // 백엔드(Code.gs)는 callback 파라미터가 있으면 JSONP로 응답합니다.
  function jsonpStatus(url) {
    return new Promise(function (resolve, reject) {
      var cb = 'mgJsonp' + Math.floor(Math.random() * 1e9);
      var script = document.createElement('script');
      var timer = setTimeout(function () { cleanup(); reject(new Error('timeout')); }, 12000);
      function cleanup() {
        clearTimeout(timer);
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      }
      window[cb] = function (data) { cleanup(); resolve(data); };
      script.onerror = function () { cleanup(); reject(new Error('jsonp error')); };
      var sep = url.indexOf('?') >= 0 ? '&' : '?';
      script.src = url + sep + 'action=status&callback=' + cb + '&_=' + Date.now();
      document.body.appendChild(script);
    });
  }

  function call(action, payload, opts) {
    var url = apiUrl();
    if (!url) return Promise.resolve(demoCall(action, payload));

    opts = opts || {};
    var timeout = opts.timeout || 15000;
    var controller = null;
    var timer = null;
    if (window.AbortController) {
      controller = new AbortController();
      timer = setTimeout(function () { controller.abort(); }, timeout);
    }

    var request;
    if (action === 'status' && opts.get !== false) {
      var sep = url.indexOf('?') >= 0 ? '&' : '?';
      request = fetch(url + sep + 'action=status&_=' + Date.now(), {
        method: 'GET',
        cache: 'no-store',
        redirect: 'follow',
        signal: controller ? controller.signal : undefined
      });
    } else {
      request = fetch(url, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ action: action }, payload || {})),
        signal: controller ? controller.signal : undefined
      });
    }

    return request
      .then(function (res) { return res.text(); })
      .then(function (text) {
        var data;
        try { data = JSON.parse(text); }
        catch (e) {
          throw new Error('서버 응답을 해석할 수 없습니다. Apps Script 배포 설정(액세스: 모든 사용자)을 확인해 주세요.');
        }
        if (!data || typeof data.ok === 'undefined') throw new Error('서버 응답 형식이 올바르지 않습니다.');
        return data;
      })
      .catch(function (err) {
        if (action === 'status') {
          return jsonpStatus(url).catch(function () {
            var message = err && err.name === 'AbortError'
              ? '서버 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.'
              : '서버에 연결하지 못했습니다. ' + (err && err.message ? '(' + err.message + ')' : '');
            return { ok: false, code: 'network', message: message };
          });
        }
        var message = err && err.name === 'AbortError'
          ? '서버 응답이 너무 늦습니다. 잠시 후 다시 시도해 주세요.'
          : '서버에 연결하지 못했습니다. ' + (err && err.message ? '(' + err.message + ')' : '');
        return { ok: false, code: 'network', message: message };
      })
      .then(function (result) {
        if (timer) clearTimeout(timer);
        return result;
      });
  }

  /* =========================================================
   * 3. 상태 렌더링
   * ======================================================= */
  function now() { return Date.now() + state.serverOffset; }

  function isOpenNow() {
    if (!state.deadline || isNaN(state.deadline.getTime())) return true;
    return now() < state.deadline.getTime();
  }

  function applyStatus(data) {
    if (!data || !data.ok) return false;
    var d = data.data || {};
    if (d.deadline) {
      var parsed = parseKst(d.deadline);
      if (!isNaN(parsed.getTime())) state.deadline = parsed;
    }
    if (typeof d.winnerCount === 'number' && d.winnerCount >= 1) state.winnerCount = d.winnerCount;
    if (typeof d.applicantCount === 'number') state.applicantCount = d.applicantCount;
    if (d.lastDraw) state.lastDraw = d.lastDraw;
    if (d.serverTime) {
      var st = Date.parse(d.serverTime);
      if (!isNaN(st)) state.serverOffset = st - Date.now();
    }
    state.open = isOpenNow();
    renderAll();
    return true;
  }

  function renderAll() {
    var open = state.open;

    if (dom.heroDeadline) dom.heroDeadline.textContent = fmtFull(state.deadline);
    if (dom.heroWinners) dom.heroWinners.textContent = String(state.winnerCount);

    if (dom.statDeadline) dom.statDeadline.textContent = fmtShort(state.deadline);
    if (dom.statWinners) dom.statWinners.textContent = state.winnerCount + '명';
    if (dom.statApplicants) dom.statApplicants.textContent = state.applicantCount + '명';

    if (dom.applyDeadline) dom.applyDeadline.textContent = fmtFull(state.deadline);
    if (dom.applyWinners) dom.applyWinners.textContent = state.winnerCount + '명';
    if (dom.closedDeadline) dom.closedDeadline.textContent = fmtFull(state.deadline);

    if (dom.applyForm) dom.applyForm.hidden = !open || state.submitted;
    if (dom.applyDone) dom.applyDone.hidden = !(open && state.submitted);
    if (dom.applyClosed) dom.applyClosed.hidden = open;

    renderMode();
    renderAdminMeta();
    tick(true);
  }

  function renderMode() {
    var server = hasServer();
    state.mode = server ? 'server' : 'demo';
    if (dom.modeBanner) {
      dom.modeBanner.hidden = server;
      if (!server) {
        dom.modeBanner.innerHTML = '<b>연습(데모) 모드</b>로 열려 있습니다. 지금 신청은 이 브라우저에만 저장되며, Apps Script URL을 연결하면 실제 신청을 받을 수 있습니다.';
      }
    }
    if (dom.demoNote) dom.demoNote.hidden = server;
    if (dom.demoApplyNote) dom.demoApplyNote.hidden = server;
    if (dom.doneDemo) dom.doneDemo.hidden = server;
    if (dom.modePill) {
      dom.modePill.textContent = server ? '서버 연결 모드' : '연습(데모) 모드';
      dom.modePill.className = 'pill' + (server ? ' server' : '');
    }
    if (dom.apiState) {
      dom.apiState.textContent = server
        ? 'Apps Script와 통신합니다.'
        : 'Apps Script URL이 아직 연결되지 않았습니다.';
    }
    if (dom.seedBtn) dom.seedBtn.hidden = server;
    if (dom.clearDemoBtn) dom.clearDemoBtn.hidden = server;
  }

  function renderAdminMeta() {
    if (dom.drawPoolCount) dom.drawPoolCount.textContent = String(state.applicants.length);
    if (dom.drawWinnerCount) dom.drawWinnerCount.textContent = String(state.winnerCount);
    if (dom.applicantCountBadge) dom.applicantCountBadge.textContent = String(state.applicants.length);
    if (dom.drawBtn) {
      var pool = state.applicants.length;
      dom.drawBtn.disabled = state.drawing || pool === 0;
    }
    renderLastDraw();
  }

  function renderLastDraw() {
    if (!dom.lastDrawBox) return;
    var ld = state.lastDraw;
    if (!ld || !Array.isArray(ld.winners) || !ld.winners.length) {
      dom.lastDrawBox.hidden = true;
      return;
    }
    dom.lastDrawBox.hidden = false;
    if (dom.lastDrawAt) dom.lastDrawAt.textContent = ld.at ? fmtDateTimeShort(ld.at) : '';
    if (dom.lastDrawList) {
      dom.lastDrawList.textContent = ld.winners.map(function (w) {
        return (w.instagram || '') + (w.nickname ? ' (' + w.nickname + ')' : '');
      }).join(' · ');
    }
  }

  /* ---- 카운트다운 ---- */
  function tick(silent) {
    if (!dom.statCountdown) return;
    if (!state.deadline || isNaN(state.deadline.getTime())) {
      dom.statCountdown.textContent = '—';
      return;
    }
    var left = state.deadline.getTime() - now();
    var wasOpen = state.open;
    if (left <= 0) {
      dom.statCountdown.textContent = '마감';
      dom.statCountdown.classList.add('ended');
      if (dom.countdownNote) dom.countdownNote.textContent = '신청이 마감되었습니다';
      if (wasOpen) {
        state.open = false;
        if (!silent) renderAll();
        refreshStatus();
      }
      return;
    }
    dom.statCountdown.classList.remove('ended');
    if (dom.countdownNote) dom.countdownNote.textContent = '마감까지';
    var total = Math.floor(left / 1000);
    var days = Math.floor(total / 86400);
    var hours = Math.floor((total % 86400) / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    dom.statCountdown.textContent = (days > 0 ? days + '일 ' : '') + pad(hours) + ':' + pad(mins) + ':' + pad(secs);
  }

  /* =========================================================
   * 4. 현황 불러오기 / 신청
   * ======================================================= */
  function refreshStatus() {
    return call('status').then(function (res) {
      if (!applyStatus(res)) {
        if (res && res.message && dom.modeBanner && hasServer()) {
          dom.modeBanner.hidden = false;
          dom.modeBanner.innerHTML = '서버 연결에 문제가 있습니다: ' + escapeHtml(res.message);
        }
        state.open = isOpenNow();
        renderAll();
      }
      return res;
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function handleApply(event) {
    if (event) event.preventDefault();
    if (!state.open) {
      setMsg(dom.applyMsg, '신청이 마감되었습니다.', 'error');
      renderAll();
      return;
    }
    if (state.submitting) return;

    var nickname = cleanNickname(dom.nickname.value);
    var handle = normHandle(dom.instagram.value);

    dom.nickname.classList.remove('invalid');
    dom.instagram.classList.remove('invalid');

    if (!nickname) {
      dom.nickname.classList.add('invalid');
      dom.nickname.focus();
      setMsg(dom.applyMsg, '닉네임을 입력해 주세요.', 'error');
      return;
    }
    if (nickname.length > 20) {
      dom.nickname.classList.add('invalid');
      setMsg(dom.applyMsg, '닉네임은 20자까지 입력할 수 있습니다.', 'error');
      return;
    }
    if (!handle || !validHandle(handle)) {
      dom.instagram.classList.add('invalid');
      dom.instagram.focus();
      setMsg(dom.applyMsg, '인스타그램 아이디를 입력해 주세요. (@ 제외, 영문·숫자·._ 30자 이내)', 'error');
      return;
    }

    state.submitting = true;
    if (dom.applySubmit) {
      dom.applySubmit.disabled = true;
      dom.applySubmit.textContent = '신청 중…';
    }
    setMsg(dom.applyMsg, '신청을 접수하고 있어요…', 'info');

    call('apply', { nickname: nickname, instagram: handle }).then(function (res) {
      state.submitting = false;
      if (dom.applySubmit) {
        dom.applySubmit.disabled = false;
        dom.applySubmit.textContent = '신청하기';
      }

      if (res && res.ok) {
        state.submitted = true;
        state.applicantCount = (res.data && typeof res.data.applicantCount === 'number')
          ? res.data.applicantCount
          : state.applicantCount + 1;
        if (dom.doneNick) dom.doneNick.textContent = nickname;
        if (dom.doneHandle) dom.doneHandle.textContent = '@' + handle;
        setMsg(dom.applyMsg, '', '');
        renderAll();
        if (dom.applyDone) {
          dom.applyDone.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      var code = res && res.code;
      var msg = res && res.message;
      if (code === 'duplicate') {
        dom.instagram.classList.add('invalid');
        setMsg(dom.applyMsg, '이미 신청된 인스타그램 계정이에요. 한 계정으로 한 번만 신청할 수 있습니다.', 'error');
      } else if (code === 'closed') {
        state.open = false;
        renderAll();
        setMsg(dom.applyMsg, '신청이 마감되었습니다.', 'error');
      } else if (code === 'invalid') {
        setMsg(dom.applyMsg, msg || '입력 값을 다시 확인해 주세요.', 'error');
      } else {
        setMsg(dom.applyMsg, msg || '신청에 실패했습니다. 잠시 후 다시 시도해 주세요.', 'error');
      }
    });
  }

  function resetApplyForm() {
    state.submitted = false;
    dom.nickname.value = '';
    dom.instagram.value = '';
    dom.nickname.classList.remove('invalid');
    dom.instagram.classList.remove('invalid');
    setMsg(dom.applyMsg, '', '');
    renderAll();
    dom.nickname.focus();
  }

  /* =========================================================
   * 5. 관리자
   * ======================================================= */
  function openAdmin() {
    if (state.authed) {
      showAdminPanel();
      refreshApplicants(true);
    } else {
      if (dom.adminPanel) dom.adminPanel.hidden = true;
      if (dom.adminLogin) dom.adminLogin.hidden = false;
      setMsg(dom.adminLoginMsg, '', '');
    }
    if (dom.adminModal) dom.adminModal.hidden = false;
    document.body.classList.add('locked');
    setTimeout(function () {
      var target = state.authed ? dom.setWinnerCount : dom.adminPw;
      if (target) target.focus();
    }, 120);
    syncApiFields();
  }

  function closeAdmin() {
    if (dom.adminModal) dom.adminModal.hidden = true;
    document.body.classList.remove('locked');
  }

  function showAdminPanel() {
    if (dom.adminLogin) dom.adminLogin.hidden = true;
    if (dom.adminPanel) dom.adminPanel.hidden = false;
    if (dom.setWinnerCount) dom.setWinnerCount.value = String(state.winnerCount);
    if (dom.setDeadline) dom.setDeadline.value = toInputValue(state.deadline);
    renderApplicants();
    renderAdminMeta();
  }

  function handleAdminLogin(event) {
    if (event) event.preventDefault();
    var pw = dom.adminPw.value;
    if (!pw) {
      setMsg(dom.adminLoginMsg, '비밀번호를 입력해 주세요.', 'error');
      return;
    }
    if (dom.adminLoginBtn) { dom.adminLoginBtn.disabled = true; dom.adminLoginBtn.textContent = '확인 중…'; }
    setMsg(dom.adminLoginMsg, '', '');

    call('admin_login', { password: pw }).then(function (res) {
      if (dom.adminLoginBtn) { dom.adminLoginBtn.disabled = false; dom.adminLoginBtn.textContent = '로그인'; }

      if (!res || !res.ok) {
        var msg = (res && res.code === 'unauthorized')
          ? '비밀번호가 올바르지 않습니다.'
          : (res && res.message ? res.message : '로그인에 실패했습니다.');
        setMsg(dom.adminLoginMsg, msg, 'error');
        return;
      }
      state.password = pw;
      state.authed = true;
      dom.adminPw.value = '';
      var data = res.data || {};
      if (data.settings) {
        if (typeof data.settings.winnerCount === 'number') state.winnerCount = data.settings.winnerCount;
        if (data.settings.deadline) {
          var d = parseKst(data.settings.deadline);
          if (!isNaN(d.getTime())) state.deadline = d;
        }
        if (data.settings.lastDraw) state.lastDraw = data.settings.lastDraw;
      }
      state.applicants = Array.isArray(data.applicants) ? data.applicants : [];
      state.applicantCount = state.applicants.length;
      state.open = isOpenNow();
      renderAll();
      showAdminPanel();
    });
  }

  function refreshApplicants(silent) {
    if (!state.authed) return Promise.resolve();
    return call('admin_login', { password: state.password }).then(function (res) {
      if (res && res.ok) {
        var data = res.data || {};
        state.applicants = Array.isArray(data.applicants) ? data.applicants : [];
        state.applicantCount = state.applicants.length;
        if (data.settings && typeof data.settings.winnerCount === 'number') {
          state.winnerCount = data.settings.winnerCount;
        }
        renderAll();
        renderApplicants();
        if (!silent) setMsg(dom.drawMsg, '신청자 목록을 새로 불러왔습니다.', 'info');
      } else if (res && res.code === 'unauthorized') {
        state.authed = false;
        if (dom.adminPanel) dom.adminPanel.hidden = true;
        if (dom.adminLogin) dom.adminLogin.hidden = false;
        setMsg(dom.adminLoginMsg, '다시 로그인해 주세요.', 'error');
      } else if (!silent) {
        setMsg(dom.drawMsg, (res && res.message) || '목록을 불러오지 못했습니다.', 'error');
      }
    });
  }

  function renderApplicants() {
    if (!dom.applicantRows) return;
    var list = state.applicants.slice().sort(function (a, b) {
      return String(a.appliedAt || '').localeCompare(String(b.appliedAt || ''));
    });
    dom.applicantRows.innerHTML = '';
    if (!list.length) {
      if (dom.applicantEmpty) dom.applicantEmpty.hidden = false;
      return;
    }
    if (dom.applicantEmpty) dom.applicantEmpty.hidden = true;

    list.forEach(function (a, i) {
      var tr = document.createElement('tr');

      var tdIdx = document.createElement('td');
      tdIdx.className = 'idx';
      tdIdx.textContent = String(i + 1);

      var tdNick = document.createElement('td');
      tdNick.textContent = a.nickname || '-';

      var tdHandle = document.createElement('td');
      tdHandle.className = 'handle';
      tdHandle.textContent = a.instagram || '';

      var tdTime = document.createElement('td');
      tdTime.className = 'time';
      tdTime.textContent = a.appliedAt ? fmtDateTimeShort(a.appliedAt) : '';

      var tdDel = document.createElement('td');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row-del';
      btn.textContent = '삭제';
      btn.addEventListener('click', function () { deleteApplicant(a); });
      tdDel.appendChild(btn);

      tr.appendChild(tdIdx);
      tr.appendChild(tdNick);
      tr.appendChild(tdHandle);
      tr.appendChild(tdTime);
      tr.appendChild(tdDel);
      dom.applicantRows.appendChild(tr);
    });
  }

  function deleteApplicant(applicant) {
    if (!applicant) return;
    var label = (applicant.instagram || '') + (applicant.nickname ? ' (' + applicant.nickname + ')' : '');
    if (!window.confirm(label + ' 님의 신청을 삭제할까요?\n삭제하면 되돌릴 수 없습니다.')) return;

    call('admin_delete_applicant', { password: state.password, id: applicant.id, instagram: applicant.instagram }).then(function (res) {
      if (res && res.ok) {
        var data = res.data || {};
        state.applicants = Array.isArray(data.applicants) ? data.applicants : state.applicants.filter(function (a) { return a.id !== applicant.id; });
        state.applicantCount = state.applicants.length;
        renderAll();
        renderApplicants();
        setMsg(dom.drawMsg, '신청자를 삭제했습니다.', 'ok');
      } else {
        setMsg(dom.drawMsg, (res && res.message) || '삭제하지 못했습니다.', 'error');
      }
    });
  }

  function saveSettings() {
    var wc = parseInt(dom.setWinnerCount.value, 10);
    var dlValue = dom.setDeadline.value;
    if (!(wc >= 1 && wc <= 200)) {
      setMsg(dom.settingsMsg, '당첨 인원은 1~200명 사이로 입력해 주세요.', 'error');
      return;
    }
    if (!dlValue) {
      setMsg(dom.settingsMsg, '마감 일시를 선택해 주세요.', 'error');
      return;
    }
    var dlDate = parseKst(dlValue);
    if (isNaN(dlDate.getTime())) {
      setMsg(dom.settingsMsg, '마감 일시 형식이 올바르지 않습니다.', 'error');
      return;
    }
    if (dom.saveSettingsBtn) { dom.saveSettingsBtn.disabled = true; dom.saveSettingsBtn.textContent = '저장 중…'; }
    setMsg(dom.settingsMsg, '', '');

    call('admin_update_settings', {
      password: state.password,
      winnerCount: wc,
      deadline: dlValue
    }).then(function (res) {
      if (dom.saveSettingsBtn) { dom.saveSettingsBtn.disabled = false; dom.saveSettingsBtn.textContent = '설정 저장'; }
      if (res && res.ok) {
        state.winnerCount = wc;
        state.deadline = dlDate;
        state.open = isOpenNow();
        var data = res.data || {};
        if (data.applicants) {
          state.applicants = data.applicants;
          state.applicantCount = data.applicants.length;
        }
        renderAll();
        renderApplicants();
        setMsg(dom.settingsMsg, '저장했습니다. 마감 ' + fmtFull(dlDate) + ' · 당첨 ' + wc + '명', 'ok');
      } else {
        setMsg(dom.settingsMsg, (res && res.message) || '설정을 저장하지 못했습니다.', 'error');
      }
    });
  }

  function exportCsv() {
    if (!state.applicants.length) {
      setMsg(dom.drawMsg, '내보낼 신청자가 없습니다.', 'error');
      return;
    }
    var rows = [['번호', '닉네임', '인스타그램', '신청 시각']];
    state.applicants.slice().sort(function (a, b) {
      return String(a.appliedAt || '').localeCompare(String(b.appliedAt || ''));
    }).forEach(function (a, i) {
      rows.push([String(i + 1), a.nickname || '', a.instagram || '', a.appliedAt || '']);
    });
    var csv = '\ufeff' + rows.map(function (row) {
      return row.map(function (cell) {
        var s = String(cell == null ? '' : cell);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');

    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'megumin-applicants-' + stamp() + '.csv');
  }

  function seedDemo() {
    var samples = [
      ['메구밍러버', 'megumin_love'], ['폭렬마도사', 'explosion_mage'], ['크림슨', 'crimson_chan'],
      ['아쿠아팬', 'aqua_404'], ['다크니스', 'lalatina_knight'], ['카즈마', 'kazuma_sato'],
      ['윤윤', 'yoon2_2'], ['모카', 'mocha_latte'], ['하루', 'haru_day'], ['레나', 'rena_star'],
      ['치즈', 'cheese_cat'], ['미오', 'mio_bb'], ['유이', 'yui_guitar'], ['아즈사', 'azusa_tea'],
      ['무기', 'mugi_keyboard'], ['리츠', 'ritsu_drum'], ['나츠', 'natsu_summer'], ['코코아', 'cocoa_hot'],
      ['치노', 'chino_kafe'], ['리제', 'rize_rabbit'], ['샤로', 'sharo_blue'], ['티피', 'tippy_hat'],
      ['메구', 'megu_3'], [' Crimson', 'crimson_3']
    ];
    var list = demoApplicants();
    samples.forEach(function (s, i) {
      var handle = normHandle(s[1]);
      if (list.some(function (a) { return normHandle(a.instagram) === handle; })) return;
      list.push({
        id: makeId(),
        nickname: s[0].trim(),
        instagram: '@' + handle,
        appliedAt: new Date(Date.now() - (samples.length - i) * 60000).toISOString()
      });
    });
    demoSaveApplicants(list);
    state.applicants = demoApplicants();
    state.applicantCount = state.applicants.length;
    renderAll();
    renderApplicants();
    setMsg(dom.drawMsg, '샘플 신청자 ' + state.applicants.length + '명을 넣었습니다. 추첨을 연습해 보세요.', 'ok');
  }

  function clearDemo() {
    if (!window.confirm('이 브라우저에 저장된 데모 신청자를 모두 지울까요?')) return;
    demoSaveApplicants([]);
    state.applicants = [];
    state.applicantCount = 0;
    renderAll();
    renderApplicants();
    setMsg(dom.drawMsg, '데모 신청자를 모두 지웠습니다.', 'info');
  }

  function syncApiFields() {
    if (dom.apiUrl) dom.apiUrl.value = apiUrl();
    updateApiHint();
  }

  function updateApiHint() {
    var url = (dom.apiUrl && dom.apiUrl.value ? dom.apiUrl.value : apiUrl()).trim();
    if (!dom.apiCodeHint) return;
    dom.apiCodeHint.textContent = url
      ? 'config.js → apiUrl: "' + url + '"'
      : 'config.js → apiUrl: ""';
  }

  function saveApiUrl() {
    var url = (dom.apiUrl.value || '').trim();
    if (url && !/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
      setMsg(dom.apiMsg, 'Apps Script 웹 앱 주소(.../exec)를 넣어 주세요. (/dev 주소는 배포용이 아닙니다)', 'error');
      return;
    }
    try {
      if (url) localStorage.setItem(LS_API, url);
      else localStorage.removeItem(LS_API);
    } catch (e) {
      setMsg(dom.apiMsg, '이 브라우저에 저장할 수 없습니다.', 'error');
      return;
    }
    updateApiHint();
    setMsg(dom.apiMsg, url ? '이 브라우저에 저장했습니다. 모든 방문자에게 적용하려면 config.js도 수정해 주세요.' : '저장된 주소를 지웠습니다.', 'ok');
    refreshStatus().then(function (res) {
      if (res && res.ok) {
        setMsg(dom.apiMsg, (url ? '연결되었습니다. ' : '데모 모드로 돌아왔습니다. ') +
          '현재 신청자 ' + state.applicantCount + '명 · 마감 ' + fmtFull(state.deadline), 'ok');
      }
    });
    if (state.authed) refreshApplicants(true);
  }

  function testApiUrl() {
    var url = (dom.apiUrl.value || '').trim();
    if (!url) {
      setMsg(dom.apiMsg, '주소를 먼저 입력해 주세요.', 'error');
      return;
    }
    setMsg(dom.apiMsg, '연결을 확인하고 있어요…', 'info');
    var sep = url.indexOf('?') >= 0 ? '&' : '?';
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 12000) : null;
    fetch(url + sep + 'action=status&_=' + Date.now(), {
      method: 'GET', cache: 'no-store', redirect: 'follow',
      signal: controller ? controller.signal : undefined
    }).then(function (res) { return res.text(); })
      .then(function (text) {
        var data = JSON.parse(text);
        if (!data || !data.ok) throw new Error((data && data.message) || '응답이 올바르지 않습니다.');
        var d = data.data || {};
        setMsg(dom.apiMsg, '연결 성공 · 신청자 ' + (d.applicantCount || 0) + '명 · 마감 ' + (d.deadline || '-') + ' · 당첨 ' + (d.winnerCount || '-') + '명', 'ok');
      })
      .catch(function (err) {
        setMsg(dom.apiMsg, '연결 실패: ' + (err && err.message ? err.message : '알 수 없는 오류') +
          ' — 배포 설정의 "액세스: 모든 사용자"와 /exec 주소를 확인해 주세요.', 'error');
      })
      .then(function () { if (timer) clearTimeout(timer); });
  }

  function clearApiUrl() {
    try { localStorage.removeItem(LS_API); } catch (e) { /* noop */ }
    if (dom.apiUrl) dom.apiUrl.value = CFG.apiUrl || '';
    updateApiHint();
    setMsg(dom.apiMsg, CFG.apiUrl ? '저장값을 지우고 config.js 값으로 돌아갑니다.' : '주소를 해제했습니다. 연습(데모) 모드로 동작합니다.', 'info');
    refreshStatus();
  }

  function logout() {
    state.authed = false;
    state.password = null;
    state.applicants = [];
    if (dom.adminPw) dom.adminPw.value = '';
    if (dom.adminPanel) dom.adminPanel.hidden = true;
    if (dom.adminLogin) dom.adminLogin.hidden = false;
    setMsg(dom.adminLoginMsg, '로그아웃했습니다.', 'info');
    renderAll();
  }

  /* =========================================================
   * 6. 다운로드 유틸
   * ======================================================= */
  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      if (a.parentNode) a.parentNode.removeChild(a);
    }, 2000);
  }

  /* =========================================================
   * 7. 추첨 엔진 (canvas)
   * ======================================================= */
  function createDrawEngine(canvas) {
    var ctx = canvas.getContext('2d');
    var W = canvas.width;
    var H = canvas.height;
    var FONT = '"Noto Sans KR", system-ui, -apple-system, sans-serif';
    var DISPLAY = '"Black Han Sans", "Noto Sans KR", system-ui, sans-serif';

    var T = {
      gatherEnd: 2900,
      chargeEnd: 3550,
      boomStart: 3400,
      boomEnd: 4250,
      revealStart: 4100,
      step: 130,
      cardDur: 460
    };

    var raf = 0;
    var running = false;
    var t0 = 0;
    var labels = [];
    var sparks = [];
    var confetti = [];
    var winners = [];
    var boomInit = false;
    var confettiTimer = 0;
    var finishAt = 0;
    var revealedAt = 0;
    var finished = false;

    var recorder = null;
    var chunks = [];
    var videoBlob = null;
    var recMime = '';
    var onFinished = null;
    var onVideoReady = null;
    var onVideoUnsupported = null;

    var embers = [];
    for (var e = 0; e < 60; e++) {
      embers.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: 0.6 + Math.random() * 2.2,
        s: 8 + Math.random() * 26,
        a: 0.06 + Math.random() * 0.22,
        ph: Math.random() * Math.PI * 2
      });
    }

    function rnd(a, b) { return a + Math.random() * (b - a); }

    function roundRect(g, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    }

    function fitFont(g, text, maxW, start, min, weight) {
      var size = start;
      while (size > min) {
        g.font = (weight || '800') + ' ' + size + 'px ' + FONT;
        if (g.measureText(text).width <= maxW) break;
        size -= 1;
      }
      g.font = (weight || '800') + ' ' + size + 'px ' + FONT;
      return size;
    }

    function truncate(g, text, maxW) {
      var s = String(text == null ? '' : text);
      if (g.measureText(s).width <= maxW) return s;
      while (s.length > 1 && g.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      return s + '…';
    }

    function paintBackground(g, t) {
      var grd = g.createRadialGradient(W / 2, H * 0.46, 40, W / 2, H * 0.5, W * 0.72);
      grd.addColorStop(0, '#310810');
      grd.addColorStop(0.42, '#190409');
      grd.addColorStop(1, '#06010a');
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);

      // 상단/하단 비네트
      var vg = g.createLinearGradient(0, 0, 0, H);
      vg.addColorStop(0, 'rgba(255,80,40,0.10)');
      vg.addColorStop(0.35, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.55)');
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);

      // embers
      for (var i = 0; i < embers.length; i++) {
        var p = embers[i];
        var yy = (p.y - t * 0.012 * p.s) % H;
        if (yy < 0) yy += H;
        var aa = p.a * (0.6 + 0.4 * Math.sin(t * 0.002 + p.ph));
        g.beginPath();
        g.arc(p.x + Math.sin(t * 0.001 + p.ph) * 12, yy, p.r, 0, Math.PI * 2);
        g.fillStyle = 'rgba(255,' + (150 + Math.round(60 * Math.sin(p.ph))) + ',90,' + aa.toFixed(3) + ')';
        g.fill();
      }

      // 코너 워터마크 라인
      g.strokeStyle = 'rgba(255,190,110,0.14)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(28, 28); g.lineTo(112, 28); g.moveTo(28, 28); g.lineTo(28, 92);
      g.moveTo(W - 28, H - 28); g.lineTo(W - 112, H - 28); g.moveTo(W - 28, H - 28); g.lineTo(W - 28, H - 92);
      g.stroke();
    }

    function makeLabels(entries) {
      var list = [];
      var n = entries.length;
      for (var i = 0; i < n; i++) {
        var edge = i % 4;
        var sx, sy;
        if (edge === 0) { sx = -70 - Math.random() * 110; sy = Math.random() * H; }
        else if (edge === 1) { sx = W + 70 + Math.random() * 110; sy = Math.random() * H; }
        else if (edge === 2) { sx = Math.random() * W; sy = -50 - Math.random() * 80; }
        else { sx = Math.random() * W; sy = H + 50 + Math.random() * 80; }
        list.push({
          text: entries[i].handle,
          sx: sx,
          sy: sy,
          ang: i * 2.399963 + Math.random() * 0.6,
          spin: (0.55 + Math.random() * 0.7) * (i % 2 ? 1 : -1),
          delay: Math.random() * 480,
          radius: 360 + Math.random() * 340,
          ring: 100 + Math.min(64, entries.length * 2.6) + Math.random() * 46,
          drift: (Math.random() - 0.5) * 90,
          size: 17 + Math.round(Math.random() * 5),
          vx: 0,
          vy: 0
        });
      }
      return list;
    }

    function labelState(l, t) {
      var dur = 2450;
      var p = clamp((t - l.delay) / dur, 0, 1);
      var ease = 1 - Math.pow(1 - p, 3);
      var ang = l.ang + t * 0.00092 * l.spin;
      var rad = lerp(l.radius, l.ring, ease);
      // 폭발 직전, 중앙으로 빨려듬
      var pullStart = T.chargeEnd - 280;
      var collapse = t > pullStart ? clamp((t - pullStart) / 280, 0, 1) : 0;
      rad *= (1 - 0.88 * collapse);
      var tx = W / 2 + Math.cos(ang) * rad * 1.55;
      var ty = H / 2 + Math.sin(ang) * rad * 0.9 + l.drift * (1 - ease) * 0.5;
      return {
        x: lerp(l.sx, tx, ease),
        y: lerp(l.sy, ty, ease),
        ease: ease,
        collapse: collapse
      };
    }

    function paintGather(g, t) {
      // 상단 라벨
      var headA = clamp(t / 460, 0, 1);
      g.globalAlpha = headA;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.font = '700 15px ' + FONT;
      g.fillStyle = 'rgba(255,206,140,0.85)';
      g.fillText('2026 MEGUMIN BIRTHDAY  ·  SPECIAL GIVEAWAY', W / 2, 58);
      g.font = '400 34px ' + DISPLAY;
      g.fillStyle = '#fff3e0';
      g.shadowColor = 'rgba(255,120,50,0.5)';
      g.shadowBlur = 18;
      g.fillText('참가자 ' + labels.length + '명', W / 2, 104);
      g.shadowBlur = 0;
      g.globalAlpha = 1;

      // 소용돌이 궤적
      var swirlAlpha = 0.1 + 0.16 * clamp(t / T.gatherEnd, 0, 1);
      for (var k = 0; k < 3; k++) {
        g.beginPath();
        var baseR = 120 + k * 105;
        var rot = t * 0.0011 * (k % 2 ? -1 : 1);
        for (var a = 0; a <= Math.PI * 2 + 0.1; a += 0.08) {
          var rr = baseR * (0.72 + 0.28 * Math.sin(a * 1.5 + rot));
          var x = W / 2 + Math.cos(a + rot) * rr;
          var y = H / 2 + Math.sin(a + rot) * rr * 0.78;
          if (a === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.strokeStyle = 'rgba(255,120,70,' + swirlAlpha.toFixed(3) + ')';
        g.lineWidth = k === 0 ? 1.6 : 1;
        g.stroke();
      }

      // 중앙 코어 글로우
      var core = clamp((t - 1200) / (T.chargeEnd - 1200), 0, 1);
      if (core > 0) {
        var cg = g.createRadialGradient(W / 2, H / 2, 4, W / 2, H / 2, 60 + 150 * core);
        cg.addColorStop(0, 'rgba(255,240,190,' + (0.55 * core).toFixed(3) + ')');
        cg.addColorStop(0.35, 'rgba(255,120,60,' + (0.34 * core).toFixed(3) + ')');
        cg.addColorStop(1, 'rgba(255,60,40,0)');
        g.fillStyle = cg;
        g.fillRect(W / 2 - 260, H / 2 - 260, 520, 520);
      }

      // 계정 라벨
      var fontScale = labels.length > 10 ? Math.max(0.62, 1 - (labels.length - 10) * 0.022) : 1;
      for (var i = 0; i < labels.length; i++) {
        var l = labels[i];
        var st = labelState(l, t);
        var alpha;
        if (t < T.chargeEnd) {
          alpha = (0.62 + 0.38 * st.ease) * (t < 200 ? t / 200 : 1);
        } else {
          var out = (t - T.chargeEnd) / 620;
          alpha = clamp(1 - out, 0, 1);
          st.x = W / 2 + (st.x - W / 2) * (1 + out * 2.6);
          st.y = H / 2 + (st.y - H / 2) * (1 + out * 2.6);
        }
        if (alpha <= 0.01) continue;
        var size = (l.size + 3 * st.ease + 4 * st.collapse) * fontScale;
        g.font = '700 ' + size.toFixed(1) + 'px ' + FONT;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.shadowColor = 'rgba(255,170,90,' + (0.7 * alpha).toFixed(3) + ')';
        g.shadowBlur = 12 + 18 * st.ease;
        g.fillStyle = 'rgba(255,' + Math.round(238 - 18 * st.ease) + ',' + Math.round(220 - 40 * st.ease) + ',' + alpha.toFixed(3) + ')';
        g.fillText(l.text, st.x, st.y);
        g.shadowBlur = 0;
      }
    }

    function initBoom() {
      sparks = [];
      for (var i = 0; i < 260; i++) {
        var ang = Math.random() * Math.PI * 2;
        var sp = rnd(160, 1050);
        var palette = ['#ff4b2b', '#ff8a3d', '#ffd166', '#fff1c1', '#ff2d55', '#ffb347'];
        sparks.push({
          x: W / 2 + Math.cos(ang) * rnd(0, 30),
          y: H / 2 + Math.sin(ang) * rnd(0, 30),
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp * 0.78,
          life: rnd(0.7, 1.9),
          age: 0,
          size: rnd(1.5, 5.2),
          color: palette[Math.floor(Math.random() * palette.length)],
          spin: rnd(-6, 6)
        });
      }
    }

    function paintSparks(g) {
      for (var i = 0; i < sparks.length; i++) {
        var s = sparks[i];
        s.age += 0.016;
        if (s.age > s.life) continue;
        s.x += s.vx * 0.016;
        s.y += s.vy * 0.016;
        s.vx *= 0.985;
        s.vy = s.vy * 0.985 + 240 * 0.016;
        var k = 1 - s.age / s.life;
        g.globalAlpha = Math.max(0, k);
        g.fillStyle = s.color;
        g.beginPath();
        g.arc(s.x, s.y, s.size * (0.5 + k * 0.8), 0, Math.PI * 2);
        g.fill();
        // 잔상
        g.globalAlpha = Math.max(0, k * 0.35);
        g.beginPath();
        g.arc(s.x - s.vx * 0.012, s.y - s.vy * 0.012, s.size * 0.7, 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
    }

    function paintBoom(g, t) {
      var p = (t - T.boomStart) / 1000;
      if (p < 0) return;

      // 섬광
      var flash = Math.max(0, 1 - p / 0.42);
      if (flash > 0) {
        g.fillStyle = 'rgba(255,245,220,' + (0.85 * flash * flash).toFixed(3) + ')';
        g.fillRect(0, 0, W, H);
      }

      // 파티클
      paintSparks(g);

      // 충격파 링
      if (p < 0.7) {
        var ringP = p / 0.7;
        g.beginPath();
        g.arc(W / 2, H / 2, 30 + ringP * 620, 0, Math.PI * 2);
        g.strokeStyle = 'rgba(255,' + Math.round(220 - 90 * ringP) + ',160,' + (0.55 * (1 - ringP)).toFixed(3) + ')';
        g.lineWidth = 18 * (1 - ringP) + 1;
        g.stroke();
      }

      // "펑!"
      var bp = (t - T.boomStart) / 1250;
      if (bp >= 0 && bp <= 1) {
        var scale = bp < 0.16 ? lerp(0.35, 1.22, bp / 0.16) : lerp(1.22, 1.0, clamp((bp - 0.16) / 0.22, 0, 1));
        var alpha = bp > 0.72 ? clamp(1 - (bp - 0.72) / 0.28, 0, 1) : 1;
        g.save();
        g.translate(W / 2, H / 2);
        g.scale(scale, scale);
        g.rotate(-0.045);
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = '400 168px ' + DISPLAY;
        g.lineWidth = 18;
        g.strokeStyle = 'rgba(120,8,20,' + (0.85 * alpha).toFixed(3) + ')';
        g.strokeText('펑!', 0, 0);
        var tg = g.createLinearGradient(0, -90, 0, 90);
        tg.addColorStop(0, '#fff6cc');
        tg.addColorStop(0.45, '#ffd166');
        tg.addColorStop(1, '#ff7a2f');
        g.fillStyle = tg;
        g.globalAlpha = alpha;
        g.shadowColor = 'rgba(255,120,50,0.9)';
        g.shadowBlur = 50;
        g.fillText('펑!', 0, 0);
        g.shadowBlur = 0;
        g.restore();
        g.globalAlpha = 1;
      }
    }

    function cardLayout(n) {
      var areaX = 64, areaW = W - 128, areaTop = 170, areaBottom = H - 84;
      var cols, rows;
      if (n <= 1) { cols = 1; rows = 1; }
      else if (n <= 2) { cols = 2; rows = 1; }
      else if (n <= 3) { cols = 3; rows = 1; }
      else if (n <= 4) { cols = 2; rows = 2; }
      else if (n <= 6) { cols = 3; rows = 2; }
      else if (n <= 8) { cols = 4; rows = 2; }
      else if (n <= 10) { cols = 5; rows = 2; }
      else if (n <= 12) { cols = 6; rows = 2; }
      else if (n <= 15) { cols = 5; rows = 3; }
      else if (n <= 20) { cols = 5; rows = 4; }
      else { cols = Math.ceil(Math.sqrt(n * 2)); rows = Math.ceil(n / cols); }

      var gap = 14;
      var cw = (areaW - gap * (cols - 1)) / cols;
      var ch = (areaBottom - areaTop - gap * (rows - 1)) / rows;
      if (n === 1) { cw = Math.min(700, areaW); ch = Math.min(300, ch); }
      var gridW = cw * cols + gap * (cols - 1);
      var gridH = ch * rows + gap * (rows - 1);
      var sx = (W - gridW) / 2;
      var sy = areaTop + (areaBottom - areaTop - gridH) / 2;

      var rects = [];
      for (var i = 0; i < n; i++) {
        var r = Math.floor(i / cols);
        var c = i % cols;
        rects.push({ x: sx + c * (cw + gap), y: sy + r * (ch + gap), w: cw, h: ch });
      }
      return rects;
    }

    function paintCard(g, r, item, prog, rank) {
      var s = 0.68 + 0.32 * easeOutBack(clamp(prog, 0, 1));
      var cx = r.x + r.w / 2;
      var cy = r.y + r.h / 2;
      g.save();
      g.translate(cx, cy);
      g.scale(s, s);
      g.translate(-cx, -cy);
      g.globalAlpha = clamp(prog * 1.8, 0, 1);

      g.shadowColor = 'rgba(255,110,50,0.42)';
      g.shadowBlur = 28;
      roundRect(g, r.x, r.y, r.w, r.h, 16);
      var grd = g.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
      grd.addColorStop(0, '#3d0e18');
      grd.addColorStop(0.5, '#260812');
      grd.addColorStop(1, '#15040a');
      g.fillStyle = grd;
      g.fill();
      g.shadowBlur = 0;

      g.lineWidth = 1.4;
      g.strokeStyle = 'rgba(255,200,120,0.55)';
      g.stroke();

      // 상단 골드 라인
      var lg = g.createLinearGradient(r.x, r.y, r.x + r.w, r.y);
      lg.addColorStop(0, 'rgba(255,200,97,0)');
      lg.addColorStop(0.5, 'rgba(255,200,97,0.85)');
      lg.addColorStop(1, 'rgba(255,200,97,0)');
      g.fillStyle = lg;
      g.fillRect(r.x + 10, r.y + 1.5, r.w - 20, 2);

      // 순번 배지
      g.beginPath();
      g.arc(r.x + 23, r.y + 23, 13, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,200,97,0.16)';
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(255,200,97,0.55)';
      g.stroke();
      g.fillStyle = '#ffd88a';
      g.font = '800 12px ' + FONT;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(rank), r.x + 23, r.y + 23.5);

      // 인스타 계정
      var maxW = r.w - 32;
      var baseSize = Math.min(32, Math.max(13, r.h * 0.21));
      var fs = fitFont(g, item.handle, maxW, baseSize, 10, '800');
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillStyle = '#ffffff';
      g.shadowColor = 'rgba(255,150,90,0.45)';
      g.shadowBlur = 14;
      g.font = '800 ' + fs + 'px ' + FONT;
      g.fillText(truncate(g, item.handle, maxW), r.x + r.w / 2, r.y + r.h * 0.53);
      g.shadowBlur = 0;

      // 닉네임
      if (r.h > 74) {
        g.font = '600 13px ' + FONT;
        g.fillStyle = 'rgba(255,214,170,0.85)';
        g.fillText(truncate(g, item.nickname || '-', r.w - 32), r.x + r.w / 2, r.y + r.h * 0.53 + 24);
      }
      g.restore();
      g.globalAlpha = 1;
    }

    function paintResults(g, t) {
      // 헤더
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.font = '700 15px ' + FONT;
      g.fillStyle = 'rgba(255,206,140,0.8)';
      g.fillText('2026 MEGUMIN BIRTHDAY  ·  SPECIAL GIVEAWAY', W / 2, 62);

      g.font = '400 44px ' + DISPLAY;
      g.fillStyle = '#fff7ea';
      g.shadowColor = 'rgba(255,120,50,0.55)';
      g.shadowBlur = 26;
      g.fillText('🎉 당첨자 ' + winners.length + '명', W / 2, 116);
      g.shadowBlur = 0;

      var ug = g.createLinearGradient(W / 2 - 130, 0, W / 2 + 130, 0);
      ug.addColorStop(0, 'rgba(255,200,97,0)');
      ug.addColorStop(0.5, 'rgba(255,200,97,0.9)');
      ug.addColorStop(1, 'rgba(255,200,97,0)');
      g.fillStyle = ug;
      g.fillRect(W / 2 - 130, 132, 260, 2);

      // 카드
      var rects = cardLayout(winners.length);
      for (var i = 0; i < winners.length; i++) {
        var start = T.revealStart + i * T.step;
        var prog = clamp((t - start) / T.cardDur, 0, 1);
        if (prog <= 0) continue;
        paintCard(g, rects[i], winners[i], prog, i + 1);
      }

      // 하단 워터마크
      g.textAlign = 'left';
      g.font = '600 13px ' + FONT;
      g.fillStyle = 'rgba(255,220,190,0.45)';
      g.fillText('2026 메구밍 생일 특전 나눔 · KST', 40, H - 34);
      g.textAlign = 'right';
      g.fillStyle = 'rgba(255,220,190,0.38)';
      g.fillText(fmtShort(new Date()), W - 40, H - 34);
    }

    function paintConfetti(g, t) {
      if (!revealedAt) return;
      if (t < revealedAt + 200) return;
      if (t - confettiTimer > 45) {
        confettiTimer = t;
        var colors = ['#ffd166', '#ff6a3d', '#ff2d55', '#fff1c1', '#ffa53d', '#ff8fb1'];
        for (var i = 0; i < 4; i++) {
          confetti.push({
            x: Math.random() * W,
            y: -20,
            vx: (Math.random() - 0.5) * 60,
            vy: 60 + Math.random() * 130,
            w: 4 + Math.random() * 6,
            h: 8 + Math.random() * 10,
            rot: Math.random() * Math.PI,
            vr: (Math.random() - 0.5) * 4,
            color: colors[Math.floor(Math.random() * colors.length)]
          });
        }
      }
      for (var k = confetti.length - 1; k >= 0; k--) {
        var c = confetti[k];
        c.x += c.vx * 0.016;
        c.y += c.vy * 0.016;
        c.vy += 22 * 0.016;
        c.rot += c.vr * 0.016;
        if (c.y > H + 30) { confetti.splice(k, 1); continue; }
        g.save();
        g.translate(c.x, c.y);
        g.rotate(c.rot);
        g.globalAlpha = 0.85;
        g.fillStyle = c.color;
        g.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
        g.restore();
      }
      g.globalAlpha = 1;
    }

    function render(t) {
      ctx.save();
      ctx.clearRect(0, 0, W, H);

      var shake = 0;
      if (t > T.boomStart && t < T.boomStart + 950) {
        shake = 18 * (1 - (t - T.boomStart) / 950);
      }
      if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);

      paintBackground(ctx, t);

      if (t >= T.revealStart && !revealedAt) revealedAt = t;

      if (t < T.revealStart + 120) {
        paintGather(ctx, t);
        if (t > T.boomStart) {
          if (!boomInit) { boomInit = true; initBoom(); }
          paintBoom(ctx, t);
        }
      } else {
        paintSparks(ctx);
        paintConfetti(ctx, t);
        paintResults(ctx, t);
      }

      ctx.restore();
    }

    function frame(ts) {
      if (!running) return;
      var t = performance.now() - t0;
      render(t);

      if (!finished && t >= finishAt) {
        finished = true;
        revealedAt = revealedAt || (t);
        if (onFinished) onFinished();
        if (recorder && recorder.state === 'recording') {
          setTimeout(function () {
            try { recorder.stop(); } catch (e) { /* noop */ }
          }, 700);
        }
      }
      raf = requestAnimationFrame(frame);
    }

    function pickRecorderMime() {
      var types = [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
        'video/mp4;codecs=avc1.42E01E',
        'video/mp4'
      ];
      if (!window.MediaRecorder) return '';
      for (var i = 0; i < types.length; i++) {
        try {
          if (MediaRecorder.isTypeSupported(types[i])) return types[i];
        } catch (e) { /* noop */ }
      }
      return '';
    }

    function startRecording() {
      chunks = [];
      videoBlob = null;
      recMime = '';
      if (!canvas.captureStream || !window.MediaRecorder) {
        if (onVideoUnsupported) onVideoUnsupported();
        return;
      }
      var mime = pickRecorderMime();
      if (!mime) {
        if (onVideoUnsupported) onVideoUnsupported();
        return;
      }
      try {
        var stream = canvas.captureStream(30);
        recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
        recMime = mime;
        recorder.ondataavailable = function (ev) {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = function () {
          try {
            videoBlob = new Blob(chunks, { type: (recMime || 'video/webm').split(';')[0] });
          } catch (e) { videoBlob = null; }
          if (videoBlob && onVideoReady) onVideoReady(videoBlob, recMime.indexOf('mp4') >= 0 ? 'mp4' : 'webm');
        };
        recorder.start(250);
      } catch (e) {
        recorder = null;
        if (onVideoUnsupported) onVideoUnsupported();
      }
    }

    function stopRecording() {
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch (e) { /* noop */ }
      }
    }

    return {
      setCallbacks: function (cb) {
        onFinished = cb.onFinished || null;
        onVideoReady = cb.onVideoReady || null;
        onVideoUnsupported = cb.onVideoUnsupported || null;
      },
      run: function (options) {
        winners = options.winners.slice(0, 60);
        labels = makeLabels(options.entries);
        sparks = [];
        confetti = [];
        boomInit = false;
        finished = false;
        revealedAt = 0;
        confettiTimer = 0;
        finishAt = T.revealStart + winners.length * T.step + T.cardDur + 700;

        running = true;
        t0 = performance.now();
        startRecording();
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(frame);
      },
      stop: function () {
        running = false;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        stopRecording();
      },
      reset: function () {
        this.stop();
        ctx.clearRect(0, 0, W, H);
      },
      getVideo: function () { return { blob: videoBlob, mime: recMime }; },
      isFinished: function () { return finished; },
      snapshot: function () {
        var out = document.createElement('canvas');
        out.width = W;
        out.height = H;
        var g = out.getContext('2d');
        paintBackground(g, 0);
        paintResults(g, T.revealStart + winners.length * T.step + T.cardDur + 1000);
        return out.toDataURL('image/png');
      }
    };
  }

  /* =========================================================
   * 8. 추첨 실행
   * ======================================================= */
  var engine = null;

  function pickWinners(pool, count) {
    var arr = pool.slice();
    if (window.crypto && window.crypto.getRandomValues) {
      var buf = new Uint32Array(arr.length);
      for (var attempt = 0; attempt < 8; attempt++) {
        window.crypto.getRandomValues(buf);
        for (var i = arr.length - 1; i > 0; i--) {
          var j = buf[i] % (i + 1);
          var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        }
      }
    } else {
      for (var k = arr.length - 1; k > 0; k--) {
        var m = Math.floor(Math.random() * (k + 1));
        var t = arr[k]; arr[k] = arr[m]; arr[m] = t;
      }
    }
    return arr.slice(0, count);
  }

  function openDrawStage() {
    if (dom.drawStage) dom.drawStage.hidden = false;
    document.body.classList.add('locked');
    if (dom.drawAgainBtn) dom.drawAgainBtn.hidden = true;
    if (dom.saveImageBtn) dom.saveImageBtn.disabled = true;
    if (dom.saveVideoBtn) { dom.saveVideoBtn.disabled = true; dom.saveVideoBtn.textContent = '영상 저장'; }
    if (dom.recBadge) dom.recBadge.hidden = false;
  }

  function closeDrawStage() {
    if (engine) engine.stop();
    if (dom.drawStage) dom.drawStage.hidden = true;
    document.body.classList.remove('locked');
    if (dom.recBadge) dom.recBadge.hidden = true;
    state.drawing = false;
    if (dom.drawBtn) dom.drawBtn.disabled = state.applicants.length === 0;
    if (dom.drawAgainBtn) dom.drawAgainBtn.hidden = true;
  }

  function startDraw() {
    if (state.drawing) return;
    var pool = state.applicants.slice();
    if (!pool.length) {
      setMsg(dom.drawMsg, '신청자가 없습니다. 신청자를 먼저 모아 주세요.', 'error');
      return;
    }
    var count = Math.min(state.winnerCount, pool.length);
    if (count < state.winnerCount) {
      setMsg(dom.drawMsg, '신청자가 ' + pool.length + '명이라 ' + count + '명만 추첨합니다.', 'info');
    } else {
      setMsg(dom.drawMsg, '', '');
    }

    var winners = pickWinners(pool, count).map(function (a) {
      return { handle: '@' + normHandle(a.instagram), nickname: a.nickname || '' };
    });

    state.drawing = true;
    openDrawStage();

    setTimeout(function () {
      engine.setCallbacks({
        onFinished: function () {
          state.drawing = false;
          if (dom.saveImageBtn) dom.saveImageBtn.disabled = false;
          if (dom.drawAgainBtn) dom.drawAgainBtn.hidden = false;
          saveDrawResult(winners);
        },
        onVideoReady: function (blob, ext) {
          if (dom.saveVideoBtn) {
            dom.saveVideoBtn.disabled = false;
            dom.saveVideoBtn.textContent = '영상 저장 (.' + ext + ')';
            dom.saveVideoBtn.dataset.ext = ext;
          }
          if (dom.recBadge) dom.recBadge.hidden = true;
        },
        onVideoUnsupported: function () {
          if (dom.saveVideoBtn) {
            dom.saveVideoBtn.disabled = true;
            dom.saveVideoBtn.textContent = '영상 녹화 미지원';
          }
          if (dom.recBadge) dom.recBadge.hidden = true;
        }
      });

      engine.run({
        entries: pool.map(function (a) {
          return { handle: '@' + normHandle(a.instagram), nickname: a.nickname || '' };
        }),
        winners: winners
      });
    }, 220);
  }

  function saveDrawResult(winners) {
    var payload = winners.map(function (w) {
      return { nickname: w.nickname, instagram: w.handle };
    });
    call('admin_save_draw', { password: state.password, winners: payload, at: new Date().toISOString() })
      .then(function (res) {
        if (res && res.ok) {
          state.lastDraw = (res.data && res.data.lastDraw) || { at: new Date().toISOString(), winners: payload };
          renderLastDraw();
        } else if (dom.drawMsg) {
          setMsg(dom.drawMsg, '추첨은 완료됐지만 결과 저장에 실패했어요: ' + ((res && res.message) || '알 수 없는 오류'), 'error');
        }
      });
  }

  function saveDrawImage() {
    if (!engine) return;
    try {
      var dataUrl = engine.snapshot();
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = 'megumin-draw-' + stamp() + '.png';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 2000);
    } catch (e) {
      setMsg(dom.drawMsg, '이미지를 저장하지 못했습니다: ' + (e && e.message ? e.message : ''), 'error');
    }
  }

  function saveDrawVideo() {
    if (!engine) return;
    var v = engine.getVideo();
    if (!v || !v.blob) {
      setMsg(dom.drawMsg, '아직 영상이 준비되지 않았습니다. 추첨이 끝난 뒤 다시 시도해 주세요.', 'error');
      return;
    }
    var ext = (dom.saveVideoBtn && dom.saveVideoBtn.dataset.ext) || (v.mime.indexOf('mp4') >= 0 ? 'mp4' : 'webm');
    downloadBlob(v.blob, 'megumin-draw-' + stamp() + '.' + ext);
  }

  /* =========================================================
   * 9. 초기화
   * ======================================================= */
  function cacheDom() {
    dom = {
      heroDeadline: $('#heroDeadline'),
      heroWinners: $('#heroWinners'),
      statDeadline: $('#statDeadline'),
      statWinners: $('#statWinners'),
      statApplicants: $('#statApplicants'),
      statCountdown: $('#statCountdown'),
      countdownNote: $('#countdownNote'),
      modeBanner: $('#modeBanner'),
      demoApplyNote: $('#demoApplyNote'),
      doneDemo: $('#doneDemo'),

      applyForm: $('#applyForm'),
      applyDone: $('#applyDone'),
      applyClosed: $('#applyClosed'),
      applyMsg: $('#applyMsg'),
      applySubmit: $('#applySubmit'),
      applyDeadline: $('#applyDeadline'),
      applyWinners: $('#applyWinners'),
      closedDeadline: $('#closedDeadline'),
      nickname: $('#nickname'),
      instagram: $('#instagram'),
      doneNick: $('#doneNick'),
      doneHandle: $('#doneHandle'),
      applyAnother: $('#applyAnother'),

      adminOpenBtn: $('#adminOpenBtn'),
      footAdminBtn: $('#footAdminBtn'),
      adminModal: $('#adminModal'),
      adminLogin: $('#adminLogin'),
      adminLoginForm: $('#adminLoginForm'),
      adminPw: $('#adminPw'),
      adminLoginBtn: $('#adminLoginBtn'),
      adminLoginMsg: $('#adminLoginMsg'),
      adminPanel: $('#adminPanel'),
      demoNote: $('#demoNote'),
      modePill: $('#modePill'),
      apiState: $('#apiState'),

      apiUrl: $('#apiUrl'),
      apiSaveBtn: $('#apiSaveBtn'),
      apiTestBtn: $('#apiTestBtn'),
      apiClearBtn: $('#apiClearBtn'),
      apiMsg: $('#apiMsg'),
      apiCodeHint: $('#apiCodeHint'),

      setWinnerCount: $('#setWinnerCount'),
      setDeadline: $('#setDeadline'),
      saveSettingsBtn: $('#saveSettingsBtn'),
      settingsMsg: $('#settingsMsg'),

      applicantRows: $('#applicantRows'),
      applicantEmpty: $('#applicantEmpty'),
      applicantCountBadge: $('#applicantCountBadge'),
      refreshBtn: $('#refreshBtn'),
      csvBtn: $('#csvBtn'),
      seedBtn: $('#seedBtn'),
      clearDemoBtn: $('#clearDemoBtn'),

      drawPoolCount: $('#drawPoolCount'),
      drawWinnerCount: $('#drawWinnerCount'),
      drawBtn: $('#drawBtn'),
      drawMsg: $('#drawMsg'),
      lastDrawBox: $('#lastDrawBox'),
      lastDrawAt: $('#lastDrawAt'),
      lastDrawList: $('#lastDrawList'),
      logoutBtn: $('#logoutBtn'),

      drawStage: $('#drawStage'),
      drawCanvas: $('#drawCanvas'),
      recBadge: $('#recBadge'),
      drawAgainBtn: $('#drawAgainBtn'),
      saveVideoBtn: $('#saveVideoBtn'),
      saveImageBtn: $('#saveImageBtn'),
      drawCloseBtn: $('#drawCloseBtn')
    };
  }

  function bindEvents() {
    if (dom.applyForm) dom.applyForm.addEventListener('submit', handleApply);
    if (dom.applyAnother) dom.applyAnother.addEventListener('click', resetApplyForm);
    if (dom.nickname) dom.nickname.addEventListener('input', function () { dom.nickname.classList.remove('invalid'); });
    if (dom.instagram) dom.instagram.addEventListener('input', function () { dom.instagram.classList.remove('invalid'); });

    [dom.adminOpenBtn, dom.footAdminBtn].forEach(function (btn) {
      if (btn) btn.addEventListener('click', openAdmin);
    });
    $$('[data-close="admin"]').forEach(function (el) {
      el.addEventListener('click', closeAdmin);
    });
    if (dom.adminLoginForm) dom.adminLoginForm.addEventListener('submit', handleAdminLogin);

    if (dom.apiSaveBtn) dom.apiSaveBtn.addEventListener('click', saveApiUrl);
    if (dom.apiTestBtn) dom.apiTestBtn.addEventListener('click', testApiUrl);
    if (dom.apiClearBtn) dom.apiClearBtn.addEventListener('click', clearApiUrl);
    if (dom.apiUrl) dom.apiUrl.addEventListener('input', updateApiHint);

    if (dom.saveSettingsBtn) dom.saveSettingsBtn.addEventListener('click', saveSettings);
    if (dom.refreshBtn) dom.refreshBtn.addEventListener('click', function () { refreshApplicants(false); });
    if (dom.csvBtn) dom.csvBtn.addEventListener('click', exportCsv);
    if (dom.seedBtn) dom.seedBtn.addEventListener('click', seedDemo);
    if (dom.clearDemoBtn) dom.clearDemoBtn.addEventListener('click', clearDemo);
    if (dom.logoutBtn) dom.logoutBtn.addEventListener('click', logout);

    if (dom.drawBtn) dom.drawBtn.addEventListener('click', startDraw);
    if (dom.drawAgainBtn) dom.drawAgainBtn.addEventListener('click', startDraw);
    if (dom.saveImageBtn) dom.saveImageBtn.addEventListener('click', saveDrawImage);
    if (dom.saveVideoBtn) dom.saveVideoBtn.addEventListener('click', saveDrawVideo);
    if (dom.drawCloseBtn) dom.drawCloseBtn.addEventListener('click', closeDrawStage);

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (dom.drawStage && !dom.drawStage.hidden) { closeDrawStage(); return; }
      if (dom.adminModal && !dom.adminModal.hidden) closeAdmin();
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) tick(true);
    });
  }

  function init() {
    cacheDom();
    bindEvents();
    engine = createDrawEngine(dom.drawCanvas);

    state.deadline = parseKst(CFG.deadline);
    state.winnerCount = CFG.winnerCount;
    renderMode();
    renderAll();
    setInterval(function () { tick(false); }, 1000);

    refreshStatus().then(function () {
      if (!hasServer()) {
        var s = demoSettings();
        var d = parseKst(s.deadline);
        if (!isNaN(d.getTime())) state.deadline = d;
        state.winnerCount = s.winnerCount;
        state.lastDraw = s.lastDraw;
        state.applicantCount = demoApplicants().length;
        state.open = isOpenNow();
        renderAll();
      }
    });

    setInterval(function () {
      if (document.hidden) return;
      if (state.drawing) return;
      refreshStatus();
    }, 45000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
