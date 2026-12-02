#!/usr/bin/env bash
# One-shot setup for the Delta Edu bot ("Delta") on YOUR Google Cloud project.
# Run it in Google Cloud Shell (https://shell.cloud.google.com): gcloud, node and
# git are already there and you are logged in.
#
#   cd ~/delta-edu && SERVICE=delta-edu-bot ./scripts/setup.sh
#
# Delta Edu lives next to the older Norse bot and must never touch it: its own
# folder, .env, Cloud Run service, service account, scheduler job, LINE channel
# and Sheet. The guard below stops if anything points at Norse.
#
# It asks for what is missing, then: enables the APIs, creates the bot's
# service account, deploys to Cloud Run, creates ONE hourly Cloud Scheduler job
# (inside the free tier) and registers the webhook with LINE.
# Safe to re-run: values already in .env are reused, re-running redeploys.
set -euo pipefail
cd "$(dirname "$0")/.."

SERVICE="${SERVICE:-delta-edu-bot}"
REGION="${REGION:-asia-southeast1}"
JOB="${SERVICE}-tick"
ENV_FILE=".env"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die()  { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

# ---- guard: never deploy over the Norse bot ----
case "$(printf '%s' "$SERVICE" | tr '[:upper:]' '[:lower:]')" in
  *norse*) die "SERVICE=$SERVICE looks like the Norse bot. Delta Edu must use its own service: SERVICE=delta-edu-bot" ;;
esac
grep -q '"name": "delta-edu-bot"' package.json || die "This folder is not the Delta Edu bot (package.json). Run it from ~/delta-edu."
if [ -f "$ENV_FILE" ] && grep -qiE '^BOT_NAME=norse' "$ENV_FILE"; then
  die ".env here has BOT_NAME=Norse: this is the Norse settings file. Delta Edu needs its own .env in ~/delta-edu."
fi
[ -z "${SETUP_GUARD_ONLY:-}" ] || { echo "guard ok: $SERVICE"; exit 0; }

command -v gcloud >/dev/null || die "gcloud is not installed. Open https://shell.cloud.google.com and run this there."
command -v node   >/dev/null || die "node is not installed."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || die "Node.js 20+ is required."

touch "$ENV_FILE"
getenv() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
setenv() {
  local key="$1" val="$2" tmp
  if grep -qE "^$key=" "$ENV_FILE"; then
    tmp="$(mktemp)"; awk -v k="$key" -v v="$val" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' "$ENV_FILE" > "$tmp" && mv "$tmp" "$ENV_FILE"
  else printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"; fi
}
ask() { # ask KEY "question" [secret] [optional]
  local key="$1" q="$2" secret="${3:-}" optional="${4:-}" val
  if [ -n "$(getenv "$key")" ]; then note "$key: already set"; return; fi
  if [ -n "$secret" ]; then read -r -s -p "   $q: " val; echo; else read -r -p "   $q: " val; fi
  if [ -z "$val" ] && [ -z "$optional" ]; then die "$key is required."; fi
  [ -n "$val" ] && setenv "$key" "$val" || true
}

bold "1/6  Google Cloud project"
# The project is remembered in .env (GCP_PROJECT) after the first run, so a new
# Cloud Shell window that opens on another project can't send Delta Edu there.
PROJECT="${PROJECT:-$(getenv GCP_PROJECT)}"
if [ -z "$PROJECT" ]; then
  # First run with this .env: never take Cloud Shell's current project silently
  # (it may be Norse's or another one): ask, and remember the answer.
  GUESS="$(gcloud config get-value project 2>/dev/null || true)"
  note "Which Google Cloud project runs Delta Edu? (Cloud Shell is on: ${GUESS:-none})"
  read -r -p "   Type 'yes' to use ${GUESS:-it}, or type the project ID or number: " ANS || true
  case "$ANS" in
    yes|YES|y|Y) PROJECT="$GUESS" ;;
    *) PROJECT="$ANS" ;;
  esac
