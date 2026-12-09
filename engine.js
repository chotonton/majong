/**
 * 麻雀セット出欠確認表 - フロントエンドエンジン（v15 削除ボタン無反応解消＆イベント読込高速化版）
 * 対応GASバージョン: 2026-12-09-v10
 * 最適化点：全画面白幕ロード廃止 / ローカル履歴からの0ms即時枠描画 / 楽観的UI更新(締切・保存・削除・回答) / LIFF完全並列起動 / fetchタイムアウト制御
 */

const GAS_API_URL = 'https://script.google.com/macros/s/AKfycbw-yNrj1KqUzx68Ar-NhDo9FgnetpyMoGdO_zAVdiM1yYHr-KJ0pHoqSVfAsVXailO5/exec';
const LIFF_ID = '2013063753-jVKeROZt';
const LIFF_URL = 'https://liff.line.me/2013063753-jVKeROZt';

const STORAGE_MY_EVENTS = 'mj_set_my_events_v1';
const STORAGE_INVITED_EVENTS = 'mj_set_invited_events_v1';
const STORAGE_GUEST_NAME = 'mj_set_guest_name_v1';
const STORAGE_MY_RESPONSES = 'mj_set_my_responses_v1';
const STORAGE_LOCATIONS = 'mj_set_locations_v1';
const STORAGE_LAST_LINE_NAME = 'mj_set_last_line_name_v1';
const STORAGE_DASHBOARD_CACHE = 'mj_set_dash_cache_v1';
const STORAGE_LINE_PROFILE_CACHE = 'mj_set_line_profile_v1';
const SESSION_EVENT_CACHE_PREFIX = 'mj_set_ev_cache_v1_';
const SESSION_BATCH_CACHE_PREFIX = 'mj_set_batch_cache_v1_';
const MAX_BATCH_INVITE = 20;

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
  isSubmitting: false,
  deletingEventIds: new Set(),
  routeSeq: 0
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

