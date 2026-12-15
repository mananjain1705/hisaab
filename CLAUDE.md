# Hisaab: household cash drawer website

Static site (plain HTML/CSS/JS, no build). `index.html` is in the root and is served by GitHub Pages from `main` (`/`).

- `app.js`: all UI and logic. `styles.css`: styles. `config.js`: Google Apps Script web-app URL.
- `apps-script/Code.gs`: backend (Google Apps Script bound to the user's sheet). The passcode lives in `apps-script/Secret.gs`, which is gitignored: never commit it or print it into tracked files.
- Accounts: DRAWER, SCHOOL, MJ, YJ, NJ, RJ, REAL ESTATE (Real Estate has its own reason list: Reasons tab, For = Real Estate). Everything is labelled as "cash" (it's really the HUF bank account).

## Workflow rule
On every edit the user requests:
1. Update the files, then test them: serve the folder (`python -m http.server 8765 --bind 127.0.0.1`) and run
   `bash tests/run.sh http://127.0.0.1:8765/`. It drives real Chrome through every feature on desktop, iPhone 13,
   iPhone SE and Pixel 5 against the real sheet; test rows have the remark `[autotest]` and are deleted afterwards.
   All checks must pass before pushing. Add a check to `tests/suite.js` for any new feature.
2. Run `python tools/bump_version.py` (stamps a new build so phones load the new version instead of a cached one), then commit with a short message.
3. Push to `main` so the live site updates automatically, then re-run `bash tests/run.sh https://mananjain1705.github.io/hisaab/`.
4. If anything in `apps-script/` changed, also deploy the backend with clasp (already set up and logged in).
   Run in **PowerShell** (Git Bash breaks the npm shim):
   ```
   $env:Path = "C:\Program Files\nodejs;$env:APPDATA\npm;$env:Path"; Set-Location apps-script
   clasp push -f
   clasp create-deployment -i AKfycbwHm3fzM9nCNhnY-oWBrPr2cBuarq7GBA9WBQfcrdm76G0zNTipeq2bGb1Bv0Dwl2mH -d "<short message>"
   ```
   Always redeploy that same deployment ID (it's the one in `config.js`), never a new one, so the URL never changes.
   Then check: GET returns `"ok":true`, and a POST `{"action":"verify","pass":"0000"}` returns `BAD_PASS`.
   `clasp push` uploads `Code.gs`, `Secret.gs` (passcode, gitignored) and `appsscript.json`.
