const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'google-apps-script.gs'), 'utf8');

function setup(options = {}) {
    const sent = [];
    const logs = [];
    const properties = { REVIEW_REQUESTS_ENABLED: 'true' };
    const triggers = [];
    let released = 0;
    const event = {
        state: '',
        getDescription: () => 'Review status: completed\nService: Color Analysis\n' +
            'Client: Test Client\nEmail: client@example.com\nPhone: Not provided\n' +
            'Notes: None\n---\nBooked via website on test date',
        getEndTime: () => new Date(Date.now() - 2 * 86400000),
        getTag() { return this.state; },
        setTag(key, value) { this.state = value; },
        getId: () => 'event-1',
        ...options.event
    };
    const context = vm.createContext({
        console: {
            log: message => logs.push(message),
            warn: message => logs.push(message),
            error: message => logs.push(message)
        },
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: key => properties[key],
                setProperty: (key, value) => { properties[key] = value; }
            })
        },
        LockService: { getScriptLock: () => ({
            waitLock: () => {},
            releaseLock: () => released++
        }) },
        CalendarApp: { getCalendarById: () => ({ getEvents: () => [event] }) },
        MailApp: {
            getRemainingDailyQuota: () => options.quota ?? 100,
            sendEmail: email => {
                if (options.sendError) throw new Error('Mail service unavailable');
                sent.push(email);
            }
        },
        ScriptApp: {
            getProjectTriggers: () => triggers,
            newTrigger: handler => ({
                timeBased: () => ({
                    everyHours: () => ({
                        create: () => triggers.push({ getHandlerFunction: () => handler })
                    })
                })
            })
        }
    });
    vm.runInContext(source, context);
    return { context, event, sent, logs, properties, triggers, released: () => released };
}

test('completed appointments send one honest-review request across repeated runs', () => {
    const run = setup();
    run.context.sendReviewRequests();
    run.context.sendReviewRequests();
    assert.equal(run.sent.length, 1);
    assert.equal(run.sent[0].to, 'client@example.com');
    assert.match(run.sent[0].body, /honest Google review/);
    assert.match(run.sent[0].body, /whatever your experience/);
    assert.equal(run.event.state, 'sent');
    assert.equal(run.released(), 2);
});

test('uncompleted appointments and completion markers inside notes are not eligible', () => {
    const run = setup();
    const original = run.event.getDescription();
    run.event.getDescription = () => original.replace(/^Review status: completed\n/, '') +
        '\nReview status: completed\n';
    run.context.sendReviewRequests();
    assert.equal(run.sent.length, 0);
});

test('recently ended appointments wait at least 24 hours', () => {
    const run = setup({ event: { getEndTime: () => new Date(Date.now() - 3600000) } });
    run.context.sendReviewRequests();
    assert.equal(run.sent.length, 0);
});

test('quota failures are explicit and leave the appointment eligible for a later run', () => {
    const run = setup({ quota: 0 });
    assert.throws(() => run.context.sendReviewRequests(), /quota exhausted/);
    assert.equal(run.event.state, '');
    assert.equal(run.released(), 1);
    assert.match(run.logs[0], /failed/);
});

test('ambiguous send failures are surfaced and not automatically retried', () => {
    const run = setup({ sendError: true });
    assert.throws(() => run.context.sendReviewRequests(), /Mail service unavailable/);
    assert.equal(run.event.state, 'sending');
    run.context.sendReviewRequests();
    assert.match(run.logs.at(-1), /manual verification/);
    assert.equal(run.released(), 2);
});

test('multiple email recipients are rejected before sending', () => {
    const run = setup();
    const description = run.event.getDescription();
    run.event.getDescription = () => description.replace(
        'client@example.com', 'client@example.com,other@example.com'
    );
    assert.throws(() => run.context.sendReviewRequests(), /invalid client details/);
    assert.equal(run.sent.length, 0);
});

test('installer does not create duplicate hourly triggers and disabled runs send nothing', () => {
    const run = setup();
    delete run.properties.REVIEW_REQUESTS_ENABLED;
    run.context.sendReviewRequests();
    assert.equal(run.sent.length, 0);
    run.context.installReviewRequestTrigger();
    run.context.installReviewRequestTrigger();
    assert.equal(run.triggers.length, 1);
    assert.equal(run.properties.REVIEW_REQUESTS_ENABLED, 'true');
});
