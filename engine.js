/**
 * 麻雀セット出欠確認表 - フロントエンドエンジン（v49 初回pageshow誤発火防止・手動再連携戻るボタン保護版）
 * 対応GASバージョン: 2026-12-12-v31
 * 最適化点：全画面白幕ロード廃止 / ローカル履歴からの0ms即時枠描画 / 楽観的UI更新(締切・保存・削除・回答) / LIFF完全並列起動 / fetchタイムアウト制御
 */

const GAS_API_URL = 'https://script.google.com/macros/s/AKfycbw-yNrj1KqUzx68Ar-NhDo9FgnetpyMoGdO_zAVdiM1yYHr-KJ0pHoqSVfAsVXailO5/exec';
const LIFF_ID = '2013063753-jVKeROZt';
const LIFF_URL = 'https://liff.line.me/2013063753-jVKeROZt';

const STORAGE_MY_EVENTS = 'mj_set_my_events_v1';
const STORAGE_INVITED_EVENTS = 'mj_set_invited_events_v1';
const STORAGE_HIDDEN_INVITED = 'mj_set_hidden_invited_v1';
const STORAGE_GUEST_NAME = 'mj_set_guest_name_v1';
const STORAGE_GUEST_NAME_MODE = 'mj_set_guest_name_mode_v1';
const STORAGE_MY_RESPONSES = 'mj_set_my_responses_v1';
const STORAGE_LOCATIONS = 'mj_set_locations_v1';
const STORAGE_LAST_LINE_NAME = 'mj_set_last_line_name_v1';
const STORAGE_DASHBOARD_CACHE = 'mj_set_dash_cache_v1';
const STORAGE_LINE_PROFILE_CACHE = 'mj_set_line_profile_v1';
const STORAGE_LINE_AUTO_REAUTH = 'mj_set_line_auto_reauth_v1';
const SESSION_LINE_REAUTH_TS = 'mj_set_line_reauth_ts_v1';
const LINE_REAUTH_COOLDOWN_MS = 900000;
const SESSION_EVENT_CACHE_PREFIX = 'mj_set_ev_cache_v1_';
const SESSION_BATCH_CACHE_PREFIX = 'mj_set_batch_cache_v1_';
const MAX_BATCH_INVITE = 20;
const MAX_CREATE_EVENTS = 30;

const state = {
  createMode: 'single',
  lastCreated: [],
  dashboardEvents: [],
  invitedEvents: [],
  selectedDashIds: new Set(),
  activeFilter: 'all',
  currentEventId: null,
  currentAdminKey: null,
  forcePreview: false,
  eventData: null,
  guestAnswers: {},
  // 複数まとめ招待画面用
  currentBatchIds: [],
  batchGuestItems: [],
  batchGuestAnswers: {}, // { [eventId]: { [dateId]: 'ok'|'maybe'|'ng' } }
  batchGuestMemos: {},   // { [eventId]: string }
  // 管理・LIFF
  invitedHistory: [],
  noticeType: 'confirm', // 'confirm' | 'reconfirm'
  lastConfirmEventId: null,
  confirmCustomEdited: false,
  liffReady: false,
  lineProfile: null,
  lineNameSyncNeeded: false,
  lineReauthRedirecting: false,
  isSubmitting: false,
  isSharing: false,
  deletingEventIds: new Set(),
  routeSeq: 0,
  lastDashRenderSig: '',
  lastEventRenderSig: '',
  lastBatchRenderSig: '',
  guestFormDirty: false,
  batchFormDirty: false,
  adminEditDirty: false,
  guestNameMode: 'line',
  batchNameMode: 'line',
  guestNameTouched: false,
  batchNameTouched: false,
  guestCustomNameDraft: null,
  batchCustomNameDraft: null
};

const calState = {
  mode: 'single',
  viewYear: 2026,
  viewMonth: 0,
  selectedStr: '',
  selectedSet: new Set(),
  existingSet: new Set(),
  onSelect: null,
  onConfirmMulti: null
};

/* =====================================================
   ユーティリティ
===================================================== */
const $ = (id) => document.getElementById(id);

function on(id, eventName, handler) {
  const el = $(id);
  if (el) el.addEventListener(eventName, handler);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeStorageGet(key, fallback = '') {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function isLiffConfigured() {
  return Boolean(LIFF_ID && !LIFF_ID.includes('YOUR_LIFF_ID'));
}

function isInLineClient() {
  return Boolean(
    state.liffReady &&
    typeof liff !== 'undefined' &&
    liff.isInClient &&
    liff.isInClient()
  );
}

function canUseShareTargetPicker() {
  return Boolean(
    state.liffReady &&
    typeof liff !== 'undefined' &&
    liff.isLoggedIn && liff.isLoggedIn() &&
    liff.isApiAvailable && liff.isApiAvailable('shareTargetPicker')
  );
}

function getBaseUrl() {
  return window.location.origin + window.location.pathname;
}

function buildGuestUrl(eventId) {
  if (isLiffConfigured()) {
    return `${LIFF_URL}?id=${encodeURIComponent(eventId)}`;
  }
  return `${getBaseUrl()}?id=${encodeURIComponent(eventId)}`;
}

function buildBatchGuestUrl(eventIds) {
  const cleanIds = (eventIds || []).map(id => String(id || '').trim()).filter(Boolean);
  if (cleanIds.length <= 1) {
    return buildGuestUrl(cleanIds[0] || '');
  }
  const joined = cleanIds.join(',');
  if (isLiffConfigured()) {
    return `${LIFF_URL}?ids=${encodeURIComponent(joined)}`;
  }
  return `${getBaseUrl()}?ids=${encodeURIComponent(joined)}`;
}

function buildAdminUrl(eventId, adminKey) {
  if (adminKey) {
    return `${getBaseUrl()}?id=${encodeURIComponent(eventId)}&key=${encodeURIComponent(adminKey)}`;
  }
  return `${getBaseUrl()}?id=${encodeURIComponent(eventId)}`;
}

function buildPreviewUrl(eventId, adminKey) {
  const keyPart = adminKey ? `&key=${encodeURIComponent(adminKey)}` : '';
  return `${getBaseUrl()}?id=${encodeURIComponent(eventId)}${keyPart}&preview=1`;
}

function formatDateOnly(dateStr) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const w = ['日', '月', '火', '水', '木', '金', '土'][dt.getDay()];
    return `${m}/${d}(${w})`;
  }
  return String(dateStr || '').trim();
}

function formatDateLabel(dateStr, timeStr) {
  return [formatDateOnly(dateStr), String(timeStr || '').trim()].filter(Boolean).join(' ');
}

function formatDateButtonLabel(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return '日付を選択';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const w = ['日', '月', '火', '水', '木', '金', '土'][dt.getDay()];
  return `${y}年${m}月${d}日 (${w})`;
}

function formatShortTimestamp(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const m = dt.getMonth() + 1;
  const d = dt.getDate();
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${m}/${d} ${hh}:${mm}`;
}

function getTodayStr(offsetDays = 0) {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function showLoading(text = '通信中...') {
  const txt = $('loading-text');
  const ov = $('loading-overlay');
  if (txt) txt.textContent = text;
  if (ov) ov.classList.remove('hidden');
}

function hideLoading() {
  const ov = $('loading-overlay');
  if (ov) ov.classList.add('hidden');
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function copyToClipboard(text, successMsg = 'コピーしました') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg);
  }
}

function getLineSyncFields() {
  if (!state.lineProfile) return {};
  const obj = {
    line_uid: state.lineProfile.userId,
    line_name: state.lineProfile.displayName
  };
  if (state.lineNameSyncNeeded) {
    obj.sync_line_name = '1';
  }
  return obj;
}

function markLineNameSynced(res = null) {
  if (res && res.line_name_sync_deferred) return;
  if (state.lineProfile?.displayName) {
    try { localStorage.setItem(STORAGE_LAST_LINE_NAME, state.lineProfile.displayName); } catch {}
    state.lineNameSyncNeeded = false;
  }
}

/* =====================================================
   招待画面：LINE名自動反映／自分で入力 切替制御
===================================================== */
function normalizeSheetSafeName(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  const first = s.charAt(0);
  if (first === '=') return '＝' + s.slice(1);
  if (first === '+') return '＋' + s.slice(1);
  if (first === '-') return '－' + s.slice(1);
  if (first === "'") return '’' + s.slice(1);
  return s;
}

function isSameLineName(a, b) {
  const na = normalizeSheetSafeName(a);
  const nb = normalizeSheetSafeName(b);
  return Boolean(na && nb && na === nb);
}

function loadSavedGuestNameMode() {
  try {
    const v = localStorage.getItem(STORAGE_GUEST_NAME_MODE);
    if (v === 'line' || v === 'custom') return v;
  } catch {}
  return 'line';
}

function saveGuestNameMode(mode) {
  try {
    if (mode === 'line' || mode === 'custom') {
      localStorage.setItem(STORAGE_GUEST_NAME_MODE, mode);
    }
  } catch {}
}

function getGuestNameDom(scope) {
  const isMulti = scope === 'multi';
  return {
    wrap: $(isMulti ? 'multi-name-mode-wrap' : 'guest-name-mode-wrap'),
    btnLine: $(isMulti ? 'btn-multi-name-line' : 'btn-guest-name-line'),
    btnCustom: $(isMulti ? 'btn-multi-name-custom' : 'btn-guest-name-custom'),
    preview: $(isMulti ? 'multi-name-line-preview' : 'guest-name-line-preview'),
    previewText: $(isMulti ? 'multi-name-line-text' : 'guest-name-line-text'),
    input: $(isMulti ? 'multi-guest-name' : 'guest-name')
  };
}

function getCustomDraft(scope) {
  return scope === 'multi' ? state.batchCustomNameDraft : state.guestCustomNameDraft;
}

function setCustomDraft(scope, val) {
  const next = val === null ? null : String(val);
  if (scope === 'multi') state.batchCustomNameDraft = next;
  else state.guestCustomNameDraft = next;
}

function setGuestNameDisabled(scope, disabled) {
  const dom = getGuestNameDom(scope);
  const flag = Boolean(disabled);
  if (dom.input) dom.input.disabled = flag;
  if (dom.btnLine) dom.btnLine.disabled = flag;
  if (dom.btnCustom) dom.btnCustom.disabled = flag;
}

function applyGuestNameMode(scope, mode, options = {}) {
  const { customValue = null, focusInput = false } = options;
  const dom = getGuestNameDom(scope);
  if (!dom.input) return;

  const isMulti = scope === 'multi';
  const prevMode = isMulti ? state.batchNameMode : state.guestNameMode;
  const lineName = String(state.lineProfile?.displayName || '').trim();
  const hasLine = Boolean(lineName);
  const resolvedMode = hasLine ? (mode === 'custom' ? 'custom' : 'line') : 'custom';

  // カスタム入力欄が表示されていた場合は、切り替える前に現在の入力途中の文字を退避
  if (prevMode === 'custom' && !dom.input.classList.contains('hidden') && customValue === null) {
    setCustomDraft(scope, dom.input.value);
  }

  if (isMulti) state.batchNameMode = resolvedMode;
  else state.guestNameMode = resolvedMode;

  if (dom.wrap) dom.wrap.classList.toggle('hidden', !hasLine);
  if (dom.previewText) dom.previewText.textContent = lineName;
  if (dom.btnLine) {
    dom.btnLine.classList.toggle('active', resolvedMode === 'line');
    dom.btnLine.setAttribute('aria-selected', resolvedMode === 'line' ? 'true' : 'false');
  }
  if (dom.btnCustom) {
    dom.btnCustom.classList.toggle('active', resolvedMode === 'custom');
    dom.btnCustom.setAttribute('aria-selected', resolvedMode === 'custom' ? 'true' : 'false');
  }

  if (hasLine && resolvedMode === 'line') {
    if (dom.preview) dom.preview.classList.remove('hidden');
    dom.input.classList.add('hidden');
    dom.input.required = false;
  } else {
    if (dom.preview) dom.preview.classList.add('hidden');
    dom.input.classList.remove('hidden');
    dom.input.required = true;
    if (customValue !== null) {
      dom.input.value = customValue;
      setCustomDraft(scope, customValue);
    } else {
      let draft = getCustomDraft(scope);
      if (draft === null) {
        const savedCustom = safeStorageGet(STORAGE_GUEST_NAME);
        draft = (savedCustom && !isSameLineName(savedCustom, lineName)) ? savedCustom : '';
        setCustomDraft(scope, draft);
      }
      dom.input.value = draft;
    }
    if (focusInput && !dom.input.disabled) {
      dom.input.focus();
    }
  }
}

function setupGuestNameField(scope, existingAnsweredName = '') {
  const lineName = String(state.lineProfile?.displayName || '').trim();
  const savedCustom = safeStorageGet(STORAGE_GUEST_NAME);
  const answered = String(existingAnsweredName || '').trim();

  if (lineName) {
    if (answered) {
      if (isSameLineName(answered, lineName)) {
        setCustomDraft(scope, !isSameLineName(savedCustom, lineName) ? savedCustom : '');
        applyGuestNameMode(scope, 'line');
      } else {
        applyGuestNameMode(scope, 'custom', { customValue: answered });
      }
    } else {
      const pref = loadSavedGuestNameMode();
      if (pref === 'custom' && savedCustom && !isSameLineName(savedCustom, lineName)) {
        applyGuestNameMode(scope, 'custom', { customValue: savedCustom });
      } else {
        setCustomDraft(scope, !isSameLineName(savedCustom, lineName) ? savedCustom : '');
        applyGuestNameMode(scope, 'line');
      }
    }
  } else {
    applyGuestNameMode(scope, 'custom', { customValue: answered || savedCustom || '' });
  }
}

function resolveGuestNameForSubmit(scope) {
  const dom = getGuestNameDom(scope);
  const mode = scope === 'multi' ? state.batchNameMode : state.guestNameMode;
  const lineName = String(state.lineProfile?.displayName || '').trim();
  if (lineName && mode === 'line') {
    return { name: lineName, mode: 'line' };
  }
  return { name: (dom.input?.value || '').trim(), mode: 'custom' };
}

function syncGuestNameUIsAfterLiffReady() {
  const lineName = String(state.lineProfile?.displayName || '').trim();

  // 単体招待画面が表示中の場合
  const guestView = $('view-guest');
  if (guestView && !guestView.classList.contains('hidden')) {
    const myResName = state.eventData?.my_response?.name || '';
    if (!lineName) {
      applyGuestNameMode('single', 'custom');
    } else if (state.guestNameTouched) {
      // ユーザーが名前タブや入力欄を明示操作済みなら、現在のモードと入力文字をそのまま保護
      applyGuestNameMode('single', state.guestNameMode);
    } else {
      setupGuestNameField('single', myResName);
    }
  }

  // まとめ招待画面が表示中の場合
  const multiView = $('view-guest-multi');
  if (multiView && !multiView.classList.contains('hidden')) {
    const answeredName = state.batchGuestItems.find(it => it.my_response?.name)?.my_response?.name || '';
    if (!lineName) {
      applyGuestNameMode('multi', 'custom');
    } else if (state.batchNameTouched) {
      applyGuestNameMode('multi', state.batchNameMode);
    } else {
      setupGuestNameField('multi', answeredName);
    }
  }
}

/* =====================================================
   カレンダー登録（Googleカレンダー ＆ iPhone/標準 .ics・LIFF対応）
===================================================== */
function toCalDateTimeToken(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}00`;
}

function computeCalendarRange(dateStr, timeStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const parsed = parseTimeString(timeStr, '');
  const sh = parsed.sh !== '' ? Number(parsed.sh) : 13;
  const sm = parsed.sm !== '' ? Number(parsed.sm) : 0;

  const startDt = new Date(y, m - 1, d, sh, sm, 0);
  let endDt;

  if (parsed.eh !== '') {
    const eh = Number(parsed.eh);
    const em = parsed.em !== '' ? Number(parsed.em) : 0;
    endDt = new Date(y, m - 1, d, eh, em, 0);
    if (endDt.getTime() <= startDt.getTime()) {
      endDt.setDate(endDt.getDate() + 1);
    }
  } else {
    endDt = new Date(startDt.getTime() + 4 * 60 * 60 * 1000);
  }

  return {
    startToken: toCalDateTimeToken(startDt),
    endToken: toCalDateTimeToken(endDt)
  };
}

function buildCalendarDetailsText(ev, myRes) {
  const lines = [];
  if (ev.fee) lines.push(`セット料金：${ev.fee}`);
  if (ev.note) lines.push(ev.note);
  if (myRes?.condition_memo) lines.push(`自分の条件メモ：${myRes.condition_memo}`);
  lines.push(`出欠ページ：${buildGuestUrl(ev.id)}`);
  return lines.join('\n');
}

function buildGoogleCalendarUrl(ev, dateObj, myRes) {
  const range = computeCalendarRange(dateObj.date, dateObj.time);
  if (!range) return '';
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title || '麻雀セット',
    dates: `${range.startToken}/${range.endToken}`,
    ctz: 'Asia/Tokyo',
    location: ev.location || '',
    details: buildCalendarDetailsText(ev, myRes)
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function isIosDevice() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
}

function buildDirectIcsUrl(eventId, dateId) {
  const params = new URLSearchParams({
    action: 'download_ics',
    id: String(eventId || '').trim(),
    date_id: String(dateId || 'd1').trim()
  });
  return `${GAS_API_URL}?${params.toString()}`;
}

function openExternalTabSafely(url) {
  // window.open に 'noopener' を渡すと仕様上成功時でも null が返りフォールバック遷移が二重発火するため、
  // 戻り値を確認したうえで opener を切断して安全に別タブで開く
  const opened = window.open(url, '_blank');
  if (opened) {
    try { opened.opener = null; } catch {}
    return true;
  }
  window.location.href = url;
  return false;
}

function downloadIcsFile(ev, dateObj, myRes) {
  const range = computeCalendarRange(dateObj.date, dateObj.time);
  if (!range) {
    showToast('日付情報が不正なためカレンダーファイルを作成できません');
    return;
  }

  // LINEアプリ内ブラウザでは .ics の直接起動が制限されるため、外部ブラウザ(Safari等)で直接 .ics を開いてカレンダー追加画面へ誘導
  if (isInLineClient()) {
    const directUrl = buildDirectIcsUrl(ev.id, dateObj.id);
    if (typeof liff !== 'undefined' && liff.openWindow) {
      liff.openWindow({ url: directUrl, external: true });
      return;
    }
  }

  if (isIosDevice()) {
    // iOS Safari では blob: URL よりも HTTPS の text/calendar 応答の方が確実に Apple カレンダー追加シートが起動し、元ページも維持できる
    const directUrl = buildDirectIcsUrl(ev.id, dateObj.id);
    openExternalTabSafely(directUrl);
    return;
  }

  const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const uid = `${ev.id}-${dateObj.id || 'd1'}@mahjong-set.local`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MahjongSetApp//JP',
    'CALSCALE:GREGORIAN',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Tokyo',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0900',
    'TZOFFSETTO:+0900',
    'TZNAME:JST',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${nowStamp}`,
    `DTSTART;TZID=Asia/Tokyo:${range.startToken}`,
    `DTEND;TZID=Asia/Tokyo:${range.endToken}`,
    `SUMMARY:${escapeIcsText(ev.title || '麻雀セット')}`,
    `LOCATION:${escapeIcsText(ev.location || '')}`,
    `DESCRIPTION:${escapeIcsText(buildCalendarDetailsText(ev, myRes))}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ];

  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `mahjong_${dateObj.date || 'event'}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  showToast('カレンダー用ファイル(.ics)を作成しました');
}

function renderGuestCalendarCard(ev, myRes) {
  const card = $('guest-calendar-card');
  const listEl = $('guest-calendar-list');
  if (!card || !listEl) return;

  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  const okDates = myRes
    ? dates.filter(d => myRes.answers?.[d.id] === 'ok' && /^\d{4}-\d{2}-\d{2}$/.test(d.date || ''))
    : [];

  if (okDates.length === 0) {
    card.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  card.classList.remove('hidden');
  listEl.innerHTML = '';

  okDates.forEach(d => {
    const gcalUrl = buildGoogleCalendarUrl(ev, d, myRes);
    const item = document.createElement('div');
    item.className = 'calendar-reg-item';
    item.innerHTML = `
      <div class="calendar-reg-date">◯ ${escapeHtml(formatDateLabel(d.date, d.time))}${ev.location ? ' ／ ' + escapeHtml(ev.location) : ''}</div>
      <div class="calendar-reg-btns">
        <a href="${escapeHtml(gcalUrl)}" target="_blank" rel="noopener" class="btn btn-gcal btn-sm btn-open-gcal">Googleカレンダーに登録</a>
        <button type="button" class="btn btn-secondary btn-sm btn-dl-ics">iPhone / Appleカレンダーに登録</button>
      </div>
    `;

    item.querySelector('.btn-open-gcal').addEventListener('click', (e) => {
      if (isInLineClient() && typeof liff !== 'undefined' && liff.openWindow && gcalUrl) {
        e.preventDefault();
        liff.openWindow({ url: gcalUrl, external: true });
      }
    });

    item.querySelector('.btn-dl-ics').addEventListener('click', () => downloadIcsFile(ev, d, myRes));
    listEl.appendChild(item);
  });
}

/* =====================================================
   LINE送信（単体招待 / 複数まとめ招待 / 開催確定・再確認）
===================================================== */
function safeFlexStr(str, fallback = '-', maxLen = 500) {
  const s = String(str || '').trim();
  if (!s) return fallback;
  return s.length > maxLen ? s.slice(0, maxLen - 1) + '…' : s;
}

function buildFlexInfoRow(label, value) {
  return {
    type: 'box',
    layout: 'baseline',
    spacing: 'sm',
    contents: [
      { type: 'text', text: label, color: '#607068', size: 'sm', flex: 2 },
      { type: 'text', text: safeFlexStr(value), color: '#1c2420', size: 'sm', weight: 'bold', wrap: true, flex: 5 }
    ]
  };
}

function buildInviteFlexBubble(ev) {
  const guestUrl = buildGuestUrl(ev.id);
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  const dateText = ev.mode === 'single' && dates[0]
    ? formatDateLabel(dates[0].date, dates[0].time)
    : dates.map(d => formatDateLabel(d.date, d.time)).join('\n');

  const rows = [
    buildFlexInfoRow('日時', dateText),
    buildFlexInfoRow('場所', ev.location || '未定')
  ];
  if (ev.fee) rows.push(buildFlexInfoRow('料金', ev.fee));
  rows.push(buildFlexInfoRow('定員', `${ev.capacity}名`));

  const bodyContents = [
    { type: 'text', text: safeFlexStr(ev.title, '麻雀セット'), weight: 'bold', size: 'lg', wrap: true, color: '#1c2420' },
    { type: 'separator', margin: 'md' },
    { type: 'box', layout: 'vertical', margin: 'md', spacing: 'sm', contents: rows }
  ];

  if (ev.note) {
    bodyContents.push({ type: 'text', text: safeFlexStr(ev.note), size: 'xs', color: '#5d6d65', wrap: true, margin: 'md' });
  }

  return {
    type: 'bubble',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#14532d',
      paddingAll: '12px',
      contents: [{ type: 'text', text: '麻雀セットのお誘い', color: '#ffffff', weight: 'bold', size: 'sm' }]
    },
    body: { type: 'box', layout: 'vertical', contents: bodyContents },
    footer: {
      type: 'box',
      layout: 'vertical',
      spacing: 'sm',
      contents: [{
        type: 'button',
        style: 'primary',
        color: '#06c755',
        action: { type: 'uri', label: '出欠を回答する', uri: guestUrl }
      }]
    }
  };
}

function buildInviteFlexMessage(ev) {
  const url = buildGuestUrl(ev.id);
  if (!/^https:\/\//.test(url)) return null;
  return {
    type: 'flex',
    altText: `【麻雀セットのお誘い】${safeFlexStr(ev.title)}`.slice(0, 390),
    contents: buildInviteFlexBubble(ev)
  };
}

/**
 * 複数イベントを1本のまとめURL・1枚のすっきりしたカードで送るFlex Message
 */
function buildBatchInviteFlexMessage(eventsList) {
  if (!eventsList || eventsList.length === 0) return null;
  if (eventsList.length === 1) return buildInviteFlexMessage(eventsList[0]);

  const batchUrl = buildBatchGuestUrl(eventsList.map(e => e.id));
  if (!/^https:\/\//.test(batchUrl)) return null;

  const itemBoxes = eventsList.slice(0, 12).map((ev, idx) => {
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const dtText = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}日程`;
    const subParts = [ev.location || '場所未定'];
    if (ev.fee) subParts.push(ev.fee);
    subParts.push(`定員${ev.capacity}名`);

    return {
      type: 'box',
      layout: 'vertical',
      margin: idx === 0 ? 'sm' : 'md',
      spacing: 'xs',
      contents: [
        { type: 'text', text: `${idx + 1}. ${dtText}`, size: 'sm', weight: 'bold', color: '#14532d', wrap: true },
        { type: 'text', text: safeFlexStr(ev.title, '麻雀セット'), size: 'sm', weight: 'bold', color: '#1c2420', wrap: true },
        { type: 'text', text: subParts.join(' ／ '), size: 'xs', color: '#5d6d65', wrap: true }
      ]
    };
  });

  if (eventsList.length > 12) {
    itemBoxes.push({
      type: 'text',
      text: `…ほか ${eventsList.length - 12} 件`,
      size: 'xs',
      color: '#5d6d65',
      margin: 'md'
    });
  }

  return {
    type: 'flex',
    altText: `【麻雀セットのお誘い】全${eventsList.length}件まとめて確認・回答`.slice(0, 390),
    contents: {
      type: 'bubble',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#14532d',
        paddingAll: '12px',
        contents: [
          { type: 'text', text: `麻雀セットのお誘い（全${eventsList.length}件）`, color: '#ffffff', weight: 'bold', size: 'sm' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        contents: [
          { type: 'text', text: '下のボタンから全日程の空き状況確認とまとめて回答ができます。', size: 'xs', color: '#5d6d65', wrap: true },
          { type: 'separator', margin: 'md' },
          ...itemBoxes
        ]
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [{
          type: 'button',
          style: 'primary',
          color: '#06c755',
          action: { type: 'uri', label: 'まとめて確認・回答する', uri: batchUrl }
        }]
      }
    }
  };
}

