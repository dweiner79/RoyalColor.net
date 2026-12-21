const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

process.env.TZ = 'America/New_York';
const root = path.join(__dirname, '..');
const backend = fs.readFileSync(path.join(root, 'google-apps-script.gs'), 'utf8');
const client = fs.readFileSync(path.join(root, 'js', 'booking-window.js'), 'utf8');

function setup(today = '2026-12-16T10:00:00', windowDays = 90) {
    class FixedDate extends Date {
        constructor(...args) {
            super(...(args.length ? args : [today]));
        }
    }
    const events = [];
    const stored = {
        bookingWindowDays: windowDays,
        businessHours: Object.fromEntries(Array.from({ length: 7 }, (_, day) => [day, { start: 9, end: 14 }]))
    };
    const context = vm.createContext({
        Date: FixedDate,
        console,
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: () => JSON.stringify(stored),
                setProperty: () => {}
            })
        },
        CalendarApp: {
            getCalendarById: () => ({
                createEvent: (...args) => events.push(args)
            })
        },
        GmailApp: { sendEmail: () => {} }
    });
    vm.runInContext(backend + '\n' + client, context);
    context.getBusyPeriods = () => [];
    return { context, events };
}

function booking(date, time = '13:00') {
    return { date, time, duration: 90, service: 'Color Analysis', name: 'Test Client', email: 'client@example.com' };
}

test('30 calendar days includes the final evening and excludes day 31 across year, leap-day, and DST boundaries', () => {
    const cases = [
        ['2026-12-16T10:00:00', '2027-01-15', '2027-01-16'],
        ['2028-02-01T10:00:00', '2028-03-02', '2028-03-03'],
        ['2027-02-20T10:00:00', '2027-03-22', '2027-03-23']
    ];
    for (const [today, last, excluded] of cases) {
        const { context } = setup(today);
        assert.equal(context.rcBookingWindow.containsDate(new Date(last + 'T23:59:59.999')), true);
        assert.equal(context.rcBookingWindow.containsDate(new Date(excluded + 'T00:00:00')), false);
        assert.equal(context.createBooking(booking(last)).success, true);
        assert.equal(context.createBooking(booking(excluded)).success, false);
    }
});

test('older saved 90-day settings cannot bypass the 30-day server limit', () => {
    const { context, events } = setup();
    assert.equal(context.getBookingConfig().bookingWindowDays, 30);
    const result = context.createBooking(booking('2027-01-16'));
    assert.equal(result.success, false);
    assert.match(result.error, /contact Daphna directly/);
    assert.equal(events.length, 0);
    assert.equal(context.createBooking(booking('2027-01-15')).success, true);
    assert.equal(events.length, 3);
});

test('month and legacy slot endpoints agree on the inclusive cutoff', () => {
    const { context } = setup();
    const month = context.getMonthWithSlots(2027, 1, 90);
    assert.equal(month.availability['2027-01-15'], true);
    assert.equal(month.availability['2027-01-16'], false);
    assert.equal(month.slots['2027-01-16'], undefined);
    assert.ok(context.getAvailableSlots('2027-01-15', 90).slots.length > 0);
    const excluded = context.getAvailableSlots('2027-01-16', 90);
    assert.equal(excluded.slots.length, 0);
    assert.match(excluded.error, /contact Daphna directly/);
});

test('shorter existing windows and minimum notice continue to apply', () => {
    const { context } = setup('2026-12-16T10:00:00', 14);
    assert.equal(context.createBooking(booking('2026-12-30')).success, true);
    assert.equal(context.createBooking(booking('2026-12-31')).success, false);
    assert.equal(context.createBooking(booking('2026-12-17')).success, false);
    assert.equal(context.createBooking(booking('2026-12-18')).success, true);
});

test('admin API rejects booking windows exceeding 30 days', () => {
    const { context } = setup();
    for (const value of [31, 90, 365, 29.5]) {
        const result = context.saveBookingConfig({ bookingWindowDays: value });
        assert.equal(result.ok, false);
        assert.match(result.error, /between 7 and 30/);
    }
});

test('Sunday availability and booking work while saved Sunday hours remain configurable', () => {
    const { context, events } = setup();
    assert.equal(context.rcBookingWindow.containsDate(new Date('2027-01-10T09:00:00')), true);
    assert.equal(context.getMonthWithSlots(2027, 1, 90).availability['2027-01-10'], true);
    assert.ok(context.getAvailableSlots('2027-01-10', 90).slots.length > 0);
    assert.equal(context.createBooking(booking('2027-01-10', '09:00')).success, true);
    assert.equal(events.length, 3);
    context.PropertiesService.getScriptProperties = () => ({ getProperty: () => null });
    assert.equal(context.getBookingConfig().businessHours[0].start, 9);
    context.PropertiesService.getScriptProperties = () => ({
        getProperty: () => JSON.stringify({ businessHours: { 0: null, 1: { start: 9, end: 14 } } })
    });
    assert.equal(context.getAvailableSlots('2027-01-10', 90).slots.length, 0);
});