function markLineNameSynced() {
  if (state.lineProfile?.displayName) {
    try { localStorage.setItem(STORAGE_LAST_LINE_NAME, state.lineProfile.displayName); } catch {}
    state.lineNameSyncNeeded = false;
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

function downloadIcsFile(ev, dateObj, myRes) {
  if (isInLineClient() && typeof liff !== 'undefined' && liff.openWindow) {
    const ok = confirm(
      'LINEアプリ内では iPhoneカレンダー用ファイル(.ics) の保存が制限されることがあります。\n\nSafariなどの外部ブラウザでこのページを開き直しますか？\n（※Googleカレンダーをお使いの場合は左の青いボタンから直接登録できます）'
    );
    if (ok) {
      const rid = myRes?.response_id || getMyResponseId(ev.id);
      const ridPart = rid ? `&my_rid=${encodeURIComponent(rid)}` : '';
      liff.openWindow({
        url: `${getBaseUrl()}?id=${encodeURIComponent(ev.id)}${ridPart}`,
        external: true
      });
    }
    return;
  }

  const range = computeCalendarRange(dateObj.date, dateObj.time);
  if (!range) {
    showToast('日付情報が不正なためカレンダーファイルを作成できません');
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
  setTimeout(() => URL.revokeObjectURL(url), 1500);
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
        <a href="${gcalUrl}" target="_blank" rel="noopener" class="btn btn-gcal btn-sm btn-open-gcal">Googleカレンダーに登録</a>
        <button type="button" class="btn btn-secondary btn-sm btn-dl-ics">iPhone / 標準カレンダー (.ics)</button>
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
function safeFlexStr(str, fallback = '-') {
  const s = String(str || '').trim();
  return s || fallback;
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

  eventsList.forEach((ev, idx) => {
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
  if (canUseShareTargetPicker()) {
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
  }

  const url = `https://line.me/R/share?text=${encodeURIComponent(fallbackText)}`;
  const opened = window.open(url, '_blank', 'noopener');
  if (!opened) window.location.href = url;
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
  localStorage.setItem(STORAGE_LOCATIONS, JSON.stringify(list.slice(0, 10)));
  renderLocationHistoryChips();
}

function removeLocationFromHistory(loc) {
  localStorage.setItem(STORAGE_LOCATIONS, JSON.stringify(loadLocationHistory().filter(item => item !== loc)));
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
  if (state.lastConfirmEventId !== ev.id) {
    const previewWrap = $('confirm-preview-wrap');
    const toggleBtn = $('btn-confirm-preview-toggle');
    if (previewWrap) previewWrap.classList.add('hidden');
    if (toggleBtn) toggleBtn.textContent = '文面を確認・編集';
    state.lastConfirmEventId = ev.id;
  }
  const dateWrap = $('confirm-date-wrap');
  const dateSelect = $('confirm-date-select');
  const dates = Array.isArray(ev.dates) ? ev.dates : [];

  if (ev.mode === 'multi' && dates.length > 1) {
    dateWrap.classList.remove('hidden');
    let bestId = dates[0].id;
    let bestOk = -1;
    dates.forEach(d => {
      const okCnt = counts?.[d.id]?.ok || 0;
      if (okCnt > bestOk) { bestOk = okCnt; bestId = d.id; }
    });
    dateSelect.innerHTML = dates.map(d => {
      const c = counts?.[d.id] || { ok: 0 };
      const label = `${formatDateLabel(d.date, d.time)}（◯${c.ok}名）`;
      return `<option value="${escapeHtml(d.id)}" ${d.id === bestId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
  } else {
    dateWrap.classList.add('hidden');
    dateSelect.innerHTML = '';
  }

  setNoticeType('confirm');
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
  grid.innerHTML = '';

  const firstDay = new Date(y, m, 1).getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const todayStr = getTodayStr(0);

  for (let i = 0; i < firstDay; i++) {
    const empty = document.createElement('div');
    empty.className = 'cal-empty';
    grid.appendChild(empty);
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
    grid.appendChild(btn);
  }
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

function bindTimeSelectEvents(rowEl) {
  const endH = rowEl.querySelector('.sel-end-h');
  const endM = rowEl.querySelector('.sel-end-m');
  endH.addEventListener('change', () => { endM.disabled = endH.value === ''; });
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
  localStorage.setItem(STORAGE_MY_EVENTS, JSON.stringify(list.slice(0, 50)));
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
  localStorage.setItem(STORAGE_INVITED_EVENTS, JSON.stringify(ids.slice(0, 50)));
}

function addInvitedEventHistory(eventId) {
  if (!eventId) return;
  const list = loadInvitedEventIds().filter(id => id !== eventId);
  list.unshift(eventId);
  saveInvitedEventIds(list);
}

function addInvitedEventHistoryBulk(eventIds) {
  if (!Array.isArray(eventIds) || eventIds.length === 0) return;
  let list = loadInvitedEventIds();
  const addSet = new Set(eventIds.filter(Boolean));
  list = list.filter(id => !addSet.has(id));
  list = [...eventIds.filter(Boolean), ...list];
  saveInvitedEventIds(list);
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

function loadDashboardCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_DASHBOARD_CACHE) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    const expectedUid = state.lineProfile?.userId || '';
    if ((raw.uid || '') !== expectedUid) return null;
    if (!Array.isArray(raw.events) || !Array.isArray(raw.invited_events)) return null;
    return raw;
  } catch { return null; }
}

function saveDashboardCache(events, invitedEvents) {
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
  const cached = loadDashboardCache();
  if (!cached) return;
  const idx = cached.events.findIndex(e => e.id === updatedEv.id);
  if (idx === -1) return;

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

  cached.events[idx] = Object.assign({}, cached.events[idx], {
    title: updatedEv.title,
    location: updatedEv.location,
    fee: updatedEv.fee || '',
    capacity: updatedEv.capacity,
    dates,
    is_closed: Boolean(updatedEv.is_closed),
    auto_close: Boolean(updatedEv.auto_close),
    counts,
    date_members: dateMembers,
    total_respondents: (responses || []).length
  });
  saveDashboardCache(cached.events, cached.invited_events);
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
async function initLiffIfAvailable() {
  if (!isLiffConfigured() || typeof liff === 'undefined') return false;
  const prevUid = state.lineProfile?.userId || '';
  const prevName = state.lineProfile?.displayName || '';
  let profileChanged = false;

  try {
    await liff.init({ liffId: LIFF_ID });
    state.liffReady = true;
    if (liff.isLoggedIn()) {
      try {
        const profile = await liff.getProfile();
        const latestName = String(profile.displayName || '').trim();
        state.lineProfile = { userId: profile.userId, displayName: latestName };
        saveCachedLineProfile(state.lineProfile);

        const prevLineName = localStorage.getItem(STORAGE_LAST_LINE_NAME) || '';
        if (latestName && prevLineName !== latestName) {
          state.lineNameSyncNeeded = true;
        }
        if (profile.userId !== prevUid || latestName !== prevName) {
          profileChanged = true;
        }
      } catch (profileErr) {
        console.warn('LINEプロフィール取得失敗（トークン期限切れ等）:', profileErr);
        state.lineProfile = null;
        saveCachedLineProfile(null);
        if (!isInLineClient() && liff.logout) {
          try { liff.logout(); } catch {}
        }
        if (prevUid) profileChanged = true;
      }
    } else if (prevUid) {
      state.lineProfile = null;
      saveCachedLineProfile(null);
      profileChanged = true;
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
  } else {
    textEl.textContent = 'LINEログインすると作成・招待イベントの自動同期が使えます';
    loginBtn.classList.remove('hidden');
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
    const qIdx = rawState.indexOf('?');
    const queryStr = qIdx !== -1 ? rawState.slice(qIdx + 1) : rawState.replace(/^\/+/, '');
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

function renderInstantCacheForCurrentUrl() {
  const { id, ids, preview, view } = parseUrlParams();
  if (view === 'create') {
    openCreateView(false);
    return;
  }
  if (ids.length > 1) {
    const cachedBatch = loadBatchCache(ids);
    if (cachedBatch && cachedBatch.items.length > 1) {
      state.currentBatchIds = ids;
      state.batchGuestItems = cachedBatch.items;
      renderBatchGuestView(cachedBatch.items, cachedBatch.missing_ids || []);
    }
    return;
  }
  const targetId = ids.length === 1 ? ids[0] : id;
  if (targetId) {
    if (!preview) {
      const cachedEv = loadEventCache(targetId);
      if (cachedEv) {
        state.currentEventId = targetId;
        state.eventData = cachedEv;
        if (cachedEv.is_admin) {
          if (cachedEv.admin_key) state.currentAdminKey = cachedEv.admin_key;
          state.invitedHistory = Array.isArray(cachedEv.invited_memo) ? cachedEv.invited_memo : [];
          renderAdminView(cachedEv);
        } else {
          renderGuestView(cachedEv);
        }
      }
    }
    return;
  }
  const cachedDash = loadDashboardCache();
  if (cachedDash) {
    hideAllViews();
    setHeaderButtons('home');
    $('view-home').classList.remove('hidden');
    state.dashboardEvents = cachedDash.events;
    state.invitedEvents = cachedDash.invited_events;
    renderDashboardAll();
  }
}

async function routeFromCurrentUrl(seq = null) {
  const mySeq = seq !== null ? seq : ++state.routeSeq;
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

    // 1. キャッシュ済みプロフィール＆キャッシュ済み画面を0msで即描画
    const cachedProfile = loadCachedLineProfile();
    if (cachedProfile) {
      state.lineProfile = cachedProfile;
    }
    renderInstantCacheForCurrentUrl();

    // 2. LIFF初期化を待たずにGAS通信を即スタート（並列実行で待ち時間を半減）
    const routePromise = routeFromCurrentUrl();
    initLiffIfAvailable().then(async (profileChanged) => {
      if (profileChanged || state.lineNameSyncNeeded) {
        if (profileChanged) {
          clearDashboardCache();
          clearAllSessionCaches();
        }
        await routeFromCurrentUrl();
      }
    });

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
  on('btn-multi-guest-refresh', 'click', () => loadBatchEventsAndRender());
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

  on('btn-line-login', 'click', () => {
    if (state.liffReady && typeof liff !== 'undefined') {
      saveCachedLineProfile(null);
      clearDashboardCache();
      clearAllSessionCaches();
      if (liff.isLoggedIn && liff.isLoggedIn() && !isInLineClient() && liff.logout) {
        try { liff.logout(); } catch {}
      }
      liff.login({ redirectUri: window.location.href });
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

  on('create-form', 'submit', handleCreateSubmit);
  on('btn-batch-line-share', 'click', handleBatchLineShare);
  on('btn-batch-url-copy', 'click', () => {
    if (!state.lastCreated.length) return;
    copyToClipboard(buildBatchGuestUrl(state.lastCreated.map(e => e.id)), 'まとめ招待URLをコピーしました');
  });

  // ゲスト画面
  on('btn-guest-refresh', 'click', () => loadEventAndRender());
  on('guest-form', 'submit', handleGuestSubmit);

  // 幹事詳細画面
  on('btn-admin-refresh', 'click', () => loadEventAndRender());
  on('btn-admin-line-share', 'click', handleAdminInviteSend);
  on('btn-copy-guest-url', 'click', () => copyToClipboard(buildGuestUrl(state.currentEventId), '招待用URLをコピーしました'));
  on('btn-copy-admin-url', 'click', () => copyToClipboard(buildAdminUrl(state.currentEventId, state.currentAdminKey), '幹事用URLをコピーしました'));
  on('btn-open-guest-preview', 'click', () => {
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
    const msg = getCurrentNoticeMessage();
    if (!msg) return;
    const flexMsg = !state.confirmCustomEdited ? buildNoticeFlexMessage(getNoticeContext()) : null;
    openLineShare(msg, flexMsg);
  });

  on('btn-confirm-copy', 'click', () => {
    const msg = getCurrentNoticeMessage();
    if (msg) copyToClipboard(msg, '案内文をコピーしました');
  });

  // 詳細画面の日時編集
  on('btn-admin-add-date', 'click', () => {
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
  if (updateHistory) window.history.replaceState({}, '', getBaseUrl());
  hideAllViews();
  setHeaderButtons('home');
  $('view-home').classList.remove('hidden');

  const cached = loadDashboardCache() || buildLocalSeedDashboard();
  if (cached) {
    state.dashboardEvents = cached.events;
    state.invitedEvents = cached.invited_events;
    renderDashboardAll();
  }
  // 白幕ロードは一切出さず、常に裏側（ボタン表示のみ更新中）で最新化
  await loadDashboard(true, mySeq);
}

async function handleImportAdminUrl() {
  if (state.isSubmitting) return;
  const raw = ($('inp-import-admin-url')?.value || '').trim();
  if (!raw) { showToast('幹事用URLを貼り付けてください'); return; }

  let id = '';
  let key = '';
  try {
    const u = new URL(raw);
    id = u.searchParams.get('id') || '';
    key = u.searchParams.get('key') || '';
  } catch {
    const qIdx = raw.indexOf('?');
    if (qIdx !== -1) {
      const sub = new URLSearchParams(raw.slice(qIdx + 1));
      id = sub.get('id') || '';
      key = sub.get('key') || '';
    }
  }

  if (!id || !key) {
    showToast('URLに id と key が含まれていません（幹事用URLを貼ってください）');
    return;
  }

  state.isSubmitting = true;
  showLoading('幹事URLを確認中...');
  try {
    const res = await apiGet({ action: 'get_event', id, key, ...getLineSyncFields() });
    if (!res.ok || !res.is_admin) {
      alert('このURLでは幹事権限を確認できませんでした（削除済みかURLが誤っています）。');
      return;
    }
    markLineNameSynced();
    addMyEventHistory({ ...res.event, admin_key: key });
    clearDashboardCache();
    $('inp-import-admin-url').value = '';
    showToast(`「${res.event.title}」を一覧に追加しました`);
    await loadDashboard();
  } catch (err) {
    alert('取り込みエラー: ' + err.message);
  } finally {
    state.isSubmitting = false;
    hideLoading();
  }
}

async function fetchDashboardWithFallback(bodyObj) {
  const slimLocal = (bodyObj.local_items || []).slice(0, 15);
  const slimInvited = (bodyObj.invited_ids || []).slice(0, 15);
  const slimRespMap = getScopedResponseMap(slimInvited);
  const compactPayload = JSON.stringify({
    line_uid: bodyObj.line_uid,
    line_name: bodyObj.line_name || '',
    sync_line_name: bodyObj.sync_line_name || false,
    local_items: slimLocal,
    invited_ids: slimInvited,
    my_response_map: slimRespMap
  });

  // URL長が安全な場合は高速なGETを優先し、長い場合や失敗時はPOSTにフォールバック
  if (compactPayload.length <= 1600) {
    try {
      const getRes = await apiGet({
        action: 'list_admin_dashboard',
        payload: compactPayload
      });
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
  const invitedIds = loadInvitedEventIds();
  const myResponseMap = loadMyResponseMap();

  if (!state.lineProfile && localItems.length === 0 && invitedIds.length === 0 && Object.keys(myResponseMap).length === 0) {
    state.dashboardEvents = [];
    state.invitedEvents = [];
    state.selectedDashIds.clear();
    clearDashboardCache();
    renderDashboardAll();
    return;
  }

  const refreshBtn = $('btn-home-refresh');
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
    markLineNameSynced();

    if (Array.isArray(res.missing_ids) && res.missing_ids.length > 0) {
      const missingSet = new Set(res.missing_ids);
      saveLocalMyEvents(localEvents.filter(e => !missingSet.has(e.id)));
    }
    if (Array.isArray(res.missing_invited_ids) && res.missing_invited_ids.length > 0) {
      const missingInvSet = new Set(res.missing_invited_ids);
      saveInvitedEventIds(invitedIds.filter(id => !missingInvSet.has(id)));
    }

    if (mySeq !== state.routeSeq) return;
    state.dashboardEvents = Array.isArray(res.events) ? res.events : [];
    state.invitedEvents = Array.isArray(res.invited_events) ? res.invited_events : [];
    saveDashboardCache(state.dashboardEvents, state.invitedEvents);

    const validIdSet = new Set(state.dashboardEvents.map(e => e.id));
    Array.from(state.selectedDashIds).forEach(id => {
      if (!validIdSet.has(id)) state.selectedDashIds.delete(id);
    });

    renderDashboardAll();
  } catch (err) {
    if (errBanner && errText) {
      errText.textContent = `詳細：${err.message}`;
      errBanner.classList.remove('hidden');
    }
    renderDashboardAll();
  } finally {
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
    renderAdminDashboardList();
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
  tbody.innerHTML = '';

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
          <a href="${guestUrl}" class="btn btn-primary btn-sm">${ev.my_answers ? '確認・変更' : '回答する'}</a>
          <button type="button" class="btn btn-secondary btn-sm btn-inv-hide">非表示</button>
        </div>
      </td>
    `;

    tr.querySelector('a.btn-primary').addEventListener('click', (e) => {
      e.preventDefault();
      navigateToUrl(guestUrl);
    });
    tr.querySelector('.btn-inv-hide').addEventListener('click', () => {
      removeInvitedEventHistory(ev.id);
      saveDashboardCache(state.dashboardEvents, state.invitedEvents);
      renderDashboardAll();
      showToast('招待一覧から非表示にしました');
    });

    tbody.appendChild(tr);
  });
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
  tbody.innerHTML = '';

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
      countHtml = `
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
          <a href="${adminUrl}" class="btn btn-primary btn-sm">詳細</a>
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

    tbody.appendChild(tr);
  });

  updateDashBatchBar();
}

/* =====================================================
   ビュー1：イベント新規作成画面
===================================================== */
function openCreateView(updateHistory = false) {
  state.currentEventId = null;
  state.currentAdminKey = null;
  state.currentBatchIds = [];
  if (updateHistory) window.history.replaceState({}, '', `${getBaseUrl()}?view=create`);

  hideAllViews();
  setHeaderButtons('create');
  $('view-create').classList.remove('hidden');
  $('create-result').classList.add('hidden');
  $('create-form').reset();
  $('ev-capacity').value = '4';
  $('ev-auto-close').checked = true;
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

function bindDatePickerToRow(rowEl) {
  const hiddenInp = rowEl.querySelector('.inp-date');
  const btn = rowEl.querySelector('.date-picker-btn');
  const textSpan = rowEl.querySelector('.date-picker-text');
  btn.addEventListener('click', () => {
    openCalendarSingle(hiddenInp.value, (pickedStr) => {
      hiddenInp.value = pickedStr;
      textSpan.textContent = formatDateButtonLabel(pickedStr);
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
  const capacity = Number($('ev-capacity').value) || 4;
  const autoClose = $('ev-auto-close').checked;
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

  const submitBtn = $('btn-create-submit');
  state.isSubmitting = true;
  if (submitBtn) submitBtn.disabled = true;
  showLoading('イベントを作成中...');

  try {
    const res = await apiPost({
      action: 'create_events',
      admin_line_id: state.lineProfile?.userId || '',
      admin_name: state.lineProfile?.displayName || '',
      events: eventsPayload
    });
    if (!res.ok) throw new Error(res.error || '作成に失敗しました');

    locationsToSave.forEach(loc => saveLocationToHistory(loc));
    state.lastCreated = (res.created || []).map(ev => ({ ...ev, _sentLog: [] }));
    state.lastCreated.forEach(ev => addMyEventHistory(ev));
    clearDashboardCache();

    renderCreatedResults(state.lastCreated);
    showToast(`${state.lastCreated.length}件のイベントを作成しました`);
    $('create-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    alert('作成エラー: ' + err.message);
  } finally {
    state.isSubmitting = false;
    if (submitBtn) submitBtn.disabled = false;
    hideLoading();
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
        <a href="${adminUrl}" class="btn btn-primary btn-sm">詳細を開く</a>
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
    state.lastCreated.forEach(ev => { ev._sentLog.unshift({ sent_at: nowIso }); });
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

  state.deletingEventIds.add(eventId);
  state.routeSeq++;

  // 楽観的UI更新：確認OKの瞬間に一覧から消し、白幕ロードなしで即時遷移
  removeMyEventHistory(eventId);
  clearEventCache(eventId);
  saveDashboardCache(state.dashboardEvents, state.invitedEvents);
  showToast('イベントを削除しました');

  if (redirectAfter) {
    window.history.replaceState({}, '', getBaseUrl());
    state.currentEventId = null;
    state.currentAdminKey = null;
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
  } catch (err) {
    alert('削除エラー（再読み込みして確認してください）: ' + err.message);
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
  if (!dashEv) {
    const localEv = loadLocalMyEvents().find(e => e.id === evId);
    if (localEv) {
      dashEv = Object.assign({}, localEv, {
        is_closed: false,
        auto_close: true,
        note: '',
        counts: {},
        date_members: {},
        total_respondents: 0,
        invited_count: 0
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
    _isPreviewStub: true
  };
}

async function loadEventAndRender(forceSpinner = false, seq = null) {
  const mySeq = seq !== null ? seq : state.routeSeq;
  // キャッシュまたはダッシュボードのメモリデータがあれば0msで即表示し、裏で最新化
  const cached = !state.forcePreview ? loadEventCache(state.currentEventId) : null;
  const stub = !cached ? buildSyntheticPayloadFromDashboard(state.currentEventId) : null;
  const instantData = cached || stub;
  const useSilent = Boolean(instantData) && !forceSpinner;

  if (instantData) {
    state.eventData = instantData;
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
    const params = { action: 'get_event', id: state.currentEventId, ...getLineSyncFields() };
    if (state.currentAdminKey) params.key = state.currentAdminKey;
    if (state.forcePreview) params.preview = '1';

    const myRid = getMyResponseId(state.currentEventId);
    if (myRid) params.my_rid = myRid;

    const res = await apiGet(params);
    if (!res.ok) {
      if (!useSilent) showErrorView(res.error || 'イベントの読み込みに失敗しました。');
      else showToast(res.error || '最新情報の取得に失敗しました');
      return;
    }
    if (mySeq !== state.routeSeq) return;
    markLineNameSynced();

    state.eventData = res;
    if (!state.forcePreview) saveEventCache(state.currentEventId, res);

    if (res.is_admin) {
      if (res.admin_key) state.currentAdminKey = res.admin_key;
      state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
      renderAdminView(res);
    } else {
      if (!state.forcePreview) addInvitedEventHistory(res.event.id);
      renderGuestView(res);
    }
  } catch (err) {
    if (!useSilent) {
      showErrorView('サーバーと通信できませんでした: ' + err.message);
    }
  } finally {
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

/* =====================================================
   ビュー2B：複数イベントまとめ招待・一括回答画面（ゲスト用）
===================================================== */
async function fetchBatchEventsWithFallback(bodyObj) {
  const serialized = JSON.stringify(bodyObj);
  if (serialized.length <= 1600) {
    try {
      const getRes = await apiGet({
        action: 'get_events_batch',
        payload: serialized
      });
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
    markLineNameSynced();

    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
      if (!useSilent) {
        showErrorView('招待されたイベントが見つかりませんでした（削除されたか、開催から7日経過し自動削除されました）。');
      }
      return;
    }

    if (items.length === 1) {
      state.currentBatchIds = [];
      state.currentEventId = items[0].event.id;
      await loadEventAndRender(false, mySeq);
      return;
    }

    saveBatchCache(state.currentBatchIds, res);
    state.batchGuestItems = items;
    addInvitedEventHistoryBulk(items.map(it => it.event.id));
    renderBatchGuestView(items, res.missing_ids || []);
  } catch (err) {
    if (!useSilent) {
      showErrorView('イベント情報の読み込みに失敗しました: ' + err.message);
    }
  } finally {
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

function renderBatchGuestView(items, missingIds) {
  hideAllViews();
  setHeaderButtons('guest');
  $('view-guest-multi').classList.remove('hidden');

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

  // 共通の名前欄（既回答名 > LINE最新名 > ローカル記憶名）
  const existingAnsweredName = items.find(it => it.my_response?.name)?.my_response?.name || '';
  const nameInput = $('multi-guest-name');
  if (existingAnsweredName) {
    nameInput.value = existingAnsweredName;
  } else if (!nameInput.value.trim()) {
    nameInput.value =
      state.lineProfile?.displayName ||
      localStorage.getItem(STORAGE_GUEST_NAME) ||
      '';
  }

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
        <a href="${getBaseUrl()}?id=${encodeURIComponent(ev.id)}" class="btn-text-muted" style="margin:0;font-size:0.82rem;">個別画面</a>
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
          <a href="${gcalUrl}" target="_blank" rel="noopener" class="btn btn-gcal btn-sm btn-open-gcal">Googleカレンダーに登録${okDates.length > 1 ? ' (' + escapeHtml(formatDateOnly(d.date)) + ')' : ''}</a>
          <button type="button" class="btn btn-secondary btn-sm btn-dl-ics">iPhoneカレンダー (.ics)</button>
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

  const submitBtn = $('btn-multi-guest-submit');
  if (submitBtn) {
    const allClosed = items.every(it => it.event.is_closed);
    submitBtn.disabled = allClosed;
    submitBtn.textContent = allClosed
      ? 'すべてのイベントが受付終了しています'
      : '選択した回答をまとめて送信する';
  }
}

async function handleBatchGuestSubmit() {
  if (state.isSubmitting) return;
  const name = ($('multi-guest-name')?.value || '').trim();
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

    itemsToSend.push({
      event_id: ev.id,
      answers: ans,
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
  state.isSubmitting = true;
  state.routeSeq++;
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
      batch_ids: state.currentBatchIds,
      my_response_map: getScopedResponseMap(state.currentBatchIds),
      items: itemsToSend
    });

    if (res.response_ids) {
      setMyResponseIdsBulk(res.response_ids);
    }
    itemsToSend.forEach(it => clearEventCache(it.event_id));
    localStorage.setItem(STORAGE_GUEST_NAME, name);
    clearDashboardCache();

    const failed = (res.results || []).filter(r => !r.ok);
    if (!res.ok) {
      alert(res.error || '送信に失敗しました');
    } else if (failed.length > 0) {
      alert(`${res.success_count}件の回答を送信しました。\n※以下は送信できませんでした：\n` + failed.map(f => `・${f.title || f.event_id}：${f.error}`).join('\n'));
    } else {
      showToast(`${res.success_count}件の回答を送信しました！`);
    }

    if (res.batch_data && Array.isArray(res.batch_data.items) && res.batch_data.items.length > 1) {
      saveBatchCache(state.currentBatchIds, res.batch_data);
      state.batchGuestItems = res.batch_data.items;
      renderBatchGuestView(res.batch_data.items, res.batch_data.missing_ids || []);
    } else {
      await loadBatchEventsAndRender();
    }
  } catch (err) {
    alert('送信エラー: ' + err.message);
  } finally {
    state.isSubmitting = false;
    const btnNow = $('btn-multi-guest-submit');
    if (btnNow) {
      btnNow.disabled = false;
      btnNow.textContent = '選択した回答をまとめて送信する';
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

function renderGuestView(data) {
  hideAllViews();
  setHeaderButtons('guest');
  $('view-guest').classList.remove('hidden');

  const backAdminBtn = $('btn-guest-back-admin');
  if (backAdminBtn) {
    backAdminBtn.classList.toggle('hidden', !state.forcePreview);
  }

  const { event: ev, counts, my_response: myRes } = data;
  const dates = Array.isArray(ev.dates) ? ev.dates : [];

  $('guest-title').textContent = ev.title;
  renderEventMeta($('guest-meta'), $('guest-note-box'), ev);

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

  renderGuestCalendarCard(ev, myRes);

  state.guestAnswers = {};
  if (myRes) {
    $('guest-name').value = myRes.name;
    $('guest-condition-memo').value = myRes.condition_memo || '';
    state.guestAnswers = { ...(myRes.answers || {}) };
    $('guest-form-title').textContent = '回答を変更する';
    $('btn-guest-submit').textContent = '回答を更新する';
    $('guest-saved-hint').classList.remove('hidden');
  } else {
    const autoName = state.lineProfile?.displayName || localStorage.getItem(STORAGE_GUEST_NAME) || '';
    $('guest-name').value = autoName;
    $('guest-condition-memo').value = '';
    $('guest-form-title').textContent = '出欠を回答する';
    $('btn-guest-submit').textContent = '回答を送信する';
    $('guest-saved-hint').classList.add('hidden');
  }

  const closedBanner = $('guest-closed-banner');
  if (ev.is_closed) {
    closedBanner.textContent = 'このイベントは幹事によって受付が締め切られています。';
    closedBanner.className = 'banner banner-closed';
    closedBanner.classList.remove('hidden');
    $('btn-guest-submit').disabled = true;
  } else {
    closedBanner.classList.add('hidden');
    $('btn-guest-submit').disabled = false;
  }

  renderGuestChoiceInputs(ev, counts, myRes);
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
      ? `<div class="multi-day-head"><span class="multi-day-label">${escapeHtml(formatDateLabel(d.date, d.time))}</span>${isFullLocked ? '<span class="badge badge-full">満員（キャンセル待ち可）</span>' : ''}</div>`
      : `<label>参加可否 <span class="req">必須</span>${isFullLocked ? ' <span class="badge badge-full">現在満員・保留でキャンセル待ち</span>' : ''}</label>`;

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
  const name = $('guest-name').value.trim();
  const conditionMemo = $('guest-condition-memo').value.trim();

  if (!name) { showToast('名前を入力してください'); return; }
  for (const d of (ev.dates || [])) {
    if (!state.guestAnswers[d.id]) { showToast('すべての日程で ◯ / △ / ✕ を選択してください'); return; }
  }

  const hasOk = Object.values(state.guestAnswers).includes('ok');
  const submitBtn = $('btn-guest-submit');
  state.isSubmitting = true;
  state.routeSeq++;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = '送信中...';
  }

  try {
    const existingRid = getMyResponseId(ev.id);
    const res = await apiPost({
      action: 'submit_response',
      event_id: ev.id,
      name,
      answers: state.guestAnswers,
      condition_memo: conditionMemo,
      response_id: existingRid,
      line_user_id: state.lineProfile?.userId || '',
      line_display_name: state.lineProfile?.displayName || ''
    });

    if (!res.ok) {
      alert(res.error || '送信に失敗しました');
      await loadEventAndRender();
      return;
    }

    localStorage.setItem(STORAGE_GUEST_NAME, name);
    setMyResponseId(ev.id, res.response_id);
    if (!state.forcePreview) addInvitedEventHistory(ev.id);
    clearDashboardCache();
    showToast('回答を送信しました！');
    if (res.event && res.counts && res.my_response) {
      state.eventData = res;
      if (!state.forcePreview) saveEventCache(ev.id, res);
      renderGuestView(res);
    } else {
      await loadEventAndRender();
    }

    if (hasOk) {
      const calCard = $('guest-calendar-card');
      if (calCard && !calCard.classList.contains('hidden')) {
        calCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  } catch (err) {
    alert('送信エラー: ' + err.message);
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
function renderAdminView(data) {
  hideAllViews();
  setHeaderButtons('admin');
  $('view-admin').classList.remove('hidden');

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

  $('toggle-manual-close').checked = Boolean(ev.is_closed);
  $('admin-edit-title').value = ev.title;
  $('admin-edit-capacity').value = ev.capacity;
  $('admin-edit-location').value = ev.location;
  if ($('admin-edit-fee')) $('admin-edit-fee').value = ev.fee || '';
  $('admin-edit-auto-close').checked = Boolean(ev.auto_close);
  $('admin-edit-note').value = ev.note;

  renderInviteStatus();
  renderAdminEditDates(ev);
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
    clearDashboardCache();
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

  bindDatePickerToRow(div);
  bindTimeSelectEvents(div);

  if (isMulti) {
    div.querySelector('.btn-remove-row').addEventListener('click', () => {
      if (container.children.length <= 1) { showToast('候補日は最低1件必要です'); return; }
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
        const row = document.createElement('div');
        row.className = 'resp-row';
        row.innerHTML = `
          <div>
            <div class="resp-name">${escapeHtml(r.name)}</div>
            ${r.condition_memo ? `<div class="resp-memo">条件メモ：${escapeHtml(r.condition_memo)}</div>` : ''}
            <div class="resp-time">更新：${escapeHtml(formatShortTimestamp(r.updated_at))}</div>
          </div>
          <button type="button" class="btn-text-danger btn-del-resp">削除</button>
        `;
        row.querySelector('.btn-del-resp').addEventListener('click', () => handleDeleteResponse(r));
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
      return `
        <tr>
          <td><strong>${escapeHtml(r.name)}</strong><div class="resp-time">${escapeHtml(formatShortTimestamp(r.updated_at))}</div></td>
          ${cells}
          <td style="text-align:left;min-width:120px;">${escapeHtml(r.condition_memo || '-')}</td>
          <td><button type="button" class="btn-text-danger btn-del-matrix" data-idx="${idx}">削除</button></td>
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
  if (!confirm(`「${resp.name}」さんの回答を削除しますか？`)) return;

  state.isSubmitting = true;
  state.routeSeq++;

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
      saveEventCache(state.currentEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses);
    renderAdminView(state.eventData);
  }
  showToast('回答を削除しました');

  try {
    const res = await apiPost({
      action: 'admin_delete_response',
      event_id: state.currentEventId,
      admin_key: state.currentAdminKey,
      line_user_id: state.lineProfile?.userId || '',
      response_id: resp.response_id
    });
    if (!res.ok) throw new Error(res.error || '削除に失敗しました');
    if (res.is_admin && res.event) {
      state.eventData = res;
      saveEventCache(state.currentEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
      renderAdminView(res);
    }
  } catch (err) {
    alert('削除エラー（再読み込みして確認してください）: ' + err.message);
  } finally {
    state.isSubmitting = false;
  }
}

/* =====================================================
   イベント編集保存（日時・候補日・セット料金含む）＆締切スイッチ
===================================================== */
async function handleManualCloseToggle() {
  if (state.isSubmitting) return;
  const toggleEl = $('toggle-manual-close');
  const isClosed = toggleEl.checked;
  const prevClosed = state.eventData?.event?.is_closed ?? !isClosed;

  state.isSubmitting = true;
  state.routeSeq++;
  toggleEl.disabled = true;

  // 楽観的UI更新：押した瞬間にバッジとキャッシュを即反映（白幕ロードなし）
  if (state.eventData && state.eventData.event) {
    state.eventData.event.is_closed = isClosed;
    if (!state.eventData._isPreviewStub) {
      saveEventCache(state.currentEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses || []);
    renderAdminView(state.eventData);
  }
  showToast(isClosed ? '受付を締め切りました' : '受付を再開しました');

  try {
    const res = await apiPost({
      action: 'admin_update',
      event_id: state.currentEventId,
      admin_key: state.currentAdminKey,
      line_user_id: state.lineProfile?.userId || '',
      return_full: true,
      updates: { is_closed: isClosed }
    });
    if (!res.ok) throw new Error(res.error);
    if (res.is_admin && res.event) {
      state.eventData = res;
      saveEventCache(state.currentEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
      renderAdminView(res);
    }
  } catch (err) {
    toggleEl.checked = prevClosed;
    if (state.eventData && state.eventData.event) {
      state.eventData.event.is_closed = prevClosed;
      renderAdminView(state.eventData);
    }
    alert('更新エラー: ' + err.message);
  } finally {
    state.isSubmitting = false;
    toggleEl.disabled = false;
  }
}

async function handleAdminSaveSettings() {
  if (state.isSubmitting) return;
  const title = $('admin-edit-title').value.trim();
  const capacity = Number($('admin-edit-capacity').value) || 4;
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
  state.isSubmitting = true;
  state.routeSeq++;
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中...';
  }

  // 楽観的UI更新：即座に画面上の表示とキャッシュを更新（白幕ロードなし）
  if (state.eventData && state.eventData.event) {
    const optimisticDates = editedDates.map((d, i) => ({
      id: d.id || ('d' + (i + 1)),
      date: d.date,
      time: d.time
    }));
    Object.assign(state.eventData.event, {
      title,
      capacity,
      location,
      fee,
      auto_close: autoClose,
      note,
      dates: optimisticDates
    });
    if (!state.eventData._isPreviewStub) {
      saveEventCache(state.currentEventId, state.eventData);
    }
    upsertEventInDashboardCache(state.eventData.event, state.eventData.responses || []);
    renderAdminView(state.eventData);
  }
  if (location) saveLocationToHistory(location);
  showToast('編集内容を保存しました');

  try {
    const res = await apiPost({
      action: 'admin_update',
      event_id: state.currentEventId,
      admin_key: state.currentAdminKey,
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
      state.eventData = res;
      saveEventCache(state.currentEventId, res);
      upsertEventInDashboardCache(res.event, res.responses || []);
      state.invitedHistory = Array.isArray(res.invited_memo) ? res.invited_memo : [];
      renderAdminView(res);
    }
  } catch (err) {
    alert('保存エラー（再読み込みして確認してください）: ' + err.message);
  } finally {
    state.isSubmitting = false;
    const btnNow = $('btn-admin-save-settings');
    if (btnNow) {
      btnNow.disabled = false;
      btnNow.textContent = '編集内容を保存';
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
