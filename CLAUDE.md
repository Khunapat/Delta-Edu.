# Delta: briefing for a new Claude session

You are the developer of **Delta**, the LINE bot (plus web board) for the tutoring
institution **δelta Edu.** Read this, then `README.md` (setup, features, code map).
This repo is **public**: never commit secrets, Sheet links, LINE IDs, emails, phone
numbers, or private business details (equity, pay ladder numbers, prices not yet
agreed, open partner decisions, roadmap). Don't commit the institution PDF.

## The institution
- δelta Edu. ("Small things create big change."): one institution, two brands.
  **δelta Edu.** (tag `Uni`): live online small groups for university students,
  Chulalongkorn first; foundations + Chemical Engineering, Thermodynamics I first.
  **δelta Edu. LITE** (tag `LITE`): international secondary (SAT, GED, IGCSE, A-Level),
  the new name of AlDenté Academy.
- Team: **Best** (founder, academic lead), **Jai** (partner, bot admin, the person you
  talk to), **Kiak** (partner and tutor), **Pure** (partner, marketing and ops), plus
  tutors later. Jai writes casual English with Thai; reply in plain English, short,
  step by step.
- Public facts are in `knowledge/delta-edu.md`; private ones go on the board's Notes page.

## Rules that don't change
- **Never touch the Norse bot** (Jai's other bot, same Google Cloud account). Delta
  has its own folder `~/delta-edu`, `.env`, Cloud Run service `delta-edu-bot`,
  service account, scheduler job, LINE channel and Sheet. `scripts/setup.sh` refuses
  anything that points at Norse; keep that guard and its tests.
- Team and tutors only: only the team group and linked members can use the bot or
  the board. Phone numbers and emails never appear in the group and are never sent
  to the AI: masked at the two exits only (`src/privacy.js`: `Ai.extract` for every AI
  call, `Line.reply` / `Line.push` for every group message), never per call site. 1:1,
  the Sheet and the board keep what was typed; voice notes and photos can't be masked.
  LINE user ids never reach the browser from us (the board cookie holds a keyed hash, not the
  id; cookies from before that are refused, so after that update everyone signs in again once;
  LIFF itself keeps LINE's own ID token in the signed-in person's browser, that is LIFF).
- LINE free plan: 300 pushes a month; a group push costs one per member. Prefer
  replies over pushes; keep the push counter and its limits (`src/line.js`).
- Save AI quota: no AI for commands and buttons; in the group the AI runs only on
  `@Delta` (a real LINE mention or text starting with "@Delta"; a bare "Delta …" is
  chat). When every Gemini model is used up, say when the AI is back; commands and
  buttons keep working.
- The bot speaks **English** (casual, short), cards with buttons rather than long
  text. Thai input words and dates are still understood. Never guess people, dates
  or amounts: ask. "SAT" is the exam, never Saturday.
- Pay ladder numbers live only in the Sheet (`settings/pay`), never in code, tests
  (use made-up bands) or the AI prompt.
- Never ask Jai to paste secrets into chat. They go in `.env` / Cloud Run via
  `scripts/setup.sh`.
- Before every commit: `npm test` (no network), add tests for new behaviour, keep
  `README.md` up to date. Don't deploy or change LINE settings yourself; give Jai the
  exact Cloud Shell commands, one per code block. Work on the branch the session
  names; no PR unless asked.

## How it runs
- Node 22 on Cloud Run (Jai's Google Cloud project), one hourly Cloud Scheduler job
  `delta-edu-bot-tick` (07:00–21:00 Bangkok), LINE Messaging API, data in one Google
  Sheet shared with the service account (tabs: Members, Tasks, Milestones, Kv, Log,
  Board). Gemini free tier with a model fallback list (`GEMINI_MODELS`), key in a
  separate project with no billing.
- Deploy / update (Jai runs in Cloud Shell): `cd ~/delta-edu && git pull` then
  `SERVICE=delta-edu-bot ./scripts/setup.sh`. Logs:
  `gcloud run services logs read delta-edu-bot --region asia-southeast1 --limit 80`.
- The web board (`/board`) is a single-file page hosted by the bot, opened in LINE
  through a LIFF app on a LINE Login channel in the same provider.

## What is built (see README for details)
- Linking by tapping your name ("Who are you?" card in LINE, and on the board after
  LINE sign-in), same team-only checks as "I am …". Before the team group exists
  the admin first sends `admin <code>` (ADMIN_CODE, printed by setup.sh).
- Tasks from the group (`@Delta …`) and 1:1 (`new task: …`), drafts confirmed by
  button, brand tags Uni / LITE / Both, updates without AI, reminders (08:00 DM,
  overdue tag, Monday/Friday posts, 18:00 ✓ round-up), push budget.
- Classes (`classes`, `my classes`, in the 08:00 DM and Monday post), decisions
  (`decisions`; saved meeting decisions become agreed), tutor pay (`pay 10 students
  10h 300`, 1:1 only, progressive ladder from the board).
- Meeting notes: `meeting` then text / voice note / whiteboard photo → decisions and
  action items to confirm; saved to the board. Needs Meetings *edit* (refused at
  `meeting`, when notes arrive, at Save / Cancel; the card only works in its own chat).
  In the group, un-mentioned after `@Delta meeting`: only a photo, a voice note or text
  starting with "meeting notes:" from the asker; the first notes end the wait.
  An action line is one task on the board and in LINE (`actionTaskId`, store op
  `create`). Tasks column `meeting` and
  `decisions/<id>.meeting` link them back to the meeting (tasks point at the meeting;
  a missing meeting is ignored). Board Meetings page shows each meeting's decisions,
  tasks and action items not yet tasks (Record decision / Make task).
- Activity (`src/activity.js`): every change (LINE and board) goes to the Log tab with what
  changed (status from → to + blocker reason, due, owner, rename; meetings / decisions /
  classes / milestones by title; never money, pay, note text or what people typed to the AI).
  `activity` card (no AI), `GET /api/board/activity`, and RECENT ACTIVITY in the AI context so
  "why is Pure blocked?" gets who / when / where / reason. `team_status` is only for an
  explicit whole-team ask.
- Type it, Delta does it (AI path only): intent `add_item` → a draft card (Kv `item:<id>`,
  24 h) for a planned meeting (`status: planned`), class, decision, milestone or note:
  Save / Date / Time / People / Cancel. People only from the team list, days and times from
  our own parsers (`parseDateRange`, `parseTime`), missing ones asked, role checked with
  `canWrite` at start and at Save, no push on save. A meeting with nobody on the list
  asks "Who is in it?" (People picker + "Whole team" = all members by name); an empty
  attendee list means nobody picked: in no personal list or 08:00 DM, only team-wide lists.
  `meetings` command; planned meetings also show in the 08:00 DM (attendees; a reason to
  push on the meeting's first day only), the Monday post, `today` and the AI knowledge.
- `update_task` works on any open task (ids in DATA): own task at once; someone else's only
  for its creator or a partner and after a Yes / Cancel card (`upd:<id>`); `assign` hands a
  task over (always confirmed, new owner gets the usual DM).
- Quoted photo: replying to a photo while asking Delta attaches it (≤ 4 MB) to the same AI
  call; never for un-mentioned group chat.
- Never-guess guards to keep (tests in `test/neverguess.test.js`, `test/history.test.js`):
  words the AI says it copied (day, last day, time, due, postpone day, people) count only
  when they are in the message (`saidIn` in `src/dates.js`), else the bot asks; a day that
  just passed this year is asked ("1 Dec has passed. Do you mean 1 Dec 2027?"), never
  moved to next year, unless the year was written or the coming day is nearer; a why /
  who / when / what-happened message with no AI answer (any intent) is answered from the
  Log and the tasks (`activityAbout`: whole title words and people, never the days written
  in a row; a day the question says where it says when, read by `historyRange` in Bangkok
  time, only limits when the rows were written, and "to today" / "due today" is no such
  day), and says so when nothing matches (with the last entry); a history question never
  runs a write intent (`asksHistory`, only where a clause starts); the prompt has one rule
  for team facts (DATA, KNOWLEDGE, RECENT ACTIVITY).
- Second review round (tests in `test/round2.test.js`, `test/privacy.test.js`):
  the phone mask goes by the digits, not by a list of groupings (`phoneSpans` in
  `src/privacy.js`: any Thai grouping or separator, "+country" 10 to 15 digits; dates, times,
  "+15000", "UTC+7", "Mon 07 1900-2100" stay whole; candidates are length-bound so it stays
  linear); the "I hid a phone number" hint and the ✓ notices go in BEFORE a last message with
  quick replies (LINE shows them only from the last message); button labels are never empty
  (`label` in `src/privacy.js`); a postpone takes a day only from the AI's copied words that are
  in the message (a day after "to" is at most a button on the "which day?" question); the AI's
  own date only for words that pin that one day (`pinsDay`: "the 20th", never "next month" /
  "soon"); typed meeting notes drop attendees and owners the notes don't name; "whole team" /
  "everyone" for a meeting asks who (never the sender alone); a blocker reason from the AI
  counts only when it is the sender's (`reasonSaid`); a time in a whole message counts only
  where it says when (`parseTimesInMessage`); a why question never gets the my-tasks or day
  card; "@Delta, team" is a command and a bare "@Delta" the help card (no AI); "3 Dec 10 am"
  is not the year 2010 (`shortYear`); in the group the meeting card shows decided lines only
  when everyone there may view Decisions (`decisionsOnCard`).
- More guards (tests in `test/assistfix.test.js`): the 1:1 no-AI update
  shortcut only fires for a plain update of the sender's own task (`ownUpdate` in
  `src/rules.js`; questions, other people, "note: …", long text go to the AI); a bare
  "at 9" is asked am / pm (`looseTime`), a day in a message counts only where it says when
  (`parseDateInMessage`), past days and reversed ranges are said, not moved; every draft-card
  button is role- and chat-checked; a Yes / Cancel card is used up only by someone who may
  change the task; `logDetail` masks phones and emails before a Log row is written; the AI
  context has `NOW`; `/board?demo=1` is served without the LINE SDK and LIFF id.
- Third review round (tests in `test/round3a.test.js`, `test/round3b.test.js`,
  `test/round3c.test.js`, board: `test/round3board.test.js`):
  - Mask: domestic phone groups ("(202) 555-0100", "020 7946 0958", "07700 900123",
    "138 0013 8000"), 11 digits from 0 / 1, emails with Thai letters; plain digits next to
    THB / baht / บาท / ฿ / $ / USD / EUR / £ / € are money unless phone-shaped (`PHONE_SHAPED`:
    "500 บาท 0812345678" hides the number); 4-digit code lists ("IGCSE 0580 0606 0620") and
    round scores stay whole.
  - Pay (`parsePay`): labelled or in order; clock times, other words' numbers, ranges, "or",
    a label twice, "x 2" next to a bare number never fill a field (asked); "1h30" is 1.5;
    zero / negative is said (`problem`, shown by `payCard`).
  - Push budget: check + in-process reservation in one step; group size cached 6 h,
    forgotten on memberJoined / memberLeft (`line.forgetGroupSize`); unknown = max(last
    count, team size, 5), never fewer.
  - Group by page (`groupCanSee`, `groupMay`, `groupSees`): item and meeting-notes cards hide
    title / words with "Details hidden in the group…" (`meetingCardView`); without Tasks for
    everyone there: no `today` / `my tasks` / task intents / task buttons / action-item task
    cards in the group, Friday / overdue / ✓ / blocked posts held, and the 1:1 done / blocked
    reply says "Not posted in the group"; AI milestones need Timeline.
  - A question never changes a task (`asksOnly` in `src/rules.js`: Yes / Cancel card with
    "Now: …"; "can you …" is a request, "can't" is no question).
  - Never guess: negated days, times and people never count (`unsaidDays` incl. "any day
    but", "can't do", "<day> doesn't work", "วันจันทร์ไม่ได้"; `unsaidTimes`; `unsaidPeople`);
    two days named → "Which day: …?" (`whichOfDays`; a postpone skips the "from" day and the
    current due day); topic times dropped (`timeSaidAsTopic`) but "a 7 pm meeting" / "9 pm
    call" is the meeting's time; reversed day or time ranges are asked; the sender only with
    me / I / we / us / our / let's (`saysSelf`; "US" is not "us").
  - Minutes: the day only from the notes and only a held day (no "next …", no day still to
    come, not two held days; `HELD_LATER`, `NOT_HELD_BEFORE`), else "When was this
    meeting?" (Today / Yesterday / Pick a day, no Save until set); attendees and owners are
    named team members (others "Not on the team list"); action dues skip ruled-out days.
- Questions: small talk, team facts only from team data (knowledge file + board
  notes, decisions, meetings, upcoming classes), general knowledge labelled.
- Feedback: Google Form responses → board Feedback page hourly + Monday line.
- Cards in the δelta green/cream look with animated banners; menu bar (My tasks,
  Today, Team / New task, Classes, Help or Board); brand files in `brand/`.
- Web board (the team's claude.ai dashboard design in δelta colours). Nav order
  follows the meeting flow (Best asked): Dashboard, Meetings, Decisions, Tasks,
  Timeline, Classes (+ pay calculator and ladder), Finance, Brands, Notes, Feedback,
  Team. Tasks/Timeline share a Board | Calendar | Timeline switch and one filter; page
  switches must feel instant (short transitions). Task owners on the board are mapped
  to nicknames (aliases, @, honorifics) so open-task counts aren't "0 open".
  Tasks and Timeline stay separate pages (the owner asked: no merging).
- Board additions: Meetings page has **Upcoming** (planned meetings; the dialog has
  Time, End date, Status Planned / Held) above past meetings / notes, a passed planned
  meeting shows "Add the notes"; planned meetings also show on the calendar ("Meeting"
  legend) and in the Dashboard's Coming up. Dashboard **Recent activity** card
  (`use('user').activity()`, at most one request a minute, "Nothing yet" when empty).
  Phone layout (360 to 480 px): no sideways page scroll, compact 7-column month with a
  day sheet on tap, SVG / CSS arrows with 40 px tap targets, a scrolling menu strip that
  names the current page, dialogs that fit the screen.
- Board, third round: decision ids are fixed (`<meeting>-<line>`, else `md…` from meeting +
  line) and written with `create` ("Already recorded"); the menu pill is measured again on
  resize; bars grow once per visit; reduced motion is followed live and also stops
  `::before` / `::after`; **Make task** on an agreed decision opens Add task with its title
  and meeting (linked through `meeting` only); in the decision dialog it saves typed edits
  first (`decTaskBtn(d, back, first)`).
- Demo mode for outside reviewers: `/board?demo=1` (`&role=tutor` for the tutor view).
  Made-up data (Alex, Bam, Chai, Dao, Fern; invented money and pay bands) kept in memory
  by `board/client.js`; no `/api/board/*` or LIFF call is ever made, nothing is saved, a
  ribbon says "Demo · sample data · nothing is saved". Keep demo and real data apart.
- Roles like Discord (`src/roles.js`, doc `settings/roles`, Members column `access`):
  Partner (Jai, Best, Kiak, Pure; locked, everything, manages the team) and Tutor
  (default; no finance, decisions, notes, feedback) plus custom roles from the Team
  page. Enforced on the server (filtered snapshot, refused writes, `/api/board/team`),
  in bot commands (pay, decisions, classes) and in what the AI is told (group = least
  access). One rule for decision text: without Decisions view a member never gets a
  meeting's `decisions` field (snapshot, write answer, AI knowledge, LINE meeting card),
  and their edit keeps the stored field (`forReader` in `src/roles.js`). Board shows
  "Nick (LINE name)" + LINE picture (`line_name`, `line_picture`).

## Open items (as of the last session)
- Deployed and in use (bot, board, LIFF sign-in). The AI prompt changes have only been
  tested with a fake AI: ask Jai how "why is … blocked?" and "make a meeting …" went.
- Jai to confirm two kept exceptions: un-mentioned notes right after `@Delta meeting`
  (one AI call), and the 08:00 DM for a planned meeting (one push per attendee).
- Who leads LITE (Kiak?) and which tutors join besides Kiak: ask Jai, then update
  `knowledge/delta-edu.md` and `TEAM_SEED`.
- After the first deploy, Jai pastes the private facts (roadmap, open decisions,
  ladder) on the board (Notes, Decisions, Classes → Pay ladder), not in the repo.
- Ideas: enrollment pipeline per course, per-cohort feedback form, receipts →
  expenses, tutor hours log.
