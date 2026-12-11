# Hisaab: household cash drawer website

Static site (plain HTML/CSS/JS, no build). `index.html` is in the root and is served by GitHub Pages from `main` (`/`).

- `app.js`: all UI and logic. `styles.css`: styles. `config.js`: Google Apps Script web-app URL.
- `apps-script/Code.gs`: backend that the user pastes into their Google Sheet. The real passcode lives only there, so never commit it.
- Accounts: DRAWER, SCHOOL, MJ, YJ, NJ, RJ. Everything is labelled as "cash" (it's really the HUF bank account).

## Workflow rule
On every edit the user requests:
1. Update the files.
2. Commit with a short message.
3. Push to `main` so the live site updates automatically.
