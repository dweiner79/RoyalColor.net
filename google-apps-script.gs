/**
 * Royal Color Analysis & Styling — Booking Calendar API
 * Google Apps Script — Deploy as a Web App
 *
 * ═══════════════════════════════════════════════════════
 * SETUP INSTRUCTIONS
 * ═══════════════════════════════════════════════════════
 *
 * 1. Go to  https://script.google.com
 *    Sign in as royalcoloranalysis@gmail.com
 *
 * 2. Click  "+ New project"
 *
 * 3. Delete the default code and paste this ENTIRE file.
 *
 * 4. Click  Deploy → New deployment
 *    - Type:            Web app
 *    - Execute as:      Me (royalcoloranalysis@gmail.com)
 *    - Who has access:  Anyone
 *    Click "Deploy"
 *
 * 5. When prompted, click "Authorize access" and allow
 *    the script to manage your Google Calendar and send email.
 *
 * 6. Copy the Web App URL (looks like:
 *    https://script.google.com/macros/s/XXXXX/exec )
 *
 * 7. Open booking.html in your website files and replace
 *    the placeholder APPS_SCRIPT_URL near the top of the
 *    <script> block with your Web App URL.
 *
 * 8. Re-upload the website to your server.
 *
 * ═══════════════════════════════════════════════════════
 * IMPORTANT: After ANY code change you must re-deploy:
 *   Deploy → Manage deployments → Edit (pencil icon)
 *   → Version: "New version" → Deploy
 * ═══════════════════════════════════════════════════════
 */

// ============ CONFIGURATION ============

var CONFIG = {
  CALENDAR_ID: 'royalcoloranalysis@gmail.com',

  // Business hours per day-of-week (0 = Sunday … 6 = Saturday)
  // Omit a day or set to null to mark it as closed.
  BUSINESS_HOURS: {
    0: { start: 9, end: 14 },   // Sunday
    1: { start: 9, end: 14 },   // Monday    9 am – 2 pm
    2: { start: 9, end: 14 },   // Tuesday
    3: { start: 9, end: 14 },   // Wednesday
    4: { start: 9, end: 14 },   // Thursday
    5: { start: 9, end: 14 }    // Friday
    // 6 (Saturday) — no online bookings
  },

  BUFFER_MINUTES: 30,           // 30 min travel block before & after each appointment
  SLOT_INTERVAL_MINUTES: 30,    // Show slots every 30 min
  BOOKING_WINDOW_DAYS: 30,      // How far ahead clients can book
  MIN_ADVANCE_DAYS: 2,          // Must book at least 2 calendar days in advance
  CACHE_SECONDS: 300,           // Cache calendar data for 5 minutes

  ANALYTICS_SHEET: 'Analytics'  // Google Sheet name for analytics data
};

// ============ HTTP HANDLERS ============

function doGet(e) {
  var p = e.parameter;
  var result;

  try {
    switch (p.action) {
      case 'month':
        // Returns availability + all slots for every day in one call
        result = getMonthWithSlots(
          parseInt(p.year), parseInt(p.month), parseInt(p.duration)
        );
        break;
      case 'slots':
        // Kept for backward compatibility but no longer needed
        result = getAvailableSlots(p.date, parseInt(p.duration));
        break;
      case 'getConfig':
        // Public booking page needs hours and services only; the calendar ID stays private
        result = getBookingConfig();
        delete result.calendarId;
        break;
      case 'analytics':
      case 'getLeads':
        // Customer data is only available through the authenticated POST actions
        result = { error: 'unauthorized' };
        break;
      default:
        result = { error: 'Unknown action' };
    }
  } catch (err) {
    result = { error: err.message };
  }

  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var result;
  try {
    var data = JSON.parse(e.postData.contents);

    if (data.type === 'analytics') {
      // Analytics beacon — log and return quickly
      result = logAnalyticsEvent(data);
    } else if (data.type === 'adminLogin') {
      result = checkAdmin(data.idToken) ? { ok: true } : { ok: false, error: 'unauthorized' };
    } else if (data.type === 'adminAnalytics') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : getAnalyticsData(
        data.days  ? parseInt(data.days)  : 30,
        data.hours ? parseInt(data.hours) : null
      );
    } else if (data.type === 'adminLeads') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : getLeads(data.limit ? parseInt(data.limit) : 500);
    } else if (data.type === 'adminConfig') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : getBookingConfig();
    } else if (data.type === 'saveConfig') {
      // Admin config save
      result = !checkAdmin(data.idToken) ? { ok: false, error: 'unauthorized' } : saveBookingConfig(data);
    } else if (data.type === 'intake') {
      // Customer intake form (event QR-code lead capture)
      result = logIntake(data);
    } else if (data.type === 'contact') {
      // Public contact form message
      result = sendContactMessage(data);
    } else if (data.type === 'addLead') {
      // Admin manually adds a lead
      result = !checkAdmin(data.idToken) ? { ok: false, error: 'unauthorized' } : addLead(data);
    } else if (data.type === 'deleteLead') {
      // Admin deletes a lead by timestamp
      result = !checkAdmin(data.idToken) ? { ok: false, error: 'unauthorized' } : deleteLead(data);
    } else if (data.type === 'adminPayments') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : listPaymentRecords();
    } else if (data.type === 'savePayment') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : savePaymentRecord(data);
    } else if (data.type === 'deletePayment') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : deletePaymentRecord(data);
    } else if (data.type === 'syncPayments') {
      result = !checkAdmin(data.idToken) ? { error: 'unauthorized' } : syncPaymentRecords(data);
    } else {
      // Booking request
      result = createBooking(data);
    }
  } catch (err) {
    result = { error: err.message };
  }

  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============ CUSTOMER PAYMENT TRACKER ============

var PAYMENT_HEADERS = ['Customer', 'Service', 'Total charge', 'Total received', 'Still owed', '_Record ID', '_Version', '_Signature'];

function paymentSheet() {
  var properties = PropertiesService.getScriptProperties();
  var id = properties.getProperty('PAYMENTS_SHEET_ID');
  var spreadsheet;
  var created = false;
  if (id) {
    spreadsheet = SpreadsheetApp.openById(id);
  } else {
    spreadsheet = SpreadsheetApp.create('Royal Color Customer Payments');
    spreadsheet.getSheets()[0].setName('Payments');
    created = true;
    properties.setProperty('PAYMENTS_SHEET_ID', spreadsheet.getId());
  }
  var sheet = spreadsheet.getSheetByName('Payments');
  if (!sheet && created) sheet = spreadsheet.getSheets()[0];
  if (!sheet) throw new Error('Payments sheet is missing.');
  var firstCell = sheet.getLastRow() ? sheet.getRange(1, 1).getValue() : '';
  if (firstCell === 'Payment record (JSON)') {
    var legacyRecords = readLegacyPaymentRows(sheet);
    var backupName = 'Payments_JSON_Backup';
    if (spreadsheet.getSheetByName(backupName)) backupName += '_' + Date.now();
    sheet.setName(backupName);
    sheet = spreadsheet.insertSheet('Payments');
    initializePaymentSheet(sheet);
    legacyRecords.forEach(function (record, index) {
      writePaymentRow(sheet, index + 2, record);
    });
    SpreadsheetApp.flush();
  } else if (sheet.getLastRow() === 0) {
    initializePaymentSheet(sheet);
  } else {
    validatePaymentHeaders(sheet);
  }
  return sheet;
}

