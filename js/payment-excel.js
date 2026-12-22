(function (global, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./vendor/read-excel-file.min.js'), require('./vendor/write-excel-file.min.js'));
    } else {
        global.rcPaymentExcel = factory(global.readXlsxFile, global.writeXlsxFile);
    }
})(typeof window === 'undefined' ? globalThis : window, function (readXlsxFile, writeXlsxFile) {
    'use strict';
    var headers = ['Customer', 'Service', 'Total charge', 'Total received', 'Still owed', '_Record ID', '_Version'];

    function toCents(value, row) {
        var amount;
        if (typeof value === 'number' && Number.isFinite(value)) {
            amount = Math.round(value * 100);
            if (Math.abs(value * 100 - amount) > 0.000001) amount = NaN;
        } else if (typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
            var parts = value.trim().split('.');
            amount = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0'));
        }
        if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000000) {
            throw new Error('Row ' + row + ': enter an amount from 0 to 1,000,000 with at most two decimal places.');
        }
        return amount;
    }

    async function create(records, workbookId) {
        if (!writeXlsxFile) throw new Error('Excel support could not be loaded.');
        if (records.length > 1000) throw new Error('Excel sync supports up to 1,000 customer rows.');
        var rows = [headers];
        records.forEach(function (record, index) {
            var rowNumber = index + 2;
            rows.push([
                record.name, record.service, record.totalCents / 100, record.paidCents / 100,
                { type: 'Formula', value: '=C' + rowNumber + '-D' + rowNumber, format: '$#,##0.00' },
                record.id, record.version
            ]);
        });
        return writeXlsxFile([
            { sheet: 'Customers', data: rows, stickyRowsCount: 1,
                columns: headers.map(function (_, index) { return { width: index < 2 ? 28 : 18 }; }) },
            { sheet: '_Tracker', data: [['royal-color-payments-v1'], [workbookId], [records.length]] }
        ], { worker: false }).toArrayBuffer();
    }

    async function read(buffer) {
        if (!readXlsxFile) throw new Error('Excel support could not be loaded.');
        var sheets = await readXlsxFile(buffer, { detailed: true, worker: false });
        var sheet = sheets.find(function (item) { return item.sheet === 'Customers'; });
        var metadata = sheets.find(function (item) { return item.sheet === '_Tracker'; });
        function value(row, column) {
            var cell = row && row[column];
            return cell && cell.value != null ? cell.value : null;
        }
        var workbookId = metadata && value(metadata.cells[1], 0);
        var originalCount = metadata && value(metadata.cells[2], 0);
        if (!sheet || !metadata || value(metadata.cells[0], 0) !== 'royal-color-payments-v1' ||
            typeof workbookId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workbookId) ||
            !Number.isSafeInteger(originalCount) || originalCount < 0 || originalCount > 1000 ||
            headers.some(function (header, index) { return value(sheet.cells[0], index) !== header; })) {
            throw new Error('Use an Excel workbook downloaded from Customer Payments without changing its headers.');
        }
        if (sheet.cells.length > 1001) throw new Error('Excel sync supports up to 1,000 customer rows.');
        var records = [];
        for (var index = 2; index <= sheet.cells.length; index++) {
            var row = sheet.cells[index - 1];
            var name = value(row, 0);
            var service = value(row, 1);
            var total = value(row, 2);
            var paid = value(row, 3);
            var id = value(row, 5);
            var version = value(row, 6);
            if ((name === null || name === '') && (service === null || service === '') &&
                (total === null || total === '') && (paid === null || paid === '')) continue;
            if ((row[2] && row[2].formula) || (row[3] && row[3].formula)) {
                throw new Error('Row ' + index + ': enter amounts as numbers, not formulas.');
            }
            if (typeof name !== 'string' || !name.trim() || name.trim().length > 200 ||
                (service !== null && typeof service !== 'string') || (service && service.trim().length > 200)) {
                throw new Error('Row ' + index + ': enter a customer name and service as text.');
            }
            if (id === null || id === '') {
                if (version !== null && version !== '') throw new Error('Row ' + index + ': the record ID is missing.');
                if (index <= originalCount + 1) throw new Error('Row ' + index + ': keep existing record IDs and add new customers after the original rows.');
                id = 'xlsx-' + workbookId + '-' + index;
                version = 0;
            } else if (typeof id !== 'string' || !Number.isSafeInteger(version) || version < 1) {
                throw new Error('Row ' + index + ': the record ID or version is invalid.');
            }
            var totalCents = toCents(total, index);
            var paidCents = toCents(paid, index);
            if (paidCents > totalCents) throw new Error('Row ' + index + ': received cannot exceed the total charge.');
            records.push({ id: id, version: version, name: name.trim(), service: (service || '').trim(),
                totalCents: totalCents, paidCents: paidCents });
        }
        if (!records.length) throw new Error('The workbook contains no customer rows to sync.');
        return records;
    }

    return { create: create, read: read };
});
