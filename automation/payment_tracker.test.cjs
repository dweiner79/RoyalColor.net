const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'google-apps-script.gs'), 'utf8');

function setup() {
    const rows = [];
    const properties = {};
    let name = '';
    let releases = 0;
    let uuid = 0;
    const sheet = {
        setName(value) { name = value; },
        appendRow(row) { rows.push(row); },
        getLastRow() { return rows.length; },
        getMaxRows() { return 1000; },
        insertRowsAfter() {},
        getRange(row, column, count = 1) {
            return {
                getValues: () => rows.slice(row - 1, row - 1 + count),
                setValue: value => { rows[row - 1][column - 1] = value; },
                setValues: values => values.forEach((value, index) => { rows[row - 1 + index] = value; })
            };
        },
        deleteRow(row) { rows.splice(row - 1, 1); }
    };
    const spreadsheet = {
        getId: () => 'payments-id',
        getSheets: () => [sheet],
        getSheetByName: value => value === name ? sheet : null
    };
    const context = vm.createContext({
        PropertiesService: { getScriptProperties: () => ({
            getProperty: key => properties[key],
            setProperty: (key, value) => { properties[key] = value; }
        }) },
        SpreadsheetApp: { create: () => spreadsheet, openById: () => spreadsheet, flush: () => {} },
        LockService: { getScriptLock: () => ({
            waitLock: () => {},
            releaseLock: () => { releases++; }
        }) },
        Utilities: { getUuid: () => `id-${++uuid}` },
        ContentService: {
            MimeType: { JSON: 'json' },
            createTextOutput: text => ({ setMimeType: () => JSON.parse(text) })
        }
    });
    vm.runInContext(source, context);
    return { context, rows, properties, releases: () => releases };
}

function post(context, data) {
    return context.doPost({ postData: { contents: JSON.stringify(data) } });
}