function buildBatchInviteMessage(eventsList) {
  if (!eventsList || eventsList.length === 0) return '';
  if (eventsList.length === 1) return buildLineMessage(eventsList[0]);

  const batchUrl = buildBatchGuestUrl(eventsList.map(e => e.id));
  const lines = [
    `【麻雀セットのお誘い（全${eventsList.length}件）】`,
    '都合の合う日程をまとめて確認・回答お願いします！',
    ''
  ];

  eventsList.slice(0, 12).forEach((ev, idx) => {
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const dt = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}日程`;
    const metaParts = [];
    if (ev.location) metaParts.push(ev.location);
    if (ev.fee) metaParts.push(ev.fee);
    lines.push(`${idx + 1}. ${dt}｜${ev.title}`);
    if (metaParts.length > 0) lines.push(`   ${metaParts.join(' ／ ')}`);
  });
  if (eventsList.length > 12) {
    lines.push(`…ほか ${eventsList.length - 12} 件`);
  }

  lines.push('');
  lines.push('▼まとめて確認・回答はこちら');
  lines.push(batchUrl);
  return lines.join('\n');
}

function buildNoticeFlexMessage(ctx) {
  if (!ctx || !ctx.targetDate) return null;
  const { ev, targetDate, okNames, noticeType } = ctx;
  const isReconfirm = noticeType === 'reconfirm';
  const headerTitle = isReconfirm ? '開催前の再確認' : '開催確定のご案内';
  const headerBg = isReconfirm ? '#14532d' : '#06c755';
  const closingText = isReconfirm
    ? '開催が近づいてきましたので再確認です。変更等があれば早めにご連絡ください！'
    : '開催確定となりました。当日はよろしくお願いします！';

  const rows = [
    buildFlexInfoRow('日付', formatDateOnly(targetDate.date)),
    buildFlexInfoRow('時間', targetDate.time || '未定'),
    buildFlexInfoRow('場所', ev.location || '未定')
  ];
  if (ev.fee) rows.push(buildFlexInfoRow('料金', ev.fee));
  rows.push(buildFlexInfoRow('面子', okNames.length > 0 ? okNames.join('、') : '調整中'));

  const bodyContents = [
    { type: 'text', text: safeFlexStr(ev.title, '麻雀セット'), weight: 'bold', size: 'lg', wrap: true, color: '#1c2420' },
    { type: 'separator', margin: 'md' },
    { type: 'box', layout: 'vertical', margin: 'md', spacing: 'sm', contents: rows },
    { type: 'text', text: closingText, size: 'sm', color: '#1c2420', wrap: true, margin: 'md' }
  ];

  const guestUrl = buildGuestUrl(ev.id);
  const bubble = {
    type: 'bubble',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: headerBg,
      paddingAll: '12px',
      contents: [{ type: 'text', text: headerTitle, color: '#ffffff', weight: 'bold', size: 'sm' }]
    },
    body: { type: 'box', layout: 'vertical', contents: bodyContents }
  };

  if (/^https:\/\//.test(guestUrl)) {
    bubble.footer = {
      type: 'box',
      layout: 'vertical',
      contents: [{ type: 'button', style: 'secondary', action: { type: 'uri', label: '出欠確認表を開く', uri: guestUrl } }]
    };
  }

  return {
    type: 'flex',
    altText: `【${headerTitle}】${safeFlexStr(ev.title)} ${formatDateOnly(targetDate.date)}`.slice(0, 390),
    contents: bubble
  };
}

/**
 * 戻り値: true=送信完了または共有画面起動 / false=LIFF選択画面でキャンセル
 */
async function openLineShare(fallbackText, flexMessage = null) {
  if (state.isSharing) return false;
  if (canUseShareTargetPicker()) {
    state.isSharing = true;
    try {
      if (flexMessage) {
        try {
          const res = await liff.shareTargetPicker([flexMessage]);
          if (res) {
            showToast('LINEでカード送信しました！');
            return true;
          }
          return false;
        } catch (e) {
          console.warn('Flex送信失敗、テキスト送信へ切替:', e);
        }
      }
      try {
        const res = await liff.shareTargetPicker([{ type: 'text', text: fallbackText }]);
        if (res) {
          showToast('LINEで送信しました！');
          return true;
        }
        return false;
      } catch (e) {
        console.warn('ShareTargetPicker失敗、URL共有へ切替:', e);
      }
    } finally {
      state.isSharing = false;
    }
  }

  let shareText = String(fallbackText || '');
  let url = `https://line.me/R/share?text=${encodeURIComponent(shareText)}`;
  if (url.length > 3500) {
    // 非LIFFのURL共有上限を超える長文の場合は末尾のURLを保ったまま短縮
    const urlMatch = shareText.trim().match(/https?:\/\/[^\s]+$/);
    const tailUrl = urlMatch ? `\n\n${urlMatch[0]}` : '';
    const maxHeadChars = 280;
    shareText = shareText.slice(0, maxHeadChars).trimEnd() + '\n…（以下省略）' + tailUrl;
    url = `https://line.me/R/share?text=${encodeURIComponent(shareText)}`;
  }
  openExternalTabSafely(url);
  return true;
}

function buildLineMessage(ev) {
  const guestUrl = buildGuestUrl(ev.id);
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  const lines = ['【麻雀セットのお誘い】', `${ev.title}`];

  if (ev.mode === 'single' && dates[0]) {
    lines.push(`日時：${formatDateLabel(dates[0].date, dates[0].time)}`);
  } else if (dates.length > 0) {
    lines.push(`候補日：${dates.map(d => formatDateLabel(d.date, d.time)).join(' / ')}`);
  }

  if (ev.location) lines.push(`場所：${ev.location}`);
  if (ev.fee) lines.push(`セット料金：${ev.fee}`);
  lines.push(`定員：${ev.capacity}名`);
  lines.push('');
  lines.push('▼出欠の回答はこちら');
  lines.push(guestUrl);
  return lines.join('\n');
}

/* =====================================================
   イベント状態判定（フィルタ用）
===================================================== */
function isEventFull(ev) {
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  if (dates.length === 0) return false;
  if (ev.mode === 'single') return (ev.counts?.[dates[0].id]?.ok || 0) >= ev.capacity;
  return dates.some(d => (ev.counts?.[d.id]?.ok || 0) >= ev.capacity);
}

function isEventOpen(ev) {
  if (ev.is_closed) return false;
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  if (dates.length === 0) return true;
  if (ev.mode === 'single') return (ev.counts?.[dates[0].id]?.ok || 0) < ev.capacity;
  return dates.some(d => (ev.counts?.[d.id]?.ok || 0) < ev.capacity);
}

function matchesFilter(ev, filter) {
  if (filter === 'all') return true;
  if (filter === 'closed') return Boolean(ev.is_closed);
  if (filter === 'full') return !ev.is_closed && isEventFull(ev);
  if (filter === 'open') return isEventOpen(ev);
  return true;
}

/* =====================================================
   雀荘名（場所）履歴チップ
===================================================== */
function loadLocationHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_LOCATIONS) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveLocationToHistory(loc) {
  const cleaned = String(loc || '').trim();
  if (!cleaned) return;
  const list = loadLocationHistory().filter(item => item !== cleaned);
  list.unshift(cleaned);
  try { localStorage.setItem(STORAGE_LOCATIONS, JSON.stringify(list.slice(0, 10))); } catch {}
  renderLocationHistoryChips();
}

function removeLocationFromHistory(loc) {
  try { localStorage.setItem(STORAGE_LOCATIONS, JSON.stringify(loadLocationHistory().filter(item => item !== loc))); } catch {}
  renderLocationHistoryChips();
}

function renderLocationHistoryChips() {
  const wrap = $('location-history-chips');
  if (!wrap) return;
  const list = loadLocationHistory();
  if (list.length === 0) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  wrap.innerHTML = '';
  list.forEach(loc => {
    const chip = document.createElement('span');
    chip.className = 'loc-chip';
    chip.innerHTML = `
      <button type="button" class="loc-chip-text">${escapeHtml(loc)}</button>
      <button type="button" class="loc-chip-del" aria-label="履歴削除">×</button>
    `;
    chip.querySelector('.loc-chip-text').addEventListener('click', () => {
      $('ev-location').value = loc;
      showToast(`場所を「${loc}」に設定しました`);
    });
    chip.querySelector('.loc-chip-del').addEventListener('click', () => removeLocationFromHistory(loc));
    wrap.appendChild(chip);
  });
}

/* =====================================================
   開催確定 ＆ 数日前の再確認の案内
===================================================== */
function setNoticeType(type) {
  state.noticeType = type === 'reconfirm' ? 'reconfirm' : 'confirm';
  document.querySelectorAll('.notice-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.noticeType === state.noticeType);
  });
  state.confirmCustomEdited = false;
  refreshNoticeMessageText(true);
}

