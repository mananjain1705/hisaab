# Connecting Hisaab to Google Sheets (one-time, ~5 minutes)

The website is static, so it saves data in a Google Sheet that you own.
Anyone with the website link can **view** the totals. Only someone with the
passcode can **add, revert or edit**.

## 1. Create the sheet
1. Go to <https://sheets.new> and create a blank sheet. Name it `Hisaab`.
2. Go to **File → Settings** and set the time zone to `(GMT+05:30) India Standard Time`.

## 2. Add the script
1. In the sheet, open **Extensions → Apps Script**.
2. Delete what's there and paste the full contents of [`apps-script/Code.gs`](apps-script/Code.gs).
3. On the line `const PASSCODE = 'CHANGE_ME';`, replace `CHANGE_ME` with your passcode.
   (Do this only inside Apps Script, never in this repo, because the repo is public.)
4. Click **Save**.
5. In the function dropdown at the top, choose `setup` and click **Run**.
   Google will ask for permission: choose your account → *Advanced* → *Go to project* → *Allow*.
   This creates the `Transactions` and `Summary` tabs.

## 3. Publish it as a web app
1. Click **Deploy → New deployment**, click the gear icon, and choose **Web app**.
2. Set **Execute as:** *Me*.
3. Set **Who has access:** *Anyone*.
4. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

## 4. Connect the website
Paste the URL into `config.js`:

```js
window.HISAAB_CONFIG = {
  API_URL: 'https://script.google.com/macros/s/XXXXXXXX/exec'
};
```

Then commit and push (or just ask Claude to do it).

## Notes
- **Major Edit** opens the `Transactions` tab. You can edit any cell. To remove a row
  without deleting it, set its **Status** to `Removed`. Rows you type by hand get an ID
  automatically the next time the site loads.
- **From/To** values must be one of: `DRAWER`, `SCHOOL`, `MJ`, `YJ`, `NJ`, `RJ`.
- If you change `Code.gs` later, use **Deploy → Manage deployments → Edit → New version**,
  so that the URL stays the same.
- To change the passcode, edit `PASSCODE` in Apps Script and redeploy a new version.
