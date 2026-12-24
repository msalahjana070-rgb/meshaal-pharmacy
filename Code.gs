/**
 * صيدليات دكتور هاني مشعل — خادم الربط المجاني عبر Google Sheets + Apps Script
 * طريقة التفعيل (دقيقة واحدة):
 * 1) افتح شيت قاعدة البيانات في Google Sheets
 * 2) Extensions -> Apps Script
 * 3) امسح الكود الموجود والصق هذا الملف بالكامل ثم احفظ (Ctrl+S)
 * 4) Deploy -> New deployment -> Web app
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5) انسخ رابط Web App الناتج والصقه داخل زر "وضع محلي • اضغط للربط" في الكاشير أو تطبيق المدير.
 */

const SHEET_STATE_NAME = 'sync_state';
const SHEET_LOG_NAME = 'audit_log';

function getOrCreateSheet(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers && headers.length) sh.appendRow(headers);
  }
  return sh;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = getOrCreateSheet(ss, SHEET_STATE_NAME, ['key', 'updated_at_ms', 'updated_by', 'payload']);
    const data = sh.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === 'meshaal_contract_v1') {
        return jsonResponse({
          ok: true,
          contract: 'meshaal_contract_v1',
          updated_at_ms: Number(data[i][1]) || 0,
          updated_by: String(data[i][2] || ''),
          payload: String(data[i][3] || '')
        });
      }
    }
    return jsonResponse({ ok: true, contract: 'meshaal_contract_v1', updated_at_ms: 0, payload: '' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.contract !== 'meshaal_contract_v1' || typeof body.payload !== 'string') {
      return jsonResponse({ ok: false, error: 'Invalid contract payload' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = getOrCreateSheet(ss, SHEET_STATE_NAME, ['key', 'updated_at_ms', 'updated_by', 'payload']);
    const ts = Number(body.updated_at_ms) || Date.now();
    const by = String(body.updated_by || 'web');

    const rows = sh.getDataRange().getValues();
    let foundRow = -1;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][0] === 'meshaal_contract_v1') { foundRow = i + 1; break; }
    }
    if (foundRow > 0) {
      sh.getRange(foundRow, 2, 1, 3).setValues([[ts, by, body.payload]]);
    } else {
      sh.appendRow(['meshaal_contract_v1', ts, by, body.payload]);
    }

    const logSh = getOrCreateSheet(ss, SHEET_LOG_NAME, ['timestamp', 'updated_by', 'size_bytes']);
    logSh.appendRow([new Date(ts).toISOString(), by, body.payload.length]);

    return jsonResponse({ ok: true, updated_at_ms: ts });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}