function initializePaymentSheet(sheet) {
  sheet.getRange(1, 1, 1, PAYMENT_HEADERS.length).setValues([PAYMENT_HEADERS]);
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 220);
  sheet.setColumnWidth(2, 180);
  sheet.setColumnWidth(3, 130);
  sheet.setColumnWidth(4, 140);
  sheet.setColumnWidth(5, 130);
  sheet.hideColumns(6, 3);
  if (!sheet.getFilter()) sheet.getRange(1, 1, sheet.getMaxRows(), PAYMENT_HEADERS.length).createFilter();
}

function validatePaymentHeaders(sheet) {
  var headers = sheet.getRange(1, 1, 1, PAYMENT_HEADERS.length).getValues()[0];
  if (PAYMENT_HEADERS.some(function (header, index) { return headers[index] !== header; })) {
    throw new Error('The Payments sheet headers were changed. Restore the original column headings before continuing.');
  }
}

function withPaymentSheet(callback) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return callback(paymentSheet());
  } finally {
    lock.releaseLock();
  }
}

function paymentSignature(record) {
  return JSON.stringify([record.name, record.service, record.totalCents, record.paidCents]);
}

function validatePaymentRecord(record) {
  if (!record || typeof record.id !== 'string' || !record.id ||
      typeof record.name !== 'string' || !record.name.trim() ||
      typeof record.service !== 'string' ||
      !Number.isSafeInteger(record.totalCents) || !Number.isSafeInteger(record.paidCents) ||
      !Number.isSafeInteger(record.version) || record.totalCents < 0 ||
      record.paidCents < 0 || record.paidCents > record.totalCents ||
      record.totalCents > 100000000 || record.version < 1 ||
      record.name.length > 200 || record.service.length > 200) {
    throw new Error('A payment record is invalid. Check the payments spreadsheet.');
  }
  return record;
}

function amountToCents(value, rowNumber, fieldName) {
  var cents;
  if (typeof value === 'number' && isFinite(value)) {
    cents = Math.round(value * 100);
    if (Math.abs(value * 100 - cents) > 0.000001) cents = NaN;
  } else if (typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
    var parts = value.trim().split('.');
    cents = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'));
  }
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 100000000) {
    throw new Error('Row ' + rowNumber + ': ' + fieldName + ' must be from 0 to 1,000,000 with at most two decimal places.');
  }
  return cents;
}

function readLegacyPaymentRows(sheet) {
  var count = sheet.getLastRow() - 1;
  if (count <= 0) return [];
  var seen = Object.create(null);
  return sheet.getRange(2, 1, count, 1).getValues().map(function (row) {
    var record;
    try {
      record = JSON.parse(row[0]);
    } catch (error) {
      throw new Error('A legacy payment record is invalid. The original data was left unchanged.');
    }
    validatePaymentRecord(record);
    if (seen[record.id]) throw new Error('A legacy payment record ID is duplicated. The original data was left unchanged.');
    seen[record.id] = true;
    return record;
  });
}

function writePaymentRow(sheet, rowNumber, record) {
  validatePaymentRecord(record);
  sheet.getRange(rowNumber, 1, 1, 2).setNumberFormat('@');
  sheet.getRange(rowNumber, 6).setNumberFormat('@');
  sheet.getRange(rowNumber, 8).setNumberFormat('@');
  sheet.getRange(rowNumber, 1, 1, PAYMENT_HEADERS.length).setValues([[
    record.name,
    record.service,
    record.totalCents / 100,
    record.paidCents / 100,
    '',
    record.id,
    record.version,
    paymentSignature(record)
  ]]);
  sheet.getRange(rowNumber, 3, 1, 3).setNumberFormat('$#,##0.00');
  sheet.getRange(rowNumber, 5).setFormula('=C' + rowNumber + '-D' + rowNumber);
}

function readPaymentRows(sheet) {
  var count = sheet.getLastRow() - 1;
  if (count <= 0) return [];
  var range = sheet.getRange(2, 1, count, PAYMENT_HEADERS.length);
  var values = range.getValues();
  var formulas = range.getFormulas();
  var seen = Object.create(null);
  var records = [];
  values.forEach(function (row, index) {
    var rowNumber = index + 2;
    if (formulas[index].some(function (formula, column) { return column !== 4 && !!formula; })) {
      throw new Error('Row ' + rowNumber + ': only the balance column may contain a formula.');
    }
    if (row.slice(0, 4).every(function (value) { return value === '' || value === null; })) {
      if (row.slice(5, 8).some(function (value) { return value !== '' && value !== null; })) {
        throw new Error('Row ' + rowNumber + ': clear the record metadata only by deleting the full row.');
      }
      return;
    }
    var name = typeof row[0] === 'string' ? row[0].trim() : '';
    var service = row[1] === '' || row[1] === null ? '' : row[1];
    if (!name || name.length > 200 || typeof service !== 'string' || service.length > 200) {
      throw new Error('Row ' + rowNumber + ': enter a customer name and a service of up to 200 characters.');
    }
    var totalCents = amountToCents(row[2], rowNumber, 'Total charge');
    var paidCents = amountToCents(row[3], rowNumber, 'Total received');
    if (paidCents > totalCents) {
      throw new Error('Row ' + rowNumber + ': total received cannot exceed the total charge.');
    }
    var hasId = typeof row[5] === 'string' && row[5] !== '';
    if (hasId && (!Number.isSafeInteger(row[6]) || row[6] < 1 ||
        typeof row[7] !== 'string' || !row[7])) {
      throw new Error('Row ' + rowNumber + ': the hidden record metadata is invalid.');
    }
    if (!hasId && (row[6] !== '' && row[6] !== null || row[7] !== '' && row[7] !== null)) {
      throw new Error('Row ' + rowNumber + ': leave hidden record columns blank when adding a new customer.');
    }
    var record = {
      id: hasId ? row[5] : Utilities.getUuid(),
      version: hasId ? row[6] : 1,
      name: name,
      service: service.trim(),
      totalCents: totalCents,
      paidCents: paidCents,
      rowNumber: rowNumber
    };
    validatePaymentRecord(record);
    if (seen[record.id]) throw new Error('Row ' + rowNumber + ': duplicate payment record ID.');
    seen[record.id] = true;
    var signature = paymentSignature(record);
    if (hasId && row[7] !== signature) record.version++;
    if (!Number.isSafeInteger(record.version)) {
      throw new Error('Row ' + rowNumber + ': the record version is invalid.');
    }
    if (row[5] !== record.id || row[6] !== record.version || row[7] !== signature) {
      sheet.getRange(rowNumber, 6, 1, 3).setValues([[record.id, record.version, signature]]);
    }
    if (formulas[index][4] !== '=C' + rowNumber + '-D' + rowNumber) {
      sheet.getRange(rowNumber, 5).setFormula('=C' + rowNumber + '-D' + rowNumber);
    }
    records.push(record);
  });
  return records;
}

function listPaymentRecords() {
  return withPaymentSheet(function (sheet) {
    var records = readPaymentRows(sheet).map(function (record) {
      return {
        id: record.id,
        version: record.version,
        name: record.name,
        service: record.service,
        totalCents: record.totalCents,
        paidCents: record.paidCents
      };
    });
    return { ok: true, records: records, spreadsheetUrl: sheet.getParent().getUrl() };
  });
}

function validatePaymentFields(data) {
  var name = typeof data.name === 'string' ? data.name.trim() : '';
  var service = typeof data.service === 'string' ? data.service.trim() : '';
  if (!name || name.length > 200 || service.length > 200) {
    return { ok: false, error: 'Enter a customer name (up to 200 characters) and a service of up to 200 characters.' };
  }
  if (!Number.isSafeInteger(data.totalCents) || !Number.isSafeInteger(data.paidCents) ||
      data.totalCents < 0 || data.totalCents > 100000000 || data.paidCents < 0 ||
      data.paidCents > data.totalCents) {
    return { ok: false, error: 'Enter valid amounts; received cannot exceed the total and the total cannot exceed $1,000,000.' };
  }
  return { ok: true, name: name, service: service };
}

