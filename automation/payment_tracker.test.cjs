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
        getRange(row, column, count = 1) {
            return {
                getValues: () => rows.slice(row - 1, row - 1 + count),
                setValue: value => { rows[row - 1][column - 1] = value; }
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
    for (const type of ['adminPayments', 'savePayment', 'deletePayment']) {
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
        'total', 'paid', 'signOut', 'authLogin', 'tracker', 'loginError'];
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
