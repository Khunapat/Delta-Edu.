# Delta: the δelta Edu. team's LINE bot

One LINE bot ("Delta") that lives in the δelta Edu. team group and in each
member's 1:1 chat, plus a web board opened inside LINE. Everything is stored in
one private Google Sheet. The bot is the only program that writes to it, and it
checks every change first.

δelta Edu. is a tutoring institution with two brands: **δelta Edu.** (university:
foundations and Chemical Engineering, tag **Uni**) and **δelta Edu. LITE**
(international secondary: SAT, GED, IGCSE, A-Level, tag **LITE**). The bot is for
the partners, staff and tutors only. It speaks **English**: casual, short, and
cards with buttons rather than long text.

> Delta Edu was started as a copy of Norse, the older bot for another team.
> **Delta Edu never touches Norse.** It has its own folder (`~/delta-edu`), `.env`,
> Cloud Run service (`delta-edu-bot`), service account, scheduler job, LINE
> channel and Sheet. `scripts/setup.sh` stops if anything points at Norse.

## What it does

**Team group** (the AI only runs when someone calls `@Delta`: a real LINE mention of the
bot, or text that starts with `@Delta`. A sentence that just starts with the word
"Delta", like "Delta Edu flyer looks great", is normal chat: no AI, no reply.
`@Delta, team` and `@Delta: my tasks` are the same commands as without the comma, and
a bare `@Delta` gets the help card: none of them calls the AI.)

| Type | What happens |
| --- | --- |
| `@Delta Kiak and Pure: Thermo I slides by Friday, Uni` | A task card with owners, due date and brand tag, with **Confirm · Due date · Who · Title · Brand · Cancel**. Nothing is saved until someone taps Confirm. Unknown names and unclear dates ("next week") are asked about; the bot never guesses an owner or a date, and a name or day the AI adds that you didn't type is dropped. |
| `@Delta make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm` | Just type it: a **meeting, class, decision, milestone or note** comes back as a card with **Save · Date · Time · People · Cancel**; Save puts it on the board (see **Type it, Delta does it**). |
| `@Delta mark Pure's flyer done` · `@Delta give the flyer to Kiak` | Updates any open task. Your own: at once. Someone else's: only its creator or a partner, and first a **Yes / Cancel** card. Handing a task over always asks first. A new day is taken only from the words that give it ("to next Friday"): a day elsewhere in the message ("the call on 10 Dec was cancelled, so postpone my sheet") or a vague one ("next month", "a bit later") is asked, with the date picker. A blocker's reason is yours, not the AI's: when it names someone you didn't name, or shares no word with your message, Delta asks "What's blocking …?" before anything is saved or sent to the group. |
| `@Delta why is Pure blocked?` · `@Delta what did Best do today?` | A real answer from the **activity log**: who did it, when, on the board or in LINE, and the reason if one was recorded (if not, Delta says so). When the AI gives no answer, Delta answers from the log and the task list itself. |
| `@Delta activity` | The last 10 changes: who · what · when · where. No AI. Also `history`, `log`, `recent`, `updates`, `what happened`, `what's new`. |
| `@Delta meetings` | Planned meetings in the next 14 days (`my meetings`: only the ones you are listed in). No AI. |
| (reply to a photo) `@Delta what does this say?` | Delta looks at the photo you replied to (up to 4 MB, same AI call) and answers, marked *(from the photo, not team data)*. |
| `@Delta team` | Done / doing / overdue / blocked tiles, who is on what, and the risk list. No AI. |
| `@Delta classes` | The team's classes for the next 7 days (from the board). No AI. |
| `@Delta decisions` | Open decisions first, then the latest agreed ones. No AI. |
| `@Delta meeting` | Then send meeting notes as text, a voice note or a whiteboard photo (see Meeting notes). |
| `@Delta hello` · `@Delta <question>` | Small talk gets a short reply. Questions about δelta Edu. are answered only from team data (tasks, classes, decisions, meetings, board notes, `knowledge/delta-edu.md`); if it isn't there, Delta says so. General questions get a short answer marked *(general knowledge, not team data)*. |
| `@Delta use this group` | (a partner, once) makes this the team group. Other groups are ignored and can't take over (to move it, delete the `team_group` row in the Kv tab first). |
| `@Delta board` · `@Delta settings` · `@Delta help` | Board button · AI use and pushes this month · how to use. |

**1:1 chat**

| Type / tap | What happens |
| --- | --- |
| (first message or adding the bot) | A **Who are you?** card with a button per teammate who hasn't linked yet: tap your name once to link. Typing `I am Kiak` also works. See **Team only**. |
| `my tasks` | Your open tasks by due date, each with **Done ✓ · Postpone (date picker) · Blocked**. |
| `slides done` · `push the worksheet to monday` · `blocked, waiting for Best` | Updated without AI, only when it is plainly an update of **your own** task: every task word must be in that task's title, and with no task words ("done") it is your only open task, else you get buttons to pick. A question ("why is the flyer blocked?"), someone else's task ("mark Best's plan done"), something to add ("note: …", "plan a meeting …"), a long message or "not done yet" goes to the AI and changes nothing by itself. |
| `today` | Today / overdue / due soon / blocked. |
| `new task: IGCSE worksheet by Thu` | Always a new task card, never read as an update. |
| `my classes` | The classes you teach in the next 14 days. |
| `meetings` · `my meetings` · `activity` | Planned meetings (14 days) · who did what lately. No AI. |
| `meeting for me and Kiak on Friday at 7 pm` · `note: the printer wants PDFs` · `give the flyer to Kiak` · (reply to a photo) `what is this?` | Everything in the group table works here too, without `@Delta`. |
| `pay 10 students 10h 300` | Tutor pay by the ladder set on the board (see **Tutor pay**). 1:1 only. |

The old Thai words from Norse (`ฉันคือ`, `งานฉัน`, `ประชุม`…) still work, and Thai
dates are still understood, but every reply is English.

