/*
 * SoLiT Google Apps Script
 * 현재 Apps Script의 Code.gs 전체를 이 파일 내용으로 교체하세요.
 * 기존 visitors / scroll_events / tab_final 탭은 원본 기록용으로 유지하고,
 * visitor_summary 탭에는 visitor id별 요약을 한 행씩 기록합니다.
 */

var SHEET_URL = 'https://docs.google.com/spreadsheets/d/1TRTNBsBKSnvS3Lu5Jx3jX8NSp-csdu1TdbNqiE8EEBU/edit';

// visitor_summary 탭의 1행 제목입니다. 탭이 없으면 자동 생성됩니다.
var VISITOR_SUMMARY_HEADERS = [
  'id', 'first_seen', 'last_seen',
  'homepage_visit_count', 'app_visit_count',
  'signup_page_viewed', 'signup_page_viewed_at',
  'demo_page_viewed', 'demo_page_viewed_at', 'demo_started_count',
  'demo_problem_started_count', 'demo_answer_generated_count',
  'demo_problem_completed_count', 'demo_completed_count',
  'release_alert_click_count', 'pricing_start_click_count',
  'pricing_interest_click_count', 'pricing_interest_signup_count',
  'launch_alert_signup_count', 'teacher_signup_view_count',
  'teacher_signup_submitted_count', 'teacher_signup_confirmed_count',
  'max_home_scroll_percent', 'max_app_scroll_percent',
  'first_utm', 'last_utm', 'first_referrer', 'last_referrer', 'last_device'
];

function doGet(e) {
  var action = e.parameter.action || '';
  var tableName = e.parameter.table || '';
  var db;
  var table;
  var result;

  try {
    db = SpreadsheetApp.openByUrl(SHEET_URL);
    table = tableName ? db.getSheetByName(tableName) : null;

    if (action !== 'read' && action !== 'insert' && action !== 'update' && action !== 'delete') {
      result = { success: false, error: 'Unknown action.' };
    } else if (!table) {
      result = { success: false, error: 'Sheet not found: ' + tableName };
    } else if (action === 'read') {
      result = Read(e, table);
    } else if (action === 'insert') {
      result = Insert(e, table, db);
    } else if (action === 'update') {
      result = Update(e, table);
    } else {
      result = Delete(e, table);
    }
  } catch (error) {
    result = { success: false, error: error.message };
  }

  return response().jsonp(e, result);
}

function Read(request, table) {
  var requestId = request.parameter.id || '';
  return { success: true, data: _read(table, requestId) };
}