function savePaymentRecord(data) {
  var fields = validatePaymentFields(data);
  if (!fields.ok) return fields;
  return withPaymentSheet(function (sheet) {
    var rows = readPaymentRows(sheet);
    var index = -1;
    if (data.id) {
      index = rows.findIndex(function (record) { return record.id === data.id; });
      if (index < 0 || rows[index].version !== data.version) {
        return { ok: false, error: 'This record changed or was deleted. Refresh and try again.' };
      }
    }
    var record = {
      id: index < 0 ? Utilities.getUuid() : rows[index].id,
      version: index < 0 ? 1 : rows[index].version + 1,
      name: fields.name,
      service: fields.service,
      totalCents: data.totalCents,
      paidCents: data.paidCents
    };
    var rowNumber = index < 0 ? sheet.getLastRow() + 1 : rows[index].rowNumber;
    writePaymentRow(sheet, rowNumber, record);
    SpreadsheetApp.flush();
    return { ok: true, record: record };
  });
}

function syncPaymentRecords(data) {
  if (!Array.isArray(data.records) || !data.records.length || data.records.length > 1000) {
    return { ok: false, error: 'The workbook must contain between 1 and 1,000 customer rows.' };
  }
  var seen = Object.create(null);
  var incoming = [];
  for (var i = 0; i < data.records.length; i++) {
    var item = data.records[i];
    if (!item || typeof item.id !== 'string' || !Number.isSafeInteger(item.version) ||
        item.version < 0 || seen[item.id]) {
      return { ok: false, error: 'The workbook contains an invalid or duplicate record ID.' };
    }
    seen[item.id] = true;
    var fields = validatePaymentFields(item);
    if (!fields.ok) return { ok: false, error: 'A customer row is invalid. ' + fields.error };
    incoming.push({ id: item.id, version: item.version, name: fields.name, service: fields.service,
      totalCents: item.totalCents, paidCents: item.paidCents });
  }
  return withPaymentSheet(function (sheet) {
    var rows = readPaymentRows(sheet);
    var positions = Object.create(null);
    rows.forEach(function (record, index) { positions[record.id] = index + 1; });
    for (var j = 0; j < incoming.length; j++) {
      var update = incoming[j];
      var position = positions[update.id];
      if (position) {
        if (rows[position - 1].version !== update.version) {
          return { ok: false, error: 'A customer changed since this workbook was downloaded. No changes were saved; download a fresh workbook.' };
        }
      } else if (update.version !== 0 || !/^xlsx-[0-9a-f-]{36}-[1-9][0-9]{0,4}$/i.test(update.id)) {
        return { ok: false, error: 'A customer was deleted or the workbook is invalid. No changes were saved.' };
      }
    }
    var updatedRows = rows.map(function (record) {
      return {
        id: record.id,
        version: record.version,
        name: record.name,
        service: record.service,
        totalCents: record.totalCents,
        paidCents: record.paidCents
      };
    });
    incoming.forEach(function (update) {
      var record = { id: update.id, version: update.version + 1, name: update.name,
        service: update.service, totalCents: update.totalCents, paidCents: update.paidCents };
      var position = positions[update.id];
      if (position) updatedRows[position - 1] = record;
      else updatedRows.push(record);
    });
    var requiredRows = updatedRows.length + 1;
    if (sheet.getMaxRows() < requiredRows) sheet.insertRowsAfter(sheet.getMaxRows(), requiredRows - sheet.getMaxRows());
    sheet.getRange(2, 1, updatedRows.length, 2).setNumberFormat('@');
    sheet.getRange(2, 6, updatedRows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 8, updatedRows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, updatedRows.length, PAYMENT_HEADERS.length).setValues(updatedRows.map(function (record, index) {
      var rowNumber = index + 2;
      return [
        record.name,
        record.service,
        record.totalCents / 100,
        record.paidCents / 100,
        '=C' + rowNumber + '-D' + rowNumber,
        record.id,
        record.version,
        paymentSignature(record)
      ];
    }));
    sheet.getRange(2, 3, updatedRows.length, 3).setNumberFormat('$#,##0.00');
    SpreadsheetApp.flush();
    return { ok: true, count: incoming.length };
  });
}

function deletePaymentRecord(data) {
  return withPaymentSheet(function (sheet) {
    var rows = readPaymentRows(sheet);
    var index = rows.findIndex(function (record) { return record.id === data.id; });
    if (index < 0 || rows[index].version !== data.version) {
      return { ok: false, error: 'This record changed or was deleted. Refresh and try again.' };
    }
    sheet.deleteRow(rows[index].rowNumber);
    SpreadsheetApp.flush();
    return { ok: true };
  });
}

// ============ ADMIN AUTHENTICATION ============

/**
 * Verifies a Google sign-in token and checks the email against ALLOWED_EMAILS.
 * Script properties (Project Settings > Script properties, never in code):
 *   GOOGLE_CLIENT_ID  the OAuth client ID the website signs in with
 *   ALLOWED_EMAILS    comma-separated Google accounts that may use the admin pages
 * Fails closed when either is missing.
 */
function checkAdmin(idToken) {
  var props = PropertiesService.getScriptProperties();
  var clientId = props.getProperty('GOOGLE_CLIENT_ID');
  var allowed = (props.getProperty('ALLOWED_EMAILS') || '').toLowerCase().split(',')
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s; });
  if (!clientId || !allowed.length || typeof idToken !== 'string' || idToken.length < 20) return false;

  var cache = CacheService.getScriptCache();
  var digest = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken));
  if (cache.get('adm_' + digest)) return true;

  var failures = parseInt(cache.get('admin_failures') || '0', 10);
  if (failures >= 20) return false;

  var info = null;
  try {
    var response = UrlFetchApp.fetch(
      'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
      { muteHttpExceptions: true }
    );
    if (response.getResponseCode() === 200) info = JSON.parse(response.getContentText());
  } catch (e) { info = null; }

  var now = Math.floor(Date.now() / 1000);
  var ok = !!info &&
    info.aud === clientId &&
    (info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com') &&
    String(info.email_verified) === 'true' &&
    parseInt(info.exp, 10) > now &&
    allowed.indexOf(String(info.email).toLowerCase()) !== -1;

  if (ok) {
    cache.put('adm_' + digest, '1', Math.max(1, Math.min(300, parseInt(info.exp, 10) - now)));
  } else {
    cache.put('admin_failures', String(failures + 1), 900); // locks for 15 minutes after 20 misses
  }
  return ok;
}

// ============ HELPERS ============

function getBusinessHours(dayOfWeek) {
  return CONFIG.BUSINESS_HOURS[dayOfWeek] || null;
}

function getOnlineBusinessHours(hours) {
  var onlineHours = Object.assign({}, hours);
  delete onlineHours[6];
  return onlineHours;
}

function getBookingDeadline(windowDays) {
  var date = new Date();
  date.setDate(date.getDate() + Math.min(windowDays, 30));
  date.setHours(23, 59, 59, 999);
  return date;
}

/** Fetch all events in a date range and return as {start,end} ms pairs.
 *  Uses CacheService to avoid repeated Calendar API calls (5 min TTL). */