function setupConfirmSection(ev, counts) {
  const isSameEvent = state.lastConfirmEventId === ev.id;
  const dateWrap = $('confirm-date-wrap');
  const dateSelect = $('confirm-date-select');
  const prevSelectedDateId = isSameEvent && dateSelect ? dateSelect.value : '';

  if (!isSameEvent) {
    const previewWrap = $('confirm-preview-wrap');
    const toggleBtn = $('btn-confirm-preview-toggle');
    if (previewWrap) previewWrap.classList.add('hidden');
    if (toggleBtn) toggleBtn.textContent = '文面を確認・編集';
    state.lastConfirmEventId = ev.id;
    state.noticeType = 'confirm';
    state.confirmCustomEdited = false;
  }

  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  if (ev.mode === 'multi' && dates.length > 1) {
    dateWrap.classList.remove('hidden');
    let selectedId = prevSelectedDateId && dates.some(d => d.id === prevSelectedDateId) ? prevSelectedDateId : '';
    if (!selectedId) {
      let bestId = dates[0].id;
      let bestOk = -1;
      dates.forEach(d => {
        const okCnt = counts?.[d.id]?.ok || 0;
        if (okCnt > bestOk) { bestOk = okCnt; bestId = d.id; }
      });
      selectedId = bestId;
    }
    dateSelect.innerHTML = dates.map(d => {
      const c = counts?.[d.id] || { ok: 0 };
      const label = `${formatDateLabel(d.date, d.time)}（◯${c.ok}名）`;
      return `<option value="${escapeHtml(d.id)}" ${d.id === selectedId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
  } else {
    dateWrap.classList.add('hidden');
    dateSelect.innerHTML = '';
  }

  document.querySelectorAll('.notice-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.noticeType === state.noticeType);
  });
  refreshNoticeMessageText(!isSameEvent);
}

function getNoticeContext() {
  if (!state.eventData) return null;
  const { event: ev, responses = [] } = state.eventData;
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  if (dates.length === 0) return null;

  let targetDate = dates[0];
  if (ev.mode === 'multi' && dates.length > 1) {
    const selectedId = $('confirm-date-select').value;
    targetDate = dates.find(d => d.id === selectedId) || dates[0];
  }
  const dId = targetDate.id;
  const okNames = responses
    .filter(r => r.answers?.[dId] === 'ok')
    .map(r => r.name);

  return {
    ev,
    targetDate,
    okNames,
    noticeType: state.noticeType
  };
}

function generateNoticeMessage() {
  const ctx = getNoticeContext();
  if (!ctx) return '';
  const { ev, targetDate, okNames, noticeType } = ctx;

  const isReconfirm = noticeType === 'reconfirm';
  const header = isReconfirm ? '【開催前の再確認】' : '【開催確定のご案内】';
  const closing = isReconfirm
    ? '開催が近づいてきましたので再確認です。\n変更などがあれば早めにご連絡ください。よろしくお願いします！'
    : '開催確定となりました。\n当日はよろしくお願いします！';

  const lines = [
    header,
    ev.title,
    '',
    `日付：${formatDateOnly(targetDate.date)}`,
    `時間：${targetDate.time || '未定'}`,
    `場所：${ev.location || '未定'}`
  ];

  if (ev.fee) {
    lines.push(`セット料金：${ev.fee}`);
  }

  lines.push(`面子：${okNames.length > 0 ? okNames.join('、') : '調整中'}`);
  lines.push('', closing);

  return lines.join('\n');
}

function refreshNoticeMessageText(force = false) {
  if (!force && state.confirmCustomEdited) return;
  const ta = $('confirm-message-text');
  if (ta) ta.value = generateNoticeMessage();
}

function getCurrentNoticeMessage() {
  const ta = $('confirm-message-text');
  if (state.confirmCustomEdited && ta && ta.value.trim()) return ta.value;
  return generateNoticeMessage();
}

/* =====================================================
   カスタムカレンダー（単日変更 & 複数日連続タップ追加）
===================================================== */
function openCalendarSingle(currentDateStr, onSelect) {
  const baseStr = /^\d{4}-\d{2}-\d{2}$/.test(currentDateStr || '') ? currentDateStr : getTodayStr(0);
  const [y, m] = baseStr.split('-').map(Number);
  calState.mode = 'single';
  calState.viewYear = y;
  calState.viewMonth = m - 1;
  calState.selectedStr = baseStr;
  calState.selectedSet = new Set();
  calState.existingSet = new Set();
  calState.onSelect = onSelect;
  calState.onConfirmMulti = null;

  $('cal-multi-hint').classList.add('hidden');
  $('cal-confirm-multi').classList.add('hidden');
  renderCalendarGrid();
  $('calendar-modal').classList.remove('hidden');
}

function openCalendarMulti(existingDates, onConfirmMulti) {
  const now = new Date();
  calState.mode = 'multi';
  calState.viewYear = now.getFullYear();
  calState.viewMonth = now.getMonth();
  calState.selectedStr = '';
  calState.selectedSet = new Set();
  calState.existingSet = new Set(existingDates || []);
  calState.onSelect = null;
  calState.onConfirmMulti = onConfirmMulti;

  $('cal-multi-hint').classList.remove('hidden');
  $('cal-confirm-multi').classList.remove('hidden');
  updateMultiConfirmButton();
  renderCalendarGrid();
  $('calendar-modal').classList.remove('hidden');
}

function updateMultiConfirmButton() {
  const btn = $('cal-confirm-multi');
  const cnt = calState.selectedSet.size;
  btn.textContent = cnt > 0 ? `選択した ${cnt} 日をまとめて追加` : '日付をタップして選択してください';
  btn.disabled = cnt === 0;
}

function closeCalendarModal() {
  $('calendar-modal').classList.add('hidden');
}

function renderCalendarGrid() {
  const y = calState.viewYear;
  const m = calState.viewMonth;
  $('cal-month-title').textContent = `${y}年 ${m + 1}月`;

  const grid = $('cal-grid');
  const frag = document.createDocumentFragment();

  const firstDay = new Date(y, m, 1).getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const todayStr = getTodayStr(0);

  for (let i = 0; i < firstDay; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-empty';
    frag.appendChild(empty);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const mm = String(m + 1).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    const dateStr = `${y}-${mm}-${dd}`;
    const dow = (firstDay + d - 1) % 7;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    btn.textContent = String(d);

    if (dow === 0) btn.classList.add('sun');
    if (dow === 6) btn.classList.add('sat');
    if (dateStr < todayStr) btn.classList.add('past');
    if (dateStr === todayStr) btn.classList.add('today');

    if (calState.mode === 'single') {
      if (dateStr === calState.selectedStr) btn.classList.add('selected');
      btn.addEventListener('click', () => {
        if (typeof calState.onSelect === 'function') calState.onSelect(dateStr);
        closeCalendarModal();
      });
    } else {
      if (calState.existingSet.has(dateStr)) btn.classList.add('already-added');
      if (calState.selectedSet.has(dateStr)) btn.classList.add('selected');
      btn.addEventListener('click', () => {
        if (calState.selectedSet.has(dateStr)) {
          calState.selectedSet.delete(dateStr);
          btn.classList.remove('selected');
        } else {
          calState.selectedSet.add(dateStr);
          btn.classList.add('selected');
        }
        updateMultiConfirmButton();
      });
    }
    frag.appendChild(btn);
  }
  grid.innerHTML = '';
  grid.appendChild(frag);
}

/* =====================================================
   時間プルダウン（1時間＋15分刻み）
===================================================== */
function parseTimeString(timeStr, defaultEndH = '') {
  const m = /^(\d{1,2}):(\d{2})\s*[〜~\-]\s*(?:(\d{1,2}):(\d{2}))?/.exec(String(timeStr || '').trim());
  if (!m) return { sh: '13', sm: '00', eh: defaultEndH, em: '00' };
  const pad = (v) => String(v).padStart(2, '0');
  const clampMin = (v) => (['00', '15', '30', '45'].includes(v) ? v : '00');
  return {
    sh: pad(m[1]),
    sm: clampMin(m[2]),
    eh: m[3] ? pad(m[3]) : '',
    em: m[4] ? clampMin(m[4]) : '00'
  };
}

function buildHourOptions(selectedHour, includeNone = false) {
  let html = '';
  if (includeNone) {
    html += `<option value="" ${selectedHour === '' ? 'selected' : ''}>終了なし</option>`;
  }
  for (let h = 0; h < 24; h++) {
    const val = String(h).padStart(2, '0');
    html += `<option value="${val}" ${selectedHour === val ? 'selected' : ''}>${val}時</option>`;
  }
  return html;
}

function buildMinOptions(selectedMin) {
  return ['00', '15', '30', '45'].map(m =>
    `<option value="${m}" ${selectedMin === m ? 'selected' : ''}>${m}分</option>`
  ).join('');
}

function buildTimeSelectHtml(sh = '13', sm = '00', eh = '19', em = '00') {
  const endDisabled = eh === '' ? 'disabled' : '';
  return `
    <div class="time-select-row">
      <div class="time-pair">
        <select class="sel-start-h" aria-label="開始時">${buildHourOptions(sh, false)}</select>
        <span class="time-colon">:</span>
        <select class="sel-start-m" aria-label="開始分">${buildMinOptions(sm)}</select>
      </div>
      <span class="time-tilde">〜</span>
      <div class="time-pair">
        <select class="sel-end-h" aria-label="終了時">${buildHourOptions(eh, true)}</select>
        <span class="time-colon">:</span>
        <select class="sel-end-m" aria-label="終了分" ${endDisabled}>${buildMinOptions(em)}</select>
      </div>
    </div>
  `;
}

function bindTimeSelectEvents(rowEl, onChange = null) {
  const endH = rowEl.querySelector('.sel-end-h');
  const endM = rowEl.querySelector('.sel-end-m');
  endH.addEventListener('change', () => {
    endM.disabled = endH.value === '';
    if (typeof onChange === 'function') onChange();
  });
  if (typeof onChange === 'function') {
    ['.sel-start-h', '.sel-start-m', '.sel-end-m'].forEach(sel => {
      const el = rowEl.querySelector(sel);
      if (el) el.addEventListener('change', onChange);
    });
  }
}

function getLastRowTime(container, defaultEndH = '19') {
  const lastRow = container.lastElementChild;
  if (!lastRow) return { sh: '13', sm: '00', eh: defaultEndH, em: '00' };
  return {
    sh: lastRow.querySelector('.sel-start-h')?.value || '13',
    sm: lastRow.querySelector('.sel-start-m')?.value || '00',
    eh: lastRow.querySelector('.sel-end-h')?.value ?? defaultEndH,
    em: lastRow.querySelector('.sel-end-m')?.value || '00'
  };
}

function readTimeFromRow(rowEl) {
  const sh = rowEl.querySelector('.sel-start-h').value;
  const sm = rowEl.querySelector('.sel-start-m').value;
  const eh = rowEl.querySelector('.sel-end-h').value;
  const em = rowEl.querySelector('.sel-end-m').value;
  const startStr = `${sh}:${sm}`;
  return eh ? `${startStr}〜${eh}:${em}` : `${startStr}〜`;
}

/* =====================================================
   ローカルストレージ操作（幹事履歴 ＆ 招待履歴）
===================================================== */
function loadLocalMyEvents() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_MY_EVENTS) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveLocalMyEvents(list) {
  try { localStorage.setItem(STORAGE_MY_EVENTS, JSON.stringify(list.slice(0, 50))); } catch {}
}

function addMyEventHistory(item) {
  const list = loadLocalMyEvents().filter(e => e.id !== item.id);
  list.unshift({
    id: item.id,
    admin_key: item.admin_key || '',
    mode: item.mode,
    title: item.title,
    location: item.location,
    fee: item.fee || '',
    capacity: item.capacity,
    dates: item.dates,
    created_at: item.created_at || new Date().toISOString()
  });
  saveLocalMyEvents(list);
}

function removeMyEventHistory(eventId) {
  saveLocalMyEvents(loadLocalMyEvents().filter(e => e.id !== eventId));
  state.dashboardEvents = state.dashboardEvents.filter(e => e.id !== eventId);
  state.selectedDashIds.delete(eventId);
}

function loadInvitedEventIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_INVITED_EVENTS) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveInvitedEventIds(ids) {
  try { localStorage.setItem(STORAGE_INVITED_EVENTS, JSON.stringify(ids.slice(0, 50))); } catch {}
}

function addInvitedEventHistory(eventId) {
  if (!eventId) return;
  unhideInvitedEventIds(eventId);
  const list = loadInvitedEventIds().filter(id => id !== eventId);
  list.unshift(eventId);
  saveInvitedEventIds(list);
}

function addInvitedEventHistoryBulk(eventIds) {
  if (!Array.isArray(eventIds) || eventIds.length === 0) return;
  unhideInvitedEventIds(eventIds);
  let list = loadInvitedEventIds();
  const addSet = new Set(eventIds.filter(Boolean));
  list = list.filter(id => !addSet.has(id));
  list = [...eventIds.filter(Boolean), ...list];
  saveInvitedEventIds(list);
}

function loadHiddenInvitedIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_HIDDEN_INVITED) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveHiddenInvitedIds(ids) {
  try { localStorage.setItem(STORAGE_HIDDEN_INVITED, JSON.stringify(ids.slice(0, 100))); } catch {}
}

function addHiddenInvitedEventId(eventId) {
  if (!eventId) return;
  const list = loadHiddenInvitedIds().filter(id => id !== eventId);
  list.unshift(eventId);
  saveHiddenInvitedIds(list);
}

function unhideInvitedEventIds(eventIds) {
  const arr = Array.isArray(eventIds) ? eventIds.filter(Boolean) : (eventIds ? [eventIds] : []);
  if (arr.length === 0) return;
  const current = loadHiddenInvitedIds();
  if (current.length === 0) return;
  const removeSet = new Set(arr);
  const next = current.filter(id => !removeSet.has(id));
  if (next.length !== current.length) saveHiddenInvitedIds(next);
}

function removeInvitedEventHistory(eventId) {
  saveInvitedEventIds(loadInvitedEventIds().filter(id => id !== eventId));
  state.invitedEvents = state.invitedEvents.filter(e => e.id !== eventId);
}

function loadMyResponseMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(STORAGE_MY_RESPONSES) || '{}');
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

function getMyResponseId(eventId) {
  return loadMyResponseMap()[eventId] || '';
}

function setMyResponseId(eventId, responseId) {
  try {
    const map = loadMyResponseMap();
    map[eventId] = responseId;
    localStorage.setItem(STORAGE_MY_RESPONSES, JSON.stringify(map));
  } catch {}
}

function setMyResponseIdsBulk(idMap) {
  if (!idMap || typeof idMap !== 'object') return;
  try {
    const map = loadMyResponseMap();
    Object.keys(idMap).forEach(evId => {
      if (idMap[evId]) map[evId] = idMap[evId];
    });
    localStorage.setItem(STORAGE_MY_RESPONSES, JSON.stringify(map));
  } catch {}
}

function removeMyResponseIdIfMatch(eventId, responseId) {
  if (!eventId || !responseId) return;
  try {
    const map = loadMyResponseMap();
    if (map[eventId] === responseId) {
      delete map[eventId];
      localStorage.setItem(STORAGE_MY_RESPONSES, JSON.stringify(map));
    }
  } catch {}
}

function pruneMyResponseIds(eventIds) {
  const arr = Array.isArray(eventIds) ? eventIds.filter(Boolean) : (eventIds ? [eventIds] : []);
  if (arr.length === 0) return;
  try {
    const map = loadMyResponseMap();
    let changed = false;
    arr.forEach(evId => {
      if (Object.prototype.hasOwnProperty.call(map, evId)) {
        delete map[evId];
        changed = true;
      }
    });
    if (changed) {
      localStorage.setItem(STORAGE_MY_RESPONSES, JSON.stringify(map));
    }
  } catch {}
}

function loadDashboardCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_DASHBOARD_CACHE) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    const expectedUid = state.lineProfile?.userId || '';
    if ((raw.uid || '') !== expectedUid) return null;
    if (!Array.isArray(raw.events) || !Array.isArray(raw.invited_events)) return null;
    if (raw.events.some(e => e && e._isSeed)) return null;
    return raw;
  } catch { return null; }
}

function saveDashboardCache(events, invitedEvents) {
  if (Array.isArray(events) && events.some(e => e && e._isSeed)) return;
  try {
    localStorage.setItem(STORAGE_DASHBOARD_CACHE, JSON.stringify({
      uid: state.lineProfile?.userId || '',
      saved_at: Date.now(),
      events: events || [],
      invited_events: invitedEvents || []
    }));
  } catch {}
}

function clearDashboardCache() {
  try { localStorage.removeItem(STORAGE_DASHBOARD_CACHE); } catch {}
}

function buildLocalSeedDashboard() {
  const localEvents = loadLocalMyEvents();
  if (localEvents.length === 0) return null;
  const seeded = localEvents.map(e => {
    const dates = Array.isArray(e.dates) ? e.dates : [];
    const counts = {};
    const dateMembers = {};
    dates.forEach(d => {
      counts[d.id || 'd1'] = { ok: 0, maybe: 0, ng: 0 };
      dateMembers[d.id || 'd1'] = { ok: [], maybe: [], ng: [] };
    });
    return {
      id: e.id,
      admin_key: e.admin_key || '',
      mode: e.mode || 'single',
      title: e.title || '麻雀セット',
      location: e.location || '',
      fee: e.fee || '',
      capacity: e.capacity || 4,
      dates,
      is_closed: false,
      auto_close: true,
      created_at: e.created_at || '',
      counts,
      date_members: dateMembers,
      total_respondents: 0,
      invited_count: 0,
      _isSeed: true
    };
  });
  return { events: seeded, invited_events: [] };
}

function upsertEventInDashboardCache(updatedEv, responses) {
  if (!updatedEv || !updatedEv.id) return;

  const dates = Array.isArray(updatedEv.dates) ? updatedEv.dates : [];
  const counts = {};
  const dateMembers = {};
  dates.forEach(d => {
    counts[d.id] = { ok: 0, maybe: 0, ng: 0 };
    dateMembers[d.id] = { ok: [], maybe: [], ng: [] };
  });
  (responses || []).forEach(r => {
    const ans = r.answers || {};
    dates.forEach(d => {
      const st = ans[d.id];
      if (st === 'ok' || st === 'maybe' || st === 'ng') {
        counts[d.id][st]++;
        dateMembers[d.id][st].push(r.name);
      }
    });
  });

  const patch = {
    title: updatedEv.title || '',
    location: updatedEv.location || '',
    fee: updatedEv.fee || '',
    capacity: updatedEv.capacity || 4,
    note: updatedEv.note !== undefined ? String(updatedEv.note || '') : undefined,
    dates,
    is_closed: Boolean(updatedEv.is_closed),
    auto_close: Boolean(updatedEv.auto_close),
    counts,
    date_members: dateMembers,
    total_respondents: (responses || []).length
  };
  if (patch.note === undefined) delete patch.note;

  // メモリ上のダッシュボード配列も同期更新（日時変更時も並び順を即同期）
  const memIdx = state.dashboardEvents.findIndex(e => e.id === updatedEv.id);
  if (memIdx !== -1) {
    state.dashboardEvents[memIdx] = Object.assign({}, state.dashboardEvents[memIdx], patch);
    sortClientEventsByDate(state.dashboardEvents);
  }

  // localStorageのダッシュボードキャッシュも同期更新
  const cached = loadDashboardCache();
  if (cached) {
    const idx = cached.events.findIndex(e => e.id === updatedEv.id);
    if (idx !== -1) {
      cached.events[idx] = Object.assign({}, cached.events[idx], patch);
      sortClientEventsByDate(cached.events);
      saveDashboardCache(cached.events, cached.invited_events);
    }
  }
}

function sortClientEventsByDate(list) {
  return list.sort((a, b) => {
    const da = a.dates?.[0]?.date || '9999-12-31';
    const db = b.dates?.[0]?.date || '9999-12-31';
    if (da !== db) return da < db ? -1 : 1;
    const ta = a.dates?.[0]?.time || '';
    const tb = b.dates?.[0]?.time || '';
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
}

function prependEventsToDashboardCache(createdList) {
  if (!Array.isArray(createdList) || createdList.length === 0) return;
  const cached = loadDashboardCache();
  const baseEvents = cached ? cached.events.slice() : state.dashboardEvents.slice();
  const baseInvited = cached ? cached.invited_events.slice() : state.invitedEvents.slice();
  const createdIds = new Set(createdList.map(ev => ev.id));
  const keptEvents = baseEvents.filter(e => !createdIds.has(e.id));

  const newDashRows = createdList.map(ev => {
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const counts = {};
    const dateMembers = {};
    const joinedName = ev.admin_response?.name || '';
    dates.forEach(d => {
      counts[d.id] = { ok: joinedName ? 1 : 0, maybe: 0, ng: 0 };
      dateMembers[d.id] = { ok: joinedName ? [joinedName] : [], maybe: [], ng: [] };
    });
    return {
      id: ev.id,
      admin_key: ev.admin_key || '',
      mode: ev.mode || 'single',
      title: ev.title || '',
      location: ev.location || '',
      fee: ev.fee || '',
      capacity: ev.capacity || 4,
      note: ev.note || '',
      dates,
      is_closed: false,
      auto_close: ev.auto_close !== false,
      notify_mode: ev.notify_mode || 'off',
      created_at: ev.created_at || new Date().toISOString(),
      counts,
      date_members: dateMembers,
      total_respondents: joinedName ? 1 : 0,
      invited_count: 0
    };
  });

  const merged = sortClientEventsByDate([...newDashRows, ...keptEvents]);
  state.dashboardEvents = merged;
  const hadLoadedDash = Boolean(cached) || baseEvents.length > 0 || baseInvited.length > 0;
  if (hadLoadedDash) {
    saveDashboardCache(merged, baseInvited);
  }
}

function incrementInviteCountInDashboardCache(eventId) {
  if (!eventId) return;
  const memEv = state.dashboardEvents.find(e => e.id === eventId);
  if (memEv) memEv.invited_count = (memEv.invited_count || 0) + 1;
  const cached = loadDashboardCache();
  if (!cached) return;
  const idx = cached.events.findIndex(e => e.id === eventId);
  if (idx !== -1) {
    cached.events[idx].invited_count = (cached.events[idx].invited_count || 0) + 1;
    saveDashboardCache(cached.events, cached.invited_events);
  }
}

function loadCachedLineProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_LINE_PROFILE_CACHE) || 'null');
    if (raw && raw.userId) return { userId: String(raw.userId), displayName: String(raw.displayName || '') };
  } catch {}
  return null;
}

function saveCachedLineProfile(profile) {
  try {
    if (profile && profile.userId) {
      localStorage.setItem(STORAGE_LINE_PROFILE_CACHE, JSON.stringify(profile));
    } else {
      localStorage.removeItem(STORAGE_LINE_PROFILE_CACHE);
    }
  } catch {}
}

function loadEventCache(eventId) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SESSION_EVENT_CACHE_PREFIX + eventId) || 'null');
    const expectedUid = state.lineProfile?.userId || '';
    if (raw && raw.event && raw.event.id === eventId) {
      if (!expectedUid || (raw._cacheUid || '') === expectedUid || raw.is_admin === false) {
        return raw;
      }
    }
  } catch {}
  return null;
}

function saveEventCache(eventId, payload) {
  try {
    if (eventId && payload && payload.ok) {
      const wrapped = Object.assign({}, payload, { _cacheUid: state.lineProfile?.userId || '' });
      sessionStorage.setItem(SESSION_EVENT_CACHE_PREFIX + eventId, JSON.stringify(wrapped));
    }
  } catch {}
}

function clearEventCache(eventId) {
  try {
    if (eventId) sessionStorage.removeItem(SESSION_EVENT_CACHE_PREFIX + eventId);
  } catch {}
}

function getBatchCacheKey(ids) {
  return SESSION_BATCH_CACHE_PREFIX + (ids || []).slice().sort().join('_');
}

function loadBatchCache(ids) {
  try {
    const raw = JSON.parse(sessionStorage.getItem(getBatchCacheKey(ids)) || 'null');
    const expectedUid = state.lineProfile?.userId || '';
    if (raw && (raw._cacheUid || '') === expectedUid && Array.isArray(raw.items)) {
      return raw;
    }
  } catch {}
  return null;
}

function saveBatchCache(ids, payload) {
  try {
    if (ids && ids.length > 0 && payload && Array.isArray(payload.items)) {
      const wrapped = Object.assign({}, payload, { _cacheUid: state.lineProfile?.userId || '' });
      sessionStorage.setItem(getBatchCacheKey(ids), JSON.stringify(wrapped));
    }
  } catch {}
}

function clearBatchCache(ids) {
  try {
    if (ids && ids.length > 0) sessionStorage.removeItem(getBatchCacheKey(ids));
  } catch {}
}

function clearAllSessionCaches() {
  try {
    const toRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith(SESSION_EVENT_CACHE_PREFIX) || k.startsWith(SESSION_BATCH_CACHE_PREFIX))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach(k => sessionStorage.removeItem(k));
  } catch {}
}

/* =====================================================
   GAS API 通信
===================================================== */
async function parseGasResponse(res) {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.text();
  try {
    return JSON.parse(raw);
  } catch {
    const snippet = raw.replace(/\s+/g, ' ').slice(0, 80);
    throw new Error(`GASからJSON以外の応答が返りました（アクセス権が「全員」でない可能性があります）: ${snippet}`);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 11000) {
  if (typeof AbortController === 'undefined') {
    return await fetch(url, options);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('サーバー応答がタイムアウトしました（再試行してください）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function apiGet(params) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetchWithTimeout(`${GAS_API_URL}?${qs}`, { method: 'GET', redirect: 'follow' }, 11000);
  return await parseGasResponse(res);
}

async function apiPost(payload) {
  const res = await fetchWithTimeout(GAS_API_URL, {
    method: 'POST',
    redirect: 'follow',
    body: JSON.stringify(payload)
  }, 13000);
  return await parseGasResponse(res);
}

/* =====================================================
   LIFF 初期化 & クエリ解析（LINE名変更の自動検知）
===================================================== */
function waitForLiffSdk(timeoutMs = 5000) {
  if (typeof liff !== 'undefined') return Promise.resolve(true);
  const scriptEl = document.getElementById('liff-sdk-script');
  if (!scriptEl) return Promise.resolve(false);
  return new Promise(resolve => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok && typeof liff !== 'undefined');
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    scriptEl.addEventListener('load', () => finish(true), { once: true });
    scriptEl.addEventListener('error', () => finish(false), { once: true });
  });
}

function markLineAutoReauthEnabled() {
  try { localStorage.setItem(STORAGE_LINE_AUTO_REAUTH, '1'); } catch {}
}

function hasLineAutoReauthPreference() {
  if (safeStorageGet(STORAGE_LINE_AUTO_REAUTH) === '1') return true;
  if (loadCachedLineProfile()) return true;
  if (safeStorageGet(STORAGE_LAST_LINE_NAME)) return true;
  return false;
}

function isLineReauthInCooldown() {
  try {
    const raw = Number(sessionStorage.getItem(SESSION_LINE_REAUTH_TS) || '0');
    if (raw > 0 && (Date.now() - raw) < LINE_REAUTH_COOLDOWN_MS) return true;
  } catch {
    // sessionStorage が使えない環境では無限ループ防止のため自動再認証を行わない
    return true;
  }
  return false;
}

function markLineReauthAttempt() {
  try {
    sessionStorage.setItem(SESSION_LINE_REAUTH_TS, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

function clearLineReauthAttempt() {
  try { sessionStorage.removeItem(SESSION_LINE_REAUTH_TS); } catch {}
}

function buildCleanLiffRedirectUri() {
  try {
    const u = new URL(window.location.href);
    ['code', 'state', 'liffClientId', 'liffRedirectUri', 'error', 'error_description', 'friendship_status_changed'].forEach(k => {
      u.searchParams.delete(k);
    });
    return u.toString();
  } catch {
    return window.location.href;
  }
}

function isLiffTokenExpiredError(err) {
  if (typeof liff !== 'undefined' && liff.getAccessToken) {
    try {
      if (!liff.getAccessToken()) return true;
    } catch {}
  }
  const code = String(err?.code || err?.status || '').toLowerCase();
  const msg = String(err?.message || err || '').toLowerCase();
  if (code === '401' || code === 'unauthorized' || code === 'invalid_token') return true;
  return /401|expired|revoked|invalid_token|unauthorized|access token|not logged in|authentication/.test(msg);
}

function canTriggerAutoLineReauth(hadAuthCallback = false) {
  if (hadAuthCallback) return false;
  if (!isLiffConfigured() || !state.liffReady || typeof liff === 'undefined' || !liff.login) return false;
  if (isInLineClient()) return false;
  if (!hasLineAutoReauthPreference()) return false;
  if (isLineReauthInCooldown()) return false;

  // 認証コールバック直後やキャンセル戻り時は再リダイレクトしない
  const sp = new URLSearchParams(window.location.search);
  if (sp.has('error') || sp.has('code') || sp.has('liffClientId') || sp.has('liffRedirectUri')) {
    return false;
  }

  // 新規作成画面やフォーム入力中・送信中・削除中は画面遷移させない
  if (
    parseUrlParams().view === 'create' ||
    state.guestFormDirty ||
    state.batchFormDirty ||
    state.adminEditDirty ||
    state.confirmCustomEdited ||
    state.isSubmitting ||
    state.isSharing ||
    state.deletingEventIds.size > 0
  ) {
    return false;
  }
  return true;
}

function triggerAutoLineReauth(hadAuthCallback = false) {
  if (!canTriggerAutoLineReauth(hadAuthCallback)) return false;
  if (!markLineReauthAttempt()) return false;
  markLineAutoReauthEnabled();

  try {
    if (liff.isLoggedIn && liff.isLoggedIn() && liff.logout) {
      liff.logout();
    }
  } catch {}

  state.lineReauthRedirecting = true;
  const bar = $('line-status-bar');
  const textEl = $('line-status-text');
  const loginBtn = $('btn-line-login');
  if (bar && textEl) {
    bar.classList.remove('hidden');
    textEl.textContent = 'LINE連携の有効期限を更新しています...';
    if (loginBtn) loginBtn.classList.add('hidden');
  }

  try {
    liff.login({ redirectUri: buildCleanLiffRedirectUri() });
    return true;
  } catch (e) {
    state.lineReauthRedirecting = false;
    console.warn('LINE自動再連携リダイレクト失敗:', e);
    return false;
  }
}

async function initLiffIfAvailable() {
  if (!isLiffConfigured()) return false;
  const sdkLoaded = await waitForLiffSdk(5000);
  if (!sdkLoaded || typeof liff === 'undefined') return false;
  const prevUid = state.lineProfile?.userId || '';
  const prevName = state.lineProfile?.displayName || '';
  // liff.init() がクエリパラメータを自動削除する前に認証コールバック有無を捕捉
  const initSp = new URLSearchParams(window.location.search);
  const hadAuthCallbackError = initSp.has('error');
  const hadAuthCallback = hadAuthCallbackError || initSp.has('code') || initSp.has('liffClientId') || initSp.has('liffRedirectUri');
  let profileChanged = false;

  try {
    await liff.init({ liffId: LIFF_ID });
    state.liffReady = true;

    if (hadAuthCallbackError) {
      // ログイン画面でキャンセルされた場合、同一セッション内の自動再試行を抑止しURLを掃除
      markLineReauthAttempt();
      try { window.history.replaceState({}, '', buildCleanLiffRedirectUri()); } catch {}
    }

    if (liff.isLoggedIn()) {
      try {
        const profile = await liff.getProfile();
        const latestName = String(profile.displayName || '').trim();
        state.lineProfile = { userId: profile.userId, displayName: latestName };
        saveCachedLineProfile(state.lineProfile);
        markLineAutoReauthEnabled();
        clearLineReauthAttempt();

        const prevLineName = safeStorageGet(STORAGE_LAST_LINE_NAME);
        if (latestName && prevLineName !== latestName) {
          state.lineNameSyncNeeded = true;
        }
        if (profile.userId !== prevUid || latestName !== prevName) {
          profileChanged = true;
        }
      } catch (profileErr) {
        if (isLiffTokenExpiredError(profileErr)) {
          console.warn('LINEトークン期限切れを検知:', profileErr);
          if (triggerAutoLineReauth(hadAuthCallback)) {
            return false;
          }
          state.lineProfile = null;
          saveCachedLineProfile(null);
          if (!isInLineClient() && liff.logout) {
            try { liff.logout(); } catch {}
          }
          if (prevUid) profileChanged = true;
        } else {
          // 電波不良などの一時的な通信エラーでは強制ログアウトせずキャッシュを維持
          console.warn('LINEプロフィール取得の一時エラー（ログイン状態を維持）:', profileErr);
        }
      }
    } else {
      if (hadAuthCallback) {
        markLineReauthAttempt();
      } else if (triggerAutoLineReauth(false)) {
        return false;
      }
      if (prevUid) {
        state.lineProfile = null;
        saveCachedLineProfile(null);
        profileChanged = true;
      }
    }
  } catch (e) {
    console.warn('LIFF初期化スキップ（通常ブラウザ動作）:', e);
  }
  updateLineStatusBar();
  return profileChanged;
}

function updateLineStatusBar() {
  const bar = $('line-status-bar');
  const textEl = $('line-status-text');
  const loginBtn = $('btn-line-login');
  if (!bar) return;

  if (!isLiffConfigured() || !state.liffReady) {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  if (state.lineProfile) {
    textEl.textContent = `LINE連携中：${state.lineProfile.displayName} さん（イベント自動同期ON）`;
    loginBtn.classList.add('hidden');
    const joinNameInp = $('ev-admin-join-name');
    if (joinNameInp && !joinNameInp.value.trim() && state.lineProfile.displayName) {
      joinNameInp.value = state.lineProfile.displayName;
    }
    syncGuestNameUIsAfterLiffReady();
  } else {
    const wasLoggedInBefore = hasLineAutoReauthPreference();
    textEl.textContent = wasLoggedInBefore
      ? 'LINE連携の有効期限が切れました（再ログインで自動同期が再開されます）'
      : 'LINEログインすると作成・招待イベントの自動同期が使えます';
    loginBtn.textContent = wasLoggedInBefore ? 'LINE再連携' : 'LINEログイン';
    loginBtn.classList.remove('hidden');
    syncGuestNameUIsAfterLiffReady();
  }
}

function parseUrlParams() {
  const params = new URLSearchParams(window.location.search);
  let id = params.get('id') || '';
  let idsRaw = params.get('ids') || '';
  let key = params.get('key') || '';
  let preview = params.get('preview') === '1';
  let view = params.get('view') || '';
  let myRid = params.get('my_rid') || '';

  const rawState = params.get('liff.state');
  if (!id && !idsRaw && rawState) {
    let decodedState = rawState;
    if (!decodedState.includes('=') && decodedState.includes('%')) {
      try { decodedState = decodeURIComponent(decodedState); } catch {}
    }
    const qIdx = decodedState.indexOf('?');
    const queryStr = qIdx !== -1 ? decodedState.slice(qIdx + 1) : decodedState.replace(/^\/+/, '');
    if (queryStr.includes('=')) {
      const sub = new URLSearchParams(queryStr);
      id = sub.get('id') || '';
      idsRaw = sub.get('ids') || '';
      key = sub.get('key') || key;
      preview = preview || sub.get('preview') === '1';
      view = sub.get('view') || view;
      myRid = myRid || sub.get('my_rid') || '';
    }
  }

  const ids = Array.from(new Set(
    String(idsRaw || '').split(',').map(s => s.trim()).filter(Boolean)
  ));

  return { id, ids, key, preview, view, myRid };
}

/* =====================================================
   画面切替・初期化
===================================================== */
function hideAllViews() {
  closeCalendarModal();
  ['view-home', 'view-create', 'view-guest', 'view-guest-multi', 'view-admin', 'view-error'].forEach(id => {
    const el = $(id);
    if (el) el.classList.add('hidden');
  });
}

function setHeaderButtons(mode) {
  const createBtn = $('btn-go-create');
  if (createBtn) createBtn.classList.toggle('hidden', mode === 'create');
}

function showErrorView(msg) {
  hideAllViews();
  setHeaderButtons('error');
  const errEl = $('error-message');
  const viewEl = $('view-error');
  if (errEl) errEl.textContent = msg;
  if (viewEl) viewEl.classList.remove('hidden');
}

async function navigateToUrl(url, replace = false) {
  try {
    if (replace) {
      window.history.replaceState({}, '', url);
    } else {
      window.history.pushState({}, '', url);
    }
  } catch {
    window.location.href = url;
    return;
  }
  await routeFromCurrentUrl();
  window.scrollTo({ top: 0, behavior: 'auto' });
}


async function routeFromCurrentUrl(seq = null) {
  const mySeq = seq !== null ? seq : ++state.routeSeq;
  state.guestFormDirty = false;
  state.batchFormDirty = false;
  state.adminEditDirty = false;
  state.confirmCustomEdited = false;
  state.lastConfirmEventId = null;
  state.guestNameTouched = false;
  state.batchNameTouched = false;
  state.guestCustomNameDraft = null;
  state.batchCustomNameDraft = null;
  state.lastDashRenderSig = '';
  state.lastEventRenderSig = '';
  state.lastBatchRenderSig = '';
  const { id, ids, key, preview, view, myRid } = parseUrlParams();

  if (ids.length > 1) {
    state.currentEventId = null;
    state.currentAdminKey = null;
    state.forcePreview = false;
    state.currentBatchIds = ids;
    await loadBatchEventsAndRender(mySeq);
  } else if (ids.length === 1) {
    state.currentBatchIds = [];
    state.currentEventId = ids[0];
    state.currentAdminKey = '';
    state.forcePreview = false;
    await loadEventAndRender(false, mySeq);
  } else if (id) {
    if (myRid) {
      setMyResponseId(id, myRid);
      const cleanParams = new URLSearchParams();
      cleanParams.set('id', id);
      if (key) cleanParams.set('key', key);
      if (preview) cleanParams.set('preview', '1');
      try {
        window.history.replaceState({}, '', `${getBaseUrl()}?${cleanParams.toString()}`);
      } catch {}
    }
    state.currentBatchIds = [];
    state.currentEventId = id;
    state.currentAdminKey = key;
    state.forcePreview = preview;
    await loadEventAndRender(false, mySeq);
  } else if (view === 'create') {
    openCreateView(false);
  } else {
    await openHomeView(false, mySeq);
  }
}

async function init() {
  try {
    bindStaticEvents();
    window.addEventListener('popstate', () => { routeFromCurrentUrl(); });
    window.addEventListener('pageshow', (ev) => {
      // LINEログイン画面からブラウザの「戻る」(bfcache)で復帰した際に「更新しています...」表示が固着するのを防止
      // ※初回読み込み直後の通常 pageshow (ev.persisted === false) でリダイレクト中の状態を誤解除しないよう ev.persisted を必須にする
      if (ev.persisted && state.lineReauthRedirecting) {
        state.lineReauthRedirecting = false;
        if (state.liffReady && typeof liff !== 'undefined') {
          let loggedIn = false;
          try { loggedIn = Boolean(liff.isLoggedIn && liff.isLoggedIn()); } catch {}
          if (!loggedIn) {
            state.lineProfile = null;
            saveCachedLineProfile(null);
            clearDashboardCache();
            clearAllSessionCaches();
          }
          updateLineStatusBar();
        }
      }
    });

    // 1. キャッシュ済みプロフィールを復元
    const cachedProfile = loadCachedLineProfile();
    if (cachedProfile) {
      state.lineProfile = cachedProfile;
    }

    // 2. routeFromCurrentUrl()内でキャッシュを0msで1回だけ即描画し、同時にGAS通信を並列開始
    //    （LIFF SDKのasync読み込み完了を待たないため初回表示と通信が最速スタート）
    const routePromise = routeFromCurrentUrl();
    initLiffIfAvailable().then(async (profileChanged) => {
      if (profileChanged || state.lineNameSyncNeeded) {
        if (profileChanged) {
          clearDashboardCache();
          clearAllSessionCaches();
        }
        // 新規作成画面・編集中フォーム・送信/削除処理中をリセットしてしまわないよう保護
        if (
          parseUrlParams().view !== 'create' &&
          !state.guestFormDirty &&
          !state.batchFormDirty &&
          !state.adminEditDirty &&
          !state.confirmCustomEdited &&
          !state.isSubmitting &&
          state.deletingEventIds.size === 0
        ) {
          await routeFromCurrentUrl();
        }
      }
    }).catch(err => console.warn('LIFF後続同期エラー:', err));

    await routePromise;
  } catch (err) {
    hideLoading();
    console.error('初期化エラー:', err);
    showErrorView(`画面の初期化に失敗しました。\n詳細: ${err.message}\n\n※ブラウザの強制再読み込み（Ctrl+Shift+R）をお試しください。`);
  }
}

function bindStaticEvents() {
  on('btn-brand-home', 'click', (e) => {
    e.preventDefault();
    navigateToUrl(getBaseUrl());
  });
  on('btn-error-home', 'click', (e) => {
    e.preventDefault();
    navigateToUrl(getBaseUrl());
  });
  on('btn-go-create', 'click', () => {
    navigateToUrl(`${getBaseUrl()}?view=create`);
  });

  on('btn-home-refresh', 'click', () => loadDashboard(true));
  on('btn-import-admin-url', 'click', handleImportAdminUrl);

  // ダッシュボード複数同時招待バー
  on('btn-dash-select-toggle', 'click', handleDashSelectToggle);
  on('btn-dash-batch-line', 'click', handleDashBatchLineShare);
  on('btn-dash-batch-copy', 'click', handleDashBatchUrlCopy);

  document.querySelectorAll('#dashboard-filter-bar .filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.dataset.filter;
      document.querySelectorAll('#dashboard-filter-bar .filter-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      // フィルタ外になった非表示イベントを選択解除して誤招待を防止
      const visibleIds = new Set(
        state.dashboardEvents.filter(ev => matchesFilter(ev, state.activeFilter)).map(ev => ev.id)
      );
      Array.from(state.selectedDashIds).forEach(id => {
        if (!visibleIds.has(id)) state.selectedDashIds.delete(id);
      });
      renderDashboardAll();
    });
  });

  on('btn-create-back-home', 'click', () => navigateToUrl(getBaseUrl()));
  on('btn-result-go-home', 'click', () => navigateToUrl(getBaseUrl()));
  on('btn-admin-back-home', 'click', () => navigateToUrl(getBaseUrl()));
  on('btn-guest-go-home', 'click', () => navigateToUrl(getBaseUrl()));
  on('btn-guest-back-admin', 'click', () => {
    navigateToUrl(buildAdminUrl(state.currentEventId, state.currentAdminKey));
  });

  // 複数まとめ招待画面（ゲスト用）
  on('btn-multi-guest-go-home', 'click', () => navigateToUrl(getBaseUrl()));
  on('btn-multi-guest-refresh', 'click', () => { if (state.isSubmitting) return; state.batchFormDirty = false; state.batchNameTouched = false; state.lastBatchRenderSig = ''; loadBatchEventsAndRender(); });
  on('btn-multi-name-line', 'click', () => {
    state.batchFormDirty = true;
    state.batchNameTouched = true;
    saveGuestNameMode('line');
    applyGuestNameMode('multi', 'line');
  });
  on('btn-multi-name-custom', 'click', () => {
    state.batchFormDirty = true;
    state.batchNameTouched = true;
    saveGuestNameMode('custom');
    applyGuestNameMode('multi', 'custom', { focusInput: true });
  });
  on('multi-guest-name', 'input', (e) => {
    state.batchFormDirty = true;
    state.batchNameTouched = true;
    state.batchCustomNameDraft = e.target.value;
  });
  on('btn-multi-guest-submit', 'click', handleBatchGuestSubmit);

  // カレンダーモーダル
  on('cal-prev', 'click', () => {
    calState.viewMonth--;
    if (calState.viewMonth < 0) { calState.viewMonth = 11; calState.viewYear--; }
    renderCalendarGrid();
  });
  on('cal-next', 'click', () => {
    calState.viewMonth++;
    if (calState.viewMonth > 11) { calState.viewMonth = 0; calState.viewYear++; }
    renderCalendarGrid();
  });
  on('cal-today', 'click', () => {
    const now = new Date();
    calState.viewYear = now.getFullYear();
    calState.viewMonth = now.getMonth();
    renderCalendarGrid();
  });
  on('cal-confirm-multi', 'click', () => {
    if (typeof calState.onConfirmMulti === 'function') {
      calState.onConfirmMulti(Array.from(calState.selectedSet).sort());
    }
    closeCalendarModal();
  });
  on('cal-close', 'click', closeCalendarModal);
  on('calendar-modal', 'click', (e) => {
    if (e.target === $('calendar-modal')) closeCalendarModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('calendar-modal') && !$('calendar-modal').classList.contains('hidden')) {
      closeCalendarModal();
    }
  });

  on('btn-line-login', 'click', () => {
    if (state.liffReady && typeof liff !== 'undefined') {
      // ログイン画面からブラウザの「戻る」で戻った直後に自動再連携が再度引き戻すのを防ぐ（ログイン成功時に自動解除される）
      markLineReauthAttempt();
      saveCachedLineProfile(null);
      clearDashboardCache();
      clearAllSessionCaches();
      if (liff.isLoggedIn && liff.isLoggedIn() && !isInLineClient() && liff.logout) {
        try { liff.logout(); } catch {}
      }
      liff.login({ redirectUri: buildCleanLiffRedirectUri() });
    }
  });

  // 新規作成フォーム
  document.querySelectorAll('.mode-tab').forEach(btn => {
    btn.addEventListener('click', () => setCreateMode(btn.dataset.mode));
  });

  document.querySelectorAll('.cap-chip').forEach(chip => {
    chip.addEventListener('click', () => { $('ev-capacity').value = chip.dataset.cap; });
  });

  on('btn-add-single-row', 'click', () => {
    const t = getLastRowTime($('single-rows'), '19');
    addSingleDateRow('', t.sh, t.sm, t.eh, t.em);
  });
  on('btn-multi-pick-single', 'click', () => openMultiPickForContainer('single'));

  on('btn-add-multi-row', 'click', () => {
    const t = getLastRowTime($('multi-rows'), '');
    addMultiDateRow('', t.sh, t.sm, t.eh, t.em);
  });
  on('btn-multi-pick-multi', 'click', () => openMultiPickForContainer('multi'));

  on('ev-admin-join', 'change', () => {
    const wrap = $('admin-join-name-wrap');
    if (wrap) wrap.classList.toggle('hidden', !$('ev-admin-join').checked);
  });

  on('create-form', 'submit', handleCreateSubmit);
  on('btn-batch-line-share', 'click', handleBatchLineShare);
  on('btn-batch-url-copy', 'click', () => {
    if (!state.lastCreated.length) return;
    copyToClipboard(buildBatchGuestUrl(state.lastCreated.map(e => e.id)), 'まとめ招待URLをコピーしました');
  });

  // ゲスト画面
  on('btn-guest-refresh', 'click', () => { if (state.isSubmitting) return; state.guestFormDirty = false; state.guestNameTouched = false; state.lastEventRenderSig = ''; loadEventAndRender(); });
  on('btn-guest-name-line', 'click', () => {
    state.guestFormDirty = true;
    state.guestNameTouched = true;
    saveGuestNameMode('line');
    applyGuestNameMode('single', 'line');
  });
  on('btn-guest-name-custom', 'click', () => {
    state.guestFormDirty = true;
    state.guestNameTouched = true;
    saveGuestNameMode('custom');
    applyGuestNameMode('single', 'custom', { focusInput: true });
  });
  on('guest-name', 'input', (e) => {
    state.guestFormDirty = true;
    state.guestNameTouched = true;
    state.guestCustomNameDraft = e.target.value;
  });
  on('guest-condition-memo', 'input', () => { state.guestFormDirty = true; });
  on('guest-form', 'submit', handleGuestSubmit);

  // 幹事詳細画面
  on('btn-admin-refresh', 'click', () => { if (state.isSubmitting) return; state.adminEditDirty = false; state.lastEventRenderSig = ''; loadEventAndRender(); });
  ['admin-edit-title', 'admin-edit-capacity', 'admin-edit-location', 'admin-edit-fee', 'admin-edit-note'].forEach(id => {
    on(id, 'input', () => { state.adminEditDirty = true; });
  });
  on('admin-edit-auto-close', 'change', () => { state.adminEditDirty = true; });
  on('btn-admin-line-share', 'click', handleAdminInviteSend);
  on('btn-copy-guest-url', 'click', () => copyToClipboard(buildGuestUrl(state.currentEventId), '招待用URLをコピーしました'));
  on('btn-copy-admin-url', 'click', () => copyToClipboard(buildAdminUrl(state.currentEventId, state.currentAdminKey), '幹事用URLをコピーしました'));
  on('btn-open-guest-preview', 'click', () => {
    navigateToUrl(buildPreviewUrl(state.currentEventId, state.currentAdminKey));
  });
  on('btn-admin-self-answer', 'click', () => {
    navigateToUrl(buildPreviewUrl(state.currentEventId, state.currentAdminKey));
  });

  // 開催確定・数日前の再確認タブ
  document.querySelectorAll('.notice-tab').forEach(btn => {
    btn.addEventListener('click', () => setNoticeType(btn.dataset.noticeType));
  });

  on('confirm-date-select', 'change', () => {
    state.confirmCustomEdited = false;
    refreshNoticeMessageText(true);
  });

  on('confirm-message-text', 'input', () => { state.confirmCustomEdited = true; });

  on('btn-confirm-preview-toggle', 'click', () => {
    const wrap = $('confirm-preview-wrap');
    const isHidden = wrap.classList.toggle('hidden');
    $('btn-confirm-preview-toggle').textContent = isHidden ? '文面を確認・編集' : 'プレビューを閉じる';
    if (!isHidden) refreshNoticeMessageText();
  });

  on('btn-confirm-reset', 'click', () => {
    state.confirmCustomEdited = false;
    refreshNoticeMessageText(true);
    showToast('例文に戻しました');
  });

  on('btn-confirm-line-share', 'click', () => {
    if (state.eventData?._isIncompleteStub) {
      showToast('最新データを同期中です。少しお待ちください');
      return;
    }
    const msg = getCurrentNoticeMessage();
    if (!msg) return;
    const flexMsg = !state.confirmCustomEdited ? buildNoticeFlexMessage(getNoticeContext()) : null;
    openLineShare(msg, flexMsg);
  });

  on('btn-confirm-copy', 'click', () => {
    if (state.eventData?._isIncompleteStub) {
      showToast('最新データを同期中です。少しお待ちください');
      return;
    }
    const msg = getCurrentNoticeMessage();
    if (msg) copyToClipboard(msg, '案内文をコピーしました');
  });

  // 詳細画面の日時編集
  on('btn-admin-add-date', 'click', () => {
    state.adminEditDirty = true;
    const container = $('admin-edit-dates-rows');
    const t = getLastRowTime(container, '');
    addAdminEditDateRow({ id: '', date: getTodayStr(container.children.length + 1), time: '' }, true, t);
  });
  on('btn-admin-multi-pick', 'click', () => {
    const container = $('admin-edit-dates-rows');
    const existingDates = Array.from(container.querySelectorAll('.inp-date')).map(el => el.value);
    const existingSet = new Set(existingDates);
    const t = getLastRowTime(container, '');
    openCalendarMulti(existingDates, (pickedDates) => {
      let added = 0;
      pickedDates.forEach(dateStr => {
        if (existingSet.has(dateStr)) return;
        state.adminEditDirty = true;
        addAdminEditDateRow({ id: '', date: dateStr, time: '' }, true, t);
        existingSet.add(dateStr);
        added++;
      });
      showToast(added > 0 ? `${added}日分の候補を追加しました` : '選択した日付は既に追加済みです');
    });
  });

  on('toggle-manual-close', 'change', handleManualCloseToggle);
  on('btn-admin-save-settings', 'click', handleAdminSaveSettings);
  on('btn-admin-delete-event', 'click', () => {
    handleDeleteEventByIds(state.currentEventId, state.currentAdminKey, state.eventData?.event?.title || '', true);
  });
}

function setCreateMode(mode) {
  state.createMode = mode === 'multi' ? 'multi' : 'single';
  document.querySelectorAll('.mode-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === state.createMode);
  });
  $('single-dates-area').classList.toggle('hidden', state.createMode !== 'single');
  $('multi-dates-area').classList.toggle('hidden', state.createMode !== 'multi');
}

/* =====================================================
   ビュー0：トップ画面（幹事イベント ＋ 招待イベント一覧）
===================================================== */
async function openHomeView(updateHistory = false, seq = null) {
  const mySeq = seq !== null ? seq : state.routeSeq;
  state.currentEventId = null;
  state.currentAdminKey = null;
  state.currentBatchIds = [];
  if (updateHistory) { try { window.history.replaceState({}, '', getBaseUrl()); } catch {} }
  hideAllViews();
  setHeaderButtons('home');
  $('view-home').classList.remove('hidden');

  const cached = loadDashboardCache() || buildLocalSeedDashboard();
  if (cached) {
    const hiddenSet = new Set(loadHiddenInvitedIds());
    state.dashboardEvents = cached.events;
    state.invitedEvents = (cached.invited_events || []).filter(ev => !hiddenSet.has(ev.id));
    renderDashboardAll();
  }
  // 白幕ロードは一切出さず、常に裏側（ボタン表示のみ更新中）で最新化
  await loadDashboard(true, mySeq);
}

async function handleImportAdminUrl() {
  if (state.isSubmitting) return;
  const raw = ($('inp-import-admin-url')?.value || '').trim();
  if (!raw) { showToast('幹事用URLを貼り付けてください'); return; }

  const urlTokenMatch = raw.match(/https?:\/\/[^\s"'<>()\[\]{}「」『』（）【】、。]+/);
  const targetRaw = (urlTokenMatch ? urlTokenMatch[0] : raw.split(/\s+/)[0]).replace(/[.,;:!?」』）\]】、。]+$/, '');
  let id = '';
  let key = '';
  let rawState = '';
  try {
    const u = new URL(targetRaw);
    id = u.searchParams.get('id') || '';
    key = u.searchParams.get('key') || '';
    rawState = u.searchParams.get('liff.state') || '';
  } catch {
    const qIdx = targetRaw.indexOf('?');
    if (qIdx !== -1) {
      const sub = new URLSearchParams(targetRaw.slice(qIdx + 1).split('#')[0]);
      id = sub.get('id') || '';
      key = sub.get('key') || '';
      rawState = sub.get('liff.state') || '';
    }
  }
  if ((!id || !key) && rawState) {
    let decState = rawState;
    if (!decState.includes('=') && decState.includes('%')) {
      try { decState = decodeURIComponent(decState); } catch {}
    }
    const sqIdx = decState.indexOf('?');
    const subStr = sqIdx !== -1 ? decState.slice(sqIdx + 1) : decState.replace(/^\/+/, '');
    if (subStr.includes('=')) {
      const sub = new URLSearchParams(subStr);
      id = id || sub.get('id') || '';
      key = key || sub.get('key') || '';
    }
  }

  if (!id || !key) {
    showToast('URLに id と key が含まれていません（幹事用URLを貼ってください）');
    return;
  }

  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;
  showLoading('幹事URLを確認中...');
  try {
    const res = await apiGet({ action: 'get_event', id, key, ...getLineSyncFields() });
    if (mySeq !== state.routeSeq) return;
    if (!res.ok || !res.is_admin) {
      alert('このURLでは幹事権限を確認できませんでした（削除済みかURLが誤っています）。');
      return;
    }
    markLineNameSynced(res);
    addMyEventHistory({ ...res.event, admin_key: key });
    saveEventCache(id, res);
    clearDashboardCache();
    $('inp-import-admin-url').value = '';
    showToast(`「${res.event.title}」を一覧に追加しました`);
    hideLoading();
    await loadDashboard(true, mySeq);
  } catch (err) {
    if (mySeq === state.routeSeq) {
      alert('取り込みエラー: ' + err.message);
    }
  } finally {
    state.isSubmitting = false;
    if (mySeq === state.routeSeq) {
      hideLoading();
    }
  }
}

async function fetchDashboardWithFallback(bodyObj) {
  const localItems = bodyObj.local_items || [];
  const invitedIds = bodyObj.invited_ids || [];
  const respMap = bodyObj.my_response_map || {};
  const compactPayload = JSON.stringify({
    line_uid: bodyObj.line_uid,
    line_name: bodyObj.line_name || '',
    sync_line_name: bodyObj.sync_line_name || false,
    local_items: localItems,
    invited_ids: invitedIds,
    my_response_map: respMap
  });

  // URLエンコード後の実際のクエリ長が安全な場合のみ高速なGETを優先、超過時は全件POSTへフォールバック
  const getParams = { action: 'list_admin_dashboard', payload: compactPayload };
  if (new URLSearchParams(getParams).toString().length <= 1800) {
    try {
      const getRes = await apiGet(getParams);
      if (getRes && getRes.ok) return getRes;
    } catch {}
  }

  const res = await apiPost(bodyObj);
  if (res && res.ok) return res;
  throw new Error(res?.error || '一覧取得に失敗しました');
}

async function loadDashboard(silent = false, seq = null) {
  const mySeq = seq !== null ? seq : state.routeSeq;
  const errBanner = $('dashboard-error-banner');
  const errText = $('dashboard-error-text');
  if (errBanner) errBanner.classList.add('hidden');

  const localEvents = loadLocalMyEvents();
  const localItems = localEvents.map(e => ({ id: e.id, admin_key: e.admin_key }));
  const hiddenSet = new Set(loadHiddenInvitedIds());
  const invitedIds = loadInvitedEventIds().filter(id => !hiddenSet.has(id));
  const fullResponseMap = loadMyResponseMap();
  const myResponseMap = {};
  Object.keys(fullResponseMap).forEach(evId => {
    if (!hiddenSet.has(evId)) myResponseMap[evId] = fullResponseMap[evId];
  });

  const refreshBtn = $('btn-home-refresh');
  if (!state.lineProfile && localItems.length === 0 && invitedIds.length === 0 && Object.keys(myResponseMap).length === 0) {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '最新に更新';
    }
    state.dashboardEvents = [];
    state.invitedEvents = [];
    state.selectedDashIds.clear();
    clearDashboardCache();
    renderDashboardAll();
    return;
  }

  if (silent) {
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = '更新中...';
    }
  } else {
    showLoading('イベント一覧を取得中...');
  }

  try {
    const res = await fetchDashboardWithFallback({
      action: 'list_admin_dashboard',
      line_uid: state.lineProfile?.userId || '',
      line_name: state.lineProfile?.displayName || '',
      sync_line_name: state.lineNameSyncNeeded,
      local_items: localItems,
      invited_ids: invitedIds,
      my_response_map: myResponseMap
    });
    markLineNameSynced(res);

    if (Array.isArray(res.missing_ids) && res.missing_ids.length > 0) {
      const missingSet = new Set(res.missing_ids);
      saveLocalMyEvents(loadLocalMyEvents().filter(e => !missingSet.has(e.id)));
      pruneMyResponseIds(res.missing_ids);
    }
    if (Array.isArray(res.missing_invited_ids) && res.missing_invited_ids.length > 0) {
      const missingInvSet = new Set(res.missing_invited_ids);
      saveInvitedEventIds(loadInvitedEventIds().filter(id => !missingInvSet.has(id)));
      pruneMyResponseIds(res.missing_invited_ids);
      unhideInvitedEventIds(res.missing_invited_ids);
    }

    if (mySeq !== state.routeSeq) return;
    const latestHiddenSet = new Set(loadHiddenInvitedIds());
    const nextEvents = Array.isArray(res.events) ? res.events : [];
    const nextInvited = (Array.isArray(res.invited_events) ? res.invited_events : [])
      .filter(ev => !latestHiddenSet.has(ev.id));
    const nextSig = JSON.stringify({ e: nextEvents, i: nextInvited, f: state.activeFilter });

    state.dashboardEvents = nextEvents;
    state.invitedEvents = nextInvited;
    saveDashboardCache(state.dashboardEvents, state.invitedEvents);

    const validIdSet = new Set(state.dashboardEvents.map(e => e.id));
    Array.from(state.selectedDashIds).forEach(id => {
      if (!validIdSet.has(id)) state.selectedDashIds.delete(id);
    });

    // すでに画面表示中のデータと完全一致していればDOM再構築をスキップ（軽量化＆チラつきゼロ）
    if (nextSig !== state.lastDashRenderSig) {
      renderDashboardAll();
    }
  } catch (err) {
    if (mySeq !== state.routeSeq) return;
    if (errBanner && errText) {
      errText.textContent = `詳細：${err.message}`;
      errBanner.classList.remove('hidden');
    }
    renderDashboardAll();
  } finally {
    if (mySeq === state.routeSeq) {
      if (silent) {
        if (refreshBtn) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = '最新に更新';
        }
      } else {
        hideLoading();
      }
    }
  }
}

function updateFilterCounts() {
  const allCombined = [...state.dashboardEvents, ...state.invitedEvents];
  const counts = {
    all: allCombined.length,
    open: allCombined.filter(ev => matchesFilter(ev, 'open')).length,
    full: allCombined.filter(ev => matchesFilter(ev, 'full')).length,
    closed: allCombined.filter(ev => matchesFilter(ev, 'closed')).length
  };
  const labels = { all: 'すべて', open: '募集中', full: '満員', closed: '締切中' };
  document.querySelectorAll('#dashboard-filter-bar .filter-btn').forEach(btn => {
    const f = btn.dataset.filter;
    btn.textContent = `${labels[f]} (${counts[f]})`;
  });
}

function renderDashboardAll() {
  state.lastDashRenderSig = JSON.stringify({
    e: state.dashboardEvents,
    i: state.invitedEvents,
    f: state.activeFilter
  });
  updateFilterCounts();
  renderInvitedDashboardList();
  renderAdminDashboardList();
}

function getStatusBadgeHtml(ev) {
  if (ev.is_closed) return '<span class="badge badge-closed">締切中</span>';
  if (ev.mode === 'single') {
    return isEventFull(ev)
      ? '<span class="badge badge-full">満員</span>'
      : '<span class="badge badge-open">募集中</span>';
  }
  return isEventFull(ev)
    ? '<span class="badge badge-full">満員日程あり</span>'
    : '<span class="badge badge-open">日程調整中</span>';
}

function updateDashBatchBar() {
  const bar = $('dash-batch-bar');
  const countEl = $('dash-batch-count');
  const toggleBtn = $('btn-dash-select-toggle');
  const lineBtn = $('btn-dash-batch-line');
  const copyBtn = $('btn-dash-batch-copy');
  if (!bar) return;

  const filtered = state.dashboardEvents.filter(ev => matchesFilter(ev, state.activeFilter));
  if (filtered.length === 0) {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  const selectedCount = state.selectedDashIds.size;
  countEl.textContent = selectedCount > 0
    ? `選択中：${selectedCount}件`
    : '複数イベントを選んでまとめて招待できます';

  const allFilteredSelected = filtered.length > 0 && filtered.every(ev => state.selectedDashIds.has(ev.id));
  toggleBtn.textContent = allFilteredSelected ? '選択をすべて解除' : '表示中を全選択';

  lineBtn.disabled = selectedCount === 0;
  copyBtn.disabled = selectedCount === 0;
  lineBtn.textContent = selectedCount > 1
    ? `${selectedCount}件をまとめてLINEで招待`
    : 'LINEで招待を送る';
}

function handleDashSelectToggle() {
  const filtered = state.dashboardEvents.filter(ev => matchesFilter(ev, state.activeFilter));
  const allSelected = filtered.length > 0 && filtered.every(ev => state.selectedDashIds.has(ev.id));
  if (allSelected) {
    state.selectedDashIds.clear();
  } else {
    if (filtered.length > MAX_BATCH_INVITE) {
      showToast(`同時招待は最大${MAX_BATCH_INVITE}件までです（先頭${MAX_BATCH_INVITE}件を選択しました）`);
    }
    state.selectedDashIds.clear();
    filtered.slice(0, MAX_BATCH_INVITE).forEach(ev => state.selectedDashIds.add(ev.id));
  }
  renderAdminDashboardList();
}

function getSelectedDashboardEvents() {
  return state.dashboardEvents.filter(ev => state.selectedDashIds.has(ev.id));
}

function recordBatchInviteBackground(eventsList) {
  const nowIso = new Date().toISOString();
  const items = eventsList.map(ev => ({
    event_id: ev.id,
    admin_key: ev.admin_key || ''
  }));
  const payload = JSON.stringify({
    action: 'admin_batch_record_invite',
    line_user_id: state.lineProfile?.userId || '',
    sent_at: nowIso,
    items
  });
  fetch(GAS_API_URL, {
    method: 'POST',
    redirect: 'follow',
    keepalive: true,
    body: payload
  }).catch(err => console.warn('まとめ招待履歴保存スキップ:', err));
}

async function handleDashBatchLineShare() {
  const targets = getSelectedDashboardEvents();
  if (targets.length === 0) {
    showToast('招待するイベントを選択してください');
    return;
  }
  if (targets.length > MAX_BATCH_INVITE) {
    showToast(`同時招待は最大${MAX_BATCH_INVITE}件まで選択できます`);
    return;
  }
  if (targets.some(ev => ev._isSeed)) {
    showToast('最新データを同期中です。少しお待ちください');
    return;
  }

  const alreadySent = targets.filter(ev => (ev.invited_count || 0) > 0);
  if (alreadySent.length > 0) {
    const ok = confirm(
      `すでに招待を送信済みのイベントが ${alreadySent.length}件 含まれています。\n同じ人に重複して送信していませんか？\n\n続けてLINE送信画面を開きますか？`
    );
    if (!ok) return;
  }

  const msg = buildBatchInviteMessage(targets);
  const flex = buildBatchInviteFlexMessage(targets);

  const onSent = () => {
    targets.forEach(ev => {
      ev.invited_count = (ev.invited_count || 0) + 1;
      clearEventCache(ev.id);
    });
    saveDashboardCache(state.dashboardEvents, state.invitedEvents);
    recordBatchInviteBackground(targets);
    state.selectedDashIds.clear();
    renderDashboardAll();
  };

  if (canUseShareTargetPicker()) {
    const sent = await openLineShare(msg, flex);
    if (sent) onSent();
  } else {
    onSent();
    openLineShare(msg, null);
  }
}

function handleDashBatchUrlCopy() {
  const targets = getSelectedDashboardEvents();
  if (targets.length === 0) return;
  if (targets.length > MAX_BATCH_INVITE) {
    showToast(`まとめURLは最大${MAX_BATCH_INVITE}件まで作成できます`);
    return;
  }
  const url = buildBatchGuestUrl(targets.map(e => e.id));
  copyToClipboard(url, targets.length > 1 ? `${targets.length}件のまとめ招待URLをコピーしました` : '招待URLをコピーしました');
}

function renderInvitedDashboardList() {
  const card = $('home-invited-card');
  const badge = $('invited-count-badge');
  const wrap = $('invited-table-wrap');
  const filterEmpty = $('invited-filter-empty');
  const tbody = $('invited-list');

  if (!state.invitedEvents || state.invitedEvents.length === 0) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  const filtered = state.invitedEvents.filter(ev => matchesFilter(ev, state.activeFilter));
  badge.textContent = `${filtered.length}件`;

  if (filtered.length === 0) {
    wrap.classList.add('hidden');
    filterEmpty.classList.remove('hidden');
    tbody.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  filterEmpty.classList.add('hidden');
  const invFrag = document.createDocumentFragment();

  const markMap = {
    ok: { text: '◯ 参加', cls: 'ok' },
    maybe: { text: '△ 保留', cls: 'maybe' },
    ng: { text: '✕ 不参加', cls: 'ng' }
  };

  filtered.forEach(ev => {
    const guestUrl = `${getBaseUrl()}?id=${encodeURIComponent(ev.id)}`;
    const tr = document.createElement('tr');
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const dateLine = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}日程`;

    const infoHtml = `
      <div class="hero-badges" style="margin-bottom:4px;">
        ${getStatusBadgeHtml(ev)}
        ${ev.admin_name ? `<span class="badge">幹事：${escapeHtml(ev.admin_name)}</span>` : ''}
      </div>
      <div class="dash-ev-title">${escapeHtml(ev.title)}</div>
      <div class="dash-ev-meta">
        <span>日時：${escapeHtml(dateLine)}</span>
        <span>場所：${escapeHtml(ev.location || '未定')}</span>
        ${ev.fee ? `<span>料金：${escapeHtml(ev.fee)}</span>` : ''}
      </div>
    `;

    let countHtml = '';
    let myAnsHtml = '';

    if (ev.mode === 'single' && dates[0]) {
      const dId = dates[0].id;
      const c = ev.counts?.[dId] || { ok: 0, maybe: 0, ng: 0 };
      const rem = Math.max(0, ev.capacity - c.ok);
      countHtml = `
        <div class="dash-count-main">参加 ${c.ok} / ${ev.capacity}名</div>
        <div class="dash-count-sub">
          <span>${rem === 0 ? '満員' : '残り' + rem + '枠'}</span>
          ${c.maybe > 0 ? `<span>保留 ${c.maybe}</span>` : ''}
        </div>
      `;
      const m = markMap[ev.my_answers?.[dId]];
      myAnsHtml = m ? `<span class="member-chip ${m.cls}">${m.text}</span>` : '<span class="member-chip wait">未回答</span>';
    } else {
      countHtml = `
        <div class="dash-count-main">回答 ${ev.total_respondents}名</div>
        <div class="dash-count-sub"><span>定員 ${ev.capacity}名</span></div>
      `;
      myAnsHtml = dates.map(d => {
        const c = ev.counts?.[d.id] || { ok: 0, maybe: 0 };
        const m = markMap[ev.my_answers?.[d.id]];
        const chipHtml = m ? `<span class="member-chip ${m.cls}">${m.text}</span>` : '<span class="member-chip wait">未回答</span>';
        return `
          <div class="dash-multi-row">
            <div class="dash-multi-head">
              <span>${escapeHtml(formatDateLabel(d.date, d.time))}</span>
              <span>◯${c.ok}/${ev.capacity}名</span>
            </div>
            <div>${chipHtml}</div>
          </div>
        `;
      }).join('');
    }

    tr.innerHTML = `
      <td class="col-info">${infoHtml}</td>
      <td class="col-count">${countHtml}</td>
      <td class="col-members">${myAnsHtml}</td>
      <td class="col-action">
        <div class="dash-action-cell">
          <a href="${escapeHtml(guestUrl)}" class="btn btn-primary btn-sm">${ev.my_answers ? '確認・変更' : '回答する'}</a>
          <button type="button" class="btn btn-secondary btn-sm btn-inv-hide">非表示</button>
        </div>
      </td>
    `;

    tr.querySelector('a.btn-primary').addEventListener('click', (e) => {
      e.preventDefault();
      navigateToUrl(guestUrl);
    });
    tr.querySelector('.btn-inv-hide').addEventListener('click', () => {
      addHiddenInvitedEventId(ev.id);
      removeInvitedEventHistory(ev.id);
      saveDashboardCache(state.dashboardEvents, state.invitedEvents);
      renderDashboardAll();
      showToast('招待一覧から非表示にしました');
    });

    invFrag.appendChild(tr);
  });
  tbody.innerHTML = '';
  tbody.appendChild(invFrag);
}

function renderAdminDashboardList() {
  const allList = state.dashboardEvents;
  const badge = $('admin-count-badge');
  const emptyBox = $('dashboard-empty');
  const filterEmpty = $('dashboard-filter-empty');
  const tableWrap = $('dashboard-table-wrap');
  const tbody = $('dashboard-list');

  if (!allList || allList.length === 0) {
    badge.textContent = '0件';
    emptyBox.classList.remove('hidden');
    filterEmpty.classList.add('hidden');
    tableWrap.classList.add('hidden');
    tbody.innerHTML = '';
    updateDashBatchBar();
    return;
  }

  emptyBox.classList.add('hidden');
  const filtered = allList.filter(ev => matchesFilter(ev, state.activeFilter));
  badge.textContent = `${filtered.length}件`;

  if (filtered.length === 0) {
    filterEmpty.classList.remove('hidden');
    tableWrap.classList.add('hidden');
    tbody.innerHTML = '';
    updateDashBatchBar();
    return;
  }

  filterEmpty.classList.add('hidden');
  tableWrap.classList.remove('hidden');
  const admFrag = document.createDocumentFragment();

  filtered.forEach(ev => {
    const adminUrl = buildAdminUrl(ev.id, ev.admin_key);
    const isSelected = state.selectedDashIds.has(ev.id);
    const tr = document.createElement('tr');
    if (isSelected) tr.classList.add('row-selected');

    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const dateLine = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}日程`;

    const infoHtml = `
      <div class="hero-badges" style="margin-bottom:4px;">
        ${getStatusBadgeHtml(ev)}
        ${ev.invited_count > 0 ? '<span class="badge">招待送信済</span>' : ''}
      </div>
      <div class="dash-ev-title">${escapeHtml(ev.title)}</div>
      <div class="dash-ev-meta">
        <span>日時：${escapeHtml(dateLine)}</span>
        <span>場所：${escapeHtml(ev.location || '未定')}</span>
        ${ev.fee ? `<span>料金：${escapeHtml(ev.fee)}</span>` : ''}
      </div>
    `;

    let countHtml = '';
    let membersHtml = '';

    if (ev.mode === 'single' && dates[0]) {
      const dId = dates[0].id;
      const c = ev.counts?.[dId] || { ok: 0, maybe: 0, ng: 0 };
      const m = ev.date_members?.[dId] || { ok: [], maybe: [], ng: [] };
      const rem = Math.max(0, ev.capacity - c.ok);

      countHtml = ev._isSeed
        ? `<div class="dash-count-main">定員 ${ev.capacity}名</div><div class="dash-count-sub"><span class="sync-pill"><span class="sync-dot"></span>人数取得中</span></div>`
        : `
        <div class="dash-count-main">参加 ${c.ok} / ${ev.capacity}名</div>
        <div class="dash-count-sub">
          <span>${rem === 0 ? '満員' : '残り' + rem + '枠'}</span>
          ${c.maybe > 0 ? `<span>保留 ${c.maybe}</span>` : ''}
          ${c.ng > 0 ? `<span>不参加 ${c.ng}</span>` : ''}
        </div>
      `;

      const chips = [];
      (m.ok || []).forEach(name => chips.push(`<span class="member-chip ok">◯ ${escapeHtml(name)}</span>`));
      (m.maybe || []).forEach(name => chips.push(`<span class="member-chip maybe">△ ${escapeHtml(name)}</span>`));
      membersHtml = chips.length > 0
        ? `<div class="member-chip-list">${chips.join('')}</div>`
        : '<span class="member-none">参加者はまだいません</span>';
    } else {
      const bestOk = dates.reduce((max, d) => Math.max(max, ev.counts?.[d.id]?.ok || 0), 0);
      countHtml = ev._isSeed
        ? `<div class="dash-count-main">定員 ${ev.capacity}名</div><div class="dash-count-sub"><span class="sync-pill"><span class="sync-dot"></span>人数取得中</span></div>`
        : `
        <div class="dash-count-main">回答 ${ev.total_respondents}名</div>
        <div class="dash-count-sub"><span>最多◯ ${bestOk}/${ev.capacity}名</span></div>
      `;

      membersHtml = dates.map(d => {
        const c = ev.counts?.[d.id] || { ok: 0, maybe: 0 };
        const m = ev.date_members?.[d.id] || { ok: [], maybe: [] };
        const chips = [];
        (m.ok || []).forEach(name => chips.push(`<span class="member-chip ok">◯ ${escapeHtml(name)}</span>`));
        (m.maybe || []).forEach(name => chips.push(`<span class="member-chip maybe">△ ${escapeHtml(name)}</span>`));
        return `
          <div class="dash-multi-row">
            <div class="dash-multi-head">
              <span>${escapeHtml(formatDateLabel(d.date, d.time))}</span>
              <span>◯${c.ok}/${ev.capacity}名${c.maybe > 0 ? '・△' + c.maybe : ''}</span>
            </div>
            <div class="member-chip-list">
              ${chips.length > 0 ? chips.join('') : '<span class="member-none">参加者なし</span>'}
            </div>
          </div>
        `;
      }).join('');
    }

    tr.innerHTML = `
      <td class="col-select">
        <label class="dash-select-label">
          <input type="checkbox" class="dash-select-chk" ${isSelected ? 'checked' : ''} />
          <span class="dash-select-mobile-text">まとめて招待に追加</span>
        </label>
      </td>
      <td class="col-info">${infoHtml}</td>
      <td class="col-count">${countHtml}</td>
      <td class="col-members">${membersHtml}</td>
      <td class="col-action">
        <div class="dash-action-cell">
          <a href="${escapeHtml(adminUrl)}" class="btn btn-primary btn-sm">詳細</a>
          <button type="button" class="btn btn-danger-outline btn-sm btn-dash-del">削除</button>
        </div>
      </td>
    `;

    tr.querySelector('.dash-select-chk').addEventListener('change', (e) => {
      if (e.target.checked) {
        if (state.selectedDashIds.size >= MAX_BATCH_INVITE) {
          e.target.checked = false;
          showToast(`同時招待は最大${MAX_BATCH_INVITE}件までです`);
          return;
        }
        state.selectedDashIds.add(ev.id);
        tr.classList.add('row-selected');
      } else {
        state.selectedDashIds.delete(ev.id);
        tr.classList.remove('row-selected');
      }
      updateDashBatchBar();
    });

    tr.querySelector('a.btn-primary').addEventListener('click', (e) => {
      e.preventDefault();
      navigateToUrl(adminUrl);
    });

    tr.querySelector('.btn-dash-del').addEventListener('click', () => {
      handleDeleteEventByIds(ev.id, ev.admin_key, ev.title, false);
    });

    admFrag.appendChild(tr);
  });
  tbody.innerHTML = '';
  tbody.appendChild(admFrag);

  updateDashBatchBar();
}

/* =====================================================
   ビュー1：イベント新規作成画面
===================================================== */
function openCreateView(updateHistory = false) {
  state.currentEventId = null;
  state.currentAdminKey = null;
  state.currentBatchIds = [];
  state.lastCreated = [];
  if (updateHistory) { try { window.history.replaceState({}, '', `${getBaseUrl()}?view=create`); } catch {} }

  hideAllViews();
  setHeaderButtons('create');
  $('view-create').classList.remove('hidden');
  $('create-result').classList.add('hidden');
  $('create-form').reset();
  $('ev-capacity').value = '4';
  $('ev-auto-close').checked = true;
  const adminJoinChk = $('ev-admin-join');
  const adminJoinWrap = $('admin-join-name-wrap');
  const adminJoinInp = $('ev-admin-join-name');
  if (adminJoinChk) adminJoinChk.checked = true;
  if (adminJoinWrap) adminJoinWrap.classList.remove('hidden');
  if (adminJoinInp) {
    adminJoinInp.value = state.lineProfile?.displayName || safeStorageGet(STORAGE_GUEST_NAME);
  }
  setCreateMode('single');

  renderLocationHistoryChips();

  $('single-rows').innerHTML = '';
  $('multi-rows').innerHTML = '';
  addSingleDateRow(getTodayStr(1), '13', '00', '19', '00');
  addMultiDateRow(getTodayStr(1), '13', '00', '', '00');
  addMultiDateRow(getTodayStr(2), '13', '00', '', '00');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openMultiPickForContainer(mode) {
  const container = mode === 'single' ? $('single-rows') : $('multi-rows');
  const existingDates = Array.from(container.querySelectorAll('.inp-date')).map(el => el.value);
  const existingSet = new Set(existingDates);
  const timeDefaults = getLastRowTime(container, mode === 'single' ? '19' : '');

  openCalendarMulti(existingDates, (pickedDates) => {
    let added = 0;
    pickedDates.forEach(dateStr => {
      if (existingSet.has(dateStr)) return;
      if (mode === 'single') {
        addSingleDateRow(dateStr, timeDefaults.sh, timeDefaults.sm, timeDefaults.eh, timeDefaults.em);
      } else {
        addMultiDateRow(dateStr, timeDefaults.sh, timeDefaults.sm, timeDefaults.eh, timeDefaults.em);
      }
      existingSet.add(dateStr);
      added++;
    });
    showToast(added > 0 ? `${added}日分の日程を追加しました` : '選択した日付は既に追加済みです');
  });
}

function addSingleDateRow(defaultDate = '', sh = '13', sm = '00', eh = '19', em = '00') {
  const container = $('single-rows');
  const dateVal = defaultDate || getTodayStr(container.children.length + 1);
  const idx = container.children.length + 1;

  const div = document.createElement('div');
  div.className = 'date-row-card';
  div.innerHTML = `
    <div class="date-row-head">
      <span class="row-num">日程 #${idx}</span>
      <button type="button" class="btn-remove-row">削除</button>
    </div>
    <input type="hidden" class="inp-date" value="${escapeHtml(dateVal)}" />
    <button type="button" class="date-picker-btn">
      <span class="date-picker-text">${escapeHtml(formatDateButtonLabel(dateVal))}</span>
      <span class="cal-icon">カレンダー変更</span>
    </button>
    ${buildTimeSelectHtml(sh, sm, eh, em)}
    <div class="date-row-loc">
      <input type="text" class="inp-row-location" placeholder="場所をこの日だけ変更する場合に入力（空欄なら上の場所を適用）" />
    </div>
  `;

  bindDatePickerToRow(div);
  bindTimeSelectEvents(div);
  div.querySelector('.btn-remove-row').addEventListener('click', () => {
    if (container.children.length <= 1) { showToast('日程は最低1件必要です'); return; }
    div.remove();
    renumberRows(container, '日程');
  });

  container.appendChild(div);
  renumberRows(container, '日程');
}

function addMultiDateRow(defaultDate = '', sh = '13', sm = '00', eh = '', em = '00') {
  const container = $('multi-rows');
  const dateVal = defaultDate || getTodayStr(container.children.length + 1);
  const idx = container.children.length + 1;

  const div = document.createElement('div');
  div.className = 'date-row-card';
  div.innerHTML = `
    <div class="date-row-head">
      <span class="row-num">候補 #${idx}</span>
      <button type="button" class="btn-remove-row">削除</button>
    </div>
    <input type="hidden" class="inp-date" value="${escapeHtml(dateVal)}" />
    <button type="button" class="date-picker-btn">
      <span class="date-picker-text">${escapeHtml(formatDateButtonLabel(dateVal))}</span>
      <span class="cal-icon">カレンダー変更</span>
    </button>
    ${buildTimeSelectHtml(sh, sm, eh, em)}
  `;

  bindDatePickerToRow(div);
  bindTimeSelectEvents(div);
  div.querySelector('.btn-remove-row').addEventListener('click', () => {
    if (container.children.length <= 1) { showToast('候補日は最低1件必要です'); return; }
    div.remove();
    renumberRows(container, '候補');
  });

  container.appendChild(div);
  renumberRows(container, '候補');
}

function bindDatePickerToRow(rowEl, onPick = null) {
  const hiddenInp = rowEl.querySelector('.inp-date');
  const btn = rowEl.querySelector('.date-picker-btn');
  const textSpan = rowEl.querySelector('.date-picker-text');
  btn.addEventListener('click', () => {
    openCalendarSingle(hiddenInp.value, (pickedStr) => {
      hiddenInp.value = pickedStr;
      textSpan.textContent = formatDateButtonLabel(pickedStr);
      if (typeof onPick === 'function') onPick(pickedStr);
    });
  });
}

function renumberRows(container, prefix) {
  Array.from(container.children).forEach((row, i) => {
    const label = row.querySelector('.row-num');
    if (label) label.textContent = `${prefix} #${i + 1}`;
  });
}

