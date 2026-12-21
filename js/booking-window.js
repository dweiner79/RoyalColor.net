var rcBookingWindow = (function () {
    'use strict';

    function latestDate() {
        var date = new Date();
        date.setDate(date.getDate() + 30);
        date.setHours(23, 59, 59, 999);
        return date;
    }

    function containsDate(date) {
        return !isNaN(date.getTime()) && date.getDay() !== 6 && date <= latestDate();
    }

    function containsMonth(year, month) {
        var now = new Date();
        var first = new Date(year, month - 1, 1);
        return first >= new Date(now.getFullYear(), now.getMonth(), 1) && first <= latestDate();
    }

    return {
        containsDate: containsDate,
        containsMonth: containsMonth,
        message: 'Saturdays are not available for online booking. Online appointments are available up to 30 days in advance. To book further ahead, please contact Daphna directly at (305) 528-5888.'
    };
})();