fi
[ -n "$PROJECT" ] || die "No project chosen. Run again and type the project, or: PROJECT=<id> SERVICE=$SERVICE ./scripts/setup.sh"
# A project number (all digits) works too: turn it into the project ID.
if printf '%s' "$PROJECT" | grep -qE '^[0-9]+$'; then
  PROJECT="$(gcloud projects describe "$PROJECT" --format='value(projectId)' 2>/dev/null || true)"
  [ -n "$PROJECT" ] || die "Can't find a project with that number."
fi
gcloud config set project "$PROJECT" >/dev/null
note "project: $PROJECT"
BILLING="$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)' 2>/dev/null || true)"
if [ "$BILLING" != "True" ]; then
  die "Billing is OFF for project $PROJECT. Wrong project? Run: PROJECT=<your project id> SERVICE=$SERVICE ./scripts/setup.sh  (or turn billing on: https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT)"
fi
[ "$(getenv GCP_PROJECT)" = "$PROJECT" ] || setenv GCP_PROJECT "$PROJECT"
[ "${SETUP_STOP_AFTER:-}" != "project" ] || { echo "project ok: $PROJECT"; exit 0; }

bold "2/6  Settings (kept in .env, never committed)"
ask LINE_CHANNEL_SECRET       "LINE channel secret (LINE Developers > your channel > Basic settings)" secret
ask LINE_CHANNEL_ACCESS_TOKEN "LINE channel access token (Messaging API tab > Issue)" secret
if [ -z "$(getenv SHEET_ID)" ]; then
  read -r -p "   Team Google Sheet URL or ID (an empty Sheet is fine): " v
  v="$(printf '%s' "$v" | sed -E 's#.*/spreadsheets/d/([^/]+).*#\1#')"
  [ -n "$v" ] || die "SHEET_ID is required."; setenv SHEET_ID "$v"
fi
ask TEAM_SEED      "Team nicknames, roles after ':' and admin marked, e.g. 'Best:founder, Jai:admin, Kiak:tutor, Pure'"
ask GEMINI_API_KEY "Gemini API key (free: https://aistudio.google.com/apikey), Enter to skip" secret optional
ask ANTHROPIC_API_KEY "Claude API key (paid, optional), Enter to skip" secret optional
[ -n "$(getenv BOT_NAME)" ]      || setenv BOT_NAME "Delta"
[ -n "$(getenv TIMEZONE)" ]      || setenv TIMEZONE "Asia/Bangkok"
[ -n "$(getenv GEMINI_MODELS)" ] || setenv GEMINI_MODELS "gemini-3.8-flash,gemini-3.6-flash,gemini-3-flash,gemini-2.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite"
[ -n "$(getenv CRON_SECRET)" ]   || setenv CRON_SECRET "$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')"
[ -n "$(getenv ADMIN_CODE)" ]    || setenv ADMIN_CODE "$(node -e 'console.log(require("crypto").randomBytes(4).toString("hex"))')"
[ -n "$(getenv SESSION_SECRET)" ] || setenv SESSION_SECRET "$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
note "Web board (optional now, see README > Web board): LINE Login channel in the SAME provider + a LIFF app"
ask LINE_LOGIN_CHANNEL_ID "LINE Login channel ID (numbers), Enter to skip" "" optional
ask LIFF_ID "LIFF ID (looks like 2001234567-AbCdEfGh), Enter to skip" "" optional

bold "3/6  APIs and the bot's service account"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudscheduler.googleapis.com sheets.googleapis.com >/dev/null
SA="${SERVICE}@${PROJECT}.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SERVICE" --display-name "Delta Edu LINE bot" >/dev/null
note "service account: $SA"
# Let you deploy Cloud Run "as" the bot's account. A new service account takes a
# little while to appear everywhere in Google Cloud, so retry for up to ~2 min.
ME="$(gcloud config get-value account 2>/dev/null)"
for i in 1 2 3 4 5 6 7 8; do
  if gcloud iam service-accounts add-iam-policy-binding "$SA" --member "user:$ME" \
      --role roles/iam.serviceAccountUser --condition None >/dev/null 2>&1; then
    note "you can deploy as the bot's account"; break
  fi
  [ "$i" = 8 ] && die "Could not give $ME the Service Account User role on $SA. Wait a minute and re-run."
  note "waiting for the new service account to be ready... ($i)"; sleep 15
