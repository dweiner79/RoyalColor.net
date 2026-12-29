const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const pages = ['booking.html', 'booking-mobile.html'].map((name) => ({
    name,
    html: fs.readFileSync(path.join(root, name), 'utf8')
}));

function extractFunction(source, name) {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    assert.ok(match, `${name} should be defined`);
    return match[0];
}

for (const page of pages) {
    test(`${page.name} keeps all booking scripts syntactically valid`, () => {
        const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
        let match;
        let index = 0;
        while ((match = scripts.exec(page.html))) {
            if (!match[2].trim() || /type=["']application\/ld\+json["']/i.test(match[1])) continue;
            assert.doesNotThrow(() => new vm.Script(match[2]), `inline script ${index} should parse`);
            index++;
        }
        assert.ok(index > 0, 'page should include inline booking scripts');
    });

    test(`${page.name} turns paid styling services into free consultations`, () => {
        const transform = extractFunction(page.html, 'prepareConsultationServices');
        const prepare = vm.runInNewContext(`(${transform})`);
        const result = JSON.parse(JSON.stringify(prepare([
            { name: 'Color Analysis', price: 279, duration: 90, bookableOnline: true },
            { name: 'Wardrobe Edit', price: 198, duration: 120, bookableOnline: true },
            { name: 'Personal Shopping', price: 198, duration: 120, bookableOnline: true },
            { name: 'Group Color Party', price: 225, duration: 120, bookableOnline: false }
        ])));

        assert.deepEqual(result.map((service) => service.name), [
            'Color Analysis',
            'Wardrobe Edit Consultation',
            'Personal Shopping Consultation',
            'Group Color Party'
        ]);
        for (const service of result.slice(1, 3)) {
            assert.equal(service.price, 0);
            assert.equal(service.priceLabel, 'Free');
            assert.equal(service.duration, 30);
            assert.equal(service.label, '30 min');
            assert.equal(service.bookableOnline, true);
        }
        const disabled = JSON.parse(JSON.stringify(prepare([
            { name: 'Wardrobe Edit', bookableOnline: false },
            { name: 'Personal Shopping', bookableOnline: false }
        ])));
        assert.deepEqual(disabled.map((service) => service.bookableOnline), [false, false]);
        assert.equal(result[0].duration, 90);
        assert.equal(result[3].bookableOnline, false);
    });
}

test('date and time details show approved service terms without payment or cancellation details', () => {
    assert.match(pages[0].html, /you'll receive a color wallet/i);
    assert.doesNotMatch(pages[0].html, /physical color wallet/i);
    for (const page of pages) {
        const helperName = page.name === 'booking.html' ? 'renderServiceDescription' : 'serviceDescription';
        const helper = extractFunction(page.html, helperName);
        for (const serviceName of ['Color Analysis', 'Wardrobe Edit Consultation', 'Personal Shopping Consultation']) {
            const result = {};
            const context = {
                S: { svc: { name: serviceName } },
                document: { getElementById: () => result },
                result
            };
            const output = vm.runInNewContext(
                page.name === 'booking.html'
                    ? `${helper}; renderServiceDescription(); result.innerHTML`
                    : `${helper}; serviceDescription(${JSON.stringify(serviceName)})`,
                context
            );
            assert.match(output, /Need to reschedule\?/);
            assert.doesNotMatch(output, /(?i:payment|paypal|zelle|venmo|cancel(?:lation)?)/);
            if (serviceName === 'Color Analysis') {
                assert.match(output, /Session fee: \$279/);
                assert.match(output, /A \$50 travel fee applies/);
                assert.match(output, /Daphna will contact you about your appointment details/);
                assert.match(output, /You(?:'ll| will) receive a color wallet/);
            } else {
                assert.match(output, /\$300 for the first 2 hours, then \$100 for each additional hour/);
            }
        }
    }
});