**Menu bar** (1:1 chat only; LINE doesn't show menus in groups):
**My tasks · Today · Team / New task · Classes · Help** (Help becomes **Board**
once the web board is set up). Each button sends the command, so a tap costs no
push and no AI. **New task** opens the keyboard with `new task: ` typed in.

**Cards, not text**: lists and outcomes are cards in the δelta Edu. look (deep
green `#0B5C03`, light green, cream; LITE gold): green gradient headers with the
big number, KPI tiles with bars, brand tags (Uni green, LITE gold, Both blue),
stacked avatars. Buttons in group cards send `@Delta …` so the bot hears them.
Four **animated banners** (`brand/banner-*.png`, APNG) top the welcome/linked
cards, the 08:00 reminder, the done card and the weekly posts. LINE downloads them
from the bot (`/brand/…`), so the bot learns its public address from the first
request (or `PUBLIC_URL`). `setup.sh` asks LINE to validate every card
(`npm run validate-cards`, nothing is sent).

The group only sees results: a **✓ line** (sent with the bot's next group reply,
or in the 18:00 round-up) or the **🚧 blocked line** asking who can help.

**Reminders** (one Cloud Scheduler job, every hour from 07:00 to 21:00 Bangkok time)

- 08:00 private DM, **at most one push per person per day**: planned meetings you
  are in today, classes you teach today, new tasks, due in 5/3/1 days, due today
  (with buttons), overdue.
- A new task also sends a DM right away, unless that person already got a push that day.
- Overdue: DM first. After 2 days, one gentle `@tag` in the group, once per task.
- Monday 09:00 plan: due this week, milestones, **this week's classes and planned
  meetings**, feedback form line; Friday 17:00 done / late / blocked; 18:00 ✓ round-up.
- Planning or saving a meeting sends **no push**. The cost comes on the meeting's day:
  each attendee gets the 08:00 DM even with nothing else that day, so **at most one
  DM (1 push) per attendee per meeting**. Someone who gets a digest anyway has the
  meeting added to it (no second push), nothing is sent past 90% of the push budget,
  and a meeting of several days counts on its first day only (later days are listed
  when you get a DM anyway). That DM is your one push for the day: a task given
  later that day is in tomorrow's DM.
- A meeting with **nobody picked** is in nobody's 08:00 DM, `today` or `my meetings`.
  It still shows in `meetings`, the Monday post and on the board ("nobody picked yet").

**Saving AI quota**: commands and buttons never call the AI (classes, decisions,
pay, my tasks, team, today…). In the group the AI runs only on `@Delta`. Gemini
models are tried in order (`GEMINI_MODELS`); when all are used up, the bot says
when the AI is back, and commands and buttons keep working.

**Push budget**: LINE's Thai free plan allows 300 pushes a month, and a push to
a 4-person group counts as 4. Before every push the bot takes the higher of its
own count and LINE's, and the lower of `PUSH_MONTHLY_LIMIT` and LINE's quota:

- 🚧 blocked lines stop at 100%;
- digests, new-task DMs, the overdue tag and the weekly posts stop at 90%;
- the 18:00 ✓ round-up also waits when the month is ahead of pace; its ✓ lines
  ride on the next free group reply instead.

Two pushes at the same moment can't cross the cap together: the check and an
in-process reservation of the cost are one step. A group's size (the cost of a push
there) is LINE's member count, kept 6 hours and asked again when someone joins or
leaves. When LINE can't say, it is the largest of the last count, the team size and 5.

**Team only**: the bot is a public LINE account, so a nickname is not enough.
Before the team group exists, only an admin can link, and only with the
one-time **setup code** that `setup.sh` prints at the end in Cloud Shell (kept in
`.env` and Cloud Run as `ADMIN_CODE`): the admin sends `admin <code>` to the bot,
then taps their name. A stranger who finds the new bot can't take the admin spot
(5 wrong codes a day per LINE account, then locked). Do it right after deploying. After `@Delta use this group`, only people who are in the team group
can link (LINE is asked each time). Linking is a tap on your own name: the bot
shows the unlinked team names only to people in the team group (before the group
exists: only the admin's name, and only after the setup code), and tapping or typing `I am …` goes through the
same checks. Each nickname links to one LINE account.

**Phone numbers and emails** never appear in the group and are never sent to the AI.
This is done in two places only, so no message can skip it (`src/privacy.js`):

- every AI call: all text is masked (`[phone]`, `[email]`) right before it is sent
  (`Ai.extract`). When your message had one, Delta says so once in its reply (before
  the question with buttons, so the buttons stay). What
  the AI writes back then has the mask too ("Call the printer [phone]"): type the
  real thing with the **Title** button or on the board if the task needs it.
- every message to the group (replies and pushes): masked in the text people read
  (cards, alt text, button labels, the text a button posts); links, button data and
  @mentions are left alone. Texts are never cut through the middle of a number, and a
  button label is never left empty.
- **Not masked**: 1:1 chats, the Sheet and the board keep what was typed.
- **Can't be masked**: a voice note or a photo (meeting notes, a photo you reply to)
  goes to the AI as it is. Don't record or photograph contact details. The AI is told
  to leave them out, and what it returns is still masked in the group.
- What counts as a phone number: a Thai number **however it is grouped or separated**
  (`081-234-5678`, `0812-345-678`, `053-123456`, `0-2123-4567`, `081/234/5678`,
  `+66 (0) 81 234 5678`, `(66) 81 234 5678`, Thai digits), a `+country` number of 10
  to 15 digits, a domestic number in phone groups (`(202) 555-0100`, `202-555-0100`,
  `020 7946 0958`, `07700 900123`, `138 0013 8000`), any plain run of 9 to 10 digits,
  and 11 digits starting with 0 or 1 (`07700900123`). The digits decide, not the
  grouping. Emails with Thai or other letters (`ทีม@example.test`) too.
- **Money stays**: plain digits next to THB, baht, บาท, ฿, $, USD, EUR, £ or € are an
  amount (`THB 123456789`), unless they have a phone's shape: a leading 0, 66…, 1 and
  10 more digits, or a 10-digit North American number (`โอน 500 บาท 0812345678` hides
  the number). Also left alone: dates, clock times, `+15000`, `UTC+7`, a day and two
  times (`Mon 07 1900-2100`), lists of 4-digit codes (`IGCSE 0580 0606 0620`) and
  round scores (`SAT 650 700 1350`).
- **Not recognised**: LINE ids, numbers spelled in words, numbers written in pairs
  (`08 12 34 56 78`) or over several lines, and other foreign groupings without a `+`.

## Roles (who sees what)

Like Discord roles, kept in one board document (`settings/roles`) and checked on the
server (`src/roles.js`), never just hidden in the page.

- **Partner** (green, locked): every page, can edit everything, and manages the team
  and the roles. The people in `TEAM_SEED` are partners (Jai, Best, Kiak, Pure), all
  at the same level. Can't be changed or deleted.
- **Tutor** (blue, the default for new people): Dashboard, Brands and Team to look at,
  Tasks, Classes and Timeline to edit, Meetings to read (so no meeting notes from
  LINE, and never the decisions written in a meeting); no Finance, Decisions, Notes
  or Feedback (and so no pay ladder or budget). Partners can change its pages, name
  and colour, but not delete it.
- **More roles**: partners add them on the board's Team page (name, colour, and for
  each page *none / view / edit*). Deleting a role puts its people back on Tutor.