function getBusyPeriods(rangeStart, rangeEnd) {
  var cache = CacheService.getScriptCache();
  var cacheKey = 'busy_' + rangeStart.getTime() + '_' + rangeEnd.getTime();
  var cached = cache.get(cacheKey);

  if (cached) {
    return JSON.parse(cached);
  }

  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  var events = cal.getEvents(rangeStart, rangeEnd);
  var busy = [];
  for (var i = 0; i < events.length; i++) {
    busy.push({
      start: events[i].getStartTime().getTime(),
      end:   events[i].getEndTime().getTime()
    });
  }

  // Cache for 5 minutes (Apps Script cache limit is 6hrs / 21600s)
  try {
    cache.put(cacheKey, JSON.stringify(busy), CONFIG.CACHE_SECONDS);
  } catch (e) { /* cache put can fail if data too large — that's fine */ }

  return busy;
}

/** Check whether [slotStart‑buffer, slotStart+duration+buffer] is free. */
function isSlotFree(slotStartMs, durationMin, busyPeriods) {
  var buf = CONFIG.BUFFER_MINUTES * 60000;
  var dur = durationMin * 60000;
  var blockStart = slotStartMs - buf;
  var blockEnd   = slotStartMs + dur + buf;

  for (var i = 0; i < busyPeriods.length; i++) {
    if (blockStart < busyPeriods[i].end && blockEnd > busyPeriods[i].start) {
      return false;
    }
  }
  return true;
}

// ============ COMBINED MONTH + SLOTS (single API call) ============

/**
 * Returns { availability: { "2026-03-05": true, … },
 *           slots:        { "2026-03-05": ["09:00","09:30",…], … } }
 * One call gives the client everything needed — no second fetch.
 */
function getMonthWithSlots(year, month, durationMin) {
  var liveConfig = getBookingConfig();
  var lastDay  = new Date(year, month, 0);
  var numDays  = lastDay.getDate();

  var busy = getBusyPeriods(
    new Date(year, month - 1, 1, 0, 0, 0),
    new Date(year, month - 1, numDays, 23, 59, 59)
  );

  var now = new Date();
  var today = new Date(now);
  today.setHours(0, 0, 0, 0);

  var earliest = new Date(now);
  earliest.setDate(earliest.getDate() + liveConfig.minAdvanceDays);
  earliest.setHours(0, 0, 0, 0);

  var maxDate = getBookingDeadline(liveConfig.bookingWindowDays);

  var availability = {};
  var allSlots = {};

  for (var d = 1; d <= numDays; d++) {
    var date = new Date(year, month - 1, d);
    var key  = year + '-' + pad(month) + '-' + pad(d);

    if (date < today || date > maxDate) { availability[key] = false; continue; }

    var hours = (liveConfig.businessHours || {})[date.getDay()];
    if (!hours) { availability[key] = false; continue; }

    var daySlots = [];
    for (var h = hours.start; h <= hours.end; h++) {
      for (var m = 0; m < 60; m += liveConfig.slotIntervalMinutes) {
        var st  = new Date(year, month - 1, d, h, m, 0);
        if (st < earliest) continue;
        if (st > new Date(year, month - 1, d, hours.end, 0, 0)) continue;
        if (isSlotFree(st.getTime(), durationMin, busy)) {
          daySlots.push(pad(h) + ':' + pad(m));
        }
      }
    }
    availability[key] = daySlots.length > 0;
    if (daySlots.length > 0) allSlots[key] = daySlots;
  }

  return { availability: availability, slots: allSlots };
}

// ============ TIME SLOTS FOR A DATE (backward compat) ============

function getAvailableSlots(dateStr, durationMin) {
  var liveConfig = getBookingConfig();
  var p = dateStr.split('-');
  var year = parseInt(p[0]), month = parseInt(p[1]) - 1, day = parseInt(p[2]);
  if (new Date(year, month, day) > getBookingDeadline(liveConfig.bookingWindowDays)) {
    return { slots: [], error: 'Online appointments are available up to 30 days in advance. Please contact Daphna directly to book further ahead.' };
  }

  var hours = (liveConfig.businessHours || {})[new Date(year, month, day).getDay()];
  if (!hours) return { slots: [] };

  var busy = getBusyPeriods(
    new Date(year, month, day, 0, 0, 0),
    new Date(year, month, day, 23, 59, 59)
  );

  var earliest = new Date();
  earliest.setDate(earliest.getDate() + liveConfig.minAdvanceDays);
  earliest.setHours(0, 0, 0, 0);

  var slots = [];
  for (var h = hours.start; h <= hours.end; h++) {
    for (var m = 0; m < 60; m += liveConfig.slotIntervalMinutes) {
      var st  = new Date(year, month, day, h, m, 0);
      if (st < earliest) continue;
      if (st > new Date(year, month, day, hours.end, 0, 0)) continue;
      if (isSlotFree(st.getTime(), durationMin, busy)) {
        slots.push(pad(h) + ':' + pad(m));
      }
    }
  }
  return { slots: slots };
}

// ============ CREATE BOOKING ============

function createBooking(data) {
  // data: { date, time, service, duration, name, email, phone, notes, promoCode }

  // Load live config (may have been updated via admin without redeployment)
  var liveConfig = getBookingConfig();

  var dp = data.date.split('-'), tp = data.time.split(':');
  var year = parseInt(dp[0]), month = parseInt(dp[1]) - 1, day = parseInt(dp[2]);
  var hour = parseInt(tp[0]), minute = parseInt(tp[1]);

  var startTime  = new Date(year, month, day, hour, minute, 0);
  var durMs      = data.duration * 60000;
  var bufMs      = liveConfig.bufferMinutes * 60000;
  var endTime    = new Date(startTime.getTime() + durMs);
  if (isNaN(startTime.getTime()) || startTime > getBookingDeadline(liveConfig.bookingWindowDays)) {
    return { success: false, error: 'Please choose a valid date within the online booking window (up to 30 days). To book further ahead, please contact Daphna directly at (305) 528-5888.' };
  }
  if (startTime.getDay() === 6) {
    return { success: false, error: 'Saturdays are not available for online booking. Please choose another day.' };
  }

  // Enforce minimum advance booking days
  var earliest = new Date();
  earliest.setDate(earliest.getDate() + liveConfig.minAdvanceDays);
  earliest.setHours(0, 0, 0, 0);
  if (startTime < earliest) {
    return { success: false, error: 'Bookings must be made at least 2 days in advance.' };
  }

  // Re-check availability (someone else may have booked while they were paying)
  var busy = getBusyPeriods(
    new Date(year, month, day, 0, 0, 0),
    new Date(year, month, day, 23, 59, 59)
  );
  if (!isSlotFree(startTime.getTime(), data.duration, busy)) {
    return { success: false, error: 'This time slot is no longer available. Please choose another.' };
  }

  var cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);

  // 1️⃣ Travel block BEFORE
  cal.createEvent(
    '🚗 Travel — ' + data.service + ' (' + data.name + ')',
    new Date(startTime.getTime() - bufMs),
    startTime,
    { description: 'Travel time before ' + data.service + ' with ' + data.name }
  );

  // 2️⃣ Main appointment
  cal.createEvent(
    data.service + ' — ' + data.name,
    startTime,
    endTime,
    {
      description:
        'Service: ' + data.service + '\n' +
        'Client: '  + data.name + '\n' +
        'Email: '   + data.email + '\n' +
        'Phone: '   + (data.phone || 'Not provided') + '\n' +
        'Notes: '   + (data.notes || 'None') + '\n' +
        (data.promoCode ? 'Promo Code: ' + data.promoCode + '\n' : '') +
        '---\n' +
        'Booked via website on ' + new Date().toLocaleString()
    }
  );

  // 3️⃣ Travel block AFTER
  cal.createEvent(
    '🚗 Travel — after ' + data.service + ' (' + data.name + ')',
    endTime,
    new Date(endTime.getTime() + bufMs),
    { description: 'Travel time after ' + data.service + ' with ' + data.name }
  );

  // 4️⃣ Email notification to Daphna
  try {
    var emailBody =
      'New Booking Received!\n\n' +
      'Service:  ' + data.service + '\n' +
      'Date:     ' + data.date + '\n' +
      'Time:     ' + data.time + '\n' +
      'Duration: ' + data.duration + ' min\n\n' +
      'Client Details:\n' +
      'Name:     ' + data.name + '\n' +
      'Email:    ' + data.email + '\n' +
      'Phone:    ' + (data.phone || 'Not provided') + '\n' +
      'Notes:    ' + (data.notes || 'None') + '\n' +
      (data.promoCode ? 'Promo Code: ' + data.promoCode + '\n' : '') +
      '\nThe appointment has been added to your Google Calendar.';

    GmailApp.sendEmail(
      CONFIG.CALENDAR_ID,
      '📅 New Booking: ' + data.service + ' — ' + data.name,
      emailBody
    );
  } catch (e) { /* email failure should not block booking confirmation */ }

  return {
    success: true,
    message: 'Booking confirmed! ' + data.service + ' on ' + data.date + ' at ' + data.time
  };
}

