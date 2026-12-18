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

// Public webapp accepts only append requests to the three existing event tabs.
function doGet(e) {
  var params = e.parameter || {};
  var allowed = ['visitors', 'scroll_events', 'tab_final'];
  if (params.action !== 'insert' || allowed.indexOf(params.table) === -1) {
    return response().jsonp(e, {success:false,error:'요청을 처리하지 못했습니다.'});
  }
  try {
    var db = SpreadsheetApp.openByUrl(SHEET_URL);
    var table = db.getSheetByName(params.table);
    if (!table) throw new Error('Analytics table missing');
    return response().jsonp(e, Insert(e, table, db));
  } catch (error) {
    console.error('Analytics insert failed: ' + error.message);
    return response().jsonp(e, {success:false,error:'기록을 저장하지 못했습니다.'});
  }
}

function Insert(request, table, db) {
  var data;
  try {
    var raw = request.parameter.data || '{}';
    if (raw.length > 20000) throw new Error('Analytics payload too large');
    data = JSON.parse(raw);
    if (!data || Array.isArray(data) || typeof data !== 'object' ||
        typeof data.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.id)) throw new Error('Invalid analytics record');
    Object.keys(data).forEach(function(key) {
      if (data[key] !== null && !['string','number','boolean'].includes(typeof data[key])) throw new Error('Invalid field');
    });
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
    return { success: true };
  } catch (error) {
    console.error("Analytics record rejected: " + error.message);
    return { success: false, error: "기록을 저장하지 못했습니다." };
  }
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

// Prevent untrusted cell values from becoming executable spreadsheet formulas.
function safeCell_(value) {
  if (typeof value === 'string' && /^[\s]*[=+@-]/.test(value)) return "'" + value;
  return value === null || value === undefined ? '' : value;
}

function prepareRow(data, headers) {
  return headers.map(function (key) {
    return Object.prototype.hasOwnProperty.call(data, key) ? safeCell_(data[key]) : '';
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
    var output = [VISITOR_SUMMARY_HEADERS.map(function (key) { return safeCell_(current[key]); })];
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
  var recordsById = Object.create(null);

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
    return VISITOR_SUMMARY_HEADERS.map(function (key) { return safeCell_(recordsById[id][key]); });
  });
  summary.clearContents();
  summary.getRange(1, 1, 1, VISITOR_SUMMARY_HEADERS.length).setValues([VISITOR_SUMMARY_HEADERS]);
  if (output.length) summary.getRange(2, 1, output.length, VISITOR_SUMMARY_HEADERS.length).setValues(output);
  summary.setFrozenRows(1);
}

// Separate authenticated health write. Never append to customer analytics tabs.
// Set SOLIT_ANALYTICS_HEALTH_TOKEN in Apps Script project Script Properties.
function doPost(e) {
  var result = {success:false};
  try {
    var input = JSON.parse(e.postData.contents || '{}');
    var token = PropertiesService.getScriptProperties().getProperty('SOLIT_ANALYTICS_HEALTH_TOKEN');
    if (input.action === 'health' && token && input.token === token) {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(5000)) throw new Error('Health lock busy');
      try {
        var db = SpreadsheetApp.openByUrl(SHEET_URL);
        if (!['visitors','scroll_events','tab_final'].every(function(name){return !!db.getSheetByName(name);})) {
          throw new Error('Analytics tabs missing');
        }
        var sheet = db.getSheetByName('system_health') || db.insertSheet('system_health');
        sheet.getRange('A1:B1').setValues([['last_probe','status']]);
        var stamp = new Date().toISOString();
        sheet.getRange('A2').setNumberFormat('@');
        sheet.getRange('A2:B2').setValues([[stamp,'ok']]);
        SpreadsheetApp.flush();
        result.success = sheet.getRange('A2').getValue() === stamp;
      } finally { lock.releaseLock(); }
    }
  } catch (_) { result.success = false; }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}