function Insert(request, table, db) {
  var data;
  try {
    data = JSON.parse(request.parameter.data || '{}');
    var headers = table.getRange(1, 1, 1, table.getLastColumn()).getValues()[0];
    table.appendRow(prepareRow(data, headers));

    // 원본 로그 저장은 그대로 두고, 요약 탭은 id를 기준으로 갱신합니다.
    if (['visitors', 'scroll_events', 'tab_final'].indexOf(table.getName()) !== -1) {
      try {
        upsertVisitorSummary_(db, table.getName(), data);
      } catch (summaryError) {
        console.error('visitor_summary update failed: ' + summaryError.message);
      }
    }
    return { success: true, data: data };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function Update(request, table) {
  var requestId = String(request.parameter.id || '');
  var data;
  try {
    data = JSON.parse(request.parameter.data || '{}');
    var current = _read(table, requestId);
    if (!current) return { success: false, error: 'Row not found.' };

    var headers = table.getRange(1, 1, 1, table.getLastColumn()).getValues()[0];
    headers.forEach(function (key, index) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        table.getRange(current.row, index + 1).setValue(data[key]);
      }
    });
    return { success: true, data: data };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function Delete(request, table) {
  var requestId = String(request.parameter.id || '');
  var current = _read(table, requestId);
  if (!current) return { success: false, error: 'Row not found.' };
  table.deleteRow(current.row);
  return { success: true, data: current };
}

function response() {
  return {
    json: function (data) {
      return ContentService.createTextOutput(JSON.stringify(data))
        .setMimeType(ContentService.MimeType.JSON);
    },
    jsonp: function (request, data) {
      var callback = request.parameter.callback || '';
      if (!callback) return this.json(data);
      if (!/^[A-Za-z_$][0-9A-Za-z_$]*(\.[A-Za-z_$][0-9A-Za-z_$]*)*$/.test(callback)) {
        return this.json({ success: false, error: 'Invalid JSONP callback.' });
      }
      return ContentService.createTextOutput(callback + '(' + JSON.stringify(data) + ');')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
  };
}

function _read(sheet, id) {
  var values = sheet.getDataRange().getValues();
  if (!values.length) return id ? null : [];
  var headers = values.shift();
  var rows = values.map(function (row, index) {
    var record = {};
    headers.forEach(function (key, column) { record[key] = row[column]; });
    record.row = index + 2;
    return record;
  });
  if (!id) return rows;
  var match = rows.find(function (record) { return String(record.id) === String(id); });
  return match || null;
}

function prepareRow(data, headers) {
  return headers.map(function (key) {
    return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : '';
  });
}

function ensureVisitorSummarySheet_(db) {
  var sheet = db.getSheetByName('visitor_summary');
  if (!sheet) sheet = db.insertSheet('visitor_summary');
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, VISITOR_SUMMARY_HEADERS.length).setValues([VISITOR_SUMMARY_HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function emptyVisitorSummaryRow_(id) {
  var row = {};
  VISITOR_SUMMARY_HEADERS.forEach(function (key) { row[key] = ''; });
  row.id = String(id);
  [
    'homepage_visit_count', 'app_visit_count', 'demo_started_count',
    'demo_problem_started_count', 'demo_answer_generated_count',
    'demo_problem_completed_count', 'demo_completed_count',
    'release_alert_click_count', 'pricing_start_click_count',
    'pricing_interest_click_count', 'pricing_interest_signup_count',
    'launch_alert_signup_count', 'teacher_signup_view_count',
    'teacher_signup_submitted_count', 'teacher_signup_confirmed_count',
    'max_home_scroll_percent', 'max_app_scroll_percent'
  ].forEach(function (key) { row[key] = 0; });
  return row;
}

function incrementVisitorMetric_(row, key) {
  row[key] = (Number(row[key]) || 0) + 1;
}

function markVisitorMilestone_(row, key, timestampKey, timestamp) {
  row[key] = true;
  if (timestamp && !row[timestampKey]) row[timestampKey] = timestamp;
}

function timestampValue_(value) {
  if (!value) return 0;
  var parsed = new Date(value).getTime();
  return isNaN(parsed) ? 0 : parsed;
}

function applyVisitorRecord_(row, sourceTable, data) {
  var timestamp = data.time_stamp || new Date().toISOString();
  var currentTime = timestampValue_(timestamp);
  if (!row.first_seen || (currentTime && currentTime < timestampValue_(row.first_seen))) row.first_seen = timestamp;
  if (!row.last_seen || (currentTime && currentTime > timestampValue_(row.last_seen))) row.last_seen = timestamp;
  if (data.utm) {
    if (!row.first_utm) row.first_utm = data.utm;
    row.last_utm = data.utm;
  }

  if (sourceTable === 'visitors') {
    var landingUrl = String(data.landingUrl || '');
    if (/\/app\.html(?:[?#]|$)/i.test(landingUrl)) incrementVisitorMetric_(row, 'app_visit_count');
    else incrementVisitorMetric_(row, 'homepage_visit_count');
    if (data.referer && !row.first_referrer) row.first_referrer = data.referer;
    if (data.referer) row.last_referrer = data.referer;
    if (data.device) row.last_device = data.device;
    return row;
  }

  if (sourceTable === 'tab_final') {
    incrementVisitorMetric_(row, 'launch_alert_signup_count');
    return row;
  }

  if (sourceTable !== 'scroll_events') return row;
  var eventName = String(data.event || '');
  var section = String(data.section || '');
  var detail = section + ' ' + String(data.landingUrl || '');

  if (eventName === 'section_view' && section === 'signup') {
    markVisitorMilestone_(row, 'signup_page_viewed', 'signup_page_viewed_at', timestamp);
  }
  if (eventName === 'page_view' && /page=demo(?:;|$)/.test(section)) {
    markVisitorMilestone_(row, 'demo_page_viewed', 'demo_page_viewed_at', timestamp);
  }
  if (eventName === 'demo_started') incrementVisitorMetric_(row, 'demo_started_count');
  if (eventName === 'demo_problem_start') incrementVisitorMetric_(row, 'demo_problem_started_count');
  if (eventName === 'demo_solit_final') incrementVisitorMetric_(row, 'demo_answer_generated_count');
  if (eventName === 'demo_problem_complete') incrementVisitorMetric_(row, 'demo_problem_completed_count');
  if (eventName === 'demo_completed') incrementVisitorMetric_(row, 'demo_completed_count');
  if (eventName === 'release_alert_click') incrementVisitorMetric_(row, 'release_alert_click_count');
  if (eventName === 'pricing_fake_door_click') incrementVisitorMetric_(row, 'pricing_start_click_count');
  if (eventName === 'pricing_interest_intent_click') incrementVisitorMetric_(row, 'pricing_interest_click_count');
  if (eventName === 'pricing_interest_signup') incrementVisitorMetric_(row, 'pricing_interest_signup_count');
  if (eventName === 'teacher_signup_view') incrementVisitorMetric_(row, 'teacher_signup_view_count');
  if (eventName === 'signup_submitted' && /role=teacher/.test(section)) incrementVisitorMetric_(row, 'teacher_signup_submitted_count');
  if (eventName === 'signup_confirmed' && /role=teacher/.test(section)) incrementVisitorMetric_(row, 'teacher_signup_confirmed_count');

  if (eventName === 'scroll_depth') {
    var appMatch = section.match(/percent=(\d+)/);
    var depth = appMatch ? Number(appMatch[1]) : Number(data.scroll_depth);
    if (isFinite(depth)) {
      if (/page=/.test(section) || /\/app\.html(?:[?#]|$)/i.test(detail)) {
        row.max_app_scroll_percent = Math.max(Number(row.max_app_scroll_percent) || 0, depth);
      } else {
        row.max_home_scroll_percent = Math.max(Number(row.max_home_scroll_percent) || 0, depth);
      }
    }
  }
  return row;
}

function upsertVisitorSummary_(db, sourceTable, data) {
  var id = String(data.id || '').trim();
  if (!id) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = ensureVisitorSummarySheet_(db);
    var lastRow = sheet.getLastRow();
    var rowNumber = 0;
    var current = emptyVisitorSummaryRow_(id);
    if (lastRow > 1) {
      var ids = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
      for (var i = 0; i < ids.length; i++) {
        if (String(ids[i][0]) === id) {
          rowNumber = i + 2;
          var values = sheet.getRange(rowNumber, 1, 1, VISITOR_SUMMARY_HEADERS.length).getValues()[0];
          VISITOR_SUMMARY_HEADERS.forEach(function (key, index) { current[key] = values[index]; });
          break;
        }
      }
    }
    applyVisitorRecord_(current, sourceTable, data);
    var output = [VISITOR_SUMMARY_HEADERS.map(function (key) { return current[key]; })];
    if (rowNumber) sheet.getRange(rowNumber, 1, 1, VISITOR_SUMMARY_HEADERS.length).setValues(output);
    else sheet.appendRow(output[0]);
  } finally {
    lock.releaseLock();
  }
}

// 기존 visitors / scroll_events / tab_final 기록으로 요약 탭을 한 번 재생성합니다.
// 실행 시 visitor_summary 탭의 내용만 다시 만들고 원본 기록 탭은 건드리지 않습니다.
function rebuildVisitorSummary() {
  var db = SpreadsheetApp.openByUrl(SHEET_URL);
  var summary = ensureVisitorSummarySheet_(db);
  var recordsById = {};

  ['visitors', 'scroll_events', 'tab_final'].forEach(function (sourceTable) {
    var source = db.getSheetByName(sourceTable);
    if (!source || source.getLastRow() < 2) return;
    var values = source.getDataRange().getValues();
    var headers = values.shift();
    values.forEach(function (valuesRow) {
      var data = {};
      headers.forEach(function (key, index) { data[key] = valuesRow[index]; });
      var id = String(data.id || '').trim();
      if (!id) return;
      if (!recordsById[id]) recordsById[id] = emptyVisitorSummaryRow_(id);
      applyVisitorRecord_(recordsById[id], sourceTable, data);
    });
  });

  var output = Object.keys(recordsById).map(function (id) {
    return VISITOR_SUMMARY_HEADERS.map(function (key) { return recordsById[id][key]; });
  });
  summary.clearContents();
  summary.getRange(1, 1, 1, VISITOR_SUMMARY_HEADERS.length).setValues([VISITOR_SUMMARY_HEADERS]);
  if (output.length) summary.getRange(2, 1, output.length, VISITOR_SUMMARY_HEADERS.length).setValues(output);
  summary.setFrozenRows(1);
}
