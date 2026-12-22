# Royal Color Analysis & Styling

Professional color analysis and personal styling website — built with pure HTML, CSS, and vanilla JavaScript.

**Live site:** [www.royalcolor.net](https://www.royalcolor.net)

## Pages

| Page | File | Description |
|------|------|-------------|
| Home | `index.html` | Landing page with hero, services overview, testimonials |
| Services | `services.html` | Detailed service packages, pricing, FAQ |
| Color Quiz | `quiz.html` | 8-question interactive color season quiz |
| About | `about.html` | Stylist bio and philosophy |
| Booking | `booking.html` | 4-step booking flow with calendar, PayPal payment |

## Tech Stack

- **Frontend:** HTML5, CSS3, vanilla JavaScript
- **Fonts:** Playfair Display + Inter (Google Fonts)
- **Payments:** PayPal SDK
- **Calendar Backend:** Google Apps Script → Google Calendar API
- **Hosting:** Azure Static Web Apps

## Project Structure

```
├── index.html
├── about.html
├── services.html
├── quiz.html
├── booking.html
├── css/
│   └── style.css
├── js/
│   ├── main.js          # Shared: nav, scroll, FAQ accordion, toast
│   └── quiz.js          # Color season quiz logic
├── images/              # Site images
├── google-apps-script.gs  # Apps Script backend (deploy separately)
├── questionnaire.md     # Client intake / personalization questionnaire
└── .gitignore
```

## Calendar Backend

The booking system uses a Google Apps Script web app to read/write Google Calendar events.

- Script source: `google-apps-script.gs`
- Deploy as: **Google Apps Script → Web App** (execute as you, anyone can access)
- Features: business-hours availability, 48-hour advance booking, 1-hour buffer between appointments

Online appointments are limited to the next 30 calendar days, including the final day. Desktop and mobile calendars enforce this limit and provide direct-contact links for later appointments. The Apps Script API also enforces it for availability and booking requests; older saved booking windows above 30 days are capped automatically.

Saturdays are unavailable for online booking on both desktop and mobile. The API excludes Saturdays even if older saved business hours include them, rejects Saturday booking requests, and prevents enabling Saturdays in booking settings. Existing calendar appointments are not changed.

Sunday online booking is supported, with default hours of 9 a.m. to 2 p.m. Sunday hours can be adjusted in booking settings. When updating an existing deployment, enable Sunday in its saved business hours as well; saved settings override defaults.

Deploy the updated website (including `js/booking-window.js`) and update the live Apps Script deployment to activate both layers. Preserve the existing live backend when applying changes: this local snapshot may differ from the deployed project. Apply the booking-window changes to the existing script, then use **Deploy > Manage deployments > Edit > New version > Deploy**. Changing only website files does not update the Google backend.

### Customer Payment Tracker

The Admin Hub links to Customer Payments. Add each customer and service manually, enter the total charge and the **combined** deposits and payments received, and edit that received total when more money arrives. The tracker shows the remaining balance and totals across all entries. It does not import bookings, process payments, or maintain a history of individual payments.

The Google Sheet is the live source of truth. An optional Excel workflow is also available: download a workbook from Customer Payments, edit existing rows or add customers after the original rows in Excel, save the `.xlsx` file, then select it in Customer Payments to sync. Excel sync is manual; local Excel edits are not uploaded automatically. Download a fresh workbook after every sync; stale workbooks are rejected without applying any rows. Removing a row from Excel does not delete it from the site; delete records on the site. Keep the headers, record IDs, versions, and `_Tracker` sheet intact. The workbook contains customer data, so keep local copies private. Excel sync supports up to 1,000 rows and files of up to 5 MB.

For local development, run `npm ci --ignore-scripts` and `npm run build:vendor` to prepare the Excel libraries. The deployment workflow runs these commands automatically.

The tracker uses the existing authorized Google admin sign-in and stores its records in a private Google Sheet in Drive. Open it with **Open Google Sheet** on the tracker page. The visible columns are Customer, Service, Total charge, Total received, and the calculated balance. You can edit existing rows or add a new row; do not change the headings or the hidden record ID, version, and signature columns. Deleting a row in the Sheet also removes that record from the tracker. Use the site’s Delete button if you prefer the regular confirmation.

The tracker checks for Sheet edits every 30 seconds while its page is open and visible and reports version conflicts when it detects changes made elsewhere. Avoid editing the same customer in both places at once. For offline editing, [enable Google Sheets offline access](https://support.google.com/docs/answer/6388102?hl=en) and mark the Sheet available offline before disconnecting; edits will reach the tracker after Google syncs the Sheet. This uses a native Google Sheet, not an Excel workbook. Open the link using an account that has access to the private Sheet; do not share it publicly.

On the first request after this backend update, existing JSON payment rows are validated and copied into the editable table. The original `Payments` tab is retained as `Payments_JSON_Backup` for recovery. The Sheet ID remains in the `PAYMENTS_SHEET_ID` script property. The live Apps Script project stores tracker functions in a separate `Payments` script file; the repository keeps the same functions in `google-apps-script.gs`. Update the existing functions rather than adding duplicates, preserve unrelated live code, and deploy the backend before publishing the website. Ensure the existing `GOOGLE_CLIENT_ID` and `ALLOWED_EMAILS` properties remain configured, authorize Sheets access if prompted, then deploy a new web-app version and publish the website files. Publishing only the website does not update the Google backend.

## SEO and Local Visibility Bot

The approval-first bot in `automation/seo_bot.py` runs every Monday through GitHub Actions. It:

- Audits every sitemap page for HTTP errors, metadata, canonical URLs, H1s, JSON-LD, and duplicate titles or descriptions.
- Rotates a ready-to-review Google Business Profile post draft.
- Tracks verified and outstanding local business citations.
- Opens or refreshes one GitHub issue containing the report and approval checklist.

The bot never signs in to Google, changes the Business Profile, publishes posts, changes office hours, or generates reviews. Review and publish approved copy manually from the issue. Official Business Profile API access can be added later without changing this approval model.

Run the checks locally with Python 3.10 or newer:

```powershell
python -m unittest discover -s automation -p "test_*.py" -v
python automation/seo_bot.py
```

Reports are written to `seo-bot-report/`. Update post topics, citation statuses, and URLs in `automation/seo_bot.json`; use `verified` only after confirming a listing is live and accurate. The workflow can also be started manually from **Actions → SEO and Local Visibility Monitor → Run workflow**.

### Local Search Content

The homepage links to the county service pages using recognizable city names. The Broward page covers Fort Lauderdale appointments; the Palm Beach page explicitly describes personal color analysis for clothing and makeup. Both pages distinguish the Cooper City studio from mobile service areas and publish session pricing, travel fees, preparation guidance, and matching structured-data offers.

Keep prices and appointment details consistent with `services.html` and `color-analysis-near-me.html`. Do not imply a studio exists in a city that is only a service area, create duplicate city pages, or add unverified reviews or credentials.

After publishing, compare relevant queries and landing pages in Google Search Console over comparable 28-day periods. Track clicks, impressions, CTR, and position for personal-color-analysis searches separately from unrelated paint-consultation searches. Rankings are controlled by Google; website changes do not guarantee a particular position.

The color-analysis guide explains fabric comparisons, palette use, analyst selection, and studio pricing. The Palm Beach page distinguishes clothing and makeup analysis from paint consultation and clearly states the Cooper City studio location and mobile total. The homepage uses resized logo and portrait assets in `images/`; keep the original photographs for future exports.

### Post-Appointment Review Requests

The Apps Script function `sendReviewRequests` sends an optional, neutral Google review invitation only after the owner confirms a website-booked appointment actually happened. It never uses customer satisfaction as an eligibility filter.

1. Copy only the `POST-APPOINTMENT REVIEW REQUESTS` function block from `google-apps-script.gs` into the existing Apps Script project if it is not already present. Preserve the existing live booking code; a local snapshot may differ from the deployed project.
2. Run `installReviewRequestTrigger` once in the editor and authorize Calendar and email access. This installs one hourly trigger; running it again does not add another. A time trigger runs the saved project code, independently of the web-app deployment version.
3. After each completed appointment, prepend `Review status: completed` as the **first line** of its main Calendar event description. Do not mark cancellations or no-shows completed. Keep the existing Service, Client, Email, and Phone lines intact.
4. The invitation is sent once per event, at least 24 hours after the appointment ends, for events in the previous seven days. Unmarked events and travel blocks are skipped.

To disable sending, set the Script Property `REVIEW_REQUESTS_ENABLED` to `false` or delete the `sendReviewRequests` trigger. Failed runs surface in Apps Script Executions. If an event's `royalColorReviewState` tag is `sending`, verify Sent mail before manually clearing that tag in Apps Script; ambiguous sends are not retried automatically.

Validate without sending email:

```powershell
node --test automation/review_requests.test.cjs
```

## Setup Notes

The public pages load Google Analytics 4 through `js/analytics.js`, alongside the existing Google Sheets tracker. Its measurement ID is `G-D5B5NKBF4Z`. Use the Analytics Realtime report to verify a visit after deployment; standard reports can take longer to populate. Do not send customer names, email addresses, phone numbers, or booking details as Analytics event parameters.

1. **PayPal** — Replace the sandbox client ID in `booking.html` with a live PayPal client ID before going live.
2. **Apps Script** — Deploy `google-apps-script.gs` as a web app and update the `APPS_SCRIPT_URL` in `booking.html`.
3. **Images** — Add site images to the `images/` directory.

## License

© 2026 Royal Color Analysis & Styling. All rights reserved.
