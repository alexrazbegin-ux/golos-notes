/**
 * Голос — облачная синхронизация заметок через Google Таблицу.
 *
 * Как подключить (1 раз, ~1 минута):
 * 1. Откройте вашу таблицу «Голос — заметки (Синхронизация)».
 * 2. Меню: Расширения → Apps Script.
 * 3. Вставьте этот код вместо содержимого файла Code.gs.
 * 4. Задайте свой секретный ключ в SYNC_TOKEN (или скопируйте уже готовый код из приложения «Голос»!).
 * 5. Нажмите «Начать развертывание» → «Новое развертывание» → тип «Веб-приложение»:
 *    - Выполнять от имени: Я (Me)
 *    - У кого есть доступ: Все (Anyone)
 * 6. Скопируйте полученный URL (https://script.google.com/macros/s/.../exec)
 *    и вставьте его вместе с токеном в приложении «Голос» → «Облако».
 */

const SHEET_NAME = 'Notes';
const SYNC_TOKEN = 'CHANGE_ME_TO_YOUR_SECRET_TOKEN';
const HEADERS = [
  'id',
  'title',
  'text',
  'tags',
  'pinned',
  'isVoiceOnly',
  'duration',
  'source',
  'createdAt',
  'updatedAt',
  'deleted'
];

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function readAllNotes_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = String(r[0] || '').trim();
    if (!id) continue;
    let tags = [];
    if (r[3]) {
      try {
        const parsed = JSON.parse(String(r[3]));
        tags = Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        tags = String(r[3]).split(',').map((t) => t.trim()).filter(Boolean);
      }
    }
    out.push({
      id,
      title: String(r[1] || ''),
      text: String(r[2] || ''),
      tags,
      pinned: r[4] === true || String(r[4]).toLowerCase() === 'true',
      isVoiceOnly: r[5] === true || String(r[5]).toLowerCase() === 'true',
      duration: Number(r[6] || 0) || 0,
      source: r[7] ? String(r[7]) : null,
      createdAt: r[8] ? new Date(r[8]).toISOString() : new Date().toISOString(),
      updatedAt: r[9] ? new Date(r[9]).toISOString() : (r[8] ? new Date(r[8]).toISOString() : new Date().toISOString()),
      deleted: r[10] === true || String(r[10]).toLowerCase() === 'true'
    });
  }
  return out;
}

function safeCell_(val) {
  const s = String(val || '');
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function writeAllNotes_(sheet, notes) {
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, HEADERS.length).clearContent();
  }
  if (!notes.length) return;
  const rows = notes.map((n) => [
    String(n.id),
    safeCell_(n.title),
    safeCell_(n.text),
    JSON.stringify(Array.isArray(n.tags) ? n.tags : []),
    Boolean(n.pinned),
    Boolean(n.isVoiceOnly),
    Number(n.duration || 0) || 0,
    n.source ? safeCell_(n.source) : '',
    String(n.createdAt || new Date().toISOString()),
    String(n.updatedAt || n.createdAt || new Date().toISOString()),
    Boolean(n.deleted)
  ]);
  sheet.getRange(2, 1, rows.length, HEADERS.length).setValues(rows);
}

function mergeNotes_(serverNotes, clientNotes) {
  const map = {};
  const putIfNewer = (n) => {
    if (!n || !n.id) return;
    const id = String(n.id);
    const existing = map[id];
    const incomingTs = Date.parse(n.updatedAt || n.createdAt || 0) || 0;
    const existingTs = existing ? (Date.parse(existing.updatedAt || existing.createdAt || 0) || 0) : -1;
    if (!existing || incomingTs >= existingTs) {
      map[id] = {
        id,
        title: String(n.title || ''),
        text: String(n.text || ''),
        tags: Array.isArray(n.tags) ? n.tags : [],
        pinned: Boolean(n.pinned),
        isVoiceOnly: Boolean(n.isVoiceOnly),
        duration: Number(n.duration || 0) || 0,
        source: n.source ? String(n.source) : null,
        createdAt: String(n.createdAt || new Date().toISOString()),
        updatedAt: String(n.updatedAt || n.createdAt || new Date().toISOString()),
        deleted: Boolean(n.deleted)
      };
    }
  };
  serverNotes.forEach(putIfNewer);
  clientNotes.forEach(putIfNewer);
  return Object.values(map).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}

function authorize_(token) {
  return Boolean(SYNC_TOKEN && SYNC_TOKEN !== 'CHANGE_ME_TO_YOUR_SECRET_TOKEN' && token === SYNC_TOKEN);
}

function doGet(e) {
  const token = (e && e.parameter && e.parameter.token) || '';
  if (!authorize_(token)) {
    return jsonResponse_({ ok: false, error: 'unauthorized' });
  }
  const sheet = getSheet_();
  return jsonResponse_({
    ok: true,
    notes: readAllNotes_(sheet),
    syncedAt: new Date().toISOString()
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);
    if (!authorize_(body.token)) {
      return jsonResponse_({ ok: false, error: 'unauthorized' });
    }
    const sheet = getSheet_();
    const serverNotes = readAllNotes_(sheet);
    const clientNotes = Array.isArray(body.notes) ? body.notes : [];
    const merged = mergeNotes_(serverNotes, clientNotes);
    writeAllNotes_(sheet, merged);
    return jsonResponse_({
      ok: true,
      notes: merged,
      syncedAt: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