test('authenticated records persist, update in cents, and delete with optimistic locking', () => {
    const { context, properties, rows, releases } = setup();
    context.checkAdmin = token => token === 'valid';
    const data = { type: 'savePayment', idToken: 'valid', name: '=Alice', service: 'Color', totalCents: 25025, paidCents: 5000 };
    const first = post(context, data);
    assert.equal(first.ok, true);
    assert.equal(properties.PAYMENTS_SHEET_ID, 'payments-id');
    assert.match(rows[1][0], /^\{/); // Names cannot become spreadsheet formulas.
    const list = post(context, { type: 'adminPayments', idToken: 'valid' });
    assert.equal(list.records[0].name, '=Alice');
    assert.equal(list.records[0].totalCents - list.records[0].paidCents, 20025);
    const update = post(context, { ...data, id: first.record.id, version: 1, paidCents: 10000 });
    assert.equal(update.record.version, 2);
    assert.equal(post(context, { ...data, id: first.record.id, version: 1 }).ok, false);
    assert.equal(post(context, { type: 'deletePayment', idToken: 'valid', id: first.record.id, version: 1 }).ok, false);
    assert.equal(post(context, { type: 'deletePayment', idToken: 'valid', id: first.record.id, version: 2 }).ok, true);
    assert.equal(post(context, { type: 'adminPayments', idToken: 'valid' }).records.length, 0);
    assert.equal(releases(), 7);
});

test('customer payment actions reject unauthorized requests without accessing the sheet', () => {
    const { context, rows } = setup();
    context.checkAdmin = () => false;
    for (const type of ['adminPayments', 'savePayment', 'deletePayment', 'syncPayments']) {
        assert.equal(post(context, { type }).error, 'unauthorized');
    }
    assert.equal(rows.length, 0);
});

test('invalid amounts and malformed records are rejected without silently changing data', () => {
    const { context, rows, releases } = setup();
    context.checkAdmin = () => true;
    for (const [totalCents, paidCents] of [[100, 101], [-1, 0], [100.5, 0], [100000001, 0]]) {
        assert.equal(post(context, { type: 'savePayment', name: 'Customer', totalCents, paidCents }).ok, false);
    }
    assert.equal(rows.length, 0);
    post(context, { type: 'savePayment', name: 'Customer', totalCents: 100, paidCents: 0 });
    rows[1][0] = '{"id":"broken"}';
    assert.match(post(context, { type: 'adminPayments' }).error, /invalid/);
    assert.equal(releases(), 2);
});

test('tracker displays balances and saves edited cumulative payments', async () => {
    class Element {
        constructor() { this.children = []; this.handlers = {}; this.value = ''; this.textContent = ''; }
        addEventListener(type, handler) { this.handlers[type] = handler; }
        appendChild(child) { this.children.push(child); }
        append(...children) { this.children.push(...children); }
        replaceChildren() { this.children = []; }
        querySelectorAll() { return this.children.flatMap(row => row.children.flatMap(cell => cell.children)); }
        setAttribute() {}
        focus() {}
        reset() {}
    }
    const ids = ['paymentForm', 'save', 'refresh', 'recordRows', 'formTitle', 'cancel', 'formError',
        'totalCharged', 'totalReceived', 'totalOwed', 'records', 'status', 'customerName', 'service',
        'total', 'paid', 'signOut', 'authLogin', 'tracker', 'loginError', 'excelDownload', 'excelFile'];
    const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
    let record = { id: '1', version: 1, name: 'Customer', service: 'Color', totalCents: 25025, paidCents: 5000 };
    let saved;
    const client = fs.readFileSync(path.join(root, 'js', 'payment-tracker.js'), 'utf8');
    const context = vm.createContext({
        document: { getElementById: id => elements[id], createElement: () => new Element() },
        rcAdmin: {
            start: options => options.onSignedIn(),
            call: (type, payload) => {
                if (type === 'adminPayments') return Promise.resolve({ ok: true, records: [record] });
                if (type === 'savePayment') {
                    saved = payload;
                    record = { ...record, ...payload, version: 2 };
                    return Promise.resolve({ ok: true, record });
                }
                throw new Error('Unexpected request: ' + type);
            }
        },
        Intl, confirm: () => true
    });
    vm.runInContext(client, context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.totalCharged.textContent, '$250.25');
    assert.equal(elements.totalReceived.textContent, '$50.00');
    assert.equal(elements.totalOwed.textContent, '$200.25');
    const row = elements.recordRows.children[0];
    row.children[5].children[0].onclick();
    assert.equal(elements.paid.value, '50.00');
    elements.paid.value = '100.10';
    elements.paymentForm.handlers.submit({ preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved.paidCents, 10010);
    assert.equal(saved.version, 1);
    assert.equal(elements.totalOwed.textContent, '$150.15');
});

test('Excel sync updates and adds atomically and refuses stale or repeated workbooks', () => {
    const { context } = setup();
    context.checkAdmin = () => true;
    const first = post(context, { type: 'savePayment', name: 'Customer', totalCents: 25025, paidCents: 5000 }).record;
    const added = { id: 'xlsx-11111111-2222-4333-8444-555555555555-3', version: 0,
        name: 'New customer', service: 'Color', totalCents: 10000, paidCents: 1000 };
    const existing = { ...first, paidCents: 10000 };
    assert.equal(post(context, { type: 'syncPayments', records: [existing, added] }).ok, true);
    let rows = post(context, { type: 'adminPayments' }).records;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].paidCents, 10000);
    assert.equal(rows[1].version, 1);
    assert.equal(post(context, { type: 'syncPayments', records: [existing, added] }).ok, false);
    const invalid = { ...rows[0], paidCents: rows[0].totalCents + 1 };
    assert.equal(post(context, { type: 'syncPayments', records: [invalid, { ...rows[1], paidCents: 2000 }] }).ok, false);
    rows = post(context, { type: 'adminPayments' }).records;
    assert.equal(rows[0].paidCents, 10000);
    assert.equal(rows[1].paidCents, 1000);
});

test('Excel workbook round-trips edits and new rows without exposing formulas as amounts', async () => {
    const readXlsxFile = require(path.join(root, 'js', 'vendor', 'read-excel-file.min.js'));
    const writeXlsxFile = require(path.join(root, 'js', 'vendor', 'write-excel-file.min.js'));
    const excel = require(path.join(root, 'js', 'payment-excel.js'));
    const id = '11111111-2222-4333-8444-555555555555';
    const buffer = await excel.create([{ id: 'customer-1', version: 1, name: 'Alice', service: 'Color',
        totalCents: 25025, paidCents: 5000 }], id);
    assert.equal((await excel.read(buffer))[0].paidCents, 5000);
    const sheets = await readXlsxFile(buffer, { worker: false });
    const rows = sheets[0].data;
    rows[1][3] = 100.1;
    rows.push(['Bob', 'Styling', 150, 25]);
    const write = () => writeXlsxFile(sheets, { worker: false }).toArrayBuffer();
    const edited = await write();
    const records = await excel.read(edited);
    assert.equal(records[0].paidCents, 10010);
    assert.equal(records[1].id, `xlsx-${id}-3`);
    assert.equal(records[1].version, 0);
    rows[1][2] = { type: 'Formula', value: '=1+1' };
    await assert.rejects(async () => excel.read(await write()), /amount/);
    rows[1][2] = 250.25;
    rows[1][5] = null;
    rows[1][6] = null;
    await assert.rejects(async () => excel.read(await write()), /record IDs/);
});