test('Saturdays stay closed despite older saved hours and cannot create calendar events', () => {
    const { context, events } = setup();
    assert.equal(context.getBookingConfig().businessHours[6], undefined);
    assert.equal(context.getBookingConfig().businessHours[5].start, 9);
    assert.equal(context.getAvailableSlots('2027-01-09', 90).slots.length, 0);
    const month = context.getMonthWithSlots(2027, 1, 90);
    assert.equal(month.availability['2027-01-09'], false);
    assert.equal(month.slots['2027-01-09'], undefined);
    assert.equal(month.availability['2027-01-08'], true);
    const result = context.createBooking(booking('2027-01-09'));
    assert.equal(result.success, false);
    assert.match(result.error, /Saturdays/);
    assert.equal(events.length, 0);
    assert.equal(context.createBooking(booking('2027-01-08')).success, true);
    assert.equal(events.length, 3);
    const save = context.saveBookingConfig({ businessHours: { 6: { start: 10, end: 14 } } });
    assert.equal(save.ok, false);
    assert.match(save.error, /Saturdays/);
});

test('calendar navigation spans only months intersecting the next 30 days', () => {
    const { context } = setup();
    assert.equal(context.rcBookingWindow.containsMonth(2026, 11), false);
    assert.equal(context.rcBookingWindow.containsMonth(2026, 12), true);
    assert.equal(context.rcBookingWindow.containsMonth(2026, 13), true);
    assert.equal(context.rcBookingWindow.containsMonth(2027, 2), false);
    const february = setup('2027-01-31T10:00:00').context;
    assert.equal(february.rcBookingWindow.containsMonth(2027, 3), true);
    assert.equal(february.rcBookingWindow.containsMonth(2027, 4), false);
});

for (const name of ['booking.html', 'booking-mobile.html']) {
    test(`${name} filters backend availability beyond the window and guards submission`, () => {
        const html = fs.readFileSync(path.join(root, name), 'utf8');
        const { context } = setup();
        const elements = {};
        const element = () => ({
            innerHTML: '', children: [], style: {},
            appendChild(child) { this.children.push(child); },
            setAttribute() {}, addEventListener() {}
        });
        context.document = {
            getElementById: id => elements[id] || (elements[id] = element()),
            createElement: element
        };
        context.$ = context.document.getElementById;
        context.el = (tag, cls, text) => Object.assign(element(), { tag, className: cls, textContent: text });
        context.pad = n => String(n).padStart(2, '0');
        context.longDate = key => key;
        context.pickDate = () => {};
        context.parseKey = key => new Date(key + 'T00:00:00');
        context.MIN_ADVANCE_DAYS = 2;
        context.S = { calYear: 2027, calMonth: 1, availability: { '2027-01-08': true, '2027-01-09': true, '2027-01-15': true, '2027-01-16': true } };
        for (const fn of ['renderCalendar', 'submitBooking', 'changeMonth']) {
            const source = html.match(new RegExp('function ' + fn + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'))[0];
            vm.runInContext(source, context);
        }
        context.renderCalendar();
        if (name === 'booking.html') {
            assert.match(elements.calBody.innerHTML, /pickDate\('2027-01-15'\)/);
            assert.doesNotMatch(elements.calBody.innerHTML, /pickDate\('2027-01-16'\)/);
            assert.match(elements.calBody.innerHTML, /pickDate\('2027-01-08'\)/);
            assert.doesNotMatch(elements.calBody.innerHTML, /pickDate\('2027-01-09'\)/);
        } else {
            const days = elements.calBody.children[0].children.filter(child => child.tag === 'button');
            assert.equal(days[14].disabled, false);
            assert.equal(days[15].disabled, true);
            assert.equal(days[7].disabled, false);
            assert.equal(days[8].disabled, true);
        }
        let warning;
        context.showToast = context.toast = message => { warning = message; };
        context.S.selDate = '2027-01-16';
        context.submitBooking();
        assert.match(warning, /30 days/);
        warning = undefined;
        context.S.selDate = '2027-01-09';
        context.submitBooking();
        assert.match(warning, /Saturdays/);
        context.changeMonth(1);
        assert.equal(context.S.calMonth, 1);
    });
}