/**
 * Sends a message from the public contact form to the business inbox.
 * Expected fields: name, email, message
 */
function sendContactMessage(data) {
  var name = (data.name || '').toString().trim();
  var email = (data.email || '').toString().trim();
  var message = (data.message || '').toString().trim();

  if (!name || !email || !message) {
    return { success: false, error: 'Please complete all fields.' };
  }
  if (name.length > 100 || email.length > 254 || message.length > 10000) {
    return { success: false, error: 'Your message is too long. Please shorten it and try again.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\r\n]/.test(name)) {
    return { success: false, error: 'Please enter a valid name and email address.' };
  }

  GmailApp.sendEmail(
    CONFIG.CALENDAR_ID,
    'Website contact: ' + name,
    'Name: ' + name + '\n' +
      'Email: ' + email + '\n\n' +
      'Message:\n' + message,
    { replyTo: email }
  );

  return { success: true };
}

// ============ POST-APPOINTMENT REVIEW REQUESTS ============

function installReviewRequestTrigger() {
  var triggers = ScriptApp.getProjectTriggers().filter(function (trigger) {
    return trigger.getHandlerFunction() === 'sendReviewRequests';
  });
  if (!triggers.length) {
    ScriptApp.newTrigger('sendReviewRequests').timeBased().everyHours(1).create();
  }
  PropertiesService.getScriptProperties().setProperty('REVIEW_REQUESTS_ENABLED', 'true');
}

function sendReviewRequests() {
  if (PropertiesService.getScriptProperties().getProperty('REVIEW_REQUESTS_ENABLED') !== 'true') {
    console.log('Review requests are disabled. Run installReviewRequestTrigger to enable them.');
    return;
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var now = Date.now();
    var day = 24 * 60 * 60 * 1000;
    var events = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID)
      .getEvents(new Date(now - 7 * day), new Date(now - day));
    var quota = MailApp.getRemainingDailyQuota();
    events.forEach(function (event) {
      var description = event.getDescription() || '';
      // Only the owner can prepend this line; client notes occur later in the description.
      if (!/^Review status: completed\r?\n/.test(description) ||
          description.indexOf('\nBooked via website on ') === -1 ||
          event.getEndTime().getTime() > now - day) return;

      var state = event.getTag('royalColorReviewState');
      if (state === 'sent') return;
      if (state) {
        console.warn('Review request needs manual verification for event ' + event.getId());
        return;
      }
      var client = description.match(
        /^Review status: completed\r?\nService: [^\r\n]+\r?\nClient: ([^\r\n]+)\r?\nEmail: ([^\r\n]+)\r?\nPhone:/
      );
      if (!client || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(client[2])) {
        throw new Error('Review request has invalid client details for event ' + event.getId());
      }
      if (quota < 1) throw new Error('Review requests paused: daily email quota exhausted.');

      // Do not automatically retry an ambiguous send; verify Sent mail first.
      event.setTag('royalColorReviewState', 'sending');
      MailApp.sendEmail({
        to: client[2],
        subject: 'Thank you for visiting Royal Color',
        body: 'Hi ' + client[1] + ',\n\n' +
          'Thank you for your appointment with Royal Color Analysis & Styling. ' +
          'If you would like to share your experience, I would appreciate an honest Google review:\n\n' +
          'https://g.page/r/CZZCpP539GrHEBM/review\n\n' +
          'Your feedback is welcome, whatever your experience. There is no obligation to leave a review.\n\n' +
          'Warmly,\nDaphna\nRoyal Color Analysis & Styling',
        name: 'Royal Color Analysis & Styling',
        replyTo: CONFIG.CALENDAR_ID
      });
      event.setTag('royalColorReviewState', 'sent');
      quota--;
    });
  } catch (error) {
    console.error('Review request run failed: ' + error.message);
    throw error;
  } finally {
    lock.releaseLock();
  }
}

// ============ UTILITY ============
function pad(n) { return ('0' + n).slice(-2); }

// ============ BOOKING CONFIG — READ / WRITE ============

/**
 * Returns the current booking configuration from Script Properties.
 * Falls back to CONFIG defaults if nothing has been saved yet.
 */
function getBookingConfig() {
  var props = PropertiesService.getScriptProperties();
  var stored = props.getProperty('BOOKING_CONFIG');
  var base = {
    calendarId:          CONFIG.CALENDAR_ID,
    businessHours:       getOnlineBusinessHours(CONFIG.BUSINESS_HOURS),
    bufferMinutes:       CONFIG.BUFFER_MINUTES,
    slotIntervalMinutes: CONFIG.SLOT_INTERVAL_MINUTES,
    bookingWindowDays:   CONFIG.BOOKING_WINDOW_DAYS,
    minAdvanceDays:      CONFIG.MIN_ADVANCE_DAYS,
    services:            getDefaultServices()
  };
  if (!stored) return base;
  try {
    var parsed = JSON.parse(stored);
    // Merge — stored values override defaults
    return {
      calendarId:          parsed.calendarId          || base.calendarId,
      businessHours:       getOnlineBusinessHours(parsed.businessHours || base.businessHours),
      bufferMinutes:       parsed.bufferMinutes        != null ? parsed.bufferMinutes        : base.bufferMinutes,
      slotIntervalMinutes: parsed.slotIntervalMinutes  != null ? parsed.slotIntervalMinutes  : base.slotIntervalMinutes,
      bookingWindowDays:   parsed.bookingWindowDays    != null ? Math.min(parsed.bookingWindowDays, 30) : base.bookingWindowDays,
      minAdvanceDays:      parsed.minAdvanceDays       != null ? parsed.minAdvanceDays       : base.minAdvanceDays,
      services:            parsed.services             || base.services
    };
  } catch(e) {
    return base;
  }
}

/**
 * Persists a partial config update to Script Properties.
 * Only keys present in data are updated; others are preserved.
 */
