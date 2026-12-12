# Hisaab: household cash drawer website

Static site (plain HTML/CSS/JS, no build). `index.html` is in the root and is served by GitHub Pages from `main` (`/`).

- `app.js`: all UI and logic. `styles.css`: styles. `config.js`: Google Apps Script web-app URL.
- `apps-script/Code.gs`: backend (Google Apps Script bound to the user's sheet). The passcode lives in `apps-script/Secret.gs`, which is gitignored: never commit it or print it into tracked files.
- Accounts: DRAWER, SCHOOL, MJ, YJ, NJ, RJ. Everything is labelled as "cash" (it's really the HUF bank account).

## Workflow rule
On every edit the user requests:
1. Update the files.
2. Commit with a short message.
3. Push to `main` so the live site updates automatically.
4. If anything in `apps-script/` changed, also deploy the backend (once clasp is set up, see SETUP.md):
   `cd apps-script && clasp push -f && clasp deploy -i <deploymentId> -d "<short message>"`
   The deployment ID is the part between `/s/` and `/exec` in `config.js`'s API_URL. Always redeploy
   that same ID (never create a new deployment), so the URL never changes. Then check the GET
   response still returns `"ok":true`.
