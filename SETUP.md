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
3. Click **+ → Script** to add a second file named `Secret`, and put just this line in it
   (with your passcode): `const PASSCODE = '1234';`
   (The passcode lives only there, never in this repo, because the repo is public.)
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

## Automatic script updates (one-time setup, so Claude can push script changes)
Website changes (HTML/CSS/JS) already go live automatically. This setup lets Claude also
update the Google Apps Script by itself, using Google's `clasp` tool.

1. Install **Node.js LTS** from <https://nodejs.org> (default options), then restart VS Code.
2. Turn on the Apps Script API: open <https://script.google.com/home/usersettings> and switch
   **Google Apps Script API** to **On**.
3. Tell Claude "Node is installed". Claude then installs `clasp` and runs `clasp login`.
   A browser tab opens; sign in with the Google account that owns the sheet and click **Allow**.

After this, Claude pushes `Code.gs` + `Secret.gs` and updates the existing deployment, so the
web-app URL never changes.

## Updating the script by hand (only if automatic updates aren't set up)
1. Open the sheet → **Extensions → Apps Script**.
2. Replace everything in `Code.gs` with the contents of
   [`apps-script/Code.gs`](https://github.com/mananjain1705/hisaab/blob/main/apps-script/Code.gs).
3. Make sure a `Secret.gs` file exists containing `const PASSCODE = '…';` with your passcode
   (the passcode line is no longer inside `Code.gs`). Click **Save**.
4. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.** The URL stays the same.

Missing columns (such as **Reason**) are added to the sheet automatically the next time the site loads.

## Notes
- **Reason** must be one of: `Household expenses`, `Unspecified`, `School`, `Transfer payment`, `Property`,
  or a custom reason from the **Reasons** tab. Choosing **＋ New – type your own…** on the website adds the typed
  reason to that tab, so it is offered from then on. Delete its row in the Reasons tab to stop offering it.
- Entries to or from **REAL ESTATE** have their own list of reasons (e.g. `Sector 23 house 2nd Floor`): rows in the
  Reasons tab with **For** = `Real Estate`. It starts empty; type a new one on the website to add to it.
  Old rows with no reason count as *Unspecified*.
- **Major Edit** opens the `Transactions` tab. You can edit any cell. To remove a row
  without deleting it, set its **Status** to `Removed`. Rows you type by hand get an ID
  automatically the next time the site loads.
- **From/To** values must be one of: `DRAWER`, `SCHOOL`, `MJ`, `YJ`, `NJ`, `RJ`.
- To change the passcode, edit `PASSCODE` in Apps Script and redeploy a new version.