function saveBookingConfig(data) {
  try {
    if (data.businessHours && data.businessHours[6]) {
      return { ok: false, error: 'Saturdays are not available for online booking.' };
    }
    if (data.bookingWindowDays !== undefined &&
        (!Number.isInteger(data.bookingWindowDays) || data.bookingWindowDays < 7 || data.bookingWindowDays > 30)) {
      return { ok: false, error: 'Booking window must be a whole number between 7 and 30 days.' };
    }
    var props = PropertiesService.getScriptProperties();
    var current = getBookingConfig();

    if (data.services            !== undefined) current.services            = data.services;
    if (data.businessHours       !== undefined) current.businessHours       = data.businessHours;
    if (data.bufferMinutes       !== undefined) current.bufferMinutes       = data.bufferMinutes;
    if (data.slotIntervalMinutes !== undefined) current.slotIntervalMinutes = data.slotIntervalMinutes;
    if (data.bookingWindowDays   !== undefined) current.bookingWindowDays   = data.bookingWindowDays;
    if (data.minAdvanceDays      !== undefined) current.minAdvanceDays      = data.minAdvanceDays;
    if (data.calendarId          !== undefined) current.calendarId          = data.calendarId;

    // Apply live to CONFIG so the same deployment uses the new values immediately
    if (data.businessHours)       CONFIG.BUSINESS_HOURS       = current.businessHours;
    if (data.bufferMinutes        != null) CONFIG.BUFFER_MINUTES       = current.bufferMinutes;
    if (data.slotIntervalMinutes  != null) CONFIG.SLOT_INTERVAL_MINUTES= current.slotIntervalMinutes;
    if (data.bookingWindowDays    != null) CONFIG.BOOKING_WINDOW_DAYS  = current.bookingWindowDays;
    if (data.minAdvanceDays       != null) CONFIG.MIN_ADVANCE_DAYS     = current.minAdvanceDays;
    if (data.calendarId)          CONFIG.CALENDAR_ID          = current.calendarId;

    // Clear availability cache so next booking fetch uses new config
    CacheService.getScriptCache().removeAll([]);

    props.setProperty('BOOKING_CONFIG', JSON.stringify(current));
    return { ok: true };
  } catch(e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Default services list — used when no saved config exists.
 */
function getDefaultServices() {
  return [
    { name: 'Color Analysis',    icon: '\uD83C\uDFA8', price: 279, priceLabel: '$279',      duration: 90,  label: '~90 min',    bookableOnline: true },
    { name: 'Wardrobe Edit',     icon: '\uD83D\uDC5A', price: 198, priceLabel: '$99/hr',    duration: 120, label: '2 hrs min',  bookableOnline: true },
    { name: 'Personal Shopping', icon: '\uD83D\uDED2', price: 198, priceLabel: '$99/hr',    duration: 120, label: '2 hrs min',  bookableOnline: true },
    { name: 'Group Color Party', icon: '\uD83C\uDF89', price: 225, priceLabel: '$225/person',duration: 120, label: 'By inquiry', bookableOnline: false }
  ];
}

// ============ ANALYTICS — LOG EVENTS ============

/**
 * Ensures the Analytics sheet exists and has headers.
 * Returns the Sheet object.
 */
function getOrCreateAnalyticsSheet() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('ANALYTICS_SHEET_ID');
  var ss;
  if (sheetId) {
    ss = SpreadsheetApp.openById(sheetId);
  } else {
    ss = SpreadsheetApp.create('Royal Color Analytics');
    PropertiesService.getScriptProperties().setProperty('ANALYTICS_SHEET_ID', ss.getId());
  }

  var sheet = ss.getSheetByName(CONFIG.ANALYTICS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.ANALYTICS_SHEET);
    sheet.appendRow([
      'Timestamp', 'Date', 'Event', 'Page', 'URL', 'Data',
      'Referrer', 'Screen', 'SessionId', 'VisitorId',
      'IP', 'City', 'Region', 'Country', 'Device', 'Browser', 'OS',
      'UTM_Source', 'UTM_Medium', 'UTM_Campaign'
    ]);
    sheet.setFrozenRows(1);
    sheet.getRange('1:1').setFontWeight('bold');
  }
  return sheet;
}

/**
 * Writes one analytics event row to the sheet.
 * Called from doPost when data.type === 'analytics'.
 */