async function handleCreateSubmit(e) {
  e.preventDefault();
  if (state.isSubmitting) return;

  const baseTitle = $('ev-title').value.trim();
  const baseLocation = $('ev-location').value.trim();
  const fee = ($('ev-fee')?.value || '').trim();
  const capacity = Math.max(1, Math.min(99, Math.round(Number($('ev-capacity').value)) || 4));
  const autoClose = $('ev-auto-close').checked;
  const adminJoin = $('ev-admin-join') ? $('ev-admin-join').checked : true;
  const rawAdminJoinName = ($('ev-admin-join-name')?.value || '').trim();
  const adminJoinName = rawAdminJoinName || state.lineProfile?.displayName || '幹事';
  const note = $('ev-note').value.trim();

  if (!baseTitle) { showToast('イベント名を入力してください'); return; }

  const eventsPayload = [];
  const locationsToSave = [];
  if (baseLocation) locationsToSave.push(baseLocation);

  if (state.createMode === 'single') {
    const rows = Array.from($('single-rows').children);
    rows.forEach(row => {
      const date = row.querySelector('.inp-date').value.trim();
      const time = readTimeFromRow(row);
      const rowLoc = row.querySelector('.inp-row-location').value.trim();
      if (!date) return;
      if (rowLoc) locationsToSave.push(rowLoc);
      eventsPayload.push({
        mode: 'single',
        title: baseTitle,
        location: rowLoc || baseLocation,
        fee,
        capacity,
        note,
        auto_close: autoClose,
        notify_mode: 'off',
        dates: [{ date, time }]
      });
    });
  } else {
    const rows = Array.from($('multi-rows').children);
    const dates = rows.map(row => ({
      date: row.querySelector('.inp-date').value.trim(),
      time: readTimeFromRow(row)
    })).filter(d => d.date);

    if (dates.length === 0) { showToast('候補日を1件以上選択してください'); return; }
    eventsPayload.push({
      mode: 'multi',
      title: baseTitle,
      location: baseLocation,
      fee,
      capacity,
      note,
      auto_close: autoClose,
      notify_mode: 'off',
      dates
    });
  }

  if (eventsPayload.length === 0) { showToast('有効な日程を選択してください'); return; }
  if (eventsPayload.length > MAX_CREATE_EVENTS) {
    showToast(`一度に作成できるイベントは最大${MAX_CREATE_EVENTS}件までです（現在${eventsPayload.length}件）`);
    return;
  }

  const submitBtn = $('btn-create-submit');
  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;
  if (submitBtn) submitBtn.disabled = true;
  showLoading('イベントを作成中...');

  try {
    const res = await apiPost({
      action: 'create_events',
      admin_line_id: state.lineProfile?.userId || '',
      admin_name: state.lineProfile?.displayName || '',
      admin_join: adminJoin,
      admin_join_name: adminJoin ? adminJoinName : '',
      events: eventsPayload
    });
    if (!res.ok) throw new Error(res.error || '作成に失敗しました');

    const curLineDisplayName = String(state.lineProfile?.displayName || '').trim();
    if (adminJoin && rawAdminJoinName && !isSameLineName(rawAdminJoinName, curLineDisplayName)) {
      try { localStorage.setItem(STORAGE_GUEST_NAME, rawAdminJoinName); } catch {}
    }
    if (res.response_ids) {
      setMyResponseIdsBulk(res.response_ids);
    }

    locationsToSave.forEach(loc => saveLocationToHistory(loc));
    state.lastCreated = (res.created || []).map(ev => ({ ...ev, _sentLog: [] }));
    state.lastCreated.forEach(ev => {
      addMyEventHistory(ev);
      // 作成直後に「詳細を開く」を押した際も0msで初期参加状態を表示できるようキャッシュ保存
      const dates = Array.isArray(ev.dates) ? ev.dates : [];
      const initResponses = ev.admin_response ? [Object.assign({}, ev.admin_response, { is_mine: true })] : [];
      const initCounts = {};
      dates.forEach(d => {
        initCounts[d.id] = { ok: ev.admin_response ? 1 : 0, maybe: 0, ng: 0 };
      });
      saveEventCache(ev.id, {
        ok: true,
        is_admin: true,
        admin_key: ev.admin_key,
        event: ev,
        counts: initCounts,
        total_respondents: initResponses.length,
        responses: initResponses,
        invited_memo: []
      });
    });
    prependEventsToDashboardCache(state.lastCreated);

    showToast(`${state.lastCreated.length}件のイベントを作成しました`);
    if (mySeq === state.routeSeq) {
      renderCreatedResults(state.lastCreated);
      $('create-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (!$('view-home').classList.contains('hidden')) {
      renderDashboardAll();
    }
  } catch (err) {
    if (mySeq === state.routeSeq) {
      alert('作成エラー: ' + err.message);
    }
  } finally {
    state.isSubmitting = false;
    if (submitBtn) submitBtn.disabled = false;
    if (mySeq === state.routeSeq) {
      hideLoading();
    }
  }
}

function recordInviteLogBackground(eventId, adminKey, sentAtIso) {
  const payload = JSON.stringify({
    action: 'admin_update',
    event_id: eventId,
    admin_key: adminKey || '',
    line_user_id: state.lineProfile?.userId || '',
    updates: { append_invite_sent_at: sentAtIso || new Date().toISOString() }
  });
  fetch(GAS_API_URL, {
    method: 'POST',
    redirect: 'follow',
    keepalive: true,
    body: payload
  }).catch(err => console.warn('送信履歴保存スキップ:', err));
}

function renderCreatedResults(createdList) {
  const wrap = $('create-result');
  const listEl = $('created-list');
  const batchWrap = $('batch-line-wrap');

  wrap.classList.remove('hidden');
  batchWrap.classList.toggle('hidden', createdList.length <= 1);

  listEl.innerHTML = '';
  createdList.forEach(ev => {
    const guestUrl = buildGuestUrl(ev.id);
    const adminUrl = buildAdminUrl(ev.id, ev.admin_key);
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const dateDesc = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}件`;

    const card = document.createElement('div');
    card.className = 'created-item';
    card.innerHTML = `
      <div class="created-item-title">${escapeHtml(ev.title)}</div>
      <div class="created-item-sub">
        ${escapeHtml(dateDesc)}${ev.location ? ' ／ ' + escapeHtml(ev.location) : ''}${ev.fee ? ' ／ ' + escapeHtml(ev.fee) : ''} ／ 定員${ev.capacity}名
      </div>
      <div class="created-actions">
        <a href="${escapeHtml(adminUrl)}" class="btn btn-primary btn-sm">詳細を開く</a>
        <button type="button" class="btn btn-line btn-sm btn-send-line">LINEで招待を送る</button>
        <button type="button" class="btn btn-secondary btn-sm btn-copy-guest">招待URLコピー</button>
      </div>
    `;
    card.querySelector('a.btn-primary').addEventListener('click', (e) => {
      e.preventDefault();
      navigateToUrl(adminUrl);
    });
    card.querySelector('.btn-send-line').addEventListener('click', async () => {
      if (ev._sentLog.length > 0) {
        const lastTime = formatShortTimestamp(ev._sentLog[0].sent_at);
        const ok = confirm(`このイベントはすでに招待を送信済みです（前回：${lastTime}）。\n同じ人に重複して送信していませんか？\n\n続けてLINE送信画面を開きますか？`);
        if (!ok) return;
      }
      const recordSent = () => {
        const nowIso = new Date().toISOString();
        ev._sentLog.unshift({ sent_at: nowIso });
        const cachedEv = loadEventCache(ev.id);
        if (cachedEv) {
          cachedEv.invited_memo = ev._sentLog.slice(0, 30);
          saveEventCache(ev.id, cachedEv);
        }
        incrementInviteCountInDashboardCache(ev.id);
        recordInviteLogBackground(ev.id, ev.admin_key, nowIso);
      };
      if (canUseShareTargetPicker()) {
        const sent = await openLineShare(buildLineMessage(ev), buildInviteFlexMessage(ev));
        if (sent) recordSent();
      } else {
        recordSent();
        openLineShare(buildLineMessage(ev), null);
      }
    });
    card.querySelector('.btn-copy-guest').addEventListener('click', () => {
      copyToClipboard(guestUrl, '招待URLをコピーしました');
    });
    listEl.appendChild(card);
  });
}

async function handleBatchLineShare() {
  if (!state.lastCreated.length) return;
  const anySent = state.lastCreated.some(ev => ev._sentLog && ev._sentLog.length > 0);
  if (anySent) {
    const ok = confirm('すでに招待を送信済みの日程が含まれています。\n同じ人に重複して送信していませんか？\n\n続けてLINE送信画面を開きますか？');
    if (!ok) return;
  }

  const msg = buildBatchInviteMessage(state.lastCreated);
  const flex = buildBatchInviteFlexMessage(state.lastCreated);

  const recordAllSent = () => {
    const nowIso = new Date().toISOString();
    state.lastCreated.forEach(ev => {
      ev._sentLog.unshift({ sent_at: nowIso });
      const cachedEv = loadEventCache(ev.id);
      if (cachedEv) {
        cachedEv.invited_memo = ev._sentLog.slice(0, 30);
        saveEventCache(ev.id, cachedEv);
      }
      incrementInviteCountInDashboardCache(ev.id);
    });
    recordBatchInviteBackground(state.lastCreated);
  };

  if (canUseShareTargetPicker()) {
    const sent = await openLineShare(msg, flex);
    if (sent) recordAllSent();
  } else {
    recordAllSent();
    openLineShare(msg, null);
  }
}

async function handleDeleteEventByIds(eventId, adminKey, title, redirectAfter) {
  if (!eventId || state.deletingEventIds.has(eventId)) return;
  const label = title ? `「${title}」` : 'このイベント';
  if (!confirm(`${label}を削除します。よろしいですか？`)) return;

  const prevLocalItem = loadLocalMyEvents().find(e => e.id === eventId) || null;
  const dashLoadedInMemory = state.dashboardEvents.length > 0 || state.invitedEvents.length > 0;
  const mySeq = ++state.routeSeq;
  state.deletingEventIds.add(eventId);

  // 詳細画面のURL直開き・リロード直後などメモリ上に一覧未読込の場合は、キャッシュから他イベントを復元してから対象だけ除外
  if (!dashLoadedInMemory) {
    const cachedDash = loadDashboardCache() || buildLocalSeedDashboard();
    if (cachedDash) {
      const hiddenSet = new Set(loadHiddenInvitedIds());
      state.dashboardEvents = (cachedDash.events || []).filter(e => e.id !== eventId);
      state.invitedEvents = (cachedDash.invited_events || []).filter(ev => ev.id !== eventId && !hiddenSet.has(ev.id));
    }
  }

  // 楽観的UI更新：確認OKの瞬間に一覧から消し、白幕ロードなしで即時遷移
  removeMyEventHistory(eventId);
  clearEventCache(eventId);
  if (dashLoadedInMemory || loadDashboardCache()) {
    saveDashboardCache(state.dashboardEvents, state.invitedEvents);
  }
  showToast('イベントを削除しました');

  if (redirectAfter) {
    try { window.history.replaceState({}, '', getBaseUrl()); } catch {}
    state.currentEventId = null;
    state.currentAdminKey = null;
    state.eventData = null;
    state.adminEditDirty = false;
    state.guestFormDirty = false;
    state.confirmCustomEdited = false;
    state.lastConfirmEventId = null;
    state.lastEventRenderSig = '';
    hideAllViews();
    setHeaderButtons('home');
    $('view-home').classList.remove('hidden');
    renderDashboardAll();
  } else {
    renderDashboardAll();
  }

  try {
    const res = await apiPost({
      action: 'admin_delete_event',
      event_id: eventId,
      admin_key: adminKey || '',
      line_user_id: state.lineProfile?.userId || ''
    });
    if (!res.ok) throw new Error(res.error || '削除に失敗しました');
    // 削除確定後にローカルの招待・回答ID紐付けも後片付け
    removeInvitedEventHistory(eventId);
    unhideInvitedEventIds(eventId);
    pruneMyResponseIds(eventId);
    // URL直開きからの削除で一覧が未同期だった場合は削除完了後に裏で最新一覧を取得
    if (redirectAfter && !dashLoadedInMemory && mySeq === state.routeSeq && !$('view-home').classList.contains('hidden')) {
      loadDashboard(true, mySeq);
    }
  } catch (err) {
    // 削除失敗時はローカル幹事履歴(admin_key)を復元してから最新一覧を再取得
    if (prevLocalItem) {
      addMyEventHistory(prevLocalItem);
    }
    clearDashboardCache();
    alert('削除エラー（最新の一覧を再読み込みします）: ' + err.message);
    if (!$('view-home').classList.contains('hidden')) {
      loadDashboard(true);
    }
  } finally {
    state.deletingEventIds.delete(eventId);
  }
}

/* =====================================================
   イベントデータ取得＆画面振り分け（単体）
===================================================== */
function buildSyntheticPayloadFromDashboard(evId) {
  if (!evId || state.forcePreview) return null;
  let dashEv = state.dashboardEvents.find(e => e.id === evId);
  let fromLocalSeed = Boolean(dashEv && dashEv._isSeed);
  if (!dashEv) {
    const localEv = loadLocalMyEvents().find(e => e.id === evId);
    if (localEv) {
      fromLocalSeed = true;
      dashEv = Object.assign({}, localEv, {
        is_closed: false,
        auto_close: true,
        note: '',
        counts: {},
        date_members: {},
        total_respondents: 0,
        invited_count: 0,
        _isSeed: true
      });
    }
  }
  if (!dashEv) return null;

  const responses = [];
  const dates = Array.isArray(dashEv.dates) ? dashEv.dates : [];
  const respMapByName = new Map();

  dates.forEach((d, dIdx) => {
    const dId = d.id || ('d' + (dIdx + 1));
    const m = dashEv.date_members?.[dId] || {};
    ['ok', 'maybe', 'ng'].forEach(st => {
      (m[st] || []).forEach((name, idx) => {
        if (!name) return;
        const key = String(name);
        if (!respMapByName.has(key)) {
          respMapByName.set(key, {
            response_id: `tmp_${st}_${dId}_${idx}`,
            name: key,
            answers: {},
            condition_memo: '',
            updated_at: ''
          });
        }
        respMapByName.get(key).answers[dId] = st;
      });
    });
  });
  respMapByName.forEach(r => responses.push(r));

  return {
    ok: true,
    is_admin: true,
    admin_key: dashEv.admin_key || state.currentAdminKey || '',
    event: dashEv,
    counts: dashEv.counts || {},
    total_respondents: dashEv.total_respondents || responses.length,
    responses,
    invited_memo: new Array(dashEv.invited_count || 0).fill({ sent_at: '' }),
    _isPreviewStub: true,
    _isIncompleteStub: fromLocalSeed
  };
}

function buildPreviewPayloadFromAdminCache(evId) {
  const src =
    (state.eventData && state.eventData.is_admin && state.eventData.event?.id === evId ? state.eventData : null) ||
    loadEventCache(evId);
  if (!src || !src.event || src._isIncompleteStub) return null;

  const responses = Array.isArray(src.responses) ? src.responses : [];
  const lineUid = state.lineProfile?.userId || '';
  const myRid = getMyResponseId(evId);
  const mine =
    responses.find(r => r.is_mine === true) ||
    (lineUid && responses.find(r => r.line_user_id && r.line_user_id === lineUid)) ||
    (myRid && responses.find(r => r.response_id === myRid && (!lineUid || !r.line_user_id || r.line_user_id === lineUid))) ||
    null;

  return {
    ok: true,
    is_admin: false,
    event: src.event,
    counts: src.counts || {},
    total_respondents: src.total_respondents || responses.length,
    my_response: mine ? {
      response_id: mine.response_id,
      name: mine.name,
      answers: mine.answers,
      condition_memo: mine.condition_memo,
      updated_at: mine.updated_at
    } : null
  };
}

async function loadEventAndRender(forceSpinner = false, seq = null) {
  const mySeq = seq !== null ? seq : state.routeSeq;
  const targetEventId = state.currentEventId;
  const wasPreview = state.forcePreview;
  // キャッシュまたはダッシュボードのメモリデータがあれば0msで即表示し、裏で最新化
  const cached = wasPreview
    ? buildPreviewPayloadFromAdminCache(targetEventId)
    : loadEventCache(targetEventId);
  const stub = !cached ? buildSyntheticPayloadFromDashboard(targetEventId) : null;
  const instantData = cached || stub;
  const useSilent = Boolean(instantData) && !forceSpinner;

  if (useSilent) {
    state.eventData = instantData;
    if (!instantData._isPreviewStub) {
      state.lastEventRenderSig = JSON.stringify({
        is_admin: instantData.is_admin,
        event: instantData.event,
        counts: instantData.counts,
        responses: instantData.responses || null,
        my_response: instantData.my_response || null,
        invited_memo: instantData.invited_memo || null
      });
    }
    if (instantData.is_admin) {
      if (instantData.admin_key) state.currentAdminKey = instantData.admin_key;
      state.invitedHistory = Array.isArray(instantData.invited_memo) ? instantData.invited_memo : [];
      renderAdminView(instantData);
    } else {
      renderGuestView(instantData);
    }
  }

  const refreshBtn = instantData?.is_admin ? $('btn-admin-refresh') : $('btn-guest-refresh');
  if (useSilent) {
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = '同期中...';
    }
  } else {
    showLoading('イベント情報を読み込み中...');
  }

  try {
    const params = { action: 'get_event', id: targetEventId, ...getLineSyncFields() };
    if (state.currentAdminKey) params.key = state.currentAdminKey;
    if (wasPreview) params.preview = '1';

    const myRid = getMyResponseId(targetEventId);
    if (myRid) params.my_rid = myRid;

    const res = await apiGet(params);
    if (mySeq !== state.routeSeq) return;

    if (!res.ok) {
      const errMsg = res.error || 'イベントの読み込みに失敗しました。';
      const isNotFound = errMsg.includes('見つかりません');
      if (isNotFound && targetEventId) {
        clearEventCache(targetEventId);
        removeMyEventHistory(targetEventId);
        removeInvitedEventHistory(targetEventId);
        unhideInvitedEventIds(targetEventId);
        pruneMyResponseIds(targetEventId);
        clearDashboardCache();
        showErrorView(errMsg);
      } else if (!useSilent) {
        showErrorView(errMsg);
      } else {
        showToast(errMsg);
      }
      return;
    }
    markLineNameSynced(res);

    const evSig = JSON.stringify({
      is_admin: res.is_admin,
      event: res.event,
      counts: res.counts,
      responses: res.responses || null,
      my_response: res.my_response || null,
      invited_memo: res.invited_memo || null
    });
    const prevEventDates = Array.isArray(state.eventData?.event?.dates) ? state.eventData.event.dates : [];
    const wasStub = Boolean(state.eventData && state.eventData._isPreviewStub);
    state.eventData = res;
    if (!wasPreview) saveEventCache(targetEventId, res);

    if (res.is_admin) {
      if (res.admin_key) state.currentAdminKey = res.admin_key;
      state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
      if (!wasStub && evSig === state.lastEventRenderSig) return;
      state.lastEventRenderSig = evSig;
      renderAdminView(res, { preserveEditForm: state.adminEditDirty });
    } else {
      if (!wasPreview) addInvitedEventHistory(res.event.id);
      if (evSig === state.lastEventRenderSig) return;
      state.lastEventRenderSig = evSig;
      if (state.guestFormDirty) {
        // ゲストが入力中の場合は入力欄・選択状態を保護しつつ、イベント情報と最新の空き状況・満員・締切状態だけ反映
        const nextDates = Array.isArray(res.event.dates) ? res.event.dates : [];
        const datesChanged = JSON.stringify(prevEventDates) !== JSON.stringify(nextDates);
        const prevDateIdSet = new Set(prevEventDates.map(d => d.id));
        const hasNewDate = nextDates.some(d => !prevDateIdSet.has(d.id));
        $('guest-title').textContent = res.event.title;
        renderEventMeta($('guest-meta'), $('guest-note-box'), res.event);
        renderGuestCalendarCard(res.event, res.my_response);
        if (datesChanged) {
          const validDateIds = new Set(nextDates.map(d => d.id));
          Object.keys(state.guestAnswers).forEach(k => {
            if (!validDateIds.has(k)) delete state.guestAnswers[k];
          });
          renderGuestChoiceInputs(res.event, res.counts, res.my_response);
          if (hasNewDate) {
            showToast('候補日が追加されました。追加分も選択してください');
          }
        }
        renderGuestStatusSummary(res.event, res.counts, res.my_response);
        return;
      }
      renderGuestView(res);
    }
  } catch (err) {
    if (mySeq !== state.routeSeq) return;
    if (!useSilent) {
      showErrorView('サーバーと通信できませんでした: ' + err.message);
    } else {
      if (state.eventData?._isIncompleteStub) {
        const saveBtnEl = $('btn-admin-save-settings');
        if (saveBtnEl) saveBtnEl.textContent = '同期失敗（最新に更新を押してください）';
      }
      showToast('最新データの同期に失敗しました。「最新に更新」で再試行してください');
    }
  } finally {
    if (mySeq === state.routeSeq) {
      if (useSilent) {
        if (refreshBtn) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = '最新に更新';
        }
      } else {
        hideLoading();
      }
    }
  }
}

/* =====================================================
   ビュー2B：複数イベントまとめ招待・一括回答画面（ゲスト用）
===================================================== */
async function fetchBatchEventsWithFallback(bodyObj) {
  const serialized = JSON.stringify(bodyObj);
  const getParams = { action: 'get_events_batch', payload: serialized };
  if (new URLSearchParams(getParams).toString().length <= 1800) {
    try {
      const getRes = await apiGet(getParams);
      if (getRes && getRes.ok) return getRes;
    } catch {}
  }

  const res = await apiPost(bodyObj);
  if (res && res.ok) return res;
  throw new Error(res?.error || 'イベント取得に失敗しました');
}

function getScopedResponseMap(ids) {
  const fullMap = loadMyResponseMap();
  const scoped = {};
  (ids || []).forEach(id => {
    if (fullMap[id]) scoped[id] = fullMap[id];
  });
  return scoped;
}

async function loadBatchEventsAndRender(seq = null) {
  const mySeq = seq !== null ? seq : state.routeSeq;
  const cachedBatch = loadBatchCache(state.currentBatchIds);
  const useSilent = Boolean(cachedBatch && cachedBatch.items.length > 1);

  if (useSilent) {
    state.batchGuestItems = cachedBatch.items;
    state.lastBatchRenderSig = JSON.stringify({ i: cachedBatch.items, m: cachedBatch.missing_ids || [] });
    renderBatchGuestView(cachedBatch.items, cachedBatch.missing_ids || []);
  }

  const refreshBtn = $('btn-multi-guest-refresh');
  if (useSilent) {
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = '同期中...';
    }
  } else {
    showLoading('招待されたイベントを読み込み中...');
  }

  try {
    const res = await fetchBatchEventsWithFallback({
      action: 'get_events_batch',
      ids: state.currentBatchIds,
      line_uid: state.lineProfile?.userId || '',
      line_name: state.lineProfile?.displayName || '',
      sync_line_name: state.lineNameSyncNeeded,
      my_response_map: getScopedResponseMap(state.currentBatchIds)
    });
    if (mySeq !== state.routeSeq) return;
    markLineNameSynced(res);

    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
      clearBatchCache(state.currentBatchIds);
      pruneMyResponseIds(state.currentBatchIds);
      unhideInvitedEventIds(state.currentBatchIds);
      showErrorView('招待されたイベントが見つかりませんでした（削除されたか、開催から7日経過し自動削除されました）。');
      return;
    }
    if (Array.isArray(res.missing_ids) && res.missing_ids.length > 0) {
      pruneMyResponseIds(res.missing_ids);
      unhideInvitedEventIds(res.missing_ids);
    }

    if (items.length === 1) {
      const singlePayload = {
        ok: true,
        is_admin: false,
        event: items[0].event,
        counts: items[0].counts,
        total_respondents: items[0].total_respondents,
        my_response: items[0].my_response || null
      };
      clearBatchCache(state.currentBatchIds);
      state.currentBatchIds = [];
      state.batchFormDirty = false;
      state.batchNameTouched = false;
      state.currentEventId = items[0].event.id;
      state.eventData = singlePayload;
      state.lastEventRenderSig = JSON.stringify({
        is_admin: false,
        event: singlePayload.event,
        counts: singlePayload.counts,
        responses: null,
        my_response: singlePayload.my_response,
        invited_memo: null
      });
      try {
        window.history.replaceState({}, '', `${getBaseUrl()}?id=${encodeURIComponent(state.currentEventId)}`);
      } catch {}
      saveEventCache(state.currentEventId, singlePayload);
      addInvitedEventHistory(state.currentEventId);
      renderGuestView(singlePayload);
      return;
    }

    saveBatchCache(state.currentBatchIds, res);
    addInvitedEventHistoryBulk(items.map(it => it.event.id));
    const batchSig = JSON.stringify({ i: items, m: res.missing_ids || [] });
    if (!state.batchFormDirty) {
      state.batchGuestItems = items;
      if (batchSig !== state.lastBatchRenderSig) {
        state.lastBatchRenderSig = batchSig;
        renderBatchGuestView(items, res.missing_ids || []);
      }
    }
  } catch (err) {
    if (mySeq !== state.routeSeq) return;
    if (!useSilent) {
      showErrorView('イベント情報の読み込みに失敗しました: ' + err.message);
    } else {
      showToast('最新データの同期に失敗しました。「最新に更新」で再試行してください');
    }
  } finally {
    if (mySeq === state.routeSeq) {
      if (useSilent) {
        if (refreshBtn) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = '最新に更新';
        }
      } else {
        hideLoading();
      }
    }
  }
}

function renderBatchGuestView(items, missingIds) {
  hideAllViews();
  setHeaderButtons('guest');
  $('view-guest-multi').classList.remove('hidden');
  if ($('btn-multi-guest-refresh')) { $('btn-multi-guest-refresh').disabled = false; $('btn-multi-guest-refresh').textContent = '最新に更新'; }

  $('multi-guest-count-badge').textContent = `${items.length}件`;

  const adminNames = Array.from(new Set(items.map(it => it.event.admin_name).filter(Boolean)));
  const headingText = adminNames.length === 1
    ? `${adminNames[0]} さんからの招待`
    : '招待されたイベント一覧';
  $('multi-guest-heading').textContent = headingText;

  const missingBanner = $('multi-guest-missing-banner');
  if (missingIds && missingIds.length > 0) {
    missingBanner.textContent = `※招待のうち ${missingIds.length}件は削除済みまたは期限切れのため非表示にしました。`;
    missingBanner.classList.remove('hidden');
  } else {
    missingBanner.classList.add('hidden');
  }

  // 共通の名前欄（LINE名／手入力 切替対応）
  const existingAnsweredName = items.find(it => it.my_response?.name)?.my_response?.name || '';
  setupGuestNameField('multi', existingAnsweredName);

  // 回答状態を初期化
  state.batchGuestAnswers = {};
  state.batchGuestMemos = {};
  items.forEach(it => {
    const evId = it.event.id;
    state.batchGuestAnswers[evId] = { ...(it.my_response?.answers || {}) };
    state.batchGuestMemos[evId] = it.my_response?.condition_memo || '';
  });

  const listEl = $('multi-guest-events-list');
  listEl.innerHTML = '';

  const markText = { ok: '◯ 参加', maybe: '△ 保留', ng: '✕ 不参加' };

  items.forEach((it, idx) => {
    const { event: ev, counts, my_response: myRes } = it;
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const card = document.createElement('div');
    card.className = 'card multi-ev-card';
    if (ev.is_closed) card.classList.add('closed');
    else if (myRes) card.classList.add('answered');

    // ステータスバッジ
    const badges = [];
    if (ev.is_closed) {
      badges.push('<span class="badge badge-closed">受付終了</span>');
    } else if (ev.mode === 'single' && dates[0]) {
      const okCnt = counts?.[dates[0].id]?.ok || 0;
      badges.push(okCnt >= ev.capacity
        ? '<span class="badge badge-full">満員（キャンセル待ち）</span>'
        : `<span class="badge badge-open">募集中（残り${ev.capacity - okCnt}枠）</span>`);
    } else {
      badges.push('<span class="badge badge-open">日程調整中</span>');
    }

    if (myRes) {
      if (ev.mode === 'single' && dates[0]) {
        const myAns = myRes.answers?.[dates[0].id];
        badges.push(`<span class="badge badge-admin">回答済：${markText[myAns] || '-'}</span>`);
      } else {
        badges.push('<span class="badge badge-admin">回答済</span>');
      }
    }

    const dateLine = ev.mode === 'single' && dates[0]
      ? formatDateLabel(dates[0].date, dates[0].time)
      : `候補日 ${dates.length}日程`;

    let countStripHtml = '';
    if (ev.mode === 'single' && dates[0]) {
      const c = counts?.[dates[0].id] || { ok: 0, maybe: 0, ng: 0 };
      const rem = Math.max(0, ev.capacity - c.ok);
      countStripHtml = `
        <div class="multi-ev-count-strip">
          <span>参加 <strong>${c.ok} / ${ev.capacity}名</strong>（${rem === 0 ? '満員' : '残り' + rem + '枠'}）</span>
          ${c.maybe > 0 ? `<span>保留 ${c.maybe}名</span>` : ''}
        </div>
      `;
    } else {
      countStripHtml = `
        <div class="multi-ev-count-strip">
          <span>回答済み <strong>${it.total_respondents}名</strong></span>
          <span>定員 ${ev.capacity}名</span>
        </div>
      `;
    }

    card.innerHTML = `
      <div class="multi-ev-head">
        <div class="hero-badges" style="margin:0;">
          <span class="badge">#${idx + 1}</span>
          ${badges.join('')}
        </div>
        <a href="${escapeHtml(`${getBaseUrl()}?id=${encodeURIComponent(ev.id)}`)}" class="btn-text-muted" style="margin:0;font-size:0.82rem;">個別画面</a>
      </div>
      <h2 class="multi-ev-title">${escapeHtml(ev.title)}</h2>
      <div class="multi-ev-meta">
        <span><strong>日時：</strong>${escapeHtml(dateLine)}</span>
        <span><strong>場所：</strong>${escapeHtml(ev.location || '未定')}</span>
        ${ev.fee ? `<span><strong>料金：</strong>${escapeHtml(ev.fee)}</span>` : ''}
      </div>
      ${ev.note ? `<div class="event-note" style="margin-top:0;margin-bottom:10px;">${escapeHtml(ev.note)}</div>` : ''}
      ${countStripHtml}
      <div class="multi-ev-choices"></div>
      <div class="multi-ev-memo-input">
        <input type="text" class="inp-multi-memo" placeholder="条件メモ（任意・幹事のみ閲覧 例：20時から合流）" value="${escapeHtml(state.batchGuestMemos[ev.id] || '')}" ${ev.is_closed ? 'disabled' : ''} />
      </div>
      <div class="multi-ev-cal-area"></div>
    `;

    // 選択ボタン描画
    const choicesWrap = card.querySelector('.multi-ev-choices');
    dates.forEach(d => {
      const c = counts?.[d.id] || { ok: 0, maybe: 0, ng: 0 };
      const prevAns = myRes?.answers?.[d.id] || null;
      const isFullLocked = ev.auto_close && c.ok >= ev.capacity && prevAns !== 'ok';
      const currentVal = state.batchGuestAnswers[ev.id]?.[d.id] || '';

      const block = document.createElement('div');
      block.className = ev.mode === 'multi' ? 'multi-day-item' : '';
      const headerHtml = ev.mode === 'multi'
        ? `<div class="multi-day-head"><span class="multi-day-label">${escapeHtml(formatDateLabel(d.date, d.time))}</span><span class="badge ${isFullLocked ? 'badge-full' : 'badge-open'}">◯${c.ok}/${ev.capacity}</span></div>`
        : '';

      block.innerHTML = `
        ${headerHtml}
        <div class="choice-grid" style="margin-bottom:${ev.mode === 'multi' ? '0' : '6px'};">
          <button type="button" class="choice-btn ${currentVal === 'ok' ? 'selected-ok' : ''}" data-val="ok" ${ev.is_closed || isFullLocked ? 'disabled' : ''}>◯ 参加<small>${isFullLocked ? '満員' : 'いけます'}</small></button>
          <button type="button" class="choice-btn ${currentVal === 'maybe' ? 'selected-maybe' : ''}" data-val="maybe" ${ev.is_closed ? 'disabled' : ''}>△ 保留<small>${isFullLocked ? 'キャンセル待ち' : '調整中'}</small></button>
          <button type="button" class="choice-btn ${currentVal === 'ng' ? 'selected-ng' : ''}" data-val="ng" ${ev.is_closed ? 'disabled' : ''}>✕ 不参加<small>見送り</small></button>
        </div>
      `;

      block.querySelectorAll('.choice-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.val;
          state.batchFormDirty = true;
          if (!state.batchGuestAnswers[ev.id]) state.batchGuestAnswers[ev.id] = {};
          state.batchGuestAnswers[ev.id][d.id] = val;
          block.querySelectorAll('.choice-btn').forEach(b => b.classList.remove('selected-ok', 'selected-maybe', 'selected-ng'));
          btn.classList.add(`selected-${val}`);
        });
      });

      choicesWrap.appendChild(block);
    });

    // 条件メモ入力
    card.querySelector('.inp-multi-memo').addEventListener('input', (e) => {
      state.batchFormDirty = true;
      state.batchGuestMemos[ev.id] = e.target.value;
    });

    // ◯参加回答済みの場合はカレンダー登録ボタンを表示
    const okDates = myRes
      ? dates.filter(d => myRes.answers?.[d.id] === 'ok' && /^\d{4}-\d{2}-\d{2}$/.test(d.date || ''))
      : [];
    if (okDates.length > 0) {
      const calArea = card.querySelector('.multi-ev-cal-area');
      okDates.forEach(d => {
        const gcalUrl = buildGoogleCalendarUrl(ev, d, myRes);
        const row = document.createElement('div');
        row.className = 'multi-ev-cal-row';
        row.innerHTML = `
          <a href="${escapeHtml(gcalUrl)}" target="_blank" rel="noopener" class="btn btn-gcal btn-sm btn-open-gcal">Googleカレンダーに登録${okDates.length > 1 ? ' (' + escapeHtml(formatDateOnly(d.date)) + ')' : ''}</a>
          <button type="button" class="btn btn-secondary btn-sm btn-dl-ics">iPhoneカレンダーに登録</button>
        `;
        row.querySelector('.btn-open-gcal').addEventListener('click', (e) => {
          if (isInLineClient() && typeof liff !== 'undefined' && liff.openWindow && gcalUrl) {
            e.preventDefault();
            liff.openWindow({ url: gcalUrl, external: true });
          }
        });
        row.querySelector('.btn-dl-ics').addEventListener('click', () => downloadIcsFile(ev, d, myRes));
        calArea.appendChild(row);
      });
    }

    const indLink = card.querySelector('.multi-ev-head a');
    if (indLink) {
      indLink.addEventListener('click', (e) => {
        e.preventDefault();
        navigateToUrl(`${getBaseUrl()}?id=${encodeURIComponent(ev.id)}`);
      });
    }

    listEl.appendChild(card);
  });

  const allClosed = items.every(it => it.event.is_closed);
  setGuestNameDisabled('multi', allClosed);
  const submitBtn = $('btn-multi-guest-submit');
  if (submitBtn) {
    submitBtn.disabled = allClosed;
    submitBtn.textContent = allClosed
      ? 'すべてのイベントが受付終了しています'
      : '選択した回答をまとめて送信する';
  }
}

async function handleBatchGuestSubmit() {
  if (state.isSubmitting) return;
  const { name, mode: submittedNameMode } = resolveGuestNameForSubmit('multi');
  if (!name) {
    showToast('上の入力欄にお名前を入力してください');
    $('multi-guest-name')?.focus();
    return;
  }

  const itemsToSend = [];
  const incompleteTitles = [];

  state.batchGuestItems.forEach(it => {
    const ev = it.event;
    if (ev.is_closed) return;
    const dates = Array.isArray(ev.dates) ? ev.dates : [];
    const ans = state.batchGuestAnswers[ev.id] || {};
    const answeredCount = dates.filter(d => Boolean(ans[d.id])).length;

    if (answeredCount === 0) return; // 未選択のイベントはスキップ
    if (answeredCount < dates.length) {
      incompleteTitles.push(ev.title);
      return;
    }

    const cleanAns = {};
    dates.forEach(d => { if (ans[d.id]) cleanAns[d.id] = ans[d.id]; });
    itemsToSend.push({
      event_id: ev.id,
      answers: cleanAns,
      condition_memo: (state.batchGuestMemos[ev.id] || '').trim(),
      response_id: it.my_response?.response_id || getMyResponseId(ev.id)
    });
  });

  if (incompleteTitles.length > 0) {
    showToast(`「${incompleteTitles[0]}」の候補日をすべて選択してください`);
    return;
  }

  if (itemsToSend.length === 0) {
    showToast('回答するイベントの ◯ / △ / ✕ を1件以上選択してください');
    return;
  }

  const submitBtn = $('btn-multi-guest-submit');
  const targetBatchIds = state.currentBatchIds.slice();
  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = `${itemsToSend.length}件の回答を送信中...`;
  }

  try {
    const res = await apiPost({
      action: 'submit_responses_batch',
      name,
      line_user_id: state.lineProfile?.userId || '',
      line_display_name: state.lineProfile?.displayName || '',
      batch_ids: targetBatchIds,
      my_response_map: getScopedResponseMap(targetBatchIds),
      items: itemsToSend
    });

    if (res.response_ids) {
      setMyResponseIdsBulk(res.response_ids);
    }
    itemsToSend.forEach(it => clearEventCache(it.event_id));
    if (res.ok) {
      if (state.lineProfile?.displayName) saveGuestNameMode(submittedNameMode);
      if (submittedNameMode === 'custom') {
        try { localStorage.setItem(STORAGE_GUEST_NAME, name); } catch {}
      }
    }
    clearDashboardCache();
    const batchItems = (res.batch_data && Array.isArray(res.batch_data.items)) ? res.batch_data.items : null;
    const batchMissing = (res.batch_data && Array.isArray(res.batch_data.missing_ids)) ? res.batch_data.missing_ids : [];
    if (batchMissing.length > 0) {
      pruneMyResponseIds(batchMissing);
      unhideInvitedEventIds(batchMissing);
    }
    if (batchItems && batchItems.length > 1) {
      saveBatchCache(targetBatchIds, res.batch_data);
    } else if (batchItems) {
      clearBatchCache(targetBatchIds);
    }
    if (mySeq !== state.routeSeq) return;

    state.batchFormDirty = false;
    state.batchNameTouched = false;

    const failed = (res.results || []).filter(r => !r.ok);
    if (!res.ok) {
      const detail = failed.length > 0
        ? '\n' + failed.map(f => `・${f.title || f.event_id}：${f.error}`).join('\n')
        : '';
      alert((res.error || '送信に失敗しました') + detail);
    } else if (failed.length > 0) {
      alert(`${res.success_count}件の回答を送信しました。\n※以下は送信できませんでした：\n` + failed.map(f => `・${f.title || f.event_id}：${f.error}`).join('\n'));
    } else {
      showToast(`${res.success_count}件の回答を送信しました！`);
    }

    if (batchItems && batchItems.length > 1) {
      state.batchGuestItems = batchItems;
      state.lastBatchRenderSig = JSON.stringify({ i: batchItems, m: batchMissing });
      renderBatchGuestView(batchItems, batchMissing);
    } else if (batchItems && batchItems.length === 1) {
      const singlePayload = {
        ok: true,
        is_admin: false,
        event: batchItems[0].event,
        counts: batchItems[0].counts,
        total_respondents: batchItems[0].total_respondents,
        my_response: batchItems[0].my_response || null
      };
      state.currentBatchIds = [];
      state.currentEventId = batchItems[0].event.id;
      state.eventData = singlePayload;
      state.lastEventRenderSig = JSON.stringify({
        is_admin: false,
        event: singlePayload.event,
        counts: singlePayload.counts,
        responses: null,
        my_response: singlePayload.my_response,
        invited_memo: null
      });
      try {
        window.history.replaceState({}, '', `${getBaseUrl()}?id=${encodeURIComponent(state.currentEventId)}`);
      } catch {}
      saveEventCache(state.currentEventId, singlePayload);
      addInvitedEventHistory(state.currentEventId);
      renderGuestView(singlePayload);
    } else if (batchItems && batchItems.length === 0) {
      pruneMyResponseIds(targetBatchIds);
      unhideInvitedEventIds(targetBatchIds);
      showErrorView('招待されたイベントが見つかりませんでした（削除されたか、開催から7日経過し自動削除されました）。');
    } else {
      await loadBatchEventsAndRender(mySeq);
    }
  } catch (err) {
    if (mySeq === state.routeSeq) {
      alert('送信エラー: ' + err.message);
    }
  } finally {
    state.isSubmitting = false;
    const btnNow = $('btn-multi-guest-submit');
    if (btnNow) {
      const allClosedNow = state.batchGuestItems.length > 0 && state.batchGuestItems.every(it => it.event.is_closed);
      btnNow.disabled = allClosedNow;
      btnNow.textContent = allClosedNow
        ? 'すべてのイベントが受付終了しています'
        : '選択した回答をまとめて送信する';
    }
  }
}

/* =====================================================
   ビュー2：招待回答画面（単体・ゲスト用）
===================================================== */
function renderEventMeta(metaEl, noteBoxEl, ev) {
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  const items = [];
  if (ev.mode === 'single' && dates[0]) {
    items.push({ label: '日時', val: formatDateLabel(dates[0].date, dates[0].time) });
  } else {
    items.push({ label: '形式', val: `複数候補日（${dates.length}日程）` });
  }
  items.push({ label: '場所', val: ev.location || '未定（幹事へ確認）' });
  if (ev.fee) items.push({ label: 'セット料金', val: ev.fee });
  items.push({ label: '定員', val: `${ev.capacity}名` });
  if (ev.admin_name) items.push({ label: '幹事', val: ev.admin_name });

  metaEl.innerHTML = items.map(it => `
    <div class="meta-item">
      <span class="meta-label">${it.label}</span>
      <span>${escapeHtml(it.val)}</span>
    </div>
  `).join('');

  if (ev.note) {
    noteBoxEl.textContent = ev.note;
    noteBoxEl.classList.remove('hidden');
  } else {
    noteBoxEl.classList.add('hidden');
  }
}

function renderGuestStatusSummary(ev, counts, myRes = null) {
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  const badges = [];
  if (state.forcePreview) badges.push('<span class="badge badge-admin">招待画面プレビュー中</span>');
  if (ev.is_closed) {
    badges.push('<span class="badge badge-closed">受付終了</span>');
  } else if (ev.mode === 'single' && dates[0]) {
    const okCnt = counts?.[dates[0].id]?.ok || 0;
    badges.push(okCnt >= ev.capacity
      ? '<span class="badge badge-full">満員（キャンセル待ち）</span>'
      : `<span class="badge badge-open">募集中（残り${ev.capacity - okCnt}枠）</span>`);
  } else {
    badges.push('<span class="badge badge-open">日程調整中</span>');
  }
  $('guest-badges').innerHTML = badges.join('');

  const statusArea = $('guest-status-area');
  if (ev.mode === 'single' && dates[0]) {
    const dId = dates[0].id;
    const c = counts?.[dId] || { ok: 0, maybe: 0, ng: 0 };
    const rem = Math.max(0, ev.capacity - c.ok);
    statusArea.innerHTML = `
      <div class="count-box-grid">
        <div class="count-box ok"><span class="count-num">${c.ok} / ${ev.capacity}</span><span class="count-lbl">参加</span></div>
        <div class="count-box maybe"><span class="count-num">${c.maybe}名</span><span class="count-lbl">保留・調整中</span></div>
        <div class="count-box rem"><span class="count-num">${rem === 0 ? '満員' : 'あと' + rem + '名'}</span><span class="count-lbl">${rem === 0 ? 'キャンセル待ち' : '残り枠'}</span></div>
      </div>
    `;
  } else {
    statusArea.innerHTML = dates.map(d => {
      const c = counts?.[d.id] || { ok: 0, maybe: 0, ng: 0 };
      const rem = Math.max(0, ev.capacity - c.ok);
      const badgeHtml = rem === 0 ? '<span class="badge badge-full">満員</span>' : `<span class="badge badge-open">残り${rem}枠</span>`;
      return `
        <div class="multi-status-row">
          <strong>${escapeHtml(formatDateLabel(d.date, d.time))}</strong>
          <div class="multi-status-counts">
            <span>参加 <strong>${c.ok}/${ev.capacity}</strong></span>
            <span>保留 <strong>${c.maybe}</strong></span>
            ${badgeHtml}
          </div>
        </div>
      `;
    }).join('');
  }

  const closedBanner = $('guest-closed-banner');
  setGuestNameDisabled('single', ev.is_closed);
  if ($('guest-condition-memo')) $('guest-condition-memo').disabled = Boolean(ev.is_closed);
  if (ev.is_closed) {
    closedBanner.textContent = 'このイベントは幹事によって受付が締め切られています。';
    closedBanner.className = 'banner banner-closed';
    closedBanner.classList.remove('hidden');
    $('btn-guest-submit').disabled = true;
  } else {
    closedBanner.classList.add('hidden');
    if (!state.isSubmitting) $('btn-guest-submit').disabled = false;
  }

  // 入力途中の選択を維持したまま、各日程の満員・締切によるボタン有効/無効だけ最新化
  const choiceContainer = $('guest-answer-inputs');
  if (choiceContainer && choiceContainer.children.length > 0) {
    const grids = Array.from(choiceContainer.querySelectorAll('.choice-grid'));
    let clearedFullChoice = false;
    dates.forEach(d => {
      const grid = grids.find(el => el.dataset.dateId === d.id);
      if (!grid) return;
      const c = counts?.[d.id] || { ok: 0, maybe: 0, ng: 0 };
      const prevAns = myRes?.answers?.[d.id] || null;
      const isFullLocked = ev.auto_close && c.ok >= ev.capacity && prevAns !== 'ok';
      const fullBadge = grid.parentElement?.querySelector('.choice-full-badge');
      if (fullBadge) fullBadge.classList.toggle('hidden', !isFullLocked);
      const okBtn = grid.querySelector('[data-val="ok"]');
      const maybeBtn = grid.querySelector('[data-val="maybe"]');
      const ngBtn = grid.querySelector('[data-val="ng"]');
      if (okBtn) {
        okBtn.disabled = Boolean(ev.is_closed || isFullLocked);
        const sm = okBtn.querySelector('small');
        if (sm) sm.textContent = isFullLocked ? '満員' : 'いけます';
        if (isFullLocked && state.guestAnswers[d.id] === 'ok') {
          okBtn.classList.remove('selected-ok');
          delete state.guestAnswers[d.id];
          clearedFullChoice = true;
        }
      }
      if (maybeBtn) {
        maybeBtn.disabled = Boolean(ev.is_closed);
        const sm = maybeBtn.querySelector('small');
        if (sm) sm.textContent = isFullLocked ? 'キャンセル待ち' : '調整中';
      }
      if (ngBtn) {
        ngBtn.disabled = Boolean(ev.is_closed);
      }
    });
    if (clearedFullChoice) {
      showToast('満員になった日程があります。△保留（キャンセル待ち）等を選び直してください');
    }
  }
}

function renderGuestView(data) {
  hideAllViews();
  setHeaderButtons('guest');
  $('view-guest').classList.remove('hidden');
  if ($('btn-guest-refresh')) { $('btn-guest-refresh').disabled = false; $('btn-guest-refresh').textContent = '最新に更新'; }

  const backAdminBtn = $('btn-guest-back-admin');
  if (backAdminBtn) {
    backAdminBtn.classList.toggle('hidden', !state.forcePreview);
  }

  const { event: ev, counts, my_response: myRes } = data;

  $('guest-title').textContent = ev.title;
  renderEventMeta($('guest-meta'), $('guest-note-box'), ev);

  renderGuestCalendarCard(ev, myRes);

  state.guestAnswers = {};
  if (myRes) {
    setupGuestNameField('single', myRes.name);
    $('guest-condition-memo').value = myRes.condition_memo || '';
    state.guestAnswers = { ...(myRes.answers || {}) };
    $('guest-form-title').textContent = '回答を変更する';
    $('btn-guest-submit').textContent = '回答を更新する';
    $('guest-saved-hint').classList.remove('hidden');
  } else {
    setupGuestNameField('single', '');
    $('guest-condition-memo').value = '';
    $('guest-form-title').textContent = '出欠を回答する';
    $('btn-guest-submit').textContent = '回答を送信する';
    $('guest-saved-hint').classList.add('hidden');
  }

  renderGuestChoiceInputs(ev, counts, myRes);
  renderGuestStatusSummary(ev, counts, myRes);
}

function renderGuestChoiceInputs(ev, counts, myRes) {
  const container = $('guest-answer-inputs');
  container.innerHTML = '';

  (ev.dates || []).forEach(d => {
    const c = counts?.[d.id] || { ok: 0, maybe: 0, ng: 0 };
    const prevAns = myRes?.answers?.[d.id] || null;
    const isFullLocked = ev.auto_close && c.ok >= ev.capacity && prevAns !== 'ok';
    const currentVal = state.guestAnswers[d.id] || '';

    const block = document.createElement('div');
    block.className = ev.mode === 'multi' ? 'multi-day-item' : 'form-group';
    const headerHtml = ev.mode === 'multi'
      ? `<div class="multi-day-head"><span class="multi-day-label">${escapeHtml(formatDateLabel(d.date, d.time))}</span><span class="badge badge-full choice-full-badge ${isFullLocked ? '' : 'hidden'}">満員（キャンセル待ち可）</span></div>`
      : `<label>参加可否 <span class="req">必須</span> <span class="badge badge-full choice-full-badge ${isFullLocked ? '' : 'hidden'}">現在満員・保留でキャンセル待ち</span></label>`;

    block.innerHTML = `
      ${headerHtml}
      <div class="choice-grid" data-date-id="${escapeHtml(d.id)}">
        <button type="button" class="choice-btn ${currentVal === 'ok' ? 'selected-ok' : ''}" data-val="ok" ${ev.is_closed || isFullLocked ? 'disabled' : ''}>◯ 参加<small>${isFullLocked ? '満員' : 'いけます'}</small></button>
        <button type="button" class="choice-btn ${currentVal === 'maybe' ? 'selected-maybe' : ''}" data-val="maybe" ${ev.is_closed ? 'disabled' : ''}>△ 保留<small>${isFullLocked ? 'キャンセル待ち' : '調整中'}</small></button>
        <button type="button" class="choice-btn ${currentVal === 'ng' ? 'selected-ng' : ''}" data-val="ng" ${ev.is_closed ? 'disabled' : ''}>✕ 不参加<small>今回は見送り</small></button>
      </div>
    `;

    block.querySelectorAll('.choice-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.val;
        state.guestFormDirty = true;
        state.guestAnswers[d.id] = val;
        block.querySelectorAll('.choice-btn').forEach(b => b.classList.remove('selected-ok', 'selected-maybe', 'selected-ng'));
        btn.classList.add(`selected-${val}`);
      });
    });

    container.appendChild(block);
  });
}

async function handleGuestSubmit(e) {
  e.preventDefault();
  if (!state.eventData || state.isSubmitting) return;

  const ev = state.eventData.event;
  const { name, mode: submittedNameMode } = resolveGuestNameForSubmit('single');
  const conditionMemo = $('guest-condition-memo').value.trim();

  if (!name) {
    showToast('名前を入力してください');
    $('guest-name')?.focus();
    return;
  }
  for (const d of (ev.dates || [])) {
    if (!state.guestAnswers[d.id]) { showToast('すべての日程で ◯ / △ / ✕ を選択してください'); return; }
  }

  const submitBtn = $('btn-guest-submit');
  const targetEventId = ev.id;
  const wasPreview = state.forcePreview;
  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '送信中...';
  }

  try {
    const cleanGuestAnswers = {};
    (ev.dates || []).forEach(d => { if (state.guestAnswers[d.id]) cleanGuestAnswers[d.id] = state.guestAnswers[d.id]; });
    const hasOk = Object.values(cleanGuestAnswers).includes('ok');
    const existingRid = state.eventData?.my_response?.response_id || getMyResponseId(targetEventId);
    const res = await apiPost({
      action: 'submit_response',
      event_id: targetEventId,
      name,
      answers: cleanGuestAnswers,
      condition_memo: conditionMemo,
      response_id: existingRid,
      line_user_id: state.lineProfile?.userId || '',
      line_display_name: state.lineProfile?.displayName || ''
    });

    if (!res.ok) {
      clearEventCache(targetEventId);
      if (mySeq === state.routeSeq) {
        alert(res.error || '送信に失敗しました');
        state.guestFormDirty = false;
        state.guestNameTouched = false;
        state.lastEventRenderSig = '';
        await loadEventAndRender(true, mySeq);
      }
      return;
    }

    if (state.lineProfile?.displayName) saveGuestNameMode(submittedNameMode);
    if (submittedNameMode === 'custom') {
      try { localStorage.setItem(STORAGE_GUEST_NAME, name); } catch {}
    }
    setMyResponseId(targetEventId, res.response_id);
    if (!wasPreview) {
      addInvitedEventHistory(targetEventId);
      clearDashboardCache();
    }
    if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      state.guestFormDirty = false;
      state.guestNameTouched = false;
    }
    showToast('回答を送信しました！');
    if (res.event && res.counts && res.my_response) {
      if (!wasPreview) {
        saveEventCache(targetEventId, res);
      } else {
        // 幹事プレビュー（自分の出欠入力・変更）から回答した場合、幹事用キャッシュと一覧キャッシュへ即反映
        const adminCache = loadEventCache(targetEventId);
        if (adminCache && adminCache.is_admin && Array.isArray(adminCache.responses)) {
          const nextResps = adminCache.responses.filter(r => r.response_id !== res.my_response.response_id);
          nextResps.push(Object.assign({}, res.my_response, {
            line_user_id: state.lineProfile?.userId || '',
            is_mine: true
          }));
          adminCache.responses = nextResps;
          adminCache.counts = res.counts;
          adminCache.total_respondents = res.total_respondents;
          saveEventCache(targetEventId, adminCache);
          upsertEventInDashboardCache(adminCache.event, nextResps);
        } else {
          clearEventCache(targetEventId);
          clearDashboardCache();
        }
      }
      if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
        state.eventData = res;
        state.lastEventRenderSig = JSON.stringify({
          is_admin: res.is_admin,
          event: res.event,
          counts: res.counts,
          responses: res.responses || null,
          my_response: res.my_response || null,
          invited_memo: res.invited_memo || null
        });
        renderGuestView(res);
      }
    } else if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      await loadEventAndRender(false, mySeq);
    }

    if (hasOk && mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      const calCard = $('guest-calendar-card');
      if (calCard && !calCard.classList.contains('hidden')) {
        calCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  } catch (err) {
    if (mySeq === state.routeSeq) {
      alert('送信エラー: ' + err.message);
    }
  } finally {
    state.isSubmitting = false;
    const btnNow = $('btn-guest-submit');
    if (btnNow && !state.eventData?.event?.is_closed) {
      btnNow.disabled = false;
      btnNow.textContent = state.eventData?.my_response ? '回答を更新する' : '回答を送信する';
    }
  }
}

/* =====================================================
   ビュー3：イベント詳細・幹事管理画面
===================================================== */
function renderAdminView(data, options = {}) {
  const { preserveEditForm = false } = options;
  hideAllViews();
  setHeaderButtons('admin');
  $('view-admin').classList.remove('hidden');
  if ($('btn-admin-refresh')) { $('btn-admin-refresh').disabled = false; $('btn-admin-refresh').textContent = '最新に更新'; }

  const { event: ev, counts, responses = [] } = data;
  const dates = Array.isArray(ev.dates) ? ev.dates : [];
  addMyEventHistory({ ...ev, admin_key: state.currentAdminKey });

  $('admin-title').textContent = ev.title;
  renderEventMeta($('admin-meta'), $('admin-note-box'), ev);

  const stBadge = $('admin-status-badge');
  if (ev.is_closed) {
    stBadge.textContent = '手動締切中';
    stBadge.className = 'badge badge-closed';
  } else if (ev.mode === 'single' && dates[0] && (counts?.[dates[0].id]?.ok || 0) >= ev.capacity) {
    stBadge.textContent = '満員到達';
    stBadge.className = 'badge badge-full';
  } else {
    stBadge.textContent = '受付中';
    stBadge.className = 'badge badge-open';
  }

  const isIncomplete = Boolean(data._isIncompleteStub);
  const toggleCloseEl = $('toggle-manual-close');
  if (toggleCloseEl) {
    toggleCloseEl.checked = Boolean(ev.is_closed);
    if (!state.isSubmitting) toggleCloseEl.disabled = isIncomplete;
  }
  const saveBtnEl = $('btn-admin-save-settings');
  if (saveBtnEl && !state.isSubmitting) {
    saveBtnEl.disabled = isIncomplete;
    saveBtnEl.textContent = isIncomplete ? '最新データ同期中...' : '編集内容を保存';
  }
  if (!preserveEditForm) {
    $('admin-edit-title').value = ev.title || '';
    $('admin-edit-capacity').value = ev.capacity || 4;
    $('admin-edit-location').value = ev.location || '';
    if ($('admin-edit-fee')) $('admin-edit-fee').value = ev.fee || '';
    $('admin-edit-auto-close').checked = Boolean(ev.auto_close);
    $('admin-edit-note').value = ev.note || '';
    renderAdminEditDates(ev);
  }

  renderInviteStatus();
  renderAdminResponses(ev, counts, responses);
  setupConfirmSection(ev, counts);
}

/* =====================================================
   シンプルな重複招待警告（送信完了時のみ自動記録）
===================================================== */
function getLastInviteSentTime() {
  if (!Array.isArray(state.invitedHistory) || state.invitedHistory.length === 0) return '';
  const latest = state.invitedHistory[0];
  return latest && latest.sent_at ? formatShortTimestamp(latest.sent_at) : '';
}

function renderInviteStatus() {
  const badge = $('invite-sent-badge');
  const infoEl = $('invite-last-sent-info');
  const count = state.invitedHistory.length;

  if (badge) {
    if (count > 0) {
      badge.textContent = `送信済（${count}回）`;
      badge.className = 'badge badge-open';
    } else {
      badge.textContent = '未送信';
      badge.className = 'badge';
    }
  }

  if (infoEl) {
    const lastTime = getLastInviteSentTime();
    if (count > 0) {
      infoEl.textContent = lastTime
        ? `前回の招待送信：${lastTime}（再送時は重複確認が表示されます）`
        : '招待送信済みです（再送時は重複確認が表示されます）';
      infoEl.classList.remove('hidden');
    } else {
      infoEl.classList.add('hidden');
    }
  }
}

async function handleAdminInviteSend() {
  if (!state.eventData) return;
  if (state.eventData._isIncompleteStub) {
    showToast('最新データを同期中です。少しお待ちください');
    return;
  }

  if (state.invitedHistory.length > 0) {
    const lastTime = getLastInviteSentTime();
    const timeNote = lastTime ? `（前回：${lastTime}）` : '';
    const ok = confirm(
      `このイベントはすでに招待を送信済みです${timeNote}。\n同じ人に重複して送信していませんか？\n\n続けてLINE送信画面を開きますか？`
    );
    if (!ok) return;
  }

  const ev = state.eventData.event;
  const recordSent = () => {
    const nowIso = new Date().toISOString();
    state.invitedHistory.unshift({ sent_at: nowIso });
    state.invitedHistory = state.invitedHistory.slice(0, 30);
    if (state.eventData) {
      state.eventData.invited_memo = state.invitedHistory;
      if (!state.eventData._isPreviewStub) {
        saveEventCache(state.currentEventId, state.eventData);
      }
    }
    incrementInviteCountInDashboardCache(state.currentEventId);
    renderInviteStatus();
    recordInviteLogBackground(state.currentEventId, state.currentAdminKey, nowIso);
  };
  if (canUseShareTargetPicker()) {
    const sent = await openLineShare(buildLineMessage(ev), buildInviteFlexMessage(ev));
    if (sent) recordSent();
  } else {
    recordSent();
    openLineShare(buildLineMessage(ev), null);
  }
}

/* =====================================================
   詳細画面の日時編集
===================================================== */
function renderAdminEditDates(ev) {
  const container = $('admin-edit-dates-rows');
  const actionsWrap = $('admin-edit-dates-actions');
  const labelEl = $('admin-edit-dates-label');
  const isMulti = ev.mode === 'multi';

  labelEl.textContent = isMulti ? '候補日時の編集（追加・削除可）' : '開催日時の編集';
  actionsWrap.classList.toggle('hidden', !isMulti);
  container.innerHTML = '';

  const dates = Array.isArray(ev.dates) && ev.dates.length > 0
    ? ev.dates
    : [{ id: 'd1', date: getTodayStr(1), time: '13:00〜19:00' }];
  dates.forEach(d => addAdminEditDateRow(d, isMulti));
}

function addAdminEditDateRow(dateObj, isMulti, overrideTime = null) {
  const container = $('admin-edit-dates-rows');
  const dateVal = dateObj.date || getTodayStr(1);
  const parsed = overrideTime || parseTimeString(dateObj.time, isMulti ? '' : '19');
  const idx = container.children.length + 1;

  const div = document.createElement('div');
  div.className = 'date-row-card';
  div.dataset.dateId = dateObj.id || '';
  div.innerHTML = `
    <div class="date-row-head">
      <span class="row-num">${isMulti ? '候補 #' + idx : '開催日時'}</span>
      ${isMulti ? '<button type="button" class="btn-remove-row">削除</button>' : ''}
    </div>
    <input type="hidden" class="inp-date" value="${escapeHtml(dateVal)}" />
    <button type="button" class="date-picker-btn">
      <span class="date-picker-text">${escapeHtml(formatDateButtonLabel(dateVal))}</span>
      <span class="cal-icon">カレンダー変更</span>
    </button>
    ${buildTimeSelectHtml(parsed.sh, parsed.sm, parsed.eh, parsed.em)}
  `;

  bindDatePickerToRow(div, () => { state.adminEditDirty = true; });
  bindTimeSelectEvents(div, () => { state.adminEditDirty = true; });

  if (isMulti) {
    div.querySelector('.btn-remove-row').addEventListener('click', () => {
      if (container.children.length <= 1) { showToast('候補日は最低1件必要です'); return; }
      state.adminEditDirty = true;
      div.remove();
      renumberRows(container, '候補');
    });
  }

  container.appendChild(div);
  if (isMulti) renumberRows(container, '候補');
}

/* =====================================================
   出欠一覧描画（幹事限定）
===================================================== */
function renderAdminResponses(ev, counts, responses) {
  const summaryEl = $('admin-summary-area');
  const listEl = $('admin-responses-area');
  const dates = Array.isArray(ev.dates) ? ev.dates : [];

  if (ev.mode === 'single' && dates[0]) {
    const dId = dates[0].id;
    const c = counts?.[dId] || { ok: 0, maybe: 0, ng: 0 };
    const rem = Math.max(0, ev.capacity - c.ok);

    summaryEl.innerHTML = `
      <div class="count-box-grid">
        <div class="count-box ok"><span class="count-num">${c.ok} / ${ev.capacity}</span><span class="count-lbl">参加</span></div>
        <div class="count-box maybe"><span class="count-num">${c.maybe}名</span><span class="count-lbl">保留</span></div>
        <div class="count-box rem"><span class="count-num">${rem === 0 ? '満員' : 'あと' + rem + '名'}</span><span class="count-lbl">不参加 ${c.ng}名</span></div>
      </div>
    `;

    if (responses.length === 0) {
      listEl.innerHTML = '<p class="muted-text">まだ回答はありません。上のボタンからLINEで招待を送りましょう。</p>';
      return;
    }

    const groups = [
      { key: 'ok', label: `◯ 参加（${c.ok}名）` },
      { key: 'maybe', label: `△ 保留・キャンセル待ち（${c.maybe}名）` },
      { key: 'ng', label: `✕ 不参加（${c.ng}名）` }
    ];

    listEl.innerHTML = '';
    groups.forEach(g => {
      const items = responses.filter(r => r.answers?.[dId] === g.key);
      if (items.length === 0) return;

      const titleDiv = document.createElement('div');
      titleDiv.className = `resp-group-title ${g.key}`;
      titleDiv.textContent = g.label;
      listEl.appendChild(titleDiv);

      items.forEach(r => {
        const isTemp = String(r.response_id || '').startsWith('tmp_');
        const row = document.createElement('div');
        row.className = 'resp-row';
        row.innerHTML = `
          <div>
            <div class="resp-name">${escapeHtml(r.name)}</div>
            ${r.condition_memo ? `<div class="resp-memo">条件メモ：${escapeHtml(r.condition_memo)}</div>` : ''}
            ${r.updated_at ? `<div class="resp-time">更新：${escapeHtml(formatShortTimestamp(r.updated_at))}</div>` : ''}
          </div>
          ${isTemp
            ? '<span class="muted-text" style="font-size:0.78rem;margin:0;">同期中</span>'
            : '<button type="button" class="btn-text-danger btn-del-resp">削除</button>'}
        `;
        const delBtn = row.querySelector('.btn-del-resp');
        if (delBtn) delBtn.addEventListener('click', () => handleDeleteResponse(r));
        listEl.appendChild(row);
      });
    });
  } else {
    summaryEl.innerHTML = dates.map(d => {
      const c = counts?.[d.id] || { ok: 0, maybe: 0, ng: 0 };
      const rem = Math.max(0, ev.capacity - c.ok);
      return `
        <div class="multi-status-row">
          <strong>${escapeHtml(formatDateLabel(d.date, d.time))}</strong>
          <div class="multi-status-counts">
            <span class="badge badge-open">◯ ${c.ok}/${ev.capacity}</span>
            <span class="badge badge-full">△ ${c.maybe}</span>
            <span class="badge">✕ ${c.ng}</span>
            <span>${rem === 0 ? '満員' : '残' + rem}</span>
          </div>
        </div>
      `;
    }).join('');

    if (responses.length === 0) {
      listEl.innerHTML = '<p class="muted-text" style="margin-top:12px;">まだ回答はありません。</p>';
      return;
    }

    const markText = { ok: '◯', maybe: '△', ng: '✕' };
    const tableWrap = document.createElement('div');
    tableWrap.className = 'table-scroll';
    const headCols = dates.map(d => `<th>${escapeHtml(formatDateLabel(d.date, d.time))}</th>`).join('');
    const bodyRows = responses.map((r, idx) => {
      const cells = dates.map(d => {
        const ans = r.answers?.[d.id] || '';
        return `<td class="${ans ? 'mark-' + ans : ''}">${markText[ans] || '-'}</td>`;
      }).join('');
      const isTemp = String(r.response_id || '').startsWith('tmp_');
      return `
        <tr>
          <td><strong>${escapeHtml(r.name)}</strong>${r.updated_at ? `<div class="resp-time">${escapeHtml(formatShortTimestamp(r.updated_at))}</div>` : ''}</td>
          ${cells}
          <td style="text-align:left;min-width:120px;">${escapeHtml(r.condition_memo || '-')}</td>
          <td>${isTemp
            ? '<span class="muted-text" style="font-size:0.78rem;margin:0;">同期中</span>'
            : `<button type="button" class="btn-text-danger btn-del-matrix" data-idx="${idx}">削除</button>`}</td>
        </tr>
      `;
    }).join('');

    tableWrap.innerHTML = `
      <table class="matrix-table">
        <thead><tr><th>名前</th>${headCols}<th>条件メモ</th><th>操作</th></tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>
    `;

    tableWrap.querySelectorAll('.btn-del-matrix').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = responses[Number(btn.dataset.idx)];
        if (target) handleDeleteResponse(target);
      });
    });

    listEl.innerHTML = '';
    listEl.appendChild(tableWrap);
  }
}

async function handleDeleteResponse(resp) {
  if (state.isSubmitting) return;
  if (!resp || String(resp.response_id || '').startsWith('tmp_')) {
    showToast('データ同期中です。1秒ほどお待ちください');
    return;
  }
  if (!confirm(`「${resp.name}」さんの回答を削除しますか？`)) return;

  const targetEventId = state.currentEventId;
  const targetAdminKey = state.currentAdminKey;
  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;

  // 楽観的UI更新：即座に一覧と人数から削除（白幕ロードなし）
  if (state.eventData && Array.isArray(state.eventData.responses)) {
    state.eventData.responses = state.eventData.responses.filter(r => r.response_id !== resp.response_id);
    const dates = Array.isArray(state.eventData.event?.dates) ? state.eventData.event.dates : [];
    const newCounts = {};
    dates.forEach(d => { newCounts[d.id] = { ok: 0, maybe: 0, ng: 0 }; });
    state.eventData.responses.forEach(r => {
      dates.forEach(d => {
        const st = r.answers?.[d.id];
        if (st === 'ok' || st === 'maybe' || st === 'ng') newCounts[d.id][st]++;
      });
    });
    state.eventData.counts = newCounts;
    state.eventData.total_respondents = state.eventData.responses.length;
    if (!state.eventData._isPreviewStub) {
      saveEventCache(targetEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses);
    renderAdminView(state.eventData, { preserveEditForm: state.adminEditDirty });
  }
  showToast('回答を削除しました');

  try {
    const res = await apiPost({
      action: 'admin_delete_response',
      event_id: targetEventId,
      admin_key: targetAdminKey,
      line_user_id: state.lineProfile?.userId || '',
      response_id: resp.response_id
    });
    if (!res.ok) throw new Error(res.error || '削除に失敗しました');
    removeMyResponseIdIfMatch(targetEventId, resp.response_id);
    if (res.is_admin && res.event) {
      saveEventCache(targetEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
        state.eventData = res;
        state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
        state.lastEventRenderSig = JSON.stringify({
          is_admin: res.is_admin,
          event: res.event,
          counts: res.counts,
          responses: res.responses || null,
          my_response: res.my_response || null,
          invited_memo: res.invited_memo || null
        });
        renderAdminView(res, { preserveEditForm: state.adminEditDirty });
      }
    }
  } catch (err) {
    clearEventCache(targetEventId);
    clearDashboardCache();
    alert('削除エラー（最新の状態を再読み込みします）: ' + err.message);
    if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      state.lastEventRenderSig = '';
      loadEventAndRender(true, mySeq);
    }
  } finally {
    state.isSubmitting = false;
  }
}

/* =====================================================
   イベント編集保存（日時・候補日・セット料金含む）＆締切スイッチ
===================================================== */
async function handleManualCloseToggle() {
  const toggleEl = $('toggle-manual-close');
  if (state.isSubmitting || state.eventData?._isIncompleteStub) {
    if (toggleEl) toggleEl.checked = Boolean(state.eventData?.event?.is_closed);
    showToast(state.eventData?._isIncompleteStub ? '最新データを同期中です。少しお待ちください' : '処理中です。少し待ってから操作してください');
    return;
  }
  const isClosed = toggleEl.checked;
  const prevClosed = state.eventData?.event?.is_closed ?? !isClosed;
  const targetEventId = state.currentEventId;
  const targetAdminKey = state.currentAdminKey;
  const mySeq = ++state.routeSeq;

  state.isSubmitting = true;
  toggleEl.disabled = true;

  // 楽観的UI更新：押した瞬間にバッジとキャッシュを即反映（白幕ロードなし）
  if (state.eventData && state.eventData.event) {
    state.eventData.event.is_closed = isClosed;
    if (!state.eventData._isPreviewStub) {
      saveEventCache(targetEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses || []);
    renderAdminView(state.eventData, { preserveEditForm: state.adminEditDirty });
  }
  showToast(isClosed ? '受付を締め切りました' : '受付を再開しました');

  try {
    const res = await apiPost({
      action: 'admin_update',
      event_id: targetEventId,
      admin_key: targetAdminKey,
      line_user_id: state.lineProfile?.userId || '',
      return_full: true,
      updates: { is_closed: isClosed }
    });
    if (!res.ok) throw new Error(res.error);
    if (res.is_admin && res.event) {
      saveEventCache(targetEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
        state.eventData = res;
        state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
        state.lastEventRenderSig = JSON.stringify({
          is_admin: res.is_admin,
          event: res.event,
          counts: res.counts,
          responses: res.responses || null,
          my_response: res.my_response || null,
          invited_memo: res.invited_memo || null
        });
        renderAdminView(res, { preserveEditForm: state.adminEditDirty });
      }
    }
  } catch (err) {
    clearEventCache(targetEventId);
    clearDashboardCache();
    if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      toggleEl.checked = prevClosed;
      if (state.eventData && state.eventData.event) {
        state.eventData.event.is_closed = prevClosed;
        if (!state.eventData._isPreviewStub) {
          saveEventCache(targetEventId, state.eventData);
        }
        upsertEventInDashboardCache(state.eventData.event, state.eventData.responses || []);
        renderAdminView(state.eventData, { preserveEditForm: state.adminEditDirty });
      }
    }
    alert('更新エラー: ' + err.message);
  } finally {
    state.isSubmitting = false;
    if (toggleEl) {
      toggleEl.disabled = Boolean(state.eventData?._isIncompleteStub);
    }
  }
}

async function handleAdminSaveSettings() {
  if (state.isSubmitting) return;
  if (state.eventData?._isIncompleteStub) {
    showToast('最新データを同期中です。少しお待ちください');
    return;
  }
  const title = $('admin-edit-title').value.trim();
  const capacity = Math.max(1, Math.min(99, Math.round(Number($('admin-edit-capacity').value)) || 4));
  const location = $('admin-edit-location').value.trim();
  const fee = ($('admin-edit-fee')?.value || '').trim();
  const autoClose = $('admin-edit-auto-close').checked;
  const note = $('admin-edit-note').value.trim();

  if (!title) { showToast('イベント名を入力してください'); return; }

  const dateRows = Array.from($('admin-edit-dates-rows').children);
  const editedDates = dateRows.map(row => ({
    id: row.dataset.dateId || '',
    date: row.querySelector('.inp-date').value.trim(),
    time: readTimeFromRow(row)
  })).filter(d => d.date);

  if (editedDates.length === 0) {
    showToast('有効な日程を1件以上設定してください');
    return;
  }

  const saveBtn = $('btn-admin-save-settings');
  const targetEventId = state.currentEventId;
  const targetAdminKey = state.currentAdminKey;
  const mySeq = ++state.routeSeq;
  state.isSubmitting = true;
  state.adminEditDirty = false;
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中...';
  }

  // 楽観的UI更新：即座に画面上の表示とキャッシュを更新（白幕ロードなし）
  if (state.eventData && state.eventData.event) {
    const existingDates = Array.isArray(state.eventData.event.dates) ? state.eventData.event.dates : [];
    let maxDateNum = existingDates.reduce((max, d) => {
      const m = /^d(\d+)$/.exec(String(d.id || ''));
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
    (state.eventData.responses || []).forEach(r => {
      Object.keys(r.answers || {}).forEach(k => {
        const m = /^d(\d+)$/.exec(String(k));
        if (m) maxDateNum = Math.max(maxDateNum, Number(m[1]));
      });
    });
    const usedDateIds = new Set();
    const optimisticDates = editedDates.map(d => {
      let did = String(d.id || '').trim();
      if (state.eventData.event.mode === 'single' && !did && existingDates[0]?.id) {
        did = String(existingDates[0].id).trim();
      }
      if (!did || usedDateIds.has(did)) {
        maxDateNum++;
        did = 'd' + maxDateNum;
      }
      usedDateIds.add(did);
      return { id: did, date: d.date, time: d.time };
    });
    Object.assign(state.eventData.event, {
      title,
      capacity,
      location,
      fee,
      auto_close: autoClose,
      note,
      dates: optimisticDates
    });
    const recomputedCounts = {};
    optimisticDates.forEach(d => { recomputedCounts[d.id] = { ok: 0, maybe: 0, ng: 0 }; });
    (state.eventData.responses || []).forEach(r => {
      optimisticDates.forEach(d => {
        const st = r.answers?.[d.id];
        if (st === 'ok' || st === 'maybe' || st === 'ng') recomputedCounts[d.id][st]++;
      });
    });
    state.eventData.counts = recomputedCounts;
    if (!state.eventData._isPreviewStub) {
      saveEventCache(targetEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses || []);
    renderAdminView(state.eventData);
  }
  if (location) saveLocationToHistory(location);
  showToast('編集内容を保存しました');

  try {
    const res = await apiPost({
      action: 'admin_update',
      event_id: targetEventId,
      admin_key: targetAdminKey,
      line_user_id: state.lineProfile?.userId || '',
      return_full: true,
      updates: {
        title,
        capacity,
        location,
        fee,
        auto_close: autoClose,
        note,
        dates: editedDates
      }
    });
    if (!res.ok) throw new Error(res.error);
    if (res.is_admin && res.event) {
      saveEventCache(targetEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
        state.eventData = res;
        state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
        state.lastEventRenderSig = JSON.stringify({
          is_admin: res.is_admin,
          event: res.event,
          counts: res.counts,
          responses: res.responses || null,
          my_response: res.my_response || null,
          invited_memo: res.invited_memo || null
        });
        renderAdminView(res, { preserveEditForm: state.adminEditDirty });
      }
    }
  } catch (err) {
    clearEventCache(targetEventId);
    clearDashboardCache();
    alert('保存エラー（最新の状態を再読み込みします）: ' + err.message);
    if (mySeq === state.routeSeq && state.currentEventId === targetEventId) {
      state.lastEventRenderSig = '';
      loadEventAndRender(true, mySeq);
    }
  } finally {
    state.isSubmitting = false;
    const btnNow = $('btn-admin-save-settings');
    if (btnNow) {
      const isIncompleteNow = Boolean(state.eventData?._isIncompleteStub);
      btnNow.disabled = isIncompleteNow;
      btnNow.textContent = isIncompleteNow ? '最新データ同期中...' : '編集内容を保存';
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