done
sleep 10

bold "4/6  Deploy to Cloud Run ($REGION)"
ENV_YAML="$(mktemp --suffix .yaml)"
node -e '
  const fs = require("fs");
  const keep = ["LINE_CHANNEL_SECRET","LINE_CHANNEL_ACCESS_TOKEN","SHEET_ID","TEAM_SEED","GEMINI_API_KEY","GEMINI_MODELS",
    "ANTHROPIC_API_KEY","CLAUDE_MODEL","LLM_PROVIDER","BOT_NAME","TIMEZONE","CRON_SECRET","MORNING_HOUR","EVENING_HOUR",
    "MONDAY_HOUR","FRIDAY_HOUR","REMINDER_DAYS","OVERDUE_TAG_AFTER_DAYS","PUSH_MONTHLY_LIMIT",
    "LIFF_ID","LINE_LOGIN_CHANNEL_ID","SESSION_SECRET","ADMIN_CODE"];
  const env = Object.fromEntries(fs.readFileSync(".env","utf8").split("\n").filter(l => l.includes("=") && !l.startsWith("#"))
    .map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  console.log(keep.filter(k => env[k]).map(k => k + ": " + JSON.stringify(env[k])).join("\n"));
' > "$ENV_YAML"
gcloud run deploy "$SERVICE" --source . --region "$REGION" --service-account "$SA" \
  --allow-unauthenticated --max-instances 1 --min-instances 0 --memory 512Mi --cpu 1 --timeout 120 \
  --env-vars-file "$ENV_YAML" --quiet
rm -f "$ENV_YAML"
URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
note "URL: $URL"

bold "5/6  Hourly scheduler job (one job = free tier)"
HDR="X-Cron-Secret=$(getenv CRON_SECRET)"
if gcloud scheduler jobs describe "$JOB" --location "$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "$JOB" --location "$REGION" --schedule "0 7-21 * * *" --time-zone "Asia/Bangkok" \
    --uri "$URL/cron/tick" --http-method POST --update-headers "$HDR" >/dev/null
else
  gcloud scheduler jobs create http "$JOB" --location "$REGION" --schedule "0 7-21 * * *" --time-zone "Asia/Bangkok" \
    --uri "$URL/cron/tick" --http-method POST --headers "$HDR" >/dev/null
fi
note "$JOB: every hour on the hour from 07:00 to 21:00 Bangkok time"

bold "6/6  LINE webhook and menu bar"
LINE_CHANNEL_ACCESS_TOKEN="$(getenv LINE_CHANNEL_ACCESS_TOKEN)" node scripts/set-webhook.js "$URL/webhook" || note "Set it by hand: $URL/webhook"
node scripts/rich-menu.js || note "Menu bar not set; run: node scripts/rich-menu.js"
PUBLIC_URL="$URL" node scripts/validate-cards.mjs || note "LINE rejected a card (see above); tell your developer"

bold "Check the Sheet connection"
if curl -fsS "$URL/health" >/dev/null 2>&1; then
  note "✓ the bot can open the Sheet and has created its tabs"
else
  note "✗ the bot cannot open the Sheet yet. Ask the Sheet owner to Share it with"
  note "    $SA"
  note "  as Editor, then open $URL/health to check."
fi

bold "Almost done. In the browser:"
note "1. LINE Developers > Messaging API: turn ON 'Use webhook' and 'Allow bot to join group chats'."
note "2. LINE Official Account Manager > Response settings: turn OFF auto-reply and greeting messages."
note "3. Share the Sheet with $SA as Editor (if not done)."
note "4. The admin adds the bot as a friend and sends:  admin $(getenv ADMIN_CODE)   (one-time setup code), then taps their name"
note "5. Add the bot to the team LINE group; the admin types:  @$(getenv BOT_NAME) use this group"
note "6. Everyone else joins the group, adds the bot as a friend and taps their name"
if [ -n "$(getenv LIFF_ID)" ]; then
  note "7. Web board: https://liff.line.me/$(getenv LIFF_ID)  (LIFF endpoint must be $URL/board)"
else
  note "7. Optional web board: README > Web board, then re-run this script"
fi
