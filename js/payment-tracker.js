(function () {
    'use strict';
    var records = [];
    var editing = null;
    var busy = false;
    var ready = false;
    var $ = function (id) { return document.getElementById(id); };
    var money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

    function cents(value) {
        var match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
        if (!match) return NaN;
        return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    }

    function showError(id, message) {
        $(id).textContent = message;
        $(id).hidden = !message;
    }

    function setBusy(value) {
        busy = value;
        $('save').disabled = value || !ready;
        $('refresh').disabled = value;
        $('recordRows').querySelectorAll('button').forEach(function (button) { button.disabled = value || !ready; });
    }

    function resetForm() {
        editing = null;
        $('paymentForm').reset();
        $('formTitle').textContent = 'Add customer';
        $('save').textContent = 'Add customer';
        $('cancel').hidden = true;
        showError('formError', '');
    }

    function render() {
        var totals = records.reduce(function (sum, record) {
            sum.total += record.totalCents;
            sum.paid += record.paidCents;
            return sum;
        }, { total: 0, paid: 0 });
        $('totalCharged').textContent = money.format(totals.total / 100);
        $('totalReceived').textContent = money.format(totals.paid / 100);
        $('totalOwed').textContent = money.format((totals.total - totals.paid) / 100);
        var body = $('recordRows');
        body.replaceChildren();
        records.forEach(function (record) {
            var row = document.createElement('tr');
            [record.name, record.service || '—', money.format(record.totalCents / 100),
                money.format(record.paidCents / 100), money.format((record.totalCents - record.paidCents) / 100)]
                .forEach(function (value) {
                    var cell = document.createElement('td');
                    cell.textContent = value;
                    row.appendChild(cell);
                });
            var actions = document.createElement('td');
            var edit = document.createElement('button');
            edit.type = 'button';
            edit.textContent = 'Edit';
            edit.setAttribute('aria-label', 'Edit ' + record.name);
            edit.onclick = function () {
                editing = record;
                $('customerName').value = record.name;
                $('service').value = record.service;
                $('total').value = (record.totalCents / 100).toFixed(2);
                $('paid').value = (record.paidCents / 100).toFixed(2);
                $('formTitle').textContent = 'Edit customer';
                $('save').textContent = 'Save changes';
                $('cancel').hidden = false;
                showError('formError', '');
                $('customerName').focus();
            };
            var remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', 'Delete ' + record.name);
            remove.onclick = function () {
                if (!confirm('Delete the payment record for ' + record.name + '?')) return;
                setBusy(true);
                rcAdmin.call('deletePayment', { id: record.id, version: record.version })
                    .then(function (result) {
                        if (!result.ok) throw new Error(result.error || 'Could not delete the record.');
                        if (editing && editing.id === record.id) resetForm();
                        return load();
                    })
                    .catch(function (error) {
                        ready = false;
                        $('status').textContent = 'Delete may not have completed: ' + error.message + ' Refresh before trying again.';
                    })
                    .finally(function () { setBusy(false); });
            };
            actions.append(edit, remove);
            row.appendChild(actions);
            body.appendChild(row);
        });
        $('records').hidden = records.length === 0;
        $('status').textContent = records.length ? records.length + ' customer record(s)' : 'No customers yet. Add one above.';
    }

    function load() {
        ready = false;
        setBusy(true);
        $('status').textContent = 'Loading customer payments…';
        return rcAdmin.call('adminPayments').then(function (result) {
            if (!result.ok || !Array.isArray(result.records)) throw new Error(result.error || 'Invalid response from the server.');
            records = result.records;
            ready = true;
            render();
        }).catch(function (error) {
            $('records').hidden = true;
            $('totalCharged').textContent = '—';
            $('totalReceived').textContent = '—';
            $('totalOwed').textContent = '—';
            $('status').textContent = 'Could not load customer payments: ' + error.message + ' Refresh to try again.';
            throw error;
        }).finally(function () { setBusy(false); });
    }

    $('paymentForm').addEventListener('submit', function (event) {
        event.preventDefault();
        if (busy || !ready) return;
        var total = cents($('total').value);
        var paid = cents($('paid').value);
        if (!$('customerName').value.trim() || !Number.isSafeInteger(total) || !Number.isSafeInteger(paid) ||
            total > 100000000 || paid > total) {
            showError('formError', 'Enter a name and valid amounts. Received cannot exceed the total charge.');
            return;
        }
        setBusy(true);
        showError('formError', '');
        rcAdmin.call('savePayment', {
            id: editing ? editing.id : '',
            version: editing ? editing.version : 0,
            name: $('customerName').value,
            service: $('service').value,
            totalCents: total,
            paidCents: paid
        }).then(function (result) {
            if (!result.ok) throw new Error(result.error || 'Could not save the record.');
            resetForm();
            return load();
        }).catch(function (error) {
            ready = false;
            showError('formError', 'Save may not have completed: ' + error.message + ' Refresh before trying again.');
        }).finally(function () { setBusy(false); });
    });

    $('cancel').addEventListener('click', resetForm);
    $('refresh').addEventListener('click', function () { load().catch(function () {}); });
    $('signOut').addEventListener('click', function () { rcAdmin.signOut(); location.reload(); });
    setBusy(false);
    rcAdmin.start({
        container: 'googleSignIn',
        onSignedIn: function () {
            $('authLogin').hidden = true;
            $('tracker').hidden = false;
            load().catch(function () {});
        },
        onDenied: function () { $('loginError').hidden = false; }
    });
})();
