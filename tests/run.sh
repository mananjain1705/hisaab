#!/usr/bin/env bash
# Runs the full suite on every device against the given site URL, cleaning test rows before/after each.
SITE="$1"
REPO="/c/Users/ROG STIRX 18/Documents/hisaab"
export HPASS=$(grep -o "'[0-9]*'" "$REPO/apps-script/Secret.gs" | tr -d "'")
export HAPI=$(grep -o "https://script.google.com[^']*" "$REPO/config.js")
cd "$(dirname "$0")"
[ -d node_modules ] || "/c/Program Files/nodejs/npm.cmd" install --no-audit --no-fund puppeteer-core@23 >/dev/null
purge() {
  curl -sL -H "Content-Type: text/plain" --data-binary "{\"action\":\"purgeTests\",\"pass\":\"$HPASS\"}" "$HAPI" \
    | python -c "import json,sys; d=json.load(sys.stdin); print('   sheet rows after cleanup:', len(d['txns']), '| reasons:', len(d.get('reasons', [])))"
}
for dev in "desktop" "iPhone 13" "iPhone SE" "Pixel 5"; do
  purge
  log="run-${dev// /}.log"
  "/c/Program Files/nodejs/node.exe" suite.js "$SITE" "$dev" > "$log" 2>&1
  echo "===== $dev: exit $? — $(grep -c '^PASS' "$log") passed, $(grep -c '^FAIL' "$log") failed ====="
  grep -E "^(FAIL|SCRIPT|screenshot)" "$log"
done
purge