Pages: dashboard, brands, tasks, classes, finance, timeline, decisions, meetings, notes,
feedback, team. Board documents belong to a page: `tasks` → Tasks, `milestones` →
Timeline, `classes`, `finance` + `settings/budget` + `settings/pay` → Finance,
`decisions`, `meetings`, `notes`, `research/*` → Feedback, `members` + `settings/roles`
→ Team (only partners change roles). Anything else is for partners only, and
`contacts/*` is never sent to anyone.

- The board only receives the documents your role may see (the ETag is over those),
  and a save on a page you can't edit is refused ("Your role can't change this").
- Team page (partners only, `POST /api/board/team`): change someone's role, add a
  person (they then link by tapping their name in LINE), remove a person, save the
  roles. The last partner can't be demoted or removed, and you can't remove yourself.
- In LINE: `pay` needs Finance, `decisions` needs Decisions, `classes` needs Classes,
  `team` (everyone's tasks) needs Tasks; adding or changing tasks needs Tasks *edit*.
  The meeting-notes flow (`meeting`, sending notes, **Save / Cancel** on the card)
  needs Meetings *edit*, like the board; saved notes add decision documents only when
  the saver may edit Decisions.
- **Decision text follows Decisions view, everywhere**: a meeting keeps its decisions
  in a `decisions` field, and a member without Decisions view never gets it: not in
  the board data, not in the answer to a save, not in what the AI is told (in the
  group: the least access), and not on the LINE meeting card shown to them (it says
  "2 decided lines kept for the partners"). In the team group the card shows the
  decided lines only when everyone there may see Decisions; else it counts them and
  says so ("not shown here… to read them first, tap Cancel and send the notes in our
  1:1 chat"), and Save still records them. When such a member edits a meeting, the
  stored decisions stay as they are. Words about a decision typed into a meeting's
  notes or summary can't be told apart and stay visible.
- The AI only uses what the asker's role may see. In the group everyone reads the answer, so
  the AI, the `team` / `decisions` / `classes` cards and the Monday post (feedback line)
  use what **everyone on the team list** may see, linked or not yet (the least access).
  When LINE counts more people in the group than are linked (someone not on the list,
  or someone removed), or can't say, the Tutor role is the floor too. Ask in the 1:1
  chat for more.
- **Group cards follow the same rule, page by page** (`groupCanSee`): a meeting,
  class, decision, milestone or note card (draft and saved) and the meeting-notes card
  keep the day and the buttons but hide the title and words ("Details hidden in the
  group: not everyone here can see Decisions. Open it in 1:1 or on the board.").
  Where not everyone may see Tasks, `today`, `my tasks`, task cards and buttons and
  meeting action items as task cards are not shown there ("ask me in our 1:1 chat");
  in 1:1 a done or blocked task then says "Not posted in the group". The Monday post
  shows each part only by its page; Friday, the overdue tag, the ✓ round-up and
  blocked posts need Tasks for everyone there. AI milestones need Timeline.
- "Admin" in the bot (set up the team group, change anyone's task) = a partner (or,
  on an old row with no *access* yet, a *role* text of exactly `admin`).
- Names: the board shows "Nickname (LINE name)" with the LINE profile picture. They
  are saved when someone links, at each board sign-in (from LINE's verified sign-in)
  and every morning (LINE profile, free, no pushes). LINE cards keep nicknames only.

## Type it, Delta does it

Anything typed to the AI (group: after `@Delta`; 1:1: any free text) can also add
things that are not tasks, and change tasks, so there is little clicking:

| You type | Card to confirm | Saved as |
| --- | --- | --- |
| `make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm` | Meeting · Thu 10 Dec to Fri 11 Dec · 21:00 · people | `meetings/<id>` with `status: planned` (Meetings page) |
| `add a Thermo I class on Friday 7 pm to 9 pm, Kiak teaches` | Class · day · 19:00–21:00 · tutor · brand | `classes/<id>` (Classes page) |
| `add a decision: Thermo I price, Best decides by Friday` · `we decided max 12 per group` | Decision · open / agreed · who decides · decide by | `decisions/<id>` (Decisions page) |
| `milestone: brand launch on 15 Dec` | Milestone · day | Milestones tab (Timeline) |
| `note: the printer wants files as PDF` | Note | `notes/<id>` (Notes page) |

Rules (the AI only suggests, like for tasks):

- **People** must be on the team list (nickname or alias) **and in your message**: a
  name the AI adds that you didn't type is dropped. You are in it only when you say
  me / I / we / us / our / let's (ผม / ฉัน / เรา): "meeting with Kiak" is Kiak only,
  "US" (the country) is not "us". Someone you rule out ("but not Best", "without
  Best", "Best can't come") is never added. Other names you typed are listed back and
  left out. A class has exactly one tutor.
- **Days** are read by the bot's own parser (`src/dates.js`), also ranges
  ("from 10 Dec to 11 Dec", "10-11 Dec", "from 10 of December to 11 of December").
  When the AI copied no day words, a day in the message counts only where it clearly
  says when ("on Friday", "tomorrow 3 pm", at the end), never as part of the topic
  ("the Monday post"); tasks follow the same rule. A day that has passed ("last
  Friday", "yesterday") is left empty and said. A day you rule out never counts ("not
  Monday", "any day but Monday", "Kiak can't do Monday", "Monday doesn't work",
  "วันจันทร์ไม่ได้"). Two different days ("Friday or Monday") get "Which day: Fri 4 Dec
  or Mon 7 Dec?". A last day before the first gets "The end is before the start.
  Which is right?", and Save waits for the answer.
  The day, last-day, time and due words the AI says it copied count only when they
  really are in your message (case, spaces and punctuation aside; Thai too); else
  they are ignored and Delta reads the message itself or asks. What stands around the
  copied words comes along, so a shortened copy can't change the day ("tomorrow" from
  "the day after tomorrow", "Friday" from "Friday next week").
- **Words that are no day are asked**: "next month", "soon", "asap", "a bit later",
  "mid December", "after the exam" get 'Which day is "next month"?' (a task draft:
  "When is … due?"). The AI's own date is used only when the words pin one day by
  themselves and its date is that day ("the 20th"). "in two weeks" and "nine pm" are
  read by the parser, not by the AI. "3 Dec 10 am" is 3 Dec at 10:00, not the year 2010.
- **A day that just passed is asked, never moved to next year**: "on 1 Dec" typed on
  2 Dec gets "1 Dec has passed. Do you mean 1 Dec 2027?" (**Yes** / pick a date), for
  meetings, classes, milestones, tasks and postponing (with or without the AI). A
  written year is taken as written. A day that is nearer ahead than behind ("10 Jan"
  typed in December) is the coming one, and the card shows the year.
- **Times** too (`parseTime`: "9 pm", "21:00", "9.30 pm", "noon", "3 ทุ่ม", "บ่าย 2",
  "9-11 pm", "10 am-2 pm"; also "9 tonight", "8 in the evening"). A bare "at 9" is
  asked: **9 am / 9 pm / Pick time / No time yet**; am or pm is never taken from the
  AI. "nine pm" / "nine thirty pm" are read by the parser; the AI's time is used only
  for a clock time in words the parser can't turn into digits ("สามทุ่ม").
  A time counts only where it says when ("Friday 7 pm", "at 7 pm", "a 7 pm meeting",
  "9 pm call"), never as part of the topic ("about the 7 pm class", "moving the 9 pm
  session"): then "What time?" is asked. A time you rule out ("not at 7 pm", "7 pm
  doesn't work") never counts, and "from 9 pm to 7 pm" is asked like a reversed day
  range (**7 pm to 9 pm / Only 9 pm / Only 7 pm**).
- **Missing things are asked, not guessed**: the day (date picker), a class's tutor
  and brand, a meeting's people, and once "What time?" (**Pick time / No time yet**).
- **Who is in a meeting**: only the people named. If you ask for "a meeting with Best"
  and are not on it yourself, Delta says so (tap **People**). With nobody on the list
  Delta asks "Who is in it?" before it saves: tap names, or **Whole team** (everyone
  on the team list now, written out by name; someone who joins later is not added).
  "Nobody picked" is never read as "everyone". Typing "with the whole team" or "with
  everyone" fills in nobody either: Delta asks, and **Whole team** is one tap.
- **Adding only**: moving or cancelling a meeting, class, decision, milestone or note
  that already exists is done on the board. Delta says so, and warns when a planned
  meeting with the same name already exists.
- **Roles decide**: you need *edit* on that page (a Tutor can add a class, not a
  meeting or decision). Checked when the card is made and on **every button** of the
  card (not only Save); the buttons work only in the chat where the card is.
- Nothing is saved without a tap on **Save**; the draft lives 24 h (if the Sheet
  can't be written, the draft stays: tap Save again). Saving sends no push; the reply
  has an **Open board** button.

**Updating tasks by typing**: the AI sees every open task with its id, so
"mark Pure's flyer done", "push the SAT plan to Monday", "the flyer is blocked,
waiting for prices" or "give the flyer to Kiak" work for any task you may change
(owner, creator, or a partner; same rule as the buttons and the board). For a task
that isn't yours Delta first asks **Mark "X" (Pure) done? Yes / Cancel**; only
someone who may change that task can answer the card (the asker can always cancel),
so a tap by anyone else leaves it open. When it isn't clear which task you mean, you
get buttons to pick: the tasks the AI listed as possible, else the named teammate's
("mark Pure's task done" → Pure's tasks), else your own. Words our parser calls
unclear ("next week") are never given a day on the card: Delta asks after Yes.
A task only moves to a day that is in your message; when the AI names a day you
didn't type, Delta asks "to which day?" instead. "from Friday to Monday" moves it to
Monday (the day after "from" and the current due day are not choices); two new days
are asked. **A question never changes a task**: "is the flyer done?", "have I
finished it?", "เสร็จหรือยัง" get the **Yes / Cancel** card with how the task stands
now (someone else's task you can't change: just how it stands). A polite request
("can you move the flyer to Friday?") is not a question.

## Activity: who did what, when

Every change is written to the Sheet's **Log** tab, from LINE and from the board:
task status changes (from → to, with the blocker reason), due date, owner, rename,
create, delete; meetings, decisions, classes and milestones by title. **Never
logged**: money, pay, note text, phone numbers, emails (masked as `[phone]` /
`[email]` before a row is written; a note saved from LINE is logged by the title you
gave it, or just as "a note"). Three ways to read it:

- `activity` in LINE: a card with the last 10 changes (who · what · when · where).
- Ask: "why is Pure blocked?", "who moved the SAT plan?". The AI gets the last 40
  visible lines and must answer from them (who, when, board or LINE, the reason if
  recorded; no reason recorded = it says so and suggests asking that person). If
  the AI gives no answer to a why / who / when / what-happened message (whatever it
  took the message for), Delta answers without it: the log lines about the task or
  person you named (**What the history says**) plus how that task stands now; with no
  log line, what the task shows now; and when nothing matches, it says so. Titles
  and people are matched as whole words, never against the days written in a row
  ("SAT" is not "Sat 21 Nov"). A day the question says where it says when ("what did
  Best do today / yesterday / this week / on 1 Dec / since Monday") limits which rows
  count (Bangkok days); "moved the flyer **to** today" names the due day, not when.
  Nothing in that range: Delta says so, with the last entry.
  Never the Team card, a task list or the day card. A history question is read-only:
  it never makes, changes or plans anything, whatever the AI read into it. It counts
  only where a clause starts ("why…", "who moved…", "Kiak, did you…"): "call the
  parents who booked the trial" or "add task: write up what happened" is a request.
- The board: `GET /api/board/activity` feeds the Dashboard's **Recent activity**.

Each line belongs to a page (tasks, meetings, decisions, classes, timeline, team,
notes), so a role only sees activity of pages it may view (in the group: what
everyone there may see). What people typed to the AI is logged for debugging
(phone numbers and emails masked; a note's text not at all) but never shown in any
of the three.

## Classes, decisions and tutor pay

These live on the web board (documents in the Sheet's **Board** tab) and the bot
reads them; none of them uses the AI or extra pushes.

- **Classes** (board → Classes): date, time, course, brand, tutor, students,
  hours, status. `classes` / `my classes` in LINE; tutors see today's class in
  the 08:00 DM; the Monday post lists the week. Upcoming classes are also known
  to the AI ("@Delta when is the next Thermo I class?").
- **Decisions** (board → Decisions): open / agreed / dropped, area, owner,
  decide-by date, outcome. Saving meeting notes adds their decisions as agreed.
  `decisions` in LINE.
- **Tutor pay**: the partners' ladder is entered on the board (Classes → Pay
  ladder): bands like "students 1–3: tutor X%", "4–7: Y%", "13 and up: Z%". Each
  band's % applies only to the students inside it, like tax brackets. In the 1:1
  chat, `pay 10 students 10h 300` (students, hours, THB per student-hour) shows
  the split per band, the tutor total, the company share and the effective %.
  A number counts only when labelled (`6 students`, `2h`, `1h30` = 1.5 h, `300 baht`,
  `฿300`, `price 300`, `at 300`, `x300`) or in order (students, hours, price). A clock
  time (`at 7pm`), a number owned by another word (`cohort 12`, `week 3`), a range
  (`300-400`), a choice (`300 or 350`), a label said twice with different numbers, or
  `x 2` next to a bare `300` never fill a field: that one is asked. Zero or a negative
  number is said ("The hours must be more than 0."). The ladder is never in the code or the repo and
  is never sent to the AI. The board has the same calculator, per class or per course.

## The Sheet

The bot creates these tabs on first start (an empty Sheet is fine):

- **Members**: `nickname, aliases, role, line_user_id, linked_at, email, phone, line_id,
  access, line_name, line_picture`. *role* is a free-text label (founder, tutor…);
  *access* is the role id (`partner`, `tutor` or one you made on the board; empty or
  unknown = tutor). *line_name* / *line_picture* are the LINE profile for the board
  (filled by the bot). *aliases* holds other spellings, comma-separated. On first start
  the tab is filled from `TEAM_SEED`, written `Nick/alias:role`, e.g.
  `Best:founder, Jai:admin, Kiak:tutor, Pure`; these people get access `partner`.
  On a Sheet from before roles, everyone already listed becomes a partner once (when
  nobody has an access yet; a start that fails half-way finishes on the next one);
  people added later default to tutor. Nicknames must differ by more than punctuation
  ("Jai." next to "Jai" is refused); spaces typed around a nickname are fine. Add or remove
  people and change roles on the board's Team page (or by hand here).
  To re-link someone (new phone or account), clear their `line_user_id`.
- **Tasks**: `title, owner, stream (the brand tag: Uni / LITE / Both), status,
  priority, start, due, blocker, …, parent, meeting`. You can edit rows by hand: keep `status` to
  todo / doing / blocked / done, and dates as `2026-11-20` or `20/11/2026`.
  `parent` is the `id` of the task this one is a subtask of; empty = no parent. A parent
  id that no longer exists counts as none.
  `meeting` (last column) is the `id` of the meeting the task came from (board
  `meetings/<id>`); empty = none. A meeting id that no longer exists is simply not shown.
  Both columns are added to older Sheets automatically, at the end.
  `owner` may be typed as a nickname or an alias, with or without `@` or an honorific
  (`Kiakky`, `@best`, `P'Kiak & Jai`): the board reads it as the team nickname, so the
  person's open-task count is right; a name not on the team list stays as typed.
- **Milestones**: `title, date, stream, done`.
- **Board**: everything else the board keeps (classes, decisions, meetings, notes,
  pay ladder, feedback form settings), one row per item. Leave it alone.
- **Kv**: the bot's own bookkeeping. Leave it alone.
- **Log**: `time, who, chat, action, detail`: one row per change (see **Activity**).
  Read-only for people; `detail` is a small JSON object on newer rows.

## Setup

You need: a **new** LINE Official Account, a Google Cloud project with billing on
(Cloud Run needs billing but this stays in the free tier; the Norse project is
fine), a Gemini key from a separate project with **no** billing, and a **new**
Google Sheet.

1. **LINE**: create a LINE Official Account named `Delta Edu` at
   <https://manager.line.biz/> (free plan). In Official Account Manager:
   **Settings → Messaging API → Enable Messaging API**, with a new provider
   (e.g. `Delta Edu`). In <https://developers.line.biz/console/>, open that
   channel: **Channel secret** (Basic settings) and **Channel access token
   (long-lived)** (bottom of the Messaging API tab). `setup.sh` asks for them
   (input hidden). Never paste them in a chat.
2. **Gemini key**: <https://aistudio.google.com/apikey>, in a project without
   billing. Check **Rate limits** there and set `GEMINI_MODELS` to match.
3. **Sheet**: create an empty Google Sheet and copy its URL.
4. **Deploy** in <https://shell.cloud.google.com>:
   ```bash
   git clone <this repo> ~/delta-edu && cd ~/delta-edu
   SERVICE=delta-edu-bot ./scripts/setup.sh
   ```
   It asks for the values above (kept in `~/delta-edu/.env`, never committed),
   enables the APIs, creates the service account
   `delta-edu-bot@<project>.iam.gserviceaccount.com`, deploys to Cloud Run,
   creates the hourly job `delta-edu-bot-tick`, sets the webhook and the menu bar,
   and validates every card with LINE.
5. **Share the Sheet** with that service-account email as **Editor**. Then open
   `<URL>/health`: it should say `"ok":true`.
6. **LINE settings**: Developers console → **Use webhook** on, **Allow bot to
   join group chats** on. Official Account Manager → **auto-reply** and
   **greeting** messages off.
7. In this order: the admin adds the bot as a friend, sends `admin <code>` (the
   setup code printed at the end of `setup.sh`) and taps **Jai** on the
   *Who are you?* card; adds the bot to the team group and types
   `@Delta use this group`; everyone else joins the group, adds the bot and taps
   their own name.

To update: `cd ~/delta-edu && git pull && SERVICE=delta-edu-bot ./scripts/setup.sh`.
The script asks which Google Cloud project runs Delta Edu the first time (it never
takes Cloud Shell's current project silently) and remembers the answer in `.env`
(`GCP_PROJECT`), so a new Cloud Shell window on another project can't deploy a
second copy; it also stops if the project has no billing.

## Web board (inside LINE)

Hosted by the same Cloud Run service at `/board`, on **the same Sheet** as the
bot. It is the team's earlier claude.ai project dashboard (sidebar, KPI cards,
bar charts, kanban, calendar/timeline, live indicator, light/dark switch and its
animations) rebuilt in the δelta Edu. colours (deep green, light green, cream;
LITE gold) and font (Nunito). Sidebar order follows the meeting flow (Meeting →
Decision → Task → Timeline → Class → Finance): **Dashboard, Meetings, Decisions,
Tasks, Timeline, Classes, Finance, Brands, Notes, Feedback, Team** (each shown only
when your role may see it). Tasks and Timeline sit next to each other, and both page
heads have a **Board | Calendar | Timeline** switch that keeps the same brand / owner
filter. Page switches are instant (short transitions; none with reduced motion; numbers
count up only on the first page of a visit). Bars grow in only the first time they are
shown in a visit (or when their value changes), and reduced motion is followed live:
turning it on stops the board's motion at once, the banner slabs and the live dot
(`::before` / `::after`) too. Pages:

- **Dashboard**: KPI cards, brand progress (one horizontal bar per brand; Uni,
  LITE and Both always listed, an empty track at 0%), next milestone, deadlines, classes
  this week, open decisions, team, task progress donut, risks, milestones, planned
  meetings coming up, and **Recent activity** (who did what, on the board and in LINE;
  from `GET /api/board/activity`, only what your role may see).
- **Brands**: one card per brand (Uni, LITE, Both) with progress (an empty brand
  shows a 0% track) and classes.
- **Tasks**: summary tiles, brand/responsible filters, kanban (drag, ✓, bulk select).
  The task dialog says **Responsible**, **From** and **Due**; a kanban card shows the
  responsible people's first names (two, then "+N") and "From 25 Nov → Due 5 Dec"
  (only Due when there is no start).
  Subtasks: pick a **parent** when creating or editing a task, and add or pick
  subtasks from the parent's edit view. The server refuses a task as its own parent,
  a loop (a parent that is already one of the task's subtasks) or a parent that
  doesn't exist. Deleting a parent keeps its subtasks as normal tasks. In LINE a
  subtask's card says "↳ part of …" and a parent's card "Subtasks 2/3 done" (also in
  the 08:00 DM); the AI sees "title (part of X)".
- **Classes**: schedule, tutor pay calculator, pay ladder.
- **Finance**: income and expense entries (`finance/<id>`: date, type, amount in THB,
  brand, category, note, by) and an optional monthly expense budget
  (`settings/budget`). Month picker, tiles (income, expenses, net, budget left,
  expense ratio), a 6-month income vs expense chart, category bars and the month's
  entries with add / edit / delete and a brand filter. Amounts must be more than 0
  (and at most THB 1,000,000,000,000). Finance data stays on the board: it is never
  sent to the AI or posted in LINE.
- **Timeline**: calendar (tasks, milestones, classes) or timeline bars. On the
  calendar, drag across days to add a task (From and Due filled in; a click or tap on
  a day adds a one-day task), and drag a task or milestone to another day to move it
  (a task keeps its length; classes don't move here). On a phone, press and hold
  first, then drag, so a normal swipe still scrolls. Esc cancels; nothing is saved
  until the drop. Planned meetings show on their day(s) with their own "Meeting"
  legend entry (for roles that may view meetings); a click opens the meeting.
  On a phone (360 to 480 px) the month fits the screen with all 7 weekday columns:
  each day shows its number and small coloured bars, and a tap on a day opens a day
  sheet with that day's items and an **Add task** button. Arrows are drawn shapes
  with 40 px tap targets, the top menu strip scrolls and names the current page,
  and dialogs fit the screen with Save / Close in reach.
- **Meetings**: **Upcoming** lists planned meetings (`status: planned`: day or day
  range, time, attendees), whether planned in LINE or on the board; they also show on
  the calendar. A planned meeting with nobody picked is in nobody's 08:00 LINE
  message or `my meetings` (it is not "everyone"): tick the people who are in it.
  Below it, the meetings that were held, with their notes:
  each meeting shows its **Decisions** (recorded ones, plus lines not yet
  recorded with **Record decision**), its **Tasks** (tasks whose `meeting` is this
  meeting: status, owners, due; click opens the task) and **Action items not yet
  tasks** with **Make task** (title without the leading `Name:` when that name is on
  the team, or always on a meeting saved from LINE, whose lines are `owners: title`;
  owner when that name is on the team; due from a `(YYYY-MM-DD)` in the line) and
  **+ Add task from this meeting**. **Make task** gives the task an id worked out from
  the meeting and the line and saves it with `create`, so two people (or the board and
  a task card confirmed in LINE) make **one** task: the second gets "Someone already
  made this a task". An action line reworded in the board's Edit meeting dialog keeps
  its task while it is still the same item (a typo, a date, the owner, a few words
  added or removed); a line replaced by something else is a new item. A line changed
  or removed while someone has its Make task dialog open gets "This action item was
  changed in the meeting…" and nothing is saved. Only the first 300 characters of a
  line are kept on the task. A task made from an action line keeps that line
  (task field `action`, in the Sheet's `extra` column), so the line counts as done even
  after the title is changed on the LINE card or in the dialog; otherwise a task covers
  one line with the same title (and owners). A decision line counts as recorded when
  `decisions/<meeting id>-<n>` exists (any title, also from bot builds without the
  `meeting` field) or a linked decision has its title; it is never recorded twice.
  **Record decision** saves with `create` under `<meeting>-<line>`, or a fixed `md…` id
  worked out from the meeting and the line when that id is held by another decision,
  so two people recording the same line make one decision; the second gets "Already
  recorded" and sees it. An agreed decision has **Make task** (in its dialog and in the
  meeting's Decisions list, for anyone who can edit Tasks): Add task with its title and
  its meeting; the task links back through `meeting` only (tasks have no decision column).
  Make task in the decision dialog saves what you typed there first (nothing changed:
  nothing is written; no title: the dialog stays; moved away from Agreed: saved, no task).
  The list shows "3 tasks · 1 done" and "2 decisions" per meeting. Without Decisions
  view a meeting shows no decisions at all (see Roles).
  The task and decision dialogs have a **From meeting** pick; linked tasks and
  decisions show a 📝 chip that opens the meeting.
- **Decisions** (open / agreed / dropped; `meeting` = the meeting it came from),
  **Notes** (private team notes the AI reads), **Feedback** (Google Form summary),
  **Team** (workload; a person's open tasks count their nickname and aliases).

The page never writes on its own: every write comes from a button someone taps.

**Demo mode (for reviewers, no LINE needed)**: open `/board?demo=1` to try the
board with made-up data (fictional people and numbers) kept in the browser tab
only; `&role=tutor` shows what a tutor sees. In demo mode the page never calls
`/api/board/*` or LINE (the server sends the `?demo=1` page without the LINE sign-in
script and without the LIFF id), nothing is saved, and a bar at the top of the page says so (above the logo on a
wide screen). Real data
always needs the LINE sign-in below.

- A task made in LINE shows on the board within ~8 seconds; a task made or edited
  on the board gets the same LINE treatment (new owner DM, ✓ line, 🚧 card,
  reminders).
- Sign-in is LINE (a LIFF app; outside LINE it opens LINE's login page). Linked
  members go straight in; someone in the team group who hasn't linked yet taps
  their name once (same rules as in the chat), which also links them for the
  bot's messages. The session is a signed cookie that holds a keyed hash and an
  expiry, never the LINE user id; unlinking or re-linking someone ends their old
  session. LIFF itself keeps LINE's own ID token in the signed-in person's browser
  (that is how LIFF works); our cookie and our pages never hold the LINE user id. Sessions from before this change (their cookie held the LINE id) are
  refused: after the update everyone signs in again once. Opening the board from
  LINE does that by itself; a tab that was left open shows "Signed out". The board gets a read-only
  member list (`members/m-<nick>`: nickname, aliases, label, role, LINE name and picture,
  linked) and never sees LINE user ids, phone numbers or emails. What else it gets
  depends on the role (see Roles).

**Setting it up (once)**

1. LINE Developers console → the **Delta Edu** provider (the bot's provider, so
   user ids match) → **Create a new channel → LINE Login**, app type **Web app**,
   name `Delta Edu Board`.
2. **LIFF** tab → **Add**: size **Full**, endpoint `https://<service-url>/board`,
   scopes **openid** and **profile**, bot link feature **On (Normal)**.
3. **Publish** the channel (while *Developing*, only its admins can sign in).
4. Copy the **Channel ID** and the **LIFF ID**, re-run `setup.sh` and paste them.
   The menu bar's last button becomes **Board**.

Writes are `POST /api/board/write` with `op`: `set`, `update`, `delete`, or `create`
(saves only when the document isn't there yet; otherwise `409 { "error": "exists" }`).
The check and the write run under a lock in the one running instance.

`board/index.html` is a single file (no build step). `src/board/routes.js` puts
`board/client.js` (the `db`/`user` runtime backed by `/api/board/*`) before the
page's script and the wordmark (`brand/delta-logo.svg`) in the sidebar.

## Meeting notes

Type **`meeting`** (group: `@Delta meeting`), then within 30 minutes send the
notes as **text**, a **voice note** or a **photo of the whiteboard / notebook**;
or in one go: `meeting notes: …`. One AI call returns a **meeting card**
(summary, ✓ decisions, → action items, ? open questions; always in English) with
**Save to board / Cancel**. Action items come as the usual task cards. Saving puts
the meeting on the board's Meetings page and its decisions on the Decisions page.
It needs Meetings *edit* (a default Tutor is told so at `meeting`, when notes
arrive and at Save; no AI call is spent). The Save / Cancel buttons work only in the
chat where the card is.
Everything stays linked so a meeting flows down to its work: the action-item tasks
you confirm keep the meeting's id (Tasks column `meeting`), and the decisions it
saves keep it too (`decisions/<id>.meeting`). Tasks point at the meeting, not the
other way; if the meeting card is cancelled the tasks keep the id and the board
just doesn't show a link. A role that can't open Meetings still sees those tasks.
Photos and voice notes are only read after `meeting`, and only from the person
who asked. Voice notes are converted with ffmpeg (in the Docker image).
In the group, after `@Delta meeting`, only the person who asked can send the notes
within 30 minutes: a photo, a voice note, `@Delta <notes>`, or text starting with
`meeting notes:`. Any other text without `@Delta` stays chat, and the first notes
received end the wait.
For typed notes, a due day or meeting day the AI gives counts only when the notes
have those words and don't rule them out ("not today", "by Friday, not Monday"). The
meeting day comes only from the notes and must be a day it was held: "next Monday",
"10 Dec" (still to come), or two held days ("met on Monday, next one on Friday" with
the AI picking Friday) leave it empty, and the card asks **When was this meeting?**
(Today / Yesterday / Pick a day; no Save until it is set). Attendees and owners are
team members the notes name; others are listed ("Not on the team list: Pat"), and
"Best not there" leaves Best out. An action item confirmed in LINE and the same line made a task on
the board are one task (same id); LINE then says "Already a task on the board".

`meeting` (one word) is this notes flow for a meeting that **happened**. A meeting
that is **coming** is typed as a sentence ("meeting with Kiak on Friday at 7 pm",
see **Type it, Delta does it**) and saved with `status: planned`; `meetings` lists them.
`meeting notes: …` and `minutes: …` are always notes. A short one-line `meeting: me
and Kiak on Friday at 9 pm` plans a meeting; `meeting: …` is read as notes only when
it looks like notes (several lines or sentences, "agreed", "discussed") or right
after `meeting`. `new meeting` asks which of the two you mean (no AI).

**Asking about a photo**: reply to a photo and ask (`@Delta what do you see?`). The
photo rides in the same AI call (JPEG / PNG up to 4 MB). If LINE can't hand it over,
Delta answers without it. Photos in normal group chat are never read.

## Feedback form (Google Form)

On the board's **Feedback** page, paste the link of the Sheet that collects the
Form's responses and share it with the service account as **Viewer**. The bot
reads it hourly and fills the page (charts per question). Columns with contact
details or names are skipped; written answers are scrubbed of phone numbers and
emails. The Monday post gets one line, and `@Delta sum up the feedback form`
answers from the same summary.

## What Delta knows

For questions, the AI gets the task list (open tasks with their id), milestones,
the **recent activity** (who did what, last 40 lines), **`knowledge/delta-edu.md`**
(public facts only: brands, courses, approach, team roles; edit and redeploy) and
from the board: team **Notes**, **Decisions**, **Meetings** (planned ones with day,
time and attendees), upcoming **Classes** and the feedback summary (`src/knowledge.js`, up to ~9,000 characters), each only
when the asker's role may see that page (in the group: everyone on the team list's). **This
repo is public**: private facts (equity, the pay ladder, prices not agreed yet,
open partner decisions, the roadmap) go on the board's Notes page, never in this
repo. Contacts are never sent; phone numbers and emails are masked in every AI call
(see **Team only**).

## Brand files

Recreated from the institution deck: `brand/delta-logo.svg` (one-line wordmark,
`fill="currentColor"`), `brand/icon.svg`, and for LINE (upload by hand):

| File | Where |
| --- | --- |
| `brand/line-profile.png` (640×640) | Official Account Manager → Account settings → profile picture |
| `brand/line-cover.png` (1080×878) | Official Account Manager → Business profile → cover photo |
| `brand/icon-512.png` | LINE Login channel → Basic settings → App icon |
| `brand/line-profile-dark.png` | alternative profile picture |

`npm run brand:render`, `npm run banners:render` and `npm run rich-menu:render`
redraw them (need Playwright; shared shapes in `scripts/brand/slab.mjs`).

## When something is slow or silent

- Every AI call has a time limit (20 s per model, ~45 s in all); slow models are
  skipped for the next one in `GEMINI_MODELS`. Google Sheets calls give up after 20 s.
- An answer that arrives after LINE's reply window is sent as one push instead.
- Logs: see Setup.

## Develop

```bash
npm install
npm test          # no network (fake LINE, fake AI, in-memory Sheet)
npm run preview   # cards.html: every card (real code, sample data) as LINE lays it out
```

Without `SHEET_ID` the bot uses an in-memory sheet (data is lost on restart).

Windows: `.gitattributes` keeps text files LF in every checkout. A clone made before
it should be cloned again (or, after committing local work, `git rm --cached -r .`
then `git reset --hard`). The `setup.sh` tests need bash (Git Bash); without it they
are skipped, and the test name says so.

## Code map

- `src/bot.js`: group and 1:1 handling, drafts, buttons, task updates, classes / decisions / pay commands, things added by typing (`startItem` … `saveItem`), confirm cards for other people's tasks, the quoted photo; history questions (`asksHistory`), the sender and people ruled out (`saysSelf`, `unsaidPeople`), what a group may see (`groupCanSee`)
- `src/activity.js`: Log rows → "who did what" lines, filtered by role (card, AI context, board feed)
- `src/meetings.js`: planned meetings (pure helpers for the card, the reminders and the AI); the id of a task made from a meeting's action line
- `src/privacy.js`: phone numbers and emails masked at the two exits (every AI call, every group message)
- `src/classes.js`: classes, decisions and the progressive pay ladder (pure helpers)
- `src/scheduler.js`: daily digest, overdue tag, weekly posts, evening round-up
- `src/flex.js`: cards in the δelta Edu. style; `scripts/cards/`: sample cards + a LINE-like preview
- `src/dates.js`: English and Thai dates ("next fri", "20 Nov", "ศุกร์หน้า"), date ranges and clock times ("9 pm", "3 ทุ่ม"); ambiguous ones and days that just passed become questions; `saidIn` checks that words the AI "copied" are in the message, `pinsDay` that its own date is used only for words like "the 20th"; a day or time in a whole message counts only where it says when (`parseDateInMessage`, `parseTimesInMessage`); days and times the message rules out (`unsaidDays`, `unsaidTimes`), two days named (`whichOfDays`), the days a history question is about (`historyRange`); "SAT" is never Saturday
- `src/rules.js`: commands and update phrases that need no AI, the pay numbers (`parsePay`), questions (`isQuestion`, `asksOnly`)
- `src/ai/`: Gemini / Claude providers, model fallback, usage counter, prompts + JSON schemas (`brain.js`, `meeting.js`)
- `src/knowledge.js`, `knowledge/delta-edu.md`: what the AI knows for questions
- `src/research.js`: Google Form responses → the board's Feedback page
- `src/sheets.js`, `src/team.js`: the Sheet as a database; members (roles, LINE profile, team changes), tasks, brand tags
- `src/roles.js`: roles and page access (partner, tutor, custom), document → page map
- `src/line.js`: replies, counted pushes, @mentions; group messages are masked here
- `src/richmenu.js`, `scripts/rich-menu.js`, `scripts/rich-menu/`: the 1:1 menu bar
- `src/board/`: `store.js` (documents ↔ Sheet, filtered by role; `create`), `auth.js` (LINE Login, cookie without the LINE id, LINE name/picture), `routes.js` (incl. the Team API and `GET /api/board/activity`); `board/`: the page and `client.js` (`use('user')`: `me()`, `can(page, level)`, `team(op)`, `activity()`)
- `src/app.js`: HTTP routes (`/webhook`, `/health`, `/cron/tick`); `src/index.js` wires it all up
- `scripts/setup.sh`: deploy (with the Norse guard)

## Ideas for later

- Enrollment pipeline per course (leads → paid), feeding class sizes and pay
- Student feedback form per course, summarised after each cohort
- Receipt photo → expense; tutor hours log per month