function logAnalyticsEvent(data) {
  try {
    var sheet = getOrCreateAnalyticsSheet();
    var ts  = data.timestamp || new Date().toISOString();
    var day = ts.substring(0, 10);  // "2026-03-03"

    sheet.appendRow([
      ts,
      day,
      data.event       || '',
      data.page        || '',
      data.url         || '',
      typeof data.data === 'object' ? JSON.stringify(data.data) : (data.data || ''),
      data.referrer    || '',
      data.screen      || '',
      data.sessionId   || '',
      data.visitorId   || '',
      data.ip          || '',
      data.city        || '',
      data.region      || '',
      data.country     || '',
      data.device      || '',
      data.browser     || '',
      data.os          || '',
      data.utmSource   || '',
      data.utmMedium   || '',
      data.utmCampaign || ''
    ]);

    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ============ ANALYTICS — READ / AGGREGATE ============

/**
 * Returns aggregated analytics for the last N days (or last H hours).
 * Called from doGet with action=analytics&days=30  OR  action=analytics&hours=24
 */
function getAnalyticsData(days, hours) {
  var sheet;
  try {
    sheet = getOrCreateAnalyticsSheet();
  } catch (e) {
    return { error: 'Analytics sheet not available: ' + e.message };
  }

  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { pageviews: [], events: [], topPages: [], visitors: 0, sessions: 0 };
  }

  var numCols = Math.min(sheet.getLastColumn(), 20);
  var data = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();

  // Cutoff: either exact timestamp (hours mode) or midnight date (days mode)
  var useHourCutoff = hours != null;
  var cutoff = new Date();
  var cutoffMs, cutoffStr;
  if (useHourCutoff) {
    cutoff.setTime(cutoff.getTime() - hours * 3600000);
    cutoffMs = cutoff.getTime();
    cutoffStr = Utilities.formatDate(cutoff, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  } else {
    cutoff.setDate(cutoff.getDate() - days);
    cutoff.setHours(0, 0, 0, 0);
    cutoffStr = Utilities.formatDate(cutoff, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    cutoffMs = cutoff.getTime();
  }

  // Accumulators
  var pvByDay     = {};
  var eventCounts = {};
  var pageCounts  = {};
  var visitors    = {};
  var sessions    = {};
  var firstSeenMs = {};
  var referrers   = {};
  var devices     = { mobile: 0, tablet: 0, desktop: 0 };
  var cities      = {};
  var countries   = {};
  var utmSources  = {};
  var utmMediums  = {};
  var utmCampaigns = {};
  var utmBreakdown = {}; // key: "source|medium|campaign"
  var browsers    = {};
  var osBreakdown = {};
  var timeOnPage  = [];
  var scrollDepths = [];
  var byDayOfWeek = { 0:0, 1:0, 2:0, 3:0, 4:0, 5:0, 6:0 };
  var recentActivity = [];
  var bookingFunnel = { service: 0, datetime: 0, details: 0, payment: 0, complete: 0 };

  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    // row[1] may be a Date object if Sheets auto-formatted the column — normalize to "yyyy-MM-dd"
    var day = row[1] instanceof Date
      ? Utilities.formatDate(row[1], Session.getScriptTimeZone(), 'yyyy-MM-dd')
      : (row[1] || '').toString().substring(0, 10);

    // First time each visitor was ever seen, including rows before the period, to tell new from returning
    var firstVid = (row[9] || '').toString();
    if (firstVid) {
      var firstMs = row[0] instanceof Date ? row[0].getTime() : new Date((row[0] || '').toString()).getTime();
      if (!firstMs || isNaN(firstMs)) firstMs = new Date(day).getTime();
      if (!isNaN(firstMs) && (firstSeenMs[firstVid] === undefined || firstMs < firstSeenMs[firstVid])) firstSeenMs[firstVid] = firstMs;
    }

    // For 24h mode compare exact timestamp; for day mode compare date string
    if (useHourCutoff) {
      var rowTs = row[0] instanceof Date ? row[0].getTime() : new Date((row[0] || '').toString()).getTime();
      if (!rowTs || isNaN(rowTs) || rowTs < cutoffMs) continue;
    } else {
      if (!day || day < cutoffStr) continue;
    }

    var event   = (row[2]  || '').toString();
    var url     = (row[4]  || '').toString();
    var evData  = (row[5]  || '').toString();
    var ref     = (row[6]  || '').toString();
    var sid     = (row[8]  || '').toString();
    var vid     = (row[9]  || '').toString();
    var city    = numCols >= 12 ? (row[11] || '').toString() : '';
    var country = numCols >= 14 ? (row[13] || '').toString() : '';
    var device  = numCols >= 15 ? (row[14] || '').toString() : '';
    var browser = numCols >= 16 ? (row[15] || '').toString() : '';
    var os      = numCols >= 17 ? (row[16] || '').toString() : '';
    var utmSrc  = numCols >= 18 ? (row[17] || '').toString() : '';
    var utmMed  = numCols >= 19 ? (row[18] || '').toString() : '';
    var utmCmp  = numCols >= 20 ? (row[19] || '').toString() : '';
    var ts      = (row[0]  || '').toString();

    // Page views by day
    if (event === 'pageview') {
      pvByDay[day] = (pvByDay[day] || 0) + 1;
      pageCounts[url || '/'] = (pageCounts[url || '/'] || 0) + 1;
      // Day of week from timestamp
      try {
        var dow = new Date(ts).getDay();
        if (!isNaN(dow)) byDayOfWeek[dow] = (byDayOfWeek[dow] || 0) + 1;
      } catch(e) {}
    }

    // Event counts (exclude noise events)
    if (event && event !== 'pageview' && event !== 'scroll_depth' && event !== 'time_on_page') {
      eventCounts[event] = (eventCounts[event] || 0) + 1;
    }

    // Time on page
    if (event === 'time_on_page') {
      var secs = parseInt(evData);
      if (!isNaN(secs) && secs > 1 && secs < 3600) timeOnPage.push(secs);
    }

    // Scroll depth
    if (event === 'scroll_depth') {
      var depth = parseFloat(evData);
      // Older rows were stored by Sheets as fractions ("25%" became 0.25); milestones are never below 25
      if (!isNaN(depth) && depth > 0 && depth <= 1) depth = depth * 100;
      if (!isNaN(depth)) scrollDepths.push(Math.round(depth));
    }

    // Booking funnel
    if (event === 'booking_step' && bookingFunnel.hasOwnProperty(evData)) bookingFunnel[evData]++;
    if (event === 'booking_complete') bookingFunnel.complete++;

    // Unique visitors & sessions
    if (vid) visitors[vid] = true;
    if (sid) sessions[sid] = true;

    // Referrers
    if (ref) {
      try {
        var host = ref.replace(/https?:\/\//, '').split('/')[0];
        if (host && host.indexOf('royalcolor') === -1) referrers[host] = (referrers[host] || 0) + 1;
      } catch (e) {}
    }

    // Devices
    if (device === 'mobile') devices.mobile++;
    else if (device === 'tablet') devices.tablet++;
    else if (device === 'desktop') devices.desktop++;

    // Cities
    if (city) cities[city] = (cities[city] || 0) + 1;

    // Countries
    if (country) countries[country] = (countries[country] || 0) + 1;

    // UTM sources / mediums / campaigns / combined breakdown
    if (utmSrc) utmSources[utmSrc] = (utmSources[utmSrc] || 0) + 1;
    if (utmMed) utmMediums[utmMed] = (utmMediums[utmMed] || 0) + 1;
    if (utmCmp) utmCampaigns[utmCmp] = (utmCampaigns[utmCmp] || 0) + 1;
    if (utmSrc || utmMed || utmCmp) {
      var bkey = (utmSrc || '(none)') + '|' + (utmMed || '(none)') + '|' + (utmCmp || '(none)');
      utmBreakdown[bkey] = (utmBreakdown[bkey] || 0) + 1;
    }

    // Browsers
    if (browser) browsers[browser] = (browsers[browser] || 0) + 1;

    // OS
    if (os) osBreakdown[os] = (osBreakdown[os] || 0) + 1;

    // Recent activity (collect pageviews for feed, keep last 20)
    if (event === 'pageview' && recentActivity.length < 200) {
      recentActivity.push({ ts: ts, url: url, city: city, country: country, device: device, browser: browser });
    }
  }

  // Build sorted arrays
  var pvArr = [];
  for (var d in pvByDay) pvArr.push({ date: d, views: pvByDay[d] });
  pvArr.sort(function (a, b) { return a.date < b.date ? -1 : 1; });

  var topPagesArr = [];
  for (var p in pageCounts) topPagesArr.push({ page: p, views: pageCounts[p] });
  topPagesArr.sort(function (a, b) { return b.views - a.views; });

  var evArr = [];
  for (var ev in eventCounts) evArr.push({ event: ev, count: eventCounts[ev] });
  evArr.sort(function (a, b) { return b.count - a.count; });

  var refArr = [];
  for (var r in referrers) refArr.push({ source: r, count: referrers[r] });
  refArr.sort(function (a, b) { return b.count - a.count; });

  var citiesArr = [];
  for (var c in cities) citiesArr.push({ city: c, count: cities[c] });
  citiesArr.sort(function (a, b) { return b.count - a.count; });

  var utmArr = [];
  for (var u in utmSources) utmArr.push({ source: u, count: utmSources[u] });
  utmArr.sort(function (a, b) { return b.count - a.count; });

  var utmMedArr = [];
  for (var um in utmMediums) utmMedArr.push({ medium: um, count: utmMediums[um] });
  utmMedArr.sort(function (a, b) { return b.count - a.count; });

  var utmCmpArr = [];
  for (var uc in utmCampaigns) utmCmpArr.push({ campaign: uc, count: utmCampaigns[uc] });
  utmCmpArr.sort(function (a, b) { return b.count - a.count; });

  var utmBreakdownArr = [];
  for (var bk in utmBreakdown) {
    var parts = bk.split('|');
    utmBreakdownArr.push({
      source:   parts[0] === '(none)' ? '' : parts[0],
      medium:   parts[1] === '(none)' ? '' : parts[1],
      campaign: parts[2] === '(none)' ? '' : parts[2],
      count:    utmBreakdown[bk]
    });
  }
  utmBreakdownArr.sort(function (a, b) { return b.count - a.count; });

  var browsersArr = [];
  for (var br in browsers) browsersArr.push({ browser: br, count: browsers[br] });
  browsersArr.sort(function (a, b) { return b.count - a.count; });

  var osArr = [];
  for (var os in osBreakdown) osArr.push({ os: os, count: osBreakdown[os] });
  osArr.sort(function (a, b) { return b.count - a.count; });

  var countriesArr = [];
  for (var cn in countries) countriesArr.push({ country: cn, count: countries[cn] });
  countriesArr.sort(function (a, b) { return b.count - a.count; });

  var avgScrollDepth = scrollDepths.length > 0
    ? Math.round(scrollDepths.reduce(function(a, b) { return a + b; }, 0) / scrollDepths.length)
    : 0;

  var avgTime = timeOnPage.length > 0
    ? Math.round(timeOnPage.reduce(function(a, b) { return a + b; }, 0) / timeOnPage.length)
    : 0;

  // New vs returning: visitor is "new" if their first-seen date is within the cutoff window
  var totalVisitorCount = Object.keys(visitors).length;
  var newVisitorCount = 0;
  for (var v in visitors) {
    if (firstSeenMs[v] === undefined || firstSeenMs[v] >= cutoffMs) newVisitorCount++;
  }
  var returningVisitorCount = totalVisitorCount - newVisitorCount;

  // Sort recent activity newest first, take top 20
  recentActivity.sort(function(a, b) { return a.ts < b.ts ? 1 : -1; });
  recentActivity = recentActivity.slice(0, 20);

  // Day of week labels
  var dowLabels = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  var dowArr = dowLabels.map(function(label, idx) { return { day: label, count: byDayOfWeek[idx] || 0 }; });

  return {
    pageviews:          pvArr,
    topPages:           topPagesArr.slice(0, 10),
    events:             evArr,
    referrers:          refArr.slice(0, 10),
    bookingFunnel:      bookingFunnel,
    visitors:           totalVisitorCount,
    newVisitors:        newVisitorCount,
    returningVisitors:  returningVisitorCount,
    sessions:           Object.keys(sessions).length,
    days:               days,
    devices:            devices,
    topCities:          citiesArr.slice(0, 10),
    topCountries:       countriesArr.slice(0, 10),
    utmSources:         utmArr.slice(0, 10),
    utmMediums:         utmMedArr.slice(0, 10),
    utmCampaigns:       utmCmpArr.slice(0, 10),
    utmBreakdown:       utmBreakdownArr.slice(0, 25),
    browsers:           browsersArr,
    osBreakdown:        osArr,
    avgTimeOnPage:      avgTime,
    avgScrollDepth:     avgScrollDepth,
    byDayOfWeek:        dowArr,
    recentActivity:     recentActivity
  };
}

// ============ CUSTOMER INTAKE (Event QR Code Lead Capture) ============

/**
 * Returns the Leads sheet (in the same spreadsheet as Analytics),
 * creating it with headers if it doesn't exist.
 */
function getOrCreateLeadsSheet() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('ANALYTICS_SHEET_ID');
  var ss;
  if (sheetId) {
    ss = SpreadsheetApp.openById(sheetId);
  } else {
    ss = SpreadsheetApp.create('Royal Color Analytics');
    PropertiesService.getScriptProperties().setProperty('ANALYTICS_SHEET_ID', ss.getId());
  }

  var sheet = ss.getSheetByName('Leads');
  if (!sheet) {
    sheet = ss.insertSheet('Leads');
    sheet.appendRow([
      'Timestamp', 'Name', 'Phone', 'Email', 'Event/Source', 'Notes',
      'Consent', 'IP', 'UserAgent'
    ]);
    sheet.setFrozenRows(1);
    sheet.getRange('1:1').setFontWeight('bold');
    sheet.setColumnWidth(1, 160);
    sheet.setColumnWidth(2, 180);
    sheet.setColumnWidth(3, 140);
    sheet.setColumnWidth(4, 220);
    sheet.setColumnWidth(5, 160);
    sheet.setColumnWidth(6, 240);
  }
  return sheet;
}

/**
 * Logs a new customer intake submission and emails Daphna a notification.
 * Expected fields: name, phone, email, eventSource, notes, consent
 */
function logIntake(data) {
  try {
    var name  = (data.name  || '').toString().trim();
    var phone = (data.phone || '').toString().trim();
    var email = (data.email || '').toString().trim();

    if (!name)  return { ok: false, error: 'Name is required.' };
    if (!phone && !email) return { ok: false, error: 'Please provide a phone number or email.' };
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: 'Please enter a valid email address.' };
    }

    var sheet = getOrCreateLeadsSheet();
    var ts = new Date();

    sheet.appendRow([
      ts,
      name,
      phone,
      email,
      (data.eventSource || '').toString(),
      (data.notes       || '').toString(),
      data.consent ? 'Yes' : 'No',
      (data.ip          || '').toString(),
      (data.userAgent   || '').toString()
    ]);

    // Email notification (best-effort)
    try {
      var body =
        'New Customer Intake!\n\n' +
        'Name:   ' + name + '\n' +
        'Phone:  ' + (phone || '—') + '\n' +
        'Email:  ' + (email || '—') + '\n' +
        'Event:  ' + (data.eventSource || '—') + '\n' +
        'Notes:  ' + (data.notes || '—') + '\n' +
        'Consent to contact: ' + (data.consent ? 'Yes' : 'No') + '\n\n' +
        'Logged at ' + ts.toLocaleString();

      GmailApp.sendEmail(
        CONFIG.CALENDAR_ID,
        '✨ New Lead: ' + name + (data.eventSource ? ' (' + data.eventSource + ')' : ''),
        body
      );
    } catch (e) { /* swallow */ }

    return { ok: true, message: 'Thanks, ' + name.split(' ')[0] + '! You\'re on the list.' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Returns the most recent leads (newest first), capped at `limit` rows.
 * Called from doGet with action=getLeads&limit=500
 */
function getLeads(limit) {
  try {
    var sheet = getOrCreateLeadsSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return { leads: [] };

    var max = Math.min(lastRow - 1, limit || 500);
    var startRow = lastRow - max + 1;
    var data = sheet.getRange(startRow, 1, max, 9).getValues();

    var tz = Session.getScriptTimeZone();
    var leads = [];
    for (var i = 0; i < data.length; i++) {
      var r = data[i];
      var ts = r[0];
      var tsStr = ts instanceof Date
        ? Utilities.formatDate(ts, tz, 'yyyy-MM-dd HH:mm')
        : (ts || '').toString();
      var tsIso = ts instanceof Date ? ts.toISOString() : (ts || '').toString();
      leads.push({
        id:          tsIso,
        timestamp:   tsStr,
        name:        (r[1] || '').toString(),
        phone:       (r[2] || '').toString(),
        email:       (r[3] || '').toString(),
        eventSource: (r[4] || '').toString(),
        notes:       (r[5] || '').toString(),
        consent:     (r[6] || '').toString(),
        ip:          (r[7] || '').toString(),
        userAgent:   (r[8] || '').toString()
      });
    }
    leads.reverse();   // newest first
    return { leads: leads, total: lastRow - 1 };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * Manually add a lead from the admin Leads page.
 * Same fields as logIntake but does not send the customer notification email.
 */
function addLead(data) {
  try {
    var name  = (data.name  || '').toString().trim();
    var phone = (data.phone || '').toString().trim();
    var email = (data.email || '').toString().trim();

    if (!name) return { ok: false, error: 'Name is required.' };
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: 'Please enter a valid email address.' };
    }

    var sheet = getOrCreateLeadsSheet();
    var ts = new Date();

    sheet.appendRow([
      ts,
      name,
      phone,
      email,
      (data.eventSource || '').toString(),
      (data.notes       || '').toString(),
      data.consent ? 'Yes' : 'No',
      'admin',
      'admin-entry'
    ]);

    return { ok: true, id: ts.toISOString() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Delete a lead by its timestamp id (ISO string from getLeads).
 */
function deleteLead(data) {
  try {
    var id = (data.id || '').toString();
    if (!id) return { ok: false, error: 'Missing lead id.' };

    var targetMs = new Date(id).getTime();
    if (isNaN(targetMs)) return { ok: false, error: 'Invalid lead id.' };

    var sheet = getOrCreateLeadsSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return { ok: false, error: 'No leads to delete.' };

    var values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < values.length; i++) {
      var ts = values[i][0];
      var rowMs = ts instanceof Date ? ts.getTime() : new Date((ts || '').toString()).getTime();
      if (!isNaN(rowMs) && rowMs === targetMs) {
        sheet.deleteRow(i + 2);
        return { ok: true };
      }
    }
    return { ok: false, error: 'Lead not found.' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
