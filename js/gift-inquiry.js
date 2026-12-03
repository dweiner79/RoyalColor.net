/**
 * Gift certificate inquiry popup.
 * Any link with data-gift-inquiry opens a message window with a pre-filled
 * message; the inquiry is sent through the same Apps Script contact endpoint
 * as the contact form. The link's mailto: href remains as a no-JS fallback.
 */
(function () {
    'use strict';

    var ENDPOINT = window.APPS_SCRIPT_URL ||
        'https://script.google.com/macros/s/AKfycbw7aqn_R4uni5be3yEq3SjuX-sRbLHfor1BXpXCRQ6ohKllc0NvrY_It2NoZBIJDq--rQ/exec';
    var DEFAULT_MESSAGE =
        "Hello,\n\nI'm interested in purchasing a gift certificate for a color analysis. " +
        "Could you please send me the available options and pricing?\n\nThank you!";

    var overlay = null;
    var lastFocus = null;

    function notify(message, duration) {
        if (typeof window.showToast === 'function') window.showToast(message, duration);
        else window.alert(message);
    }

    function injectStyles() {
        if (document.getElementById('giftInquiryStyles')) return;
        var style = document.createElement('style');
        style.id = 'giftInquiryStyles';
        style.textContent =
            '.gi-overlay{position:fixed;inset:0;background:rgba(30,20,40,.6);display:flex;align-items:center;justify-content:center;padding:1rem;z-index:10000;}' +
            '.gi-dialog{background:#fff;border-radius:var(--radius-lg,20px);box-shadow:var(--shadow-xl,0 16px 60px rgba(0,0,0,.2));width:100%;max-width:480px;max-height:92vh;overflow:auto;padding:1.75rem;position:relative;text-align:left;}' +
            '.gi-dialog h3{margin:0 0 .25rem;}' +
            '.gi-dialog p.gi-sub{margin:0 0 1rem;font-size:.9rem;color:var(--color-text-light,#5B4B72);}' +
            '.gi-dialog label{display:block;font-size:.85rem;font-weight:600;margin:.75rem 0 .25rem;color:var(--color-text,#1E1428);}' +
            '.gi-dialog input,.gi-dialog textarea{width:100%;box-sizing:border-box;padding:.65rem .8rem;border:1px solid var(--color-border,#E2D5F0);border-radius:var(--radius-sm,8px);font:inherit;}' +
            '.gi-dialog input:focus,.gi-dialog textarea:focus{outline:2px solid var(--color-primary,#6B35A8);outline-offset:1px;}' +
            '.gi-dialog textarea{min-height:130px;resize:vertical;}' +
            '.gi-req{color:#b3261e;}' +
            '.gi-actions{display:flex;gap:.75rem;justify-content:flex-end;margin-top:1.25rem;flex-wrap:wrap;}' +
            '.gi-close{position:absolute;top:.5rem;right:.75rem;background:none;border:0;font-size:1.6rem;line-height:1;cursor:pointer;color:var(--color-text-light,#5B4B72);}' +
            '.gi-cancel{background:none;border:1px solid var(--color-border,#E2D5F0);border-radius:999px;padding:.7rem 1.4rem;cursor:pointer;font:inherit;}';
        document.head.appendChild(style);
    }

    function buildDialog() {
        overlay = document.createElement('div');
        overlay.className = 'gi-overlay';
        overlay.innerHTML =
            '<div class="gi-dialog" role="dialog" aria-modal="true" aria-labelledby="giTitle">' +
            '<button type="button" class="gi-close" aria-label="Close">&times;</button>' +
            '<h3 id="giTitle">Gift Certificate Inquiry</h3>' +
            '<p class="gi-sub">Tell us how to reach you and we\'ll get back to you shortly.</p>' +
            '<form id="giForm" novalidate>' +
            '<label for="giName">Your name <span class="gi-req">*</span></label>' +
            '<input id="giName" name="name" type="text" autocomplete="name" maxlength="100" required>' +
            '<label for="giEmail">Your email <span class="gi-req">*</span></label>' +
            '<input id="giEmail" name="email" type="email" autocomplete="email" maxlength="254" required>' +
            '<label for="giPhone">Phone number <span style="font-weight:400;">(optional)</span></label>' +
            '<input id="giPhone" name="phone" type="tel" autocomplete="tel" maxlength="30">' +
            '<label for="giMessage">Message</label>' +
            '<textarea id="giMessage" name="message" maxlength="5000"></textarea>' +
            '<div class="gi-actions">' +
            '<button type="button" class="gi-cancel">Cancel</button>' +
            '<button type="submit" class="btn btn-primary">Send Inquiry</button>' +
            '</div></form></div>';
        overlay.querySelector('#giMessage').value = DEFAULT_MESSAGE;

        overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
        overlay.querySelector('.gi-close').addEventListener('click', close);
        overlay.querySelector('.gi-cancel').addEventListener('click', close);
        overlay.querySelector('#giForm').addEventListener('submit', submit);
        document.body.appendChild(overlay);
    }

    function onKeydown(e) {
        if (e.key === 'Escape') { close(); return; }
        if (e.key !== 'Tab' || !overlay) return;
        var items = overlay.querySelectorAll('button, input, textarea');
        var first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }

    function open() {
        if (overlay) return;
        injectStyles();
        lastFocus = document.activeElement;
        buildDialog();
        document.addEventListener('keydown', onKeydown);
        overlay.querySelector('#giName').focus();
    }

    function close() {
        if (!overlay) return;
        document.removeEventListener('keydown', onKeydown);
        overlay.remove();
        overlay = null;
        if (lastFocus && lastFocus.focus) lastFocus.focus();
    }

    function submit(e) {
        e.preventDefault();
        var form = e.target;
        var name = form.name.value.trim();
        var email = form.email.value.trim();
        var phone = form.phone.value.trim();
        var message = form.message.value.trim() || DEFAULT_MESSAGE;

        if (!name || !email) { notify('Please enter your name and email address.'); return; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { notify('Please enter a valid email address.'); return; }

        var body = 'Gift certificate inquiry\n' +
            (phone ? 'Phone: ' + phone + '\n' : '') +
            '\n' + message;

        var button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        button.textContent = 'Sending...';

        fetch(ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ type: 'contact', name: name, email: email, message: body })
        })
        .then(function (response) { return response.json(); })
        .then(function (data) {
            if (!data.success) throw new Error(data.error || 'Unable to send your inquiry.');
            close();
            notify('Thank you! Your gift certificate inquiry was sent. We will reply to ' + email + ' shortly.', 7000);
        })
        .catch(function () {
            button.disabled = false;
            button.textContent = 'Send Inquiry';
            notify('We could not send your inquiry. Please try again or email royalcoloranalysis@gmail.com.', 6000);
        });
    }

    document.addEventListener('click', function (e) {
        var link = e.target.closest ? e.target.closest('[data-gift-inquiry]') : null;
        if (!link) return;
        e.preventDefault();
        open();
    });
})();
