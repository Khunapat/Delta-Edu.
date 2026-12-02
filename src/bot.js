// Chat handling for the team group and 1:1 chats.
//
// Group: the AI runs only when the bot is mentioned; buttons always work.
// 1:1:   commands and buttons first (free), the AI only for free-form text.
// Every write goes through Team (the Sheet) after checks here.

import { understand } from './ai/brain.js';
import { AiOff, AiResting } from './ai/index.js';
import { command, detectUpdate, asksOnly, matchTasks, namesTask, ownUpdate } from './rules.js';
import { addDays, clock12, clockNow, diffDays, formatDay, formatStamp, formatWhen, isDayKey, isTime, looseTime, normalizeDate, dayQuestion, saidIn, pinsDay, parseDateInMessage, parseDayAfterTo, parseDateRange, parseThaiDate, parseTimes, parseTimesInMessage, saysClockInWords, unsaidDays, unsaidTimes, whichOfDays, dayMentions, historyRange, timeSaidAsTopic, todayKey } from './dates.js';
import { newId, ownersOf, byDue, normName, normBrand, BRANDS, DEFAULT_BRAND, STATUS_LABEL } from './team.js';
import * as F from './flex.js';
import { mentionText } from './line.js';
import { readMeeting } from './ai/meeting.js';
import { forAi, imageMime, MAX_AUDIO_BYTES, MAX_PHOTO_BYTES } from './media.js';
import { timingSafeEqual } from 'node:crypto';
import { upcomingClasses, decisionLists, ladderBands, payout, thb } from './classes.js';
import { can, canWrite, atLeast, pageOfPath, PAGE_NAMES } from './roles.js';
import { logDetail, taskChange, visibleActivity, subjects, LOGGED } from './activity.js';
import { plannedMeetings, actionTaskId, sameLine } from './meetings.js';
import { withLock } from './lock.js';
import { scrub } from './knowledge.js';
import { cut, hasContact } from './privacy.js';

const DRAFT_TTL_MS = 24 * 3600_000;
const NEW_TASK = /^(?:new task|task|งานใหม่)\s*[:：]/i;
/** An action item as saved on the board's meeting (one line): "Jai, Kiak: Make the flyer (2026-12-05)"; "?" = nobody yet. */
export const actionLine = (a) => `${a.owners.join(', ') || '?'}: ${a.title}${a.due ? ` (${a.due})` : ''}`;
// "meeting notes: …" / "minutes: …" are always notes of a meeting that was held. A bare "meeting: …"
// (or the old Thai "ประชุม: …") is notes only when it reads like notes or the bot is waiting for
// notes; a short "meeting: me and Kiak on Friday at 9 pm" is a meeting to plan and goes to the AI.
const NOTES_INLINE = /^(?:meeting\s+notes?|minutes|บันทึกประชุม|สรุปประชุม)\s*[:：]\s*([\s\S]+)$/i;
const MEETING_INLINE = /^(?:meeting(?:\s+notes?)?|minutes|บันทึกประชุม|สรุปประชุม|ประชุม)\s*[:：]\s*([\s\S]+)$/i;
// In the group, after "@Delta meeting", the only un-mentioned TEXT taken as the notes: it must
// start with "meeting notes:" (a bare "meeting: …" or "minutes: …" there is ordinary chat).
const ARMED_NOTES = /^(?:meeting\s+notes?|บันทึกประชุม|สรุปประชุม)\s*[:：]\s*([\s\S]+)$/i;
const NOTES_WORDS = /\b(?:discussed|decided|agreed|talked about|action items?|summary|recap|attendees)\b|ตกลง|สรุป|คุยเรื่อง|คุยกัน/i;
/** More than one line or sentence, long, or words like "agreed" / "discussed". */
const looksLikeNotes = (body) => /\n/.test(body.trim()) || body.length > 160 || /[.!?。]\s+\S/.test(body) || NOTES_WORDS.test(body);
/** The notes after "meeting notes:" (or after "meeting:" when they read like notes), else null. */
export function inlineNotes(text) {
  const t = String(text || '').trim();
  const explicit = NOTES_INLINE.exec(t);
  if (explicit) return explicit[1];
  const m = MEETING_INLINE.exec(t);
  return m && looksLikeNotes(m[1]) ? m[1] : null;
}
/** How to plan a meeting by typing (said when "meeting" could mean either). */
const planHint = (c, botName) => `To plan a meeting, type it in one line, e.g. "${c.chat === 'group' ? `@${botName} ` : ''}meeting with Kiak on Friday 7 pm".`;
const MEETING_TTL_MS = 24 * 3600_000;
/** The meeting-notes flow needs Meetings edit (same rule as the board). */
const NO_MEETING_EDIT = "Your role can't add meeting notes. Ask a partner if you need it.";
const AWAIT_TTL_MS = 30 * 60_000;
/** "Your role can't see …": what a role without the page is told (no AI, no guessing). */
const NO_ACCESS = (what) => `Your role can't see ${what}. Ask a partner if you need it.`;
const NO_TASK_EDIT = "Your role can't add or change tasks. Ask a partner if you need it.";
const PRIVATE_HERE = (what) => `${what} aren't for everyone in this group. Ask me in our 1:1 chat.`;
const ADMIN_CODE_TTL_MS = 30 * 60_000;
// Things added by typing (not tasks): where each kind lives on the board, and what to call it.
const ITEM_COLL = { meeting: 'meetings', class: 'classes', decision: 'decisions', milestone: 'milestones', note: 'notes' };
const ITEM_PAGE_NAME = { meeting: 'Meetings', class: 'Classes', decision: 'Decisions', milestone: 'Timeline', note: 'Notes' };
const UPDATE_ACTIONS = { done: 'done', postpone: 'postpone', blocked: 'blocked', unblock: 'unblock', start: 'start', assign: 'assign' };
const NOT_YOURS = "This isn't your task. The owner or an admin can update it.";
/** Meeting notes: words that point to a day still to come, never the day it was held. */
const HELD_LATER = /\b(?:next|coming|upcoming|tomorrow|following|later)\b|พรุ่งนี้|หน้า/i;
/** ... and what stands before a day that is a due day or the next meeting ("by Friday", "next one on Friday"). */
const HELD_BEFORE = /(?:\b(?:on|met|held|was|were|had)\s+(?:on\s+)?(?:the\s+)?|เมื่อ\s*(?:วัน)?)$/i;
const NOT_HELD_BEFORE = /\b(?:by|due|before|until|till|deadline|next\s+(?:one|meeting|time|session|sync|call)(?:\s+is)?(?:\s+on)?|meet\s+again(?:\s+on)?|again\s+on)\s*$/i;
/**
 * A question about why / who / when / what happened (about the past, or why something is as it is).
 * It is never the team overview card, and when the AI leaves it without an answer the bot answers
 * from the log and the task list itself. Not for "who is doing what" (the overview) or "when is
 * the next class" (the future: the log can't answer that).
 */
// "why not move it?" / "why don't we …" suggest something: not history questions.
// English: only where a clause starts (the start, after , . ; : ! ? or a filler like "so" / "and"):
// "who booked" in "call the parents who booked the trial" is part of the task, not a question.
const ASKS_WHY_EN = /(?:why(?!\s+(?:not|don['’]?t|doesn['’]?t)\b)|how come|what happened|what did \S+ do|who (?:did|moved|blocked|unblocked|marked|changed|made|set|gave|assigned|added|created|deleted|removed|renamed|finished|started|postponed|is blocking|[a-z]+ed)|when (?:did|was|were)|did(?=\s+\S))\b/iy;
const CLAUSE_START = /(?:^|[,.;:!?\n(])\s*(?:(?:so|and|but|ok(?:ay)?|hey|hi|then|also|um+|delta|@delta|[\p{L}]+,)\s+)*$/iu;
// Thai: the question words themselves (Thai has no relative "who").
const ASKS_WHY_TH = /ทำไม|ใครเป็นคน|ใคร\s*(?:ทำ|เปลี่ยน|เลื่อน|ย้าย|ปิด|กด|ลบ|เพิ่ม|สร้าง|มาร์ค|ติ๊ก|ให้)|เกิดอะไรขึ้น/;
/**
 * Is this a history question (read-only, answered from the Log)? A why / who <verb>ed / when did /
 * what happened / did … that starts a clause, or the Thai question words; never an explicit ask to
 * add something ("new task: …", "add task: …", "note: ask Best why …") or a "why" inside the work
 * itself ("find out why").
 */
export function asksHistory(text) {
  const s = String(text || '');
  if (/^\s*(?:(?:create|add|make)\s+(?:a\s+)?(?:new\s+)?task|new task|task|todo|to-do|note|meeting|milestone|decision|class|งานใหม่)\s*[:：]/i.test(s)) return false;
  const v = s.replace(/\b(?:find out|ask \S+|check|figure out|explain|learn|see|write up|review)\s+(?:why|who|when|what happened)\b/gi, ' ');
  if (ASKS_WHY_TH.test(v)) return true;
  for (let i = 0; i < v.length; i++) {
    if (i && /[\p{L}\d]/u.test(v[i - 1])) continue;
    ASKS_WHY_EN.lastIndex = i;
    if (ASKS_WHY_EN.test(v) && CLAUSE_START.test(v.slice(Math.max(0, i - 40), i))) return true;
  }
  return false;
}
/** Intents that show or change tasks (a group where not everyone may see Tasks gets none of them). */
const TASK_INTENTS = new Set(['create_tasks', 'update_task', 'my_tasks', 'brief', 'team_status']);
/** What a history question may never do, whatever the AI read into it: every intent that writes. */
const WRITE_INTENTS = new Set(['create_tasks', 'add_item', 'update_task']);
/** Question words too common to tell which task or person a question is about. */
const COMMON = new Set(('the and for with from what why who when how got did was are you our one team task tasks done blocked moved this that new plan '
  + 'not yet today yesterday now happened happen changed change still does has have had been were get gets his her their your about everyone anyone someone '
  + 'everybody anybody all any its but can could would should will there they them she him into out off doing gave give given made make marked mark set '
  + 'added add deleted removed renamed finished started postponed unblocked assigned blocking stuck waiting being just already after before then than too '
  + 'very much many some two week last time day days late due move where which whose come something anything thing delta '
  + 'jan feb mar apr may jun jul aug sep oct nov dec mon tue wed thu fri sun monday tuesday wednesday thursday friday saturday sunday tonight lately recently').split(' '));
/** When the AI gave nothing for a message that is not a history question: say so, never "there is nothing in the data". */
const NO_ANSWER = "Sorry, I couldn't get an answer for that. Try asking it another way.";
/** Said once, in the same reply, when a typed message held a phone number or email on its way to the AI. */
const HID_CONTACT = "I hid a phone number or email before reading that: those never go to the AI or the group. If it is needed, add it on the board.";
/** "the whole team", "everyone": not a list of names. A meeting typed that way gets its people asked (the "Whole team" button), never the sender alone. */
const WHOLE_TEAM = /\b(?:whole|entire|full|all)\s+(?:the\s+)?team\b|\b(?:every(?:one|body)|all of us|all (?:the )?partners|with the team)\b|ทุกคน|ทั้งทีม/i;
const WHOLE_TEAM_NAME = /^(?:the\s+)?(?:(?:whole|entire|full|all)\s+(?:the\s+)?)?(?:team|every(?:one|body)|all|all of us|(?:all\s+)?(?:the\s+)?partners|ทุกคน|ทั้งทีม)$/i;
/** Words that say "blocked" but not why (not counted when a reason is compared with the message). */
const REASON_FILLER = new Set(('the and for with from that this has have had not yet are was were still task tasks blocked stuck waiting wait need needs '
  + 'because cannot can\'t until before after will been being some any they them she him her his its our their you your').split(' '));
const NEED_CODE = 'Setting up? Admin: send the setup code shown at the end of setup.sh in Cloud Shell, like "admin 1a2b3c4d". Teammates: wait until the admin has set up the team group.';

export class Bot {
  constructor({ cfg, db, team, line, ai, knowledge = async () => '', store = null }) {
    this.cfg = cfg;
    this.store = store; // web board documents (meetings are saved there)
    this.knowledge = knowledge; // text about Delta Edu for questions (src/knowledge.js)
    this.db = db;
    this.team = team;
    this.line = line;
    this.ai = ai;
    this.name = cfg.botName;
  }

  today() { return this.team.today(); }

  /** Text a button should "type": in a group it needs @Delta in front or the bot ignores it. */
  cmd(c, text) { return c.chat === 'group' ? `@${this.name} ${text}` : text; }

  // ======================================================================
  async handle(event) {
    const src = event.source || {};
    // Someone joined or left a group (or room): its size, the cost of a push there and who may read a
    // group answer, is asked again from LINE before the next push (src/line.js). No reply, no push.
    if (event.type === 'memberJoined' || event.type === 'memberLeft') {
      const id = src.groupId || src.roomId || '';
      if (id && typeof this.line.forgetGroupSize === 'function') this.line.forgetGroupSize(id);
      return;
    }
    const chat = src.type === 'group' ? 'group' : src.type === 'user' ? 'direct' : null;
    if (!chat) return;
    const c = {
      chat, event, uid: src.userId || '', groupId: src.groupId || '', replyToken: event.replyToken,
      chatId: chat === 'group' ? src.groupId : src.userId,
    };

    if (event.type === 'join') {
      return this.reply(c, F.infoMessage({
        title: `Hi, ${this.name} is here 👋`, sub: 'The δelta Edu. team helper', banner: 'welcome',
        steps: [
          { text: `Admin: open a 1:1 chat with ${this.name} and send "I am <nickname>"` },
          { text: `Admin: type "@${this.name} use this group" here` },
          { text: `Everyone: open a 1:1 chat with ${this.name} and send "I am <nickname>"` },
        ],
      }));
    }
    if (event.type === 'follow') {
      c.member = await this.team.memberByUserId(c.uid);
      if (c.member) return this.reply(c, F.textMsg(`Welcome back, ${c.member.nickname} 🙂`));
      return this.reply(c, await this.whoAreYou(c.uid, { welcome: true }));
    }
    if (event.type !== 'message' && event.type !== 'postback') return;

    if (chat === 'group') {
      const teamGroup = await this.db.kvGet('team_group', '');
      c.isTeamGroup = teamGroup === c.groupId;
      c.teamGroupSet = !!teamGroup;
    }
    c.member = await this.team.memberByUserId(c.uid);

    if (event.type === 'postback') return this.onPostback(c);
    const kind = event.message?.type;
    if (kind === 'image' || kind === 'audio') return this.onMedia(c, kind);
    if (kind !== 'text') return;
    return chat === 'group' ? this.onGroupText(c) : this.onDirectText(c);
  }

  async reply(c, messages) {
    const list = (Array.isArray(messages) ? messages : [messages]).flat().filter(Boolean).slice(0, 5);
    // LINE shows quick-reply buttons only from the LAST message of a reply, so anything added here
    // goes in before a last message that has them (the owner / day / "which task" pickers stay).
    const add = (msg) => { if (list.at(-1)?.quickReply) list.splice(list.length - 1, 0, msg); else list.push(msg); };
    // The AI read this message with a phone number or email masked: say so once, in this reply (no push).
    if (c.hidContact && list.length < 5) { c.hidContact = false; add(F.textMsg(HID_CONTACT)); }
    if (c.chat === 'group' && c.isTeamGroup && list.length < 5) {
      // Piggy-back queued ✓ lines on a free reply instead of a paid push.
      const notices = await this.takeNotices(c.chatId);
      if (notices) add(F.noticesMessage(notices));
    }
    try {
      // A group reply is masked at the LINE boundary (src/line.js); only a 1:1 chat is sent as built.
      await this.line.reply(c.replyToken, list, { direct: c.chat === 'direct' });
    } catch (err) {
      // Slow work (a long voice note) can outlive the reply token: send it as one push instead.
      if (c.slow && Number(err?.status) === 400 && c.chatId) {
        await this.line.push(c.chatId, list, { kind: 'late_reply' });
        return;
      }
      throw err;
    }
  }

  // ======================================================================
  // GROUP
  async onGroupText(c) {
    const msg = c.event.message;
    const mentionees = msg.mention?.mentionees || [];
    // Addressed to the bot = a real LINE mention of it, or text that starts with "@Delta" (typed
    // without picking the mention; the buttons type it that way). A sentence that merely starts
    // with the word "Delta" ("Delta Edu flyer looks great") is ordinary chat: no AI, no reply.
    const botMentioned = mentionees.some((m) => m.isSelf) || typedMention(this.name).test(msg.text);

    if (!botMentioned) {
      // Without a mention only an answer we asked this person for, in this chat, within 30 minutes:
      //   - a blocker reason, a new task title or tag (typed; no AI)
      //   - after "@Delta meeting": text that starts with "meeting notes:" (a photo or voice note
      //     is taken in onMedia). Any other text stays chat and never reaches the AI.
      // The first notes received end the wait, so later chat is not read as notes again.
      const waiting = c.isTeamGroup && c.member ? await this.peekAwait(c) : null;
      if (waiting && waiting.type !== 'meeting') return this.onAwaited(c, msg.text);
      const armed = waiting?.type === 'meeting' ? ARMED_NOTES.exec(msg.text.trim()) : null;
      if (armed) {
        await this.db.kvDel('await:' + c.uid);
        return this.processMeeting(c, { text: armed[1] });
      }
      // Someone not linked yet typed "I am ..." here: point them to the 1:1 chat (a free reply).
      if (!c.member && (c.isTeamGroup || !c.teamGroupSet) && command(msg.text)?.cmd === 'link') return this.linkHere(c);
      return; // ignore normal chatter: no AI, no reply
    }

    const nickByUid = {};
    for (const m of mentionees) {
      if (m.isSelf || !m.userId) continue;
      const mem = await this.team.memberByUserId(m.userId);
      if (mem) nickByUid[m.userId] = mem.nickname;
    }
    const text = stripMentions(msg.text, mentionees, this.name, nickByUid);
    const cmd = command(text);

    if (cmd?.cmd === 'link' && (c.isTeamGroup || !c.teamGroupSet)) return this.linkHere(c);
    if (!c.isTeamGroup) {
      if (cmd?.cmd === 'register_group') return this.registerGroup(c);
      if (!c.teamGroupSet) return this.reply(c, F.textMsg(`No team group yet. The admin types "@${this.name} use this group" in the team group.`));
      return; // another group: stay quiet
    }
    if (!c.member) return this.reply(c, F.textMsg(`We haven't met yet 🙂 Open a 1:1 chat with ${this.name} and send "I am <nickname>" first.`));

    if (cmd) return this.onCommand(c, cmd);
    // A bare "@Delta" (nothing asked, no photo replied to): the help card, never an AI call on an empty message.
    if (!text && !msg.quotedMessageId) return this.reply(c, F.helpMessage(c.chat, this.name));
    // "@Delta <notes>" right after "@Delta meeting" from the same person = the meeting notes
    if ((await this.peekAwait(c))?.type === 'meeting') {
      await this.db.kvDel('await:' + c.uid);
      return this.processMeeting(c, { text: MEETING_INLINE.exec(text)?.[1] || text });
    }
    const notes = inlineNotes(text);
    if (notes) return this.processMeeting(c, { text: notes });

    const mentioned = [...new Set(Object.values(nickByUid))];
    return this.withAi(c, text, { mentioned, quotedId: msg.quotedMessageId });
  }

  linkHere(c) {
    return this.reply(c, F.textMsg(c.member
      ? `You're already linked, ${c.member.nickname} 🙂`
      : `Link your account in a 1:1 chat 🙂 Tap ${this.name}'s name > Chat, then send "I am <nickname>" there.`));
  }

  async registerGroup(c) {
    if (!c.member) {
      return this.reply(c, F.textMsg(`We haven't met yet 🙂 Admin: open a 1:1 chat with ${this.name}, send "I am <nickname>", then type "@${this.name} use this group" here again.`));
    }
    if (!c.member.admin) {
      return this.reply(c, F.textMsg(`Only a linked partner (admin) can do this.`));
    }
    // Only one team group, and it can't be moved from another group by chat.
    if (c.teamGroupSet && !c.isTeamGroup) {
      return this.reply(c, F.textMsg('There is already a team group. To move it, the admin deletes the team_group row in the Kv tab of the Sheet, then types this again in the new group.'));
    }
    await this.db.kvSet('team_group', c.groupId);
    await this.db.log(c.member.nickname, c.groupId, 'register_group');
    c.isTeamGroup = true;
    return this.reply(c, F.infoMessage({
      banner: 'welcome', title: 'This is now the team group ✓', sub: `I only answer when you call @${this.name}; normal chat is ignored`,
      lines: [`Everyone: open a 1:1 chat with ${this.name} and send "I am <nickname>" once.`],
      buttons: [F.say('Team', `@${this.name} team`), F.say('Help', `@${this.name} help`)],
    }));
  }

  // ======================================================================
  // 1:1
  async onDirectText(c) {
    const text = c.event.message.text;
    const cmd = command(text);
    if (cmd?.cmd === 'link') return this.link(c, cmd.name);
    if (cmd?.cmd === 'admin_code') return this.adminCode(c, cmd.code);
    if (!c.member) return this.reply(c, await this.whoAreYou(c.uid));

    if (await this.peekAwait(c)) {
      if (!cmd) return this.onAwaited(c, text);
      await this.db.kvDel('await:' + c.uid);
    }
    if (cmd) return this.onCommand(c, cmd);

    const notes = inlineNotes(text);
    if (notes) return this.processMeeting(c, { text: notes });

    // "new task: ..." (from the menu bar's New task button) always means a new task,
    // never an update, even if it contains words like done or postpone.
    const fresh = NEW_TASK.exec(text.trim());
    if (fresh) {
      const rest = text.trim().slice(fresh[0].length).trim();
      if (!can(c.member, 'tasks', 'edit')) return this.reply(c, F.textMsg(NO_TASK_EDIT));
      if (!rest) return this.reply(c, F.textMsg('What is the task, who does it, and when is it due? e.g. "new task: IGCSE worksheet by Thursday"'));
      return this.withAi(c, `Create a new task: ${rest}`, {});
    }

    // "slides done" / "push to monday" / "blocked, waiting for Best" without AI, only when it is
    // plainly an update of the sender's own task. A question ("why is the flyer blocked?"), someone
    // else's task ("mark Best's plan done"), something to add ("note: …", "plan a meeting …") or
    // words that match none of their tasks go to the AI: a task is never guessed.
    const others = (await this.team.members()).filter((m) => m.nickname !== c.member.nickname).flatMap((m) => [m.nickname, ...m.aliases]);
    const upd = ownUpdate(text, { others });
    if (upd) {
      const mine = await this.team.openTasksOf(c.member.nickname);
      // No task words at all ("done"): the only open task, or ask which. Else every word must be in the title.
      const hits = upd.words.length ? matchTasks(text, mine).filter((x) => namesTask(upd.words, x)) : mine;
      if (hits.length === 1) return this.applyUpdate(c, hits[0], upd.action, { text });
      if (hits.length > 1) return this.askWhichTask(c, hits, upd.action, text);
    }
    return this.withAi(c, text, { quotedId: c.event.message.quotedMessageId });
  }

  /**
   * Team only: the bot is a public LINE account, so knowing a nickname is not enough.
   * Before the team group exists only an admin can link (to set the group up);
   * after that, only people who are in the team group (LINE is asked each time).
   * Returns { ok, member } or { ok: false, text } with what to tell the person.
   * Used by "I am …", the tap-your-name buttons and the web board's sign-in.
   */
  async tryLink(uid, name) {
    const group = await this.db.kvGet('team_group', '');
    if (!group && !(await this.adminCodeOk(uid))) return { ok: false, text: NEED_CODE };
    if (group) {
      const inGroup = await this.line.isGroupMember(group, uid);
      if (inGroup === null) return { ok: false, text: "I can't check with LINE right now. Try again in a minute." };
      if (!inGroup) return { ok: false, text: 'Only people in the δelta Edu. team group can use me. Ask a teammate to add you to the group, then try again.' };
    } else {
      const m = await this.team.memberByName(name);
      if (m && !m.admin) return { ok: false, text: `The team group isn't set up yet. The admin links first and types "@${this.name} use this group" in the group; then try again.` };
    }
    const r = await this.team.link(name, uid);
    if (!r.ok && r.reason === 'unknown') return { ok: false, text: `I can't find "${name}" on the team list. Ask the admin to add you in the Members tab.` };
    if (!r.ok && r.reason === 'taken') return { ok: false, text: `${r.member.nickname} is already linked to another LINE account. New phone or account? The admin clears line_user_id in the Members tab first.` };
    await this.db.log(r.member.nickname, 'link', 'link');
    // LINE name and picture for the board ("Nick (LINE name)"). Free (not a push); never blocks linking.
    const p = await this.line.profile(uid).catch(() => null);
    if (p) await this.team.saveProfile(r.member.nickname, p).catch(() => {});
    return { ok: true, member: r.member };
  }

  /**
   * The names this LINE user may tap to link themself: nobody's names are shown to
   * strangers. Before the group exists: unlinked admins. After: unlinked members,
   * only if this person is in the team group. { names, text } (text = why none).
   */
  async linkChoices(uid) {
    const members = (await this.team.members()).filter((m) => !m.line_user_id);
    const group = await this.db.kvGet('team_group', '');
    if (!group) {
      // Setup window: names only after the admin sent the one-time code from Cloud Shell.
      if (!(await this.adminCodeOk(uid))) return { names: [], text: NEED_CODE };
      const admins = members.filter((m) => m.admin).map((m) => m.nickname);
      return admins.length ? { names: admins } : { names: [], text: 'Every admin is already linked.' };
    }
    const inGroup = await this.line.isGroupMember(group, uid);
    if (inGroup === null) return { names: [], text: "I can't check with LINE right now. Try again in a minute." };
    if (!inGroup) return { names: [], text: 'This bot is for the δelta Edu. team. Ask a teammate to add you to the team LINE group, then message me again.' };
    if (!members.length) return { names: [], text: "Everyone on the team list is already linked. If you're new, ask the admin to add you in the Members tab." };
    return { names: members.map((m) => m.nickname) };
  }

  /**
   * "admin <code>": the first admin proves they ran setup.sh (the code is printed in
   * Cloud Shell and kept in .env / Cloud Run as ADMIN_CODE). Only needed before the
   * team group exists; 5 wrong tries a day per LINE account.
   */
  async adminCode(c, code) {
    if (c.chat !== 'direct') return this.reply(c, F.textMsg('Send the setup code in a 1:1 chat with me.'));
    if (await this.db.kvGet('team_group', '')) return this.reply(c, F.textMsg('The team is already set up: no code needed. Tap your name, or ask the admin.'));
    const expected = String(this.cfg.adminCode || '');
    if (!expected) return this.reply(c, F.textMsg('No setup code is set. The admin re-runs ./scripts/setup.sh in Cloud Shell, which prints one.'));
    const key = `admin_tries:${c.uid}:${this.today()}`;
    const tries = Number(await this.db.kvGet(key, 0)) || 0;
    if (tries >= 5) return this.reply(c, F.textMsg('Too many wrong codes today. Try again tomorrow.'));
    if (!safeEqual(String(code || '').trim().toLowerCase(), expected.toLowerCase())) {
      await this.db.kvSet(key, tries + 1);
      return this.reply(c, F.textMsg("That code doesn't match. Check the code printed at the end of setup.sh in Cloud Shell."));
    }
    await this.db.kvSet('admin_ok:' + c.uid, { at: Date.now() });
    return this.reply(c, await this.whoAreYou(c.uid));
  }
  async adminCodeOk(uid) {
    const ok = await this.db.kvGet('admin_ok:' + uid, null);
    return !!ok && Date.now() - (ok.at || 0) < ADMIN_CODE_TTL_MS;
  }

  /** "Who are you?" card: one button per name this person may link as. */
  async whoAreYou(uid, { welcome = false } = {}) {
    const { names, text } = await this.linkChoices(uid);
    return F.whoAreYouMessage({ names, note: text, botName: this.name, welcome });
  }

  async link(c, name) {
    if (c.chat !== 'direct') return this.reply(c, F.textMsg('Link your account in a 1:1 chat with me.'));
    const r = await this.tryLink(c.uid, name);
    if (!r.ok) return this.reply(c, F.textMsg(r.text));
    return this.reply(c, [
      F.infoMessage({
        banner: 'welcome', title: 'Linked ✓', sub: `Hi ${r.member.nickname} 👋`, alt: `Linked. Hi ${r.member.nickname} 👋`,
        lines: ['Your tasks and classes will be sent to this chat (at most once a day).'],
        buttons: [F.say('My tasks', 'my tasks'), F.say('Today', 'today')],
      }),
      F.helpMessage('direct', this.name),
    ]);
  }

  // ======================================================================
  async onCommand(c, cmd) {
    const today = this.today();
    switch (cmd.cmd) {
      case 'mine': {
        // In the group everyone reads the card: only when everyone there may see Tasks (as "team").
        if (!(await this.groupMay(c, 'tasks'))) return this.reply(c, F.textMsg(PRIVATE_HERE('Your tasks')));
        const mine = await this.team.openTasksOf(c.member.nickname);
        return this.reply(c, F.taskListMessage(mine, today, { alt: `${c.member.nickname}'s tasks` }));
      }
      case 'team':
        // Everyone's tasks: only for roles that may see the Tasks page (and, in the group, for everyone there).
        if (!can(c.member, 'tasks')) return this.reply(c, F.textMsg(NO_ACCESS("the team's tasks")));
        if (!(await this.groupMay(c, 'tasks'))) return this.reply(c, F.textMsg(PRIVATE_HERE("The team's tasks")));
        return this.reply(c, F.teamMessage({ members: await this.team.members(), tasks: await this.team.tasks(), today }));
      case 'brief':
        return this.reply(c, await this.brief(c.member, c));
      case 'settings':
        return this.reply(c, await this.settingsCard());
      case 'help':
        return this.reply(c, F.helpMessage(c.chat, this.name));
      case 'register_group':
        return c.chat === 'group' ? this.registerGroup(c) : this.reply(c, F.textMsg('Type this in the team group.'));
      case 'link':
        return this.link(c, cmd.name);
      case 'board':
        return this.reply(c, this.boardCard());
      case 'classes':
        if (!can(c.member, 'classes')) return this.reply(c, F.textMsg(NO_ACCESS('classes')));
        if (!(await this.groupMay(c, 'classes'))) return this.reply(c, F.textMsg(PRIVATE_HERE('Classes')));
        return this.reply(c, await this.classesCard(c, cmd.mine));
      case 'decisions': {
        if (!can(c.member, 'decisions')) return this.reply(c, F.textMsg(NO_ACCESS('decisions')));
        if (!(await this.groupMay(c, 'decisions'))) return this.reply(c, F.textMsg(PRIVATE_HERE('Decisions')));
        const docs = await this.boardDocs();
        return this.reply(c, F.decisionsMessage(decisionLists(docs), today, { boardUri: this.boardUri() }));
      }
      case 'pay':
        return this.reply(c, await this.payCard(c, cmd));
      case 'activity': {
        // Who did what lately, from the Log tab. In the group: only what everyone there may see.
        const pages = c.chat === 'group' ? await this.groupPages(c.chatId) : c.member.pages;
        const items = visibleActivity(await this.db.recentLog(400), pages, { max: 10 }).reverse();
        return this.reply(c, F.activityMessage(items, { timeZone: this.cfg.timeZone, boardUri: this.boardUri() }));
      }
      case 'meetings': {
        if (!can(c.member, 'meetings')) return this.reply(c, F.textMsg(NO_ACCESS('meetings')));
        if (!(await this.groupMay(c, 'meetings'))) return this.reply(c, F.textMsg(PRIVATE_HERE('Meetings')));
        const list = plannedMeetings(await this.boardDocs(), today, addDays(today, 13), cmd.mine ? { member: c.member } : {});
        return this.reply(c, F.meetingsMessage(list, today, {
          ...(cmd.mine ? { title: `${c.member.nickname}'s meetings · 14 days`, empty: 'You have no meetings in the next 14 days' } : {}),
          boardUri: this.boardUri(),
        }));
      }
      case 'meeting_new':
        // "new meeting": plan one, or save notes of one that was held? Ask, never guess (no AI).
        if (!canWrite(c.member, 'meetings/x')) return this.reply(c, F.textMsg(NO_MEETING_EDIT, F.quickReply([F.say('Meetings', this.cmd(c, 'meetings'))])));
        return this.reply(c, F.textMsg(`${planHint(c, this.name)}\nNotes of a meeting you already had? Tap "Send notes".`, F.quickReply([F.say('Send notes', this.cmd(c, 'meeting notes')), F.say('Meetings', this.cmd(c, 'meetings'))])));
      case 'meeting':
        // Meeting notes need Meetings edit: refused here, before anything is awaited or read.
        if (!canWrite(c.member, 'meetings/x')) return this.reply(c, F.textMsg(NO_MEETING_EDIT));
        await this.db.kvSet('await:' + c.uid, { type: 'meeting', chat: c.chatId, at: Date.now() });
        return this.reply(c, F.infoMessage({
          title: 'Send the meeting notes 📝', sub: 'Within 30 minutes · from you only',
          alt: 'Send the meeting notes',
          steps: [
            { text: c.chat === 'group' ? `Type @${this.name} then a short summary: what you discussed, who does what` : 'Type a short summary: what you discussed, who does what' },
            { text: 'Or record a voice note (hold the mic) telling the summary' },
            { text: 'Or send a photo of the whiteboard / notebook' },
          ],
          lines: [`${this.name} splits it into decisions · action items · open questions, for you to confirm before saving.`],
        }));
      default:
        return this.reply(c, F.helpMessage(c.chat, this.name));
    }
  }

  async settingsCard() {
    const [ai, push, members] = await Promise.all([this.ai.status(), this.line.quota(), this.team.members()]);
    return F.usageMessage({ ai, push, members: members.length, linked: members.filter((m) => m.line_user_id).length });
  }

  /** The "today" card. `c` = the chat it is shown in: in the group, meetings only when everyone there may see them. */
  async brief(member, c = null) {
    // The day card lists the member's tasks: in a group, only when everyone there may see Tasks.
    if (c && !(await this.groupMay(c, 'tasks'))) return F.textMsg(PRIVATE_HERE('Your tasks'));
    const today = this.today();
    const mine = await this.team.openTasksOf(member.nickname);
    const overdue = mine.filter((x) => x.due && x.due < today && x.status !== 'blocked');
    const dueToday = mine.filter((x) => x.due === today);
    const soon = mine.filter((x) => x.due && x.due > today && diffDays(today, x.due) <= 7);
    const blocked = mine.filter((x) => x.status === 'blocked');
    const rest = mine.filter((x) => !overdue.includes(x) && !dueToday.includes(x) && !soon.includes(x) && !blocked.includes(x));
    // Today's planned meetings this person is in, when their role may see meetings.
    const meetings = this.store && can(member, 'meetings') && (!c || await this.groupMay(c, 'meetings'))
      ? plannedMeetings(await this.boardDocs().catch(() => ({})), today, today, { member }) : [];
    return F.digestMessages({
      greeting: `${member.nickname}'s day`,
      today,
      meetings,
      sections: [
        { label: '🔴 Overdue', tasks: overdue, color: '#C8462F' },
        { label: '📌 Due today', tasks: dueToday },
        { label: '⏰ Due soon (7 days)', tasks: soon },
        { label: '🚧 Blocked', tasks: blocked },
        { label: 'Other tasks', tasks: rest },
      ],
      actionable: [...overdue, ...dueToday, ...soon].slice(0, 10),
    });
  }

  // ======================================================================
  // AI path (only for free-form text)
  async withAi(c, text, { mentioned = [], quotedId = '' }) {
    c.slow = true; // if the AI is slow and LINE's reply window closes, send the answer as one push
    if (c.chat === 'direct') this.line.showLoading(c.uid).catch(() => {});
    const today = this.today();
    const members = await this.team.members();
    // What the AI may use: the sender's pages in 1:1; in the group everyone reads the answer,
    // so only what the least privileged linked member may see.
    const pages = c.chat === 'group' ? await this.groupPages(c.chatId, members) : c.member.pages;
    const seeTasks = atLeast(pages.tasks, 'view');
    const [allTasks, allMilestones, streams, knowledge, log, media] = await Promise.all([
      this.team.tasks(), this.team.milestones(), this.team.streams(),
      this.knowledge({ pages, now: clockNow(this.cfg.timeZone, this.team.now()) }).catch((err) => { console.warn('knowledge failed', err?.message || err); return ''; }),
      this.db.recentLog(400).catch(() => []),
      this.quotedPhoto(quotedId),
    ]);
    // Who did what lately (only pages this reader may see), so "why is Pure blocked?" has an answer.
    const activity = visibleActivity(log, pages, { max: 40 }).map((a) => `${formatStamp(a.at, this.cfg.timeZone)} | ${a.who} | ${a.where} | ${a.text}`);
    // Without the Tasks page: in 1:1 only the sender's own tasks; in the group none.
    const tasks = seeTasks ? allTasks : c.chat === 'direct' ? allTasks.filter((x) => ownersOf(x).includes(c.member.nickname)) : [];
    // Milestones are on the Timeline page: they need that page, not Tasks.
    const milestones = atLeast(pages.timeline, 'view') ? allMilestones : [];
    const myTasks = c.chat === 'direct' ? tasks.filter((x) => x.status !== 'done' && ownersOf(x).includes(c.member.nickname)).sort(byDue) : null;
    let out;
    try {
      out = await understand(this.ai, {
        botName: this.name, chat: c.chat, text, media,
        ctx: { today, now: clockNow(this.cfg.timeZone, this.team.now()), sender: c.member.nickname, members, mentioned, streams, tasks, milestones, myTasks, knowledge, activity },
      });
    } catch (err) {
      if (err instanceof AiResting || err instanceof AiOff) {
        return this.reply(c, F.infoMessage({
          tone: 'warn', title: err instanceof AiOff ? 'AI is not set up' : 'AI is resting 😴', lines: [this.ai.restingText(err)],
          alt: this.ai.restingText(err),
          buttons: [F.say('My tasks', this.cmd(c, 'my tasks')), F.say('Team', this.cmd(c, 'team'))],
        }));
      }
      console.error('ai failed', err?.message || err);
      return this.reply(c, F.textMsg("Sorry, I couldn't read that. Try again, or use \"my tasks\" / \"team\"."));
    }
    // The AI got the message with phone numbers and emails masked (Ai.extract): tell the sender once.
    c.hidContact = hasContact(text);
    // What was typed, for the admin's eyes only (never shown as activity): phone numbers and emails
    // masked, and a note's text not at all.
    await this.db.log(c.member.nickname, c.chat, 'ai:' + out.intent, out.intent === 'add_item' && out.item.kind === 'note' ? '(note)' : scrub(text));

    // One fallback for every intent that ended with nothing: a why / who / when / what-happened
    // message is answered from the log and the task list (no second AI call), and only when nothing
    // matches does the bot say so. A real ask (a task, a note, an update, a question back) wins.
    const asksWhy = asksHistory(text);
    const said = out.answer || out.clarify;
    // The days a history question is about ("today", "yesterday", "on 1 Dec"): our parser, Bangkok days.
    const range = asksWhy ? historyRange(text, today) : null;
    const history = () => this.reply(c, this.activityAbout(text, log, pages, { members, tasks, sender: c.member.nickname, range }));
    // A history question is read-only: "who marked the worksheet done?" never marks anything, makes a
    // task, a card or a meeting, whatever the AI read into it. It is answered from the Log; so is one
    // about a day (the AI's own answer could mix up the days).
    if (asksWhy && (WRITE_INTENTS.has(out.intent) || range)) return history();
    // A group where not everyone may see Tasks: no task cards there (new, changed, listed), the same
    // rule as "team". The sender is pointed to 1:1, where the role decides.
    if (TASK_INTENTS.has(out.intent) && !asksWhy && !(await this.groupMay(c, 'tasks'))) return this.reply(c, F.textMsg(PRIVATE_HERE('Tasks')));
    switch (out.intent) {
      case 'create_tasks':
        if (out.tasks.length) return this.startDraft(c, out.tasks, { text, mentioned, members, streams, clarify: out.clarify });
        return this.reply(c, F.textMsg(out.clarify || 'What is the task, who does it, and when is it due?'));
      case 'add_item':
        return this.startItem(c, out.item, { text, members, clarify: out.clarify });
      case 'team_status':
        // Only for "show the whole team". A why / who / what-happened question never gets the team card.
        if (asksWhy) return out.answer ? this.reply(c, F.textMsg(out.answer)) : history();
        return this.reply(c, F.teamMessage({ members, tasks, today }));
      case 'my_tasks':
        // Like team_status: a why / who / when / what-happened question never gets a list card.
        if (asksWhy) return out.answer ? this.reply(c, F.textMsg(out.answer)) : history();
        return this.reply(c, F.taskListMessage(myTasks || tasks.filter((x) => x.status !== 'done' && ownersOf(x).includes(c.member.nickname)).sort(byDue), today));
      case 'brief':
        if (asksWhy) return out.answer ? this.reply(c, F.textMsg(out.answer)) : history();
        return this.reply(c, await this.brief(c.member, c));
      case 'update_task':
        return this.onAiUpdate(c, out, { tasks, members, text });
      default:
        if (said) return this.reply(c, F.textMsg(said));
        return asksWhy ? history() : this.reply(c, F.textMsg(NO_ANSWER));
    }
  }

  /**
   * A why / who / when / what-happened question answered without the AI, from the Log tab and the
   * task list (both already limited to what this reader may see):
   *   - the Log entries about the task or the person named in the question, and how those tasks
   *     stand now (status, blocker, due day);
   *   - no entry but a task matches: what the task shows now, and that the history has nothing;
   *   - the question names something and nothing matches: it says so;
   *   - the question names nothing ("what happened today"): the latest entries.
   * Matching is on whole words against what a row is about (its titles and people), never the days
   * or reasons written in it: "SAT plan" is not "moved to Sat 21 Nov". A day the question says
   * ("today", "on 1 Dec": `range`, read by our parser) only limits WHEN the rows were written.
   */
  activityAbout(text, log, pages, { members = [], tasks = [], sender = '', range = null } = {}) {
    const low = String(text).toLowerCase();
    const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const has = (hay, w) => new RegExp(`(?<![\\p{L}\\p{M}\\d])${esc(w)}(?![\\p{L}\\p{M}\\d])`, 'iu').test(hay);
    const wordsOf = (list) => list.join(' ').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    const people = members.filter((m) => [m.nickname, ...m.aliases].some((n) => n && has(low, n.toLowerCase()))).map((m) => m.nickname);
    if (sender && /(?<![\p{L}\d])(?:i|i'm|me|my|mine|ฉัน|ผม|เรา)(?![\p{L}\d])/iu.test(low) && !people.includes(sender)) people.push(sender);
    const names = new Set(members.flatMap((m) => [m.nickname, ...m.aliases]).map((n) => String(n).toLowerCase()));
    const words = [...new Set(wordsOf([low]).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !COMMON.has(w) && !names.has(w)))];
    const about = (titles) => { const t = wordsOf(titles); return words.some((w) => t.includes(w)); };
    const whose = (list) => list.some((x) => people.some((p) => has(String(x).toLowerCase(), p.toLowerCase())));
    const pick = (test) => visibleActivity(log, pages, { max: 200, keep: (_item, row) => test(subjects(row)) });
    // A task named in the question is more exact than a person: its rows first, else the person's.
    let all = words.length ? pick((s) => about(s.titles)) : [];
    if (!all.length && people.length) all = pick((s) => whose(s.people));
    // "today", "yesterday", "on 1 Dec": only the rows of those Bangkok days (23:59 on 2 Dec is not 3 Dec).
    const dayOf = (item) => todayKey(this.cfg.timeZone, new Date(item.at));
    const inRange = (item) => !range || (dayOf(item) >= range.from && dayOf(item) <= range.to);
    const rows = all.filter(inRange);

    // How it stands now: the tasks named, else the named person's open tasks (the blocked ones when that is the question).
    const named = words.length ? tasks.filter((x) => about([x.title])) : [];
    let now = named.length ? named : people.length ? tasks.filter((x) => x.status !== 'done' && ownersOf(x).some((o) => people.includes(o))).sort(byDue) : [];
    if (!named.length && /\b(?:blocked|stuck|waiting)\b|ติด/i.test(low) && now.some((x) => x.status === 'blocked')) now = now.filter((x) => x.status === 'blocked');
    const today = this.today();
    const lines = now.slice(0, 4).map((x) => `"${x.title}" (${ownersOf(x).join(', ') || 'nobody yet'}): ${STATUS_LABEL[x.status] || x.status}${x.status === 'blocked' ? (x.blocker ? `: ${x.blocker}` : ', no reason given') : ''}${x.due && x.status !== 'done' ? ` · due ${formatDay(x.due, today)}` : ''}`);

    const card = (items, title, extra = {}) => F.activityMessage(items.slice(-10).reverse(), { timeZone: this.cfg.timeZone, boardUri: this.boardUri(), title, ...extra });
    if (rows.length) return card(rows, range ? `What the history says · ${range.label}` : 'What the history says', { now: lines });
    if (range && all.length) {
      // Nothing on those days: say so, and what the last entry was (with its own day).
      const last = all.at(-1);
      return F.textMsg(`Nothing ${people.length ? `from ${people.join(', ')}` : 'about that'} ${range.label}. Last: ${last.text} on ${formatDay(dayOf(last), today)}.`);
    }
    if (range && !words.length && !people.length) {
      const items = visibleActivity(log, pages, { max: 400 }).filter(inRange);
      return items.length ? card(items, `What happened · ${range.label}`) : F.textMsg(`Nothing in the history ${range.label}.`);
    }
    if (lines.length) return F.textMsg(`${lines.join('\n')}\nThe history has nothing on who changed it or when${range ? ` (${range.label})` : ''}.`);
    if (words.length || people.length) return F.textMsg('I can\'t find anything about that in the tasks or the history. Type "activity" to see the latest changes.');
    return card(visibleActivity(log, pages, { max: 10 }), 'What happened lately');
  }

  /** The photo the sender replied to, ready for the AI: [{ mimeType, data }] or [] (not a photo, too big, or LINE said no). */
  async quotedPhoto(messageId) {
    if (!messageId) return [];
    try {
      const buf = await this.line.content(messageId, { maxBytes: MAX_PHOTO_BYTES });
      const mimeType = imageMime(buf);
      return mimeType && buf.length <= MAX_PHOTO_BYTES ? [{ mimeType, data: buf.toString('base64') }] : [];
    } catch { return []; } // a text, a sticker, an expired photo: carry on without it
  }

  /**
   * Names the AI gives -> team nicknames ("@me" = the sender). Names not on the team list come back
   * in `unknown`. With `text` (the message), a name counts only when the message really has it (the
   * nickname or an alias), and the sender ("@me") only when it says me / I / we / us … (saysSelf):
   * a person is never guessed.
   */
  resolvePeople(raw, members, sender, text = null) {
    const names = []; const unknown = [];
    // The sender ("@me", or their own name) only when the message puts them in it: "for Kiak" is Kiak only.
    // A person the message rules out ("but not Best", "without Best", "Best can't come") never counts.
    if (text !== null) text = unsaidPeople(text, members);
    const self = text === null || saysSelf(text);
    for (const r of raw || []) {
      const v = String(r || '').trim();
      if (!v) continue;
      if (/^@?(me|myself|i)$/i.test(v)) { if (self && !names.includes(sender)) names.push(sender); continue; }
      const n = normName(v);
      const m = members.find((x) => normName(x.nickname) === n || x.aliases.some((al) => normName(al) === n));
      if (text !== null && !(m?.nickname === sender && self) && !(m ? [m.nickname, ...m.aliases] : [v]).some((name) => saidIn(name, text))) continue;
      if (m) { if (!names.includes(m.nickname)) names.push(m.nickname); } else if (!unknown.includes(v)) unknown.push(v);
    }
    return { names, unknown };
  }

  /**
   * The AI read "change this task". Own task: done at once (as before). Someone else's: only the
   * creator or an admin, and first a card to confirm. Giving a task to someone always asks first.
   */
  async onAiUpdate(c, out, { tasks, members, text = '' }) {
    const u = out.update || {};
    const me = c.member.nickname;
    const open = tasks.filter((x) => x.status !== 'done');
    const mine = open.filter((x) => ownersOf(x).includes(me)).sort(byDue);
    const action = UPDATE_ACTIONS[u.action];
    if (!action) return this.reply(c, F.textMsg(out.clarify || out.answer || 'Which task, and what should I do with it?'));
    const task = open.find((x) => x.id === u.task_id);
    let people = [];
    if (action === 'assign') {
      const r = this.resolvePeople(u.people, members, me, text);
      people = r.names;
      if (!people.length) {
        return this.reply(c, F.textMsg(`${r.unknown.length ? `${r.unknown.join(', ')} ${r.unknown.length > 1 ? 'are' : 'is'} not on the team list. ` : ''}Who should take ${task ? `"${task.title}"` : 'it'}? Name someone on the team list.`));
      }
    }
    // The new day: the AI's words, and only when they are in the message. No such words: the day is
    // asked. A day somewhere else in the message is never taken ("the client call on 10 Dec was
    // cancelled, so postpone my budget sheet" names no new day). The AI's own date only goes with
    // words that are there, and is used only when those words pin one day (applyUpdate).
    // A negated day ("to Friday, not Monday") never counts; two or more days named means asking which.
    const clean = unsaidDays(text, this.today());
    // "move it from Friday to Monday": the day after "from" (and the day it is due now) is the old
    // day, not a choice for the new one.
    const newDays = action === 'postpone' ? clean.replace(/\bfrom\s+(?:the\s+)?[^,;.!?]{1,20}?(?=\s+(?:to|into|until|till)\b)/gi, (x) => ' '.repeat(x.length)) : clean;
    const picked = action === 'postpone' ? saidIn(u.date_text, newDays) : '';
    const several = picked ? whichOfDays(newDays, this.today(), { skip: task?.due ? [task.due] : [] }) : null;
    const day = several?.options.length ? '' : picked;
    // A blocker's reason is the sender's, never the AI's: see reasonSaid.
    const reason = action === 'blocked' ? this.reasonSaid(u.reason, text, members) : '';
    // No day from the AI's words, but one stands right after "to / into / until" in the message: it
    // is offered as a button on the "which day?" question, never applied by itself.
    const offer = action === 'postpone' && !day ? (several?.options.length ? several : parseDayAfterTo(newDays, this.today())) : null;
    const opts = { text: action === 'postpone' ? day : reason, aiDate: day ? u.date : '', reason, people, offer };
    // A question ("is the flyer done?", "have I finished it?", "เสร็จหรือยัง") never changes a task by
    // itself, whatever the AI read into it: the Yes / Cancel card asks first (or, for a task this
    // member can't change, how it stands now). A polite request ("can you move it to Friday?") is not one.
    const asked = asksOnly(text);
    const decide = async (t) => {
      if (asked && !await this.canEdit(c, t)) return this.reply(c, F.textMsg(this.statusLine(t)));
      if (action !== 'assign' && !asked && ownersOf(t).includes(me)) return this.applyUpdate(c, t, action, opts);
      if (!await this.canEdit(c, t)) return this.reply(c, F.textMsg(can(c.member, 'tasks', 'edit') ? NOT_YOURS : NO_TASK_EDIT));
      return this.confirmUpdate(c, t, action, { ...opts, asked });
    };
    if (!task) {
      // "move the pricing sync to Friday" about a planned meeting is not a task update: say where to
      // change it instead of offering tasks to pick from.
      const meeting = action === 'postpone' && !open.some((x) => normName(text).includes(normName(x.title))) ? await this.plannedMeetingIn(c, text) : null;
      if (meeting) {
        const uri = this.boardUri();
        return this.reply(c, F.textMsg(`"${meeting.title}" (${formatWhen(meeting, this.today())}) is a planned meeting. I can't move or cancel meetings from chat yet: edit it on the board, Meetings page.`, uri ? F.quickReply([{ type: 'uri', label: 'Open board', uri }]) : undefined));
      }
      // Never guess which task. Offer the ones the AI said could be meant; else, when the message
      // names a teammate ("mark Pure's task done"), that teammate's; else the sender's own; else
      // the ones they may change. A pick that isn't the sender's own still gets the confirm card.
      const ids = new Set((u.candidates || []).map(String));
      let pool = open.filter((x) => ids.has(x.id));
      let whose = '';
      if (!pool.length) {
        const named = this.namedInTask(text, members, { action, skip: [me, ...people] });
        if (named.length) {
          whose = named.join(' / ');
          pool = open.filter((x) => ownersOf(x).some((n) => named.includes(n))).sort(byDue);
          if (!pool.length) return this.reply(c, F.textMsg(`${whose} ${named.length > 1 ? 'have' : 'has'} no open tasks.`));
        }
      }
      if (!pool.length) pool = mine;
      if (!pool.length) { for (const x of open) if (await this.canEdit(c, x)) pool.push(x); }
      if (!pool.length) return this.reply(c, F.textMsg("You don't have any open tasks."));
      if (pool.length === 1 && (whose || ids.size)) return decide(pool[0]); // one task left that can be meant: still a confirm when it isn't theirs
      return this.askWhichTask(c, pool.slice(0, 12), action, opts.text, { people, aiDate: opts.aiDate, reason: opts.reason, offer, whose });
    }
    return decide(task);
  }

  /** How a task stands now, in one line: '"Flyer" (Kiak): To do · due Sat 5 Dec' (no change made). */
  statusLine(task) {
    const today = this.today();
    return `"${task.title}" (${ownersOf(task).join(', ') || 'nobody yet'}): ${STATUS_LABEL[task.status] || task.status}${task.status === 'blocked' && task.blocker ? `: ${task.blocker}` : ''}${task.due && task.status !== 'done' ? ` · due ${formatDay(task.due, today)}` : ''}`;
  }

  /**
   * The blocker reason the AI gives, kept only when it is what the sender typed: every teammate it
   * names is in the message, and (for a message in Latin script) it shares at least one real word
   * with it. Otherwise '' and the bot asks "What's blocking X?": a made-up reason would be saved,
   * logged and pushed to the group, naming someone the sender never named.
   */
  reasonSaid(reason, text, members) {
    const r = String(reason || '').trim();
    if (!r) return '';
    for (const m of members) {
      const names = [m.nickname, ...m.aliases].filter(Boolean);
      if (names.some((n) => saidIn(n, r)) && !names.some((n) => saidIn(n, text))) return '';
    }
    if (/[\u0E00-\u0E7F]/.test(text)) return r; // Thai message, English reason: the words can't be compared
    const words = (v) => (String(v).toLowerCase().match(/[a-z][a-z'’]{2,}|\d+/g) || []).filter((w) => !REASON_FILLER.has(w)).map((w) => w.slice(0, 5));
    const typed = new Set(words(text));
    return words(r).some((w) => typed.has(w)) ? r : '';
  }

  /** The upcoming planned meeting whose title is in the message, or null (also when this chat may not see meetings). */
  async plannedMeetingIn(c, text) {
    const n = normName(text);
    if (!n || !this.store || !can(c.member, 'meetings') || !(await this.groupMay(c, 'meetings'))) return null;
    const list = plannedMeetings(await this.boardDocs().catch(() => ({})), this.today(), '9999-12-31');
    return list.find((m) => normName(m.title).length >= 5 && normName(m.title) !== 'meeting' && n.includes(normName(m.title))) || null;
  }

  /**
   * Teammates the message names as the task's people ("mark Pure's task done" -> ['Pure']). Not
   * counted: `skip` (the sender, the people a task is handed to) and names in a blocker's reason
   * ("blocked, waiting for Best").
   */
  namedInTask(text, members, { action = '', skip = [] } = {}) {
    let s = String(text || '');
    if (action === 'blocked') { const cut = /\bblocked\b|\bstuck\b|\bwaiting (?:for|on)\b|ติด/i.exec(s); if (cut) s = s.slice(0, cut.index); }
    const has = (n) => new RegExp(`(?<![\\p{L}\\d])@?${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:['’]s)?(?![\\p{L}\\d])`, 'iu').test(s);
    return members.filter((m) => !skip.includes(m.nickname) && [m.nickname, ...m.aliases].some((n) => n && has(n))).map((m) => m.nickname);
  }

  /** 'Mark "X" (Pure) done?' Yes / Cancel, before changing a task that isn't the sender's (or handing one over). */
  async confirmUpdate(c, task, action, { text = '', aiDate = '', reason = '', people = [], asked = false } = {}) {
    const today = this.today();
    const owners = ownersOf(task).join(', ');
    const name = `"${task.title}"${owners ? ` (${owners})` : ''}`;
    const lines = [];
    let title;
    if (action === 'postpone') {
      // Same rule as applyUpdate: our parser decides; the AI's day only for words that pin one day ("the 20th").
      const p = parseThaiDate(text, today);
      const picked = p ? p.date || '' : (pinsDay(text, aiDate, today) ? aiDate : '');
      const date = picked >= today ? picked : '';
      title = date ? `Move ${name} to ${formatDay(date, today)}?` : `Move ${name} to another day?`;
      if (!date) lines.push("I'll ask for the day next.");
    } else if (action === 'blocked') {
      title = `Mark ${name} blocked?`;
      lines.push(reason ? `Reason: ${reason}` : "I'll ask what is in the way next.");
    } else if (action === 'assign') title = `Give "${task.title}" to ${people.join(', ')}?${owners ? ` Now: ${owners}.` : ''}`;
    else title = { done: `Mark ${name} done?`, start: `Mark ${name} as started?`, unblock: `Mark ${name} as unblocked?` }[action];
    lines.unshift(`${task.stream || DEFAULT_BRAND} · ${task.due ? `due ${formatDay(task.due, today)}` : 'no due date'}${task.status === 'blocked' ? ' · blocked' : ''}`);
    // Asked as a question: say how it stands now, then offer the change.
    if (asked) lines.unshift(`Now: ${STATUS_LABEL[task.status] || task.status}`);
    const id = newId();
    await this.db.kvSet('upd:' + id, { taskId: task.id, action, text, aiDate, reason, people, by: c.member.nickname, chat: c.chatId, at: Date.now() });
    return this.reply(c, F.infoMessage({
      title, sub: `Asked by ${c.member.nickname} · nothing changes until you tap Yes`, alt: title, lines,
      buttons: [F.postback('Yes', `a=uy&u=${id}`, 'Yes'), F.postback('Cancel', `a=un&u=${id}`, 'Cancel')],
    }));
  }

  // ======================================================================
  // Things added by typing that are not tasks: a planned meeting, a class, a decision, a milestone,
  // a note. The AI only suggests; people, dates and times are checked here, the role decides, and
  // nothing is saved until someone taps Save on the card.
  async startItem(c, it, { text = '', members, clarify = '' }) {
    const kind = F.ITEM_KINDS[it?.kind] ? it.kind : '';
    if (!kind) return this.reply(c, F.textMsg(clarify || 'What should I add: a meeting, a class, a decision, a milestone or a note?'));
    if (!this.store) return this.reply(c, F.textMsg("I can't save that yet (the board isn't ready)."));
    const k = F.ITEM_KINDS[kind];
    if (!canWrite(c.member, `${ITEM_COLL[kind]}/x`)) {
      return this.reply(c, F.textMsg(`Your role can't add ${kind === 'class' ? 'classes' : kind + 's'}. Ask a partner if you need it.`));
    }
    const today = this.today();
    const notes = [];
    let title = cut(String(it.title || '').replace(/\s+/g, ' ').trim(), 160);
    const detail = String(it.detail || '').trim().slice(0, kind === 'note' ? 3000 : 300);
    if (!title && kind === 'meeting') title = 'Meeting';
    // A note without a title is named after its first line (that title is never written to the Log).
    const autoTitle = !title && kind === 'note' && !!detail;
    if (autoTitle) title = cut(scrub(detail.split('\n')[0]), 60); // masked before it is shortened: never half a number
    if (!title) {
      return this.reply(c, F.textMsg(clarify || { class: 'Which course is the class for?', decision: 'What is the decision about?', milestone: 'What is the milestone called?', note: 'What should the note say?' }[kind]));
    }

    // People: only names on the team list; others are listed back and left out.
    const who = k.people ? this.resolvePeople(it.people, members, c.member.nickname, text) : { names: [], unknown: [] };
    let people = who.names;
    // "sync with the whole team" / "with everyone": not names we can check, and never a meeting for
    // the sender alone. Nobody is filled in; the bot asks, and "Whole team" is one tap.
    const wholeTeam = kind === 'meeting' && WHOLE_TEAM.test(text);
    who.unknown = who.unknown.filter((n) => !WHOLE_TEAM_NAME.test(n.trim()));
    if (wholeTeam) { people = []; notes.push('I did not fill in the people: tap "Whole team" (everyone on the team list now) or pick the names.'); }
    if (kind === 'class' && people.length > 1) { people = []; notes.push('A class has one tutor: tap "Tutor" to pick who teaches.'); }
    if (who.unknown.length) notes.push(`${who.unknown.join(', ')} ${who.unknown.length > 1 ? 'are' : 'is'} not on the team list, so I left ${who.unknown.length > 1 ? 'them' : 'that name'} out. Tap "${kind === 'class' ? 'Tutor' : 'People'}" to pick from the list.`);
    // "meeting with Best": people are never added by guessing, so say when the asker is not in it.
    if (kind === 'meeting' && people.length && !people.includes(c.member.nickname)) notes.push(`${c.member.nickname}, you are not in this meeting yet. Tap "People" to add yourself.`);

    // Day(s): our parser decides; the AI's date only when ours can't read words the AI also saw.
    // The words the AI says it copied count only when the message really has them (saidIn): an
    // invented or translated "Friday" is dropped, and the message is read by our own parser.
    let date = ''; let end = ''; let dateOptions = null; let laterEnd = '';
    // A day the message says is NOT meant ("on Friday, not Monday") is blanked out first: it never
    // counts, whoever copied it.
    const clean = unsaidDays(text, today);
    const said = saidIn(it.date_text, clean);
    const saidEnd = saidIn(it.end_date_text, clean);
    // The AI missed the date words: a day in the message itself counts only where it clearly says
    // when ("on Friday", "tomorrow 3 pm"), never as part of the topic ("the Monday post").
    const inText = !said && k.needsDate ? parseDateInMessage(clean, today) : null;
    const range = kind === 'meeting' ? (parseDateRange([said, saidEnd].filter(Boolean).join(' to '), today) || (inText ? parseDateRange(clean, today) : null)) : null;
    if (range) ({ date, end } = range);
    else {
      const p = parseThaiDate(said, today) || inText;
      if (p?.date) date = p.date;
      else if (p?.ambiguous) dateOptions = { word: p.word, options: p.options, ...(p.passed ? { passed: p.passed } : {}) };
      // Words our parser can't read: the AI's date only when the words pin that one day ("the 20th").
      // "next month", "soon", "mid December", "after the exam" are no day: 'Which day is "next month"?'
      else if (pinsDay(said, it.date, today)) date = it.date;
      else if (said && k.needsDate) dateOptions = { word: said.slice(0, 30), options: [] };
      else if (said && kind === 'decision') notes.push(`"${said.slice(0, 30)}" is not a day I can read, so "Decide by" is empty. Tap "Date" to pick one.`);
      if (kind === 'meeting' && ((date && date >= today) || p?.ambiguous)) {
        // A last day: the AI's words, or what follows "to / until" after the first day in the text.
        const src = said || (inText ? clean : '');
        const at = p?.word ? src.toLowerCase().indexOf(p.word.trim()) : -1;
        const tail = at >= 0 ? /^\s*(?:to|until|till|through|thru|-|–|—|ถึง)\s*(.{1,40})/i.exec(src.slice(at + p.word.trim().length))?.[1] || '' : '';
        const tailDay = parseThaiDate(tail, today);
        const endWords = saidEnd || ((tailDay?.date || tailDay?.passed) && tail.toLowerCase().indexOf(tailDay.word.trim()) <= 4 ? tail : '');
        // The first day is still to be asked ("28 Nov to 3 Dec" typed on 2 Dec): the last day's
        // words wait on the draft and are read from the day that gets picked.
        if (endWords && !date) laterEnd = endWords.trim().slice(0, 40);
        else if (endWords) {
          const e = parseThaiDate(endWords, date);
          const last = e?.date || e?.passed || (!e && pinsDay(saidEnd, it.end_date, today) ? it.end_date : '');
          // Last-day words that are no day ("end of next month") are said, not guessed; a piece of the first day's words ("10" of "10 Dec") is just dropped.
          if (!last && !e && saidEnd && !said.toLowerCase().includes(saidEnd.toLowerCase())) notes.push(`I couldn't tell which day the last day ("${saidEnd.trim().slice(0, 30)}") is, so I left it out. Type the days again, e.g. "10 Dec to 12 Dec".`);
          if (last > date && diffDays(date, last) <= 60) end = last;
          else if (last && last < date) {
            // "from 11 Dec to 10 Dec": never saved as a guess. Asked, and Save waits for the answer.
            const dm = (d) => formatDay(d, today).replace(/^\S+ /, '');
            dateOptions = {
              word: '', question: 'The end is before the start. Which is right?',
              options: [
                ...(last >= today ? [{ date: last, end: date, label: `${dm(last)} to ${dm(date)}` }] : []),
                { date, label: `Only ${dm(date)}` },
                ...(last >= today ? [{ date: last, label: `Only ${dm(last)}` }] : []),
              ],
            };
            date = '';
          } else if (last && last !== date) {
            notes.push(`The last day ("${endWords.trim().slice(0, 30)}") is more than 60 days after the first, so I left it out. Type the days again if that is wrong.`);
          }
        }
      }
    }
    // Two or more different days named ("on Friday or Monday") and one of them picked: which one is
    // asked, never chosen (a range like "10 Dec to 12 Dec" is one answer, not two).
    if ((date || (said && !dateOptions)) && !end && !range) {
      const several = whichOfDays(clean, today);
      if (several && several.options.length) { date = ''; dateOptions = several; }
    }
    // Something already agreed has no "decide by" day (a day in the message is when it was decided).
    if (kind === 'decision' && it.state === 'agreed') { date = ''; dateOptions = null; }
    if (date && date < today) { date = ''; end = ''; dateOptions = null; notes.push('That day has already passed, so I left the date empty.'); }
    // (A day without a year that has just passed this year is never moved to next year: it comes
    // back from the parser as a question, "1 Dec has passed. Do you mean 1 Dec 2027?".)

    // Time: our parser first. A bare number ("at 9") is asked: am or pm is never taken from the AI.
    // The AI's time only for a clock time written in words that says the half of the day ("nine pm").
    let time = ''; let endTime = ''; let timeOptions = null;
    if (k.hasTime) {
      // Time words the AI says it copied count only when the message has them ("9 pm" for a typed
      // "at 9" is dropped). Then the message itself is read; a bare "at 9" at its end is asked am / pm.
      // ... and only where they say when: "about the 7 pm class" names the topic, so its time is dropped.
      // A time the message rules out ("not at 7 pm", "7 pm doesn't work") never counts (unsaidTimes).
      const timeText = unsaidTimes(text);
      const copiedTime = saidIn(it.time_text, timeText);
      const saidTime = copiedTime && !timeSaidAsTopic(timeText, copiedTime, { kind }) ? copiedTime : '';
      const ours = parseTimes(saidTime);
      // No time words from the AI: a time in the message counts only where it says when ("Friday 7 pm",
      // "at 7 pm"), never as part of the topic ("about the 7 pm class"): then "What time?" is asked.
      const inMsg = parseTimesInMessage(timeText, today, { kind });
      const found = ours.length ? ours : saidTime ? [] : inMsg;
      [time = '', endTime = ''] = found;
      // The AI copied only the start of "from 9 pm to 7 pm": the end is read from the message too.
      if (ours.length === 1 && inMsg.length === 2 && inMsg[0] === time) endTime = inMsg[1];
      const bare = !time && !saidTime ? /(?:^|\s)(?:at|@)\s*(\d{1,2}(?:[:.][0-5]\d)?)[\s.!,?]*$/i.exec(timeText)?.[1] : '';
      const words = saidTime || (bare ? `at ${bare}` : '');
      if (!time && words) {
        const loose = looseTime(words);
        if (loose?.time) time = loose.time;
        else if (loose?.options) timeOptions = { word: loose.word.slice(0, 30), options: loose.options };
        else if (!/[\d๐-๙]/.test(saidTime) && saysClockInWords(saidTime) && isTime(it.time)) { time = it.time; endTime = isTime(it.end_time) ? it.end_time : ''; }
      }
      if (time && endTime && endTime < time) {
        // "from 9 pm to 7 pm": never cut to one time. Asked, like a reversed range of days.
        timeOptions = {
          word: '', question: 'The end is before the start. Which is right?',
          options: [{ time: endTime, end: time, label: `${clock12(endTime)} to ${clock12(time)}` }, { time, label: `Only ${clock12(time)}` }, { time: endTime, label: `Only ${clock12(endTime)}` }],
        };
        time = ''; endTime = '';
      }
      if (endTime && endTime <= time) endTime = '';
    }

    // A planned meeting with the same name already exists: Save would add a second one, not move it.
    if (kind === 'meeting' && title !== 'Meeting' && !(await this.itemHidden(c, kind))) {
      const same = plannedMeetings(await this.boardDocs().catch(() => ({})), today, '9999-12-31').find((m) => normName(m.title) === normName(title));
      if (same) notes.push(`There is already a planned meeting "${same.title}" on ${formatWhen(same, today)}. To move or cancel it, edit it on the board (Meetings page); Save here adds a second one.`);
    }

    let brand = '';
    if (kind === 'class') { brand = normBrand(it.brand) || normBrand(title); if (brand === 'Both') brand = ''; }
    if (kind === 'milestone') brand = normBrand(it.brand) || DEFAULT_BRAND;

    const draft = {
      id: newId(), kind, chat: c.chatId, by: c.member.nickname, created: Date.now(),
      title, people, date, end, time, end_time: endTime, brand, detail,
      state: kind === 'decision' && it.state === 'agreed' ? 'agreed' : kind === 'decision' ? 'open' : '',
      ...(dateOptions ? { dateOptions } : {}),
      ...(dateOptions && laterEnd ? { endWords: laterEnd } : {}),
      ...(timeOptions ? { timeOptions } : {}),
      ...(autoTitle ? { autoTitle: true } : {}),
    };
    // One message for all the remarks, so the card, the remarks and the next question always fit.
    return this.showItem(c, draft, { members, extra: notes.length ? [F.textMsg(notes.join('\n'))] : [] });
  }

  async loadItem(id) {
    const d = id ? await this.db.kvGet('item:' + id, null) : null;
    if (!d) return null;
    if (Date.now() - (d.created || 0) > DRAFT_TTL_MS) { await this.db.kvDel('item:' + id); return null; }
    return d;
  }

  /** Save the draft, show its card, and ask the next thing that is missing (one question at a time). */
  async showItem(c, draft, { members = null, extra = [] } = {}) {
    const hidden = await this.itemHidden(c, draft.kind);
    const q = this.itemQuestion(draft, members || await this.team.members(), { hidden });
    await this.db.kvSet('item:' + draft.id, draft);
    return this.reply(c, [F.itemDraftMessage(draft, this.today(), { hidden }), ...extra.slice(0, 2), q]);
  }

  /**
   * What is still missing, as a question with buttons (null = nothing): which day ("next week"),
   * the day, a class's tutor and brand, a meeting's people, then once "What time?" for a meeting
   * or class. A meeting's people are required like a class's tutor (asked again at Save): nobody
   * picked is never saved as "everyone".
   */
  itemQuestion(draft, members, { hidden = '' } = {}) {
    const k = F.ITEM_KINDS[draft.kind];
    const today = this.today();
    const id = draft.id;
    // In a group that may not see the item's page, its title is not repeated in the questions either.
    const name = hidden ? `the ${draft.kind}` : `"${draft.title}"`;
    if (draft.dateOptions && !draft.date) {
      return F.textMsg(dayQuestion(draft.dateOptions), F.quickReply([
        ...draft.dateOptions.options.map((o) => F.postback(o.label, `a=ids&k=${id}&v=${o.date}${o.end ? `&e=${o.end}` : ''}`, o.label)),
        F.datePicker('Pick a date', `a=idt&k=${id}`, { min: today }),
      ]));
    }
    if (k.needsDate && !draft.date) {
      const what = draft.kind === 'meeting' && draft.title === 'Meeting' ? 'the meeting' : name;
      return F.textMsg(`Which day is ${what}?`, F.quickReply([F.datePicker('Pick a date', `a=idt&k=${id}`, { initial: today, min: today })]));
    }
    if (draft.kind === 'class' && !draft.people.length) return this.itemPeoplePicker(draft, members, `Who teaches ${name}?`);
    if (draft.kind === 'class' && !['Uni', 'LITE'].includes(draft.brand)) {
      return F.textMsg(`Is ${name} a Uni or a LITE class?`, F.quickReply([
        F.postback('Uni (δelta Edu.)', `a=ibr&k=${id}&v=Uni`, 'Uni'), F.postback('LITE', `a=ibr&k=${id}&v=LITE`, 'LITE'),
      ]));
    }
    if (draft.kind === 'meeting' && !draft.people.length) return this.itemPeoplePicker(draft, members, 'Who is in it? Tap the people, or "Whole team".');
    if (k.hasTime && !draft.time && draft.timeOptions?.question) {
      // "The end is before the start. Which is right?": asked until answered (Save waits too).
      return F.textMsg(draft.timeOptions.question, F.quickReply([
        ...draft.timeOptions.options.filter((o) => isTime(o.time)).map((o) => F.postback(o.label, `a=its&k=${id}&v=${o.time}${isTime(o.end) ? `&e=${o.end}` : ''}`, o.label)),
        F.timePicker('Pick time', `a=itm&k=${id}`, { initial: draft.timeOptions.options[0]?.time || '19:00' }),
      ]));
    }
    if (k.hasTime && !draft.time && !draft.timeAsked) {
      draft.timeAsked = true; // asked once: Save after this keeps "no time yet"
      const two = (draft.timeOptions?.options || []).filter(isTime).slice(0, 2);
      if (two.length === 2) {
        // "at 9": morning or evening? Asked, never guessed.
        return F.textMsg(`"${draft.timeOptions.word}": ${clock12(two[0])} or ${clock12(two[1])}?`, F.quickReply([
          ...two.map((v) => F.postback(clock12(v), `a=its&k=${id}&v=${v}`, clock12(v))),
          F.timePicker('Pick time', `a=itm&k=${id}`, { initial: two[1] }),
          F.postback('No time yet', `a=int&k=${id}`, 'No time yet'),
        ]));
      }
      return F.textMsg('What time?', F.quickReply([
        F.timePicker('Pick time', `a=itm&k=${id}`, { initial: '19:00' }),
        F.postback('No time yet', `a=int&k=${id}`, 'No time yet'),
      ]));
    }
    return null;
  }

  /** People buttons. A meeting also gets "Whole team" (LINE allows 13 buttons: 12 names + that one). */
  itemPeoplePicker(draft, members, prompt) {
    const single = draft.kind === 'class';
    const meeting = draft.kind === 'meeting';
    return F.textMsg(prompt || (single ? 'Who teaches? (tap one)' : `${F.ITEM_KINDS[draft.kind].people}? (tap to add / remove)`), F.quickReply([
      ...members.slice(0, meeting ? 12 : 13).map((m) => F.postback(`${draft.people.includes(m.nickname) ? '✓ ' : ''}${m.nickname}`, `a=ips&k=${draft.id}&n=${encodeURIComponent(m.nickname)}`)),
      ...(meeting ? [F.postback('Whole team', `a=ipa&k=${draft.id}`, 'Whole team')] : []),
    ]));
  }

  /** Save tapped: check the role again, ask for what is still missing, then write the board document. */
  async saveItem(c, draft) {
    const coll = ITEM_COLL[draft.kind];
    const id = draft.id;
    const path = `${coll}/${id}`;
    if (!this.store) return this.reply(c, F.textMsg("I can't save that yet (the board isn't ready)."));
    if (!canWrite(c.member, path)) return this.reply(c, F.textMsg(`Your role can't add ${draft.kind === 'class' ? 'classes' : draft.kind + 's'}. Ask a partner if you need it.`));
    const members = await this.team.members();
    const hidden = await this.itemHidden(c, draft.kind);
    const q = this.itemQuestion(draft, members, { hidden });
    if (q) {
      await this.db.kvSet('item:' + id, draft);
      return this.reply(c, q);
    }
    const stamp = new Date().toISOString();
    const base = { source: 'line', created: stamp, updated: stamp };
    let data;
    if (draft.kind === 'meeting') {
      data = {
        title: draft.title, date: draft.date, end: draft.end || '', time: draft.time || '', end_time: draft.end_time || '',
        attendees: draft.people.join(', '), status: 'planned', notes: draft.detail || '', decisions: '', actions: '', ...base,
      };
    } else if (draft.kind === 'class') {
      const mins = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
      data = {
        date: draft.date, time: draft.time || '', end: draft.end_time || '', course: draft.title, brand: draft.brand, tutor: draft.people[0],
        students: '', hours: draft.time && draft.end_time ? Math.round(((mins(draft.end_time) - mins(draft.time)) / 60) * 100) / 100 : '',
        status: 'planned', note: draft.detail || '', ...base,
      };
    } else if (draft.kind === 'decision') {
      data = { title: draft.title, area: '', status: draft.state === 'agreed' ? 'agreed' : 'open', owner: draft.people.join(', '), due: draft.date || '', outcome: '', ...base };
    } else if (draft.kind === 'milestone') {
      data = { title: draft.title, date: draft.date, stream: draft.brand || DEFAULT_BRAND, done: false, updated: stamp };
    } else data = { title: draft.title, body: draft.detail || '', ...base };
    // Write first, then drop the draft: the document's id is the draft's id, so a second tap on Save
    // after a failed write just writes it again, and nothing typed is lost.
    try {
      await this.store.write({ op: 'set', path, data }, { by: c.member.nickname });
    } catch (err) {
      console.error('item save failed', err?.message || err);
      return this.reply(c, F.textMsg("I couldn't save that just now. Tap Save again in a minute."));
    }
    await this.db.kvDel('item:' + id);
    const today = this.today();
    // A note's own words never go to the Log: only a title the person gave.
    await this.db.log(c.member.nickname, c.chat, 'item_saved', logDetail({ kind: draft.kind, title: draft.autoTitle ? '' : draft.title, when: formatWhen(draft, today) }));
    const uri = this.boardUri();
    return this.reply(c, [
      F.itemDraftMessage(draft, today, { saved: true, hidden }),
      uri ? F.textMsg(`See it on the board: ${ITEM_PAGE_NAME[draft.kind]} page.`, F.quickReply([{ type: 'uri', label: 'Open board', uri }])) : null,
    ]);
  }

  /** Buttons on the "to confirm" card of a meeting / class / decision / milestone / note. */
  async onItemPostback(c, a, p, params) {
    const draft = await this.loadItem(p.get('k'));
    // Only in the chat where the card is, and only for roles that may add this kind of thing:
    // every button (not just Save), so nobody without the page can change or cancel the draft.
    if (!draft || draft.chat !== c.chatId) return this.reply(c, F.textMsg('This card was already saved or cancelled, or it expired (24 h).'));
    if (!canWrite(c.member, `${ITEM_COLL[draft.kind]}/${draft.id}`)) return this.reply(c, F.textMsg(`Your role can't add ${draft.kind === 'class' ? 'classes' : draft.kind + 's'}. Ask a partner if you need it.`));
    const today = this.today();
    const shift = (from, to, v) => (isDayKey(v) && isDayKey(from) ? addDays(v, diffDays(from, to)) : '');
    switch (a) {
      case 'iok': return this.saveItem(c, draft);
      case 'ix':
        await this.db.kvDel('item:' + draft.id);
        return this.reply(c, F.textMsg('Cancelled.'));
      case 'idt':
      case 'ids': {
        const v = a === 'idt' ? params.date : p.get('v');
        if (!isDayKey(v)) return;
        if (v < today) return this.reply(c, F.textMsg('That day has passed. Pick another one.'));
        draft.end = draft.end ? shift(draft.date, v, draft.end) : ''; // a meeting of several days keeps its length
        if (!draft.end && draft.endWords && draft.kind === 'meeting') {
          // "28 Nov to 3 Dec": the last day typed with a first day that had to be asked, read from the picked day.
          const e = parseThaiDate(draft.endWords, v);
          const last = e?.date || '';
          if (last > v && diffDays(v, last) <= 60) draft.end = last;
        }
        // "The end is before the start. Which is right?": the swapped range comes with its last day.
        const e = a === 'ids' ? p.get('e') : '';
        if (isDayKey(e) && e > v && diffDays(v, e) <= 60 && draft.kind === 'meeting') draft.end = e;
        delete draft.endWords;
        draft.date = v;
        delete draft.dateOptions;
        return this.showItem(c, draft);
      }
      case 'its':
      case 'itm': {
        const v = a === 'itm' ? params.time : p.get('v');
        if (!isTime(v)) return;
        draft.time = v;
        delete draft.timeOptions;
        // "7 pm to 9 pm" (the answer to a reversed time range) comes with its end.
        const e = a === 'its' ? p.get('e') : '';
        if (isTime(e) && e > v) draft.end_time = e;
        if (draft.end_time && draft.end_time <= draft.time) draft.end_time = '';
        return this.showItem(c, draft);
      }
      case 'int':
        delete draft.timeOptions;
        draft.time = ''; draft.end_time = ''; draft.timeAsked = true;
        return this.showItem(c, draft);
      case 'ibr':
        if (!['Uni', 'LITE'].includes(p.get('v'))) return;
        draft.brand = p.get('v');
        return this.showItem(c, draft);
      case 'ipp':
        if (!F.ITEM_KINDS[draft.kind].people) return;
        return this.reply(c, this.itemPeoplePicker(draft, await this.team.members()));
      case 'ips': {
        const members = await this.team.members();
        const m = await this.team.memberByName(p.get('n') || '');
        if (!m || !F.ITEM_KINDS[draft.kind].people) return;
        if (draft.kind === 'class') {
          draft.people = [m.nickname];
          return this.showItem(c, draft, { members });
        }
        draft.people = draft.people.includes(m.nickname) ? draft.people.filter((x) => x !== m.nickname) : [...draft.people, m.nickname];
        await this.db.kvSet('item:' + draft.id, draft);
        return this.reply(c, [F.itemDraftMessage(draft, today, { hidden: await this.itemHidden(c, draft.kind) }), this.itemPeoplePicker(draft, members, draft.people.length ? `Now: ${draft.people.join(', ')} (tap to add / remove)` : 'Nobody yet (tap to add)')]);
      }
      case 'ipa': {
        // "Whole team": everyone on the team list now, written out by name (a later joiner is not added).
        if (draft.kind !== 'meeting') return;
        const members = await this.team.members();
        draft.people = members.map((m) => m.nickname);
        return this.showItem(c, draft, { members });
      }
      default: return;
    }
  }

  // ======================================================================
  // Drafts: AI suggestion -> card -> someone confirms -> saved
  /**
   * `source`: the text the AI's copied words (owners, due words) must be found in. Default: the
   * message. null = there is no text to compare (a voice note or photo): the words are taken as
   * given, and the card still has to be confirmed.
   */
  async startDraft(c, aiTasks, { text, mentioned, members, streams, clarify, before = [], source = text }) {
    if (!can(c.member, 'tasks', 'edit')) return this.reply(c, [...before, F.textMsg(NO_TASK_EDIT)]);
    const today = this.today();
    const draft = { id: newId(), chat: c.chatId, by: c.member.nickname, created: Date.now(), tasks: [] };
    const questions = [];
    const unknown = [];
    // The sender is an owner only when the message says me / I / we … (or their name): never guessed.
    if (source !== null) source = unsaidPeople(source, members); // "not Best", "without Best": never an owner
    const self = source === null || saysSelf(source);
    // Negated days ("by Friday, not Monday") never count.
    const clean = source === null ? null : unsaidDays(source, today);
    for (const a of aiTasks.slice(0, 5)) {
      const owners = [];
      for (const raw of a.owners || []) {
        if (/^@?me$/i.test(raw)) { if (self && !owners.includes(c.member.nickname)) owners.push(c.member.nickname); continue; }
        const m = members.find((x) => normName(x.nickname) === normName(raw) || x.aliases.some((al) => normName(al) === normName(raw)));
        // An owner the AI names counts only when the message has that name: never a guessed person.
        if (source !== null && !(m?.nickname === c.member.nickname && self) && !(m ? [m.nickname, ...m.aliases] : [raw]).some((name) => saidIn(name, source))) continue;
        if (m) { if (!owners.includes(m.nickname)) owners.push(m.nickname); } else unknown.push(raw);
      }
      if (!owners.length && mentioned.length) owners.push(...mentioned);

      // Date: our parser decides; the AI's date is only used for words our parser can't read that
      // still pin one day by themselves.
      let due = '';
      let dueOptions = null;
      // The due words count only when the message has them (an invented "Friday" is dropped).
      const said = source === null ? String(a.due_text || '').trim() : saidIn(a.due_text, clean);
      // If the AI missed the date words, our parser may still find them in a one-task message.
      // ("by Friday", not the topic "the Monday post"). A day that has passed is asked again.
      let parsed = parseThaiDate(said, today) || (!said && aiTasks.length === 1 ? parseDateInMessage(unsaidDays(text, today), today) : null);
      // One task, two or more different days named ("by Friday or Monday"): which one is asked.
      const several = parsed && aiTasks.length === 1 && !a.meeting && source !== null ? whichOfDays(clean, today) : null;
      if (several?.options.length) parsed = several;
      if (parsed?.date) due = parsed.date >= today ? parsed.date : '';
      else if (parsed?.ambiguous) dueOptions = parsed.options;
      // Words our parser can't read ("asap", "soon", "next month"): the AI's date only when the words
      // pin that one day ("the 20th"); else no due date yet, and "When is … due?" is asked.
      else if (pinsDay(said, a.due_date, today)) due = a.due_date;

      const stream = normBrand(a.stream) || streams.find((s) => normName(s) === normName(a.stream)) || DEFAULT_BRAND;
      const task = { title: cut(String(a.title || '').trim(), 120), owners, due, stream, priority: a.priority || 'med' };
      if (a.meeting) task.meeting = a.meeting; // an action item from meeting notes: the task links to that meeting
      if (a.meeting && a.action) task.action = String(a.action).slice(0, 300); // and to its line there (kept when the title is edited)
      if (!task.title) continue;
      draft.tasks.push(task);
      if (dueOptions) questions.push({ kind: 'date', i: draft.tasks.length - 1, word: parsed.word, options: dueOptions, passed: parsed.passed || '', question: parsed.question || '' });
    }
    if (!draft.tasks.length) return this.reply(c, F.textMsg(clarify || "I'm not sure what the task is. Could you type it again?"));
    await this.db.kvSet('draft:' + draft.id, draft);

    const msgs = [F.draftMessage(draft, today)];
    if (unknown.length) msgs.push(F.textMsg(`${[...new Set(unknown)].join(', ')} ${new Set(unknown).size > 1 ? 'are' : 'is'} not on the team list. Tap "Who" to pick from the list.`));
    const q = questions[0];
    if (q) {
      msgs.push(F.textMsg(dayQuestion(q), F.quickReply([
        ...q.options.map((o) => F.postback(o.label, `a=dsd&d=${draft.id}&i=${q.i}&v=${o.date}`, o.label)),
        F.datePicker('Pick a date', `a=ddt&d=${draft.id}&i=${q.i}`, { min: today }),
      ])));
    } else {
      const noOwner = draft.tasks.findIndex((x) => !x.owners.length);
      const noDue = draft.tasks.findIndex((x) => !x.due);
      if (noOwner >= 0) msgs.push(this.ownerPicker(draft, noOwner, members, `Who does "${draft.tasks[noOwner].title}"?`));
      else if (noDue >= 0) {
        msgs.push(F.textMsg(`When is "${draft.tasks[noDue].title}" due?`, F.quickReply([
          F.datePicker('Pick due date', `a=ddt&d=${draft.id}&i=${noDue}`, { min: today }),
          F.postback('No due date', `a=dnd&d=${draft.id}&i=${noDue}`, 'No due date'),
        ])));
      }
    }
    return this.reply(c, [...before, ...msgs]);
  }

  ownerPicker(draft, i, members, prompt) {
    const cur = draft.tasks[i].owners;
    return F.textMsg(prompt || `Who does "${draft.tasks[i].title}"? (tap one or more)`, F.quickReply(
      members.map((m) => F.postback(`${cur.includes(m.nickname) ? '✓ ' : ''}${m.nickname}`, `a=dso&d=${draft.id}&i=${i}&n=${encodeURIComponent(m.nickname)}`)),
    ));
  }

  async loadDraft(id) {
    const d = await this.db.kvGet('draft:' + id, null);
    if (!d) return null;
    if (Date.now() - (d.created || 0) > DRAFT_TTL_MS) { await this.db.kvDel('draft:' + id); return null; }
    return d;
  }

  async saveDraftAndShow(c, draft, extra = []) {
    await this.db.kvSet('draft:' + draft.id, draft);
    return this.reply(c, [F.draftMessage(draft, this.today()), ...extra]);
  }

  async confirmDraft(c, draft) {
    if (!can(c.member, 'tasks', 'edit')) return this.reply(c, F.textMsg(NO_TASK_EDIT));
    const missing = draft.tasks.findIndex((x) => !x.owners.length);
    if (missing >= 0) return this.reply(c, this.ownerPicker(draft, missing, await this.team.members(), `Nobody is on "${draft.tasks[missing].title}" yet. Pick someone first.`));
    const noDue = draft.tasks.findIndex((x) => !x.due && !x.noDue);
    if (noDue >= 0) {
      return this.reply(c, F.textMsg(`When is "${draft.tasks[noDue].title}" due?`, F.quickReply([
        F.datePicker('Pick due date', `a=ddt&d=${draft.id}&i=${noDue}`, { min: this.today() }),
        F.postback('No due date', `a=dnd&d=${draft.id}&i=${noDue}`, 'No due date'),
      ])));
    }
    await this.db.kvDel('draft:' + draft.id);
    const { created, already } = await this.createDraftTasks(draft.tasks, c.member.nickname);
    if (created.length) await this.db.log(c.member.nickname, c.chat, 'create_tasks', logDetail({ titles: created.map((x) => x.title) }));
    const told = already.length ? F.textMsg(`Already ${already.length === 1 ? 'a task' : 'tasks'} on the board: ${already.map((x) => `"${x.title}"`).join(', ')}. I didn't add ${already.length === 1 ? 'it' : 'them'} again.`) : null;
    await this.reply(c, [created.length ? F.createdMessage(created, this.today(), c.member.nickname) : null, told]);
    await this.notifyAssigned(created, c.member.nickname).catch((err) => console.warn('assign DM failed', err?.message || err));
  }

  /**
   * Add the confirmed tasks. A task made from a meeting's action line gets that line's own id (the
   * same id the board's "Make task" uses) and is added only when the line has no task yet, checked
   * and written under the lock the board's task writes use: confirming in LINE after someone made
   * the task on the board (or the other way round) gives one task, not two.
   * Returns { created: rows added, already: rows that were there }.
   */
  async createDraftTasks(tasks, by) {
    const run = async () => {
      const rows = (await this.db.all('Tasks', { fresh: true })).filter((r) => r.id);
      const ids = new Set(rows.map((r) => r.id));
      const lineOf = (r) => { try { return sameLine(JSON.parse(r.extra || '{}').action); } catch { return ''; } };
      const used = new Set();
      const fresh = []; const already = [];
      for (const t of tasks) {
        if (!t.meeting || !t.action) { fresh.push(t); continue; }
        const made = rows.find((r) => !used.has(r) && r.title && String(r.meeting || '').trim() === t.meeting && lineOf(r) === sameLine(t.action));
        if (made) { used.add(made); already.push(made); continue; }
        let n = 0;
        while (ids.has(actionTaskId(t.meeting, t.action, n))) n++;
        const id = actionTaskId(t.meeting, t.action, n);
        ids.add(id);
        fresh.push({ ...t, id });
      }
      return { created: fresh.length ? await this.team.createTasks(fresh, by) : [], already };
    };
    return this.store ? withLock(this.store.locks, 'tasks-write', run) : run();
  }

  /** Private "new task for you" DM, unless that person already got a push today (then tomorrow's digest has it). */
  async notifyAssigned(tasks, by, { only = null } = {}) {
    const today = this.today();
    const members = await this.team.members();
    for (const m of members) {
      if (!m.line_user_id || m.nickname === by) continue;
      if (only && !only.includes(m.nickname)) continue;
      const mine = tasks.filter((x) => ownersOf(x).includes(m.nickname));
      if (!mine.length) continue;
      if ((await this.db.kvGet('lastpush:' + m.nickname, '')) === today) continue;
      const sent = await this.line.push(m.line_user_id, [
        F.textMsg(`${by} gave you ${mine.length === 1 ? 'a new task' : `${mine.length} new tasks`}`),
        ...F.taskListMessage(mine, today, { alt: 'New task' }).slice(0, 1),
      ], { kind: 'assigned' });
      if (!sent) continue;
      await this.db.kvSet('lastpush:' + m.nickname, today);
      for (const x of mine) await this.team.updateTask(x.id, (cur) => ({ reminded: addToken(cur.reminded, 'a:' + m.nickname) }));
    }
  }

  // ======================================================================
  // Task updates
  /** Owner, creator or admin, and only when the role may change tasks (same as the board). */
  async canEdit(c, task) {
    if (!can(c.member, 'tasks', 'edit')) return false;
    return !!task && (ownersOf(task).includes(c.member.nickname) || c.member.admin || task.created_by === c.member.nickname);
  }

  async applyUpdate(c, task, action, { text = '', aiDate = '', reason = '', people = [], offer = null } = {}) {
    if (!can(c.member, 'tasks', 'edit')) return this.reply(c, F.textMsg(NO_TASK_EDIT));
    if (!await this.canEdit(c, task)) return this.reply(c, F.textMsg(NOT_YOURS));
    const today = this.today();
    const who = { title: task.title, owner: ownersOf(task).join(', ') };
    switch (action) {
      case 'done': return this.markDone(c, task);
      case 'assign': {
        const members = await this.team.members();
        const to = [...new Set((people || []).filter((n) => members.some((m) => m.nickname === n)))];
        if (!to.length) return this.reply(c, F.textMsg(`Who should take "${task.title}"? Name someone on the team list.`));
        const was = ownersOf(task);
        if (to.length === was.length && to.every((n) => was.includes(n))) return this.reply(c, F.textMsg(`"${task.title}" is already with ${to.join(', ')}.`));
        await this.team.updateTask(task.id, { owner: to.join(', ') });
        await this.db.log(c.member.nickname, c.chat, 'assign', logDetail({ title: task.title, from: was.join(', '), to: to.join(', ') }));
        const next = { ...task, owner: to.join(', ') };
        await this.reply(c, F.resultMessage({
          kind: 'assign', task: next, today, headline: `Now with ${to.join(', ')}`,
          note: was.length ? `was ${was.join(', ')}` : undefined, noteColor: '#5F6B5B',
        }));
        // The new people get the usual private "new task" DM (at most one push a day each).
        await this.notifyAssigned([next], c.member.nickname, { only: to.filter((n) => !was.includes(n)) }).catch((err) => console.warn('assign DM failed', err?.message || err));
        return;
      }
      case 'start':
        await this.team.updateTask(task.id, { status: 'doing' });
        await this.db.log(c.member.nickname, c.chat, 'start', logDetail(who));
        return this.reply(c, F.resultMessage({
          kind: 'start', task: { ...task, status: 'doing' }, today, note: 'You got this 💪',
          buttons: [F.postback('Done ✓', `a=td&t=${task.id}`, `${task.title} done`)],
        }));
      case 'unblock':
        await this.team.updateTask(task.id, { status: 'doing', blocker: '' });
        await this.db.log(c.member.nickname, c.chat, 'unblock', logDetail(who));
        return this.reply(c, F.resultMessage({
          kind: 'unblock', task: { ...task, status: 'doing', blocker: '' }, today,
          buttons: [F.postback('Done ✓', `a=td&t=${task.id}`, `${task.title} done`)],
        }));
      case 'postpone': {
        const p = parseThaiDate(text, today);
        if (p?.date) return this.postpone(c, task, p.date);
        if (p?.ambiguous) {
          return this.reply(c, F.textMsg(dayQuestion(p), F.quickReply([
            ...p.options.map((o) => F.postback(o.label, `a=tps&t=${task.id}&v=${o.date}`, o.label)),
            F.datePicker('Pick a date', `a=tp&t=${task.id}`, { min: today }),
          ])));
        }
        // Words our parser can't read: the AI's day only when the words pin that one day ("the 20th").
        // "next month", "a bit later", "more time" are no day: asked, never moved on a guess.
        if (pinsDay(text, aiDate, today)) return this.postpone(c, task, aiDate);
        // `offer`: a day our parser found right after "to / into" in the message. A button, not a move.
        const offered = (offer?.ambiguous ? offer.options || [] : isDayKey(offer?.date) ? [{ date: offer.date, label: formatDay(offer.date, today) }] : [])
          .filter((o) => isDayKey(o.date) && o.date >= today).slice(0, 3);
        return this.reply(c, F.textMsg(offer?.ambiguous ? dayQuestion(offer) : `Move "${task.title}" to which day?`, F.quickReply([
          ...offered.map((o) => F.postback(o.label, `a=tps&t=${task.id}&v=${o.date}`, o.label)),
          F.datePicker('Pick a date', `a=tp&t=${task.id}`, { initial: task.due && task.due > today ? task.due : today, min: today }),
        ])));
      }
      case 'blocked': {
        const why = (reason || (detectUpdate(text) === 'blocked' ? text : '')).trim();
        if (why) return this.markBlocked(c, task, why);
        return this.askBlocker(c, task);
      }
      default:
        return this.reply(c, F.textMsg("I'm not sure what to do. Try the buttons on the task card."));
    }
  }

  async askWhichTask(c, tasks, action, text, { people = [], aiDate = '', reason = '', offer = null, whose = '' } = {}) {
    const label = { done: 'is done', postpone: 'should move', blocked: 'is blocked', unblock: 'is unblocked', start: whose ? 'is started' : 'did you start', assign: `goes to ${people.join(', ') || 'them'}` }[action] || action;
    await this.db.kvSet('pendingtext:' + c.uid, { text, people, aiDate, reason, offer, at: Date.now() });
    return this.reply(c, F.textMsg(whose ? `Which of ${whose}'s tasks ${label}?` : `Which task ${label}?`, F.quickReply(
      tasks.slice(0, 12).map((x) => F.postback(x.title, `a=pick&t=${x.id}&x=${action}`, x.title)), // F.postback shortens the label safely
    )));
  }

  async markDone(c, task) {
    if (task.status === 'done') return this.reply(c, F.resultMessage({ kind: 'already', task, today: this.today() }));
    await this.team.updateTask(task.id, { status: 'done' });
    await this.db.log(c.member.nickname, c.chat, 'done', logDetail({ title: task.title, owner: ownersOf(task).join(', ') }));
    const line = `✓ ${ownersOf(task).join(', ')} · ${task.title}`;
    const doneTask = { ...task, status: 'done' };
    if (c.chat === 'group') {
      return this.reply(c, F.resultMessage({ kind: 'done', task: doneTask, today: this.today(), headline: `${ownersOf(task).join(', ')} finished this 🎉` }));
    }
    // The ✓ line goes to the group only when everyone there may see Tasks; the reply says which.
    const group = await this.db.kvGet('team_group', '');
    const posted = !!group && await this.groupSees(group, 'tasks');
    if (posted) await this.queueNotice(line);
    return this.reply(c, F.resultMessage({
      kind: 'done', task: doneTask, today: this.today(), headline: 'Nice work! 🎉', noteColor: '#5F6B5B',
      note: posted ? 'The group will see it as a ✓' : group ? 'Not posted in the group: not everyone there can see Tasks.' : undefined,
      buttons: [F.say('My tasks', 'my tasks')],
    }));
  }

  async postpone(c, task, date) {
    const today = this.today();
    if (date < today) return this.reply(c, F.textMsg('That day has passed. Pick another one.'));
    await this.team.updateTask(task.id, { due: date, status: task.status === 'blocked' ? 'blocked' : task.status });
    await this.db.log(c.member.nickname, c.chat, 'postpone', logDetail({ title: task.title, owner: ownersOf(task).join(', '), from: task.due, to: date }));
    return this.reply(c, F.resultMessage({
      kind: 'postpone', task: { ...task, due: date }, today,
      note: task.due ? `was ${formatDay(task.due, today)}` : undefined, noteColor: '#5F6B5B',
      buttons: [
        F.datePicker('Move again', `a=tp&t=${task.id}`, { initial: date, min: today }),
        F.say('My tasks', this.cmd(c, 'my tasks')),
      ],
    }));
  }

  async askBlocker(c, task) {
    await this.db.kvSet('await:' + c.uid, { type: 'blocker', taskId: task.id, chat: c.chatId, at: Date.now() });
    return this.reply(c, F.textMsg(`What's blocking "${task.title}"? Type a few words.`, F.quickReply([
      F.postback('Waiting for a reply', `a=tbr&t=${task.id}&r=${encodeURIComponent('Waiting for a reply')}`, 'Waiting for a reply'),
      F.postback('Need a decision', `a=tbr&t=${task.id}&r=${encodeURIComponent('Needs a partner decision')}`, 'Needs a partner decision'),
      F.postback('No time', `a=tbr&t=${task.id}&r=${encodeURIComponent('No time, need help')}`, 'No time, need help'),
    ])));
  }

  async markBlocked(c, task, reason) {
    await this.team.updateTask(task.id, { status: 'blocked', blocker: cut(reason, 200) });
    await this.db.log(c.member.nickname, c.chat, 'blocked', logDetail({ title: task.title, owner: ownersOf(task).join(', '), reason }));
    const today = this.today();
    const blocked = { ...task, status: 'blocked', blocker: reason };
    const groupCard = this.blockedCard(blocked, reason, { by: c.member.nickname });
    if (c.chat === 'group') return this.reply(c, groupCard);
    // The group is asked for help only when everyone there may see Tasks; the reply says which.
    const group = await this.db.kvGet('team_group', '');
    const posted = !!group && await this.groupSees(group, 'tasks');
    await this.reply(c, F.resultMessage({
      kind: 'blocked', task: blocked, today, note: reason,
      headline: posted || !group ? "Saved · I'll ask the group who can help" : 'Saved. Not posted in the group: not everyone there can see Tasks.',
      buttons: [F.postback('Unblocked', `a=tu&t=${task.id}`, 'Unblocked')],
    }));
    if (posted) await this.line.push(group, groupCard, { essential: true, kind: 'blocked' });
  }

  // ======================================================================
  // Meeting notes: text, voice note or whiteboard photo -> decisions + action items
  /** An image or voice note: meeting notes when the sender asked for it ("meeting" first). */
  async onMedia(c, kind) {
    if (!c.member) return c.chat === 'direct' ? this.reply(c, F.textMsg('We haven\'t met yet 🙂 Send "I am <your team nickname>" first.')) : undefined;
    if (c.chat === 'group' && !c.isTeamGroup) return;
    const a = await this.peekAwait(c);
    if (a?.type === 'meeting') {
      await this.db.kvDel('await:' + c.uid);
      return this.processMeeting(c, { media: kind });
    }
    if (c.chat === 'group') return; // photos and voice in the group are just chat
    // A role that can't add meeting notes is not offered the notes flow.
    if (!canWrite(c.member, 'meetings/x')) return this.reply(c, F.textMsg(kind === 'audio' ? "I can't use voice notes here: they are only for meeting notes, and your role can't add those." : 'To ask about this photo, reply to it with your question.'));
    return this.reply(c, F.textMsg(`If these are meeting notes, type "meeting" first, then send this ${kind === 'audio' ? 'voice note' : 'photo'} again 📝`, F.quickReply([F.say('Meeting', 'meeting')])));
  }

  async processMeeting(c, { text = '', media = null }) {
    if (!this.store) return this.reply(c, F.textMsg("I can't save meetings yet (the board isn't ready)."));
    // Every way notes arrive (typed, "@Delta <notes>", photo, voice) ends here: without Meetings
    // edit nothing is downloaded and the AI is not called.
    if (!canWrite(c.member, 'meetings/x')) return this.reply(c, F.textMsg(NO_MEETING_EDIT));
    c.slow = true; // reading a voice note can take a while
    if (c.chat === 'direct') this.line.showLoading(c.uid, 60).catch(() => {});
    const today = this.today();
    const members = await this.team.members();
    let out;
    try {
      const parts = [];
      if (media) {
        const buf = await this.line.content(c.event.message.id);
        if (media === 'audio' && buf.length > MAX_AUDIO_BYTES) return this.reply(c, F.textMsg('That voice note is too long. Record it in shorter parts (up to ~10 minutes).'));
        parts.push(await forAi(media, buf));
      }
      out = await readMeeting(this.ai, { botName: this.name, text, media: parts, ctx: { today, members, sender: c.member.nickname } });
    } catch (err) {
      if (err instanceof AiResting || err instanceof AiOff) return this.reply(c, F.infoMessage({ tone: 'warn', title: 'AI is resting 😴', lines: [this.ai.restingText(err)], alt: this.ai.restingText(err) }));
      console.error('meeting failed', err?.message || err);
      return this.reply(c, F.textMsg(`I couldn't read the meeting notes. Send them again, or type "meeting notes: …" as text.`));
    }
    c.hidContact = !!text && hasContact(text); // typed notes reached the AI masked: say so once
    if (!out.isMeeting) return this.reply(c, F.textMsg(`That doesn't look like meeting notes. If it is, type a short summary: what you discussed, who does what. ${planHint(c, this.name)}`));
    const memberOf = (raw) => { const n = normName(raw); return members.find((x) => normName(x.nickname) === n || x.aliases.some((al) => normName(al) === n)); };
    const isMe = (raw) => /^@?(?:me|myself|i)$/i.test(String(raw).trim());
    // Only people on the team list (nickname or alias) are attendees or owners; other names are
    // listed on the card ("Not on the team list: Pat"), never saved as people.
    const nick = (raw) => (isMe(raw) ? c.member.nickname : memberOf(raw)?.nickname || '');
    // Typed notes: a person the AI lists counts only when the notes name them (nickname or alias),
    // like the day words: an invented attendee or owner is dropped (an action then shows "?" and the
    // task card asks who). The sender only when the notes say me / I / we … or their name (saysSelf,
    // the same rule as the task card). A voice note or photo has no text to compare with.
    // "Best not there", "without Best": that person is no attendee (unsaidPeople).
    const heard = text ? unsaidPeople(text, members) : '';
    const self = !text || saysSelf(heard);
    const named = (raw) => {
      if (!text) return true;
      if (isMe(raw)) return self;
      const mem = memberOf(raw);
      if (mem?.nickname === c.member.nickname && self) return true;
      return (mem ? [mem.nickname, ...mem.aliases] : [String(raw)]).some((name) => saidIn(name, heard));
    };
    // The meeting already happened: a weekday means the latest one up to today.
    // ("on 20 Nov" typed on 2 Dec comes back from the parser as a passed day: that is the day meant here.)
    // Words that point ahead ("next Monday", "tomorrow") or a day still to come ("10 Dec") are no
    // meeting day: none, and the card asks "When was this meeting?".
    const heldOn = (words) => {
      if (HELD_LATER.test(words)) return '';
      const p = parseThaiDate(words, today); const d = p?.passed || p?.date;
      if (d && d <= today) return d;
      const back = parseThaiDate(words, addDays(today, -6))?.date || '';
      return back && back <= today ? back : '';
    };
    // Typed notes: the AI's "copied" date words count only when the notes have them, and never a day
    // the notes rule out ("not today", "not Monday": unsaidDays). A voice note or photo has no text to
    // compare with, so there the words are taken as given (still a card to confirm).
    const clean = text ? unsaidDays(text, today) : '';
    const copied = (words) => (text ? saidIn(words, clean) : String(words || '').trim());
    const dateWords = copied(out.dateText);
    let said = dateWords ? (normalizeDate(dateWords) || heldOn(dateWords)) : '';
    if (said && text) {
      // The days the notes name where they say when it was held ("today", "yesterday", "last
      // Monday", "on Monday", "met Monday"; not "by Friday", "next one on Friday", "Saturday
      // mornings"): two of them, or one that is not the AI's, and the day is asked, never picked.
      const low = clean.toLowerCase();
      const held = new Set(dayMentions(clean, today).filter((d) => d.date).filter((d) => {
        const at = low.indexOf(d.word);
        const before = low.slice(Math.max(0, at - 30), Math.max(0, at));
        if (HELD_LATER.test(d.word) || NOT_HELD_BEFORE.test(before)) return false;
        return /^(?:today|tonight|yesterday|last\s|วันนี้|เมื่อวาน)/.test(d.word) || HELD_BEFORE.test(before);
      }).map((d) => heldOn(d.word)).filter(Boolean));
      if (held.size >= 2 || (held.size === 1 && !held.has(said))) said = '';
    }
    const m = {
      id: newId(), chat: c.chatId, by: c.member.nickname, created: Date.now(),
      // The day only from a day said in the notes; none: the card asks "When was this meeting?".
      title: out.title || 'Team meeting', date: said && said <= today ? said : '',
      attendees: [...new Set(out.attendees.filter(named).map(nick).filter(Boolean))],
      unknown: [...new Set(out.attendees.filter((r) => !isMe(r) && !memberOf(r) && named(r)).map((r) => cut(String(r).trim(), 40)))].slice(0, 8),
      summary: out.summary,
      decisions: out.decisions.slice(0, 15), questions: out.questions.slice(0, 10),
      actions: out.actions.slice(0, 10).map((a) => {
        const words = copied(a.due_text);
        const p = parseThaiDate(words, today);
        // "next month", "soon": no day. The AI's date only for words that pin one day ("the 20th").
        const due = p ? (p.date >= today ? p.date : '') : (pinsDay(words, a.due_date, today) ? a.due_date : '');
        return { title: cut(String(a.title).trim(), 120), owners: [...new Set((a.owners || []).filter(named).map(nick).filter(Boolean))], due };
      }),
    };
    await this.db.kvSet('meeting:' + m.id, m);
    await this.db.log(c.member.nickname, c.chat, 'meeting_read', scrub(`${m.title} (${media || 'text'})`));
    // The decided lines only where every reader may view Decisions: the sender's role, and in the
    // group everyone's there (the same rule as "@Delta decisions" and the AI's knowledge).
    const view = await this.meetingCardView(c);
    const card = F.meetingMessage(m, today, view);
    if (!out.actions.length) return this.reply(c, card);
    // In a group where not everyone may see Meetings (the action lines are the meeting's) or Tasks,
    // the action items get no task cards there: they are made in 1:1 or on the board.
    if (view.hidden || !(await this.groupMay(c, 'tasks'))) {
      return this.reply(c, [card, F.textMsg('To make the action items tasks, use our 1:1 chat or the board (Meetings page).')]);
    }
    // Action items become task cards to confirm, with the usual questions about people and dates.
    // Each task also keeps its action line as the board will show it, so the line counts as made
    // even after the title is changed on the card.
    return this.startDraft(c, out.actions.slice(0, 5).map((a, i) => ({ title: a.title, owners: a.owners, due_text: a.due_text, due_date: a.due_date, stream: '', priority: 'med', meeting: m.id, action: m.actions[i] ? actionLine(m.actions[i]) : '' })), {
      text: '', mentioned: [], members, streams: await this.team.streams(), clarify: '', before: [card], source: text || null,
    });
  }

  /**
   * Save / Cancel on the meeting card. Like every draft card: only in the chat where the card is,
   * and only for a role that may edit Meetings (a tap by anyone else leaves the card as it is).
   */
  async finishMeeting(c, id, save) {
    const m = id ? await this.db.kvGet('meeting:' + id, null) : null;
    if (!m || m.chat !== c.chatId || Date.now() - (m.created || 0) > MEETING_TTL_MS) return this.reply(c, F.textMsg('This meeting card was already saved or cancelled, or it expired (24 h).'));
    if (!canWrite(c.member, `meetings/${m.id}`)) return this.reply(c, F.textMsg(NO_MEETING_EDIT));
    // No day yet (an older card, or a Save tapped anyway): the card asks again; nothing is saved.
    if (save && !isDayKey(m.date)) return this.reply(c, F.meetingMessage(m, this.today(), await this.meetingCardView(c)));
    if (!save) {
      await this.db.kvDel('meeting:' + id);
      return this.reply(c, F.textMsg('Meeting summary cancelled.'));
    }
    const stamp = new Date().toISOString();
    // Each decision also lands on the Decisions page as agreed, only when the saver's role may edit
    // it. Otherwise the lines stay in the meeting ("not recorded yet") for a partner to record.
    const addDecisions = can(c.member, 'decisions', 'edit');
    // Write first, then drop the draft (the ids are the draft's, so a second tap just writes again).
    try {
      await this.store.write({
        op: 'set', path: `meetings/${m.id}`, data: {
          date: m.date, title: m.title, attendees: m.attendees.join(', '),
          notes: [m.summary, ...(m.questions.length ? ['Open questions:', ...m.questions.map((q) => '- ' + q)] : [])].filter(Boolean).join('\n'),
          decisions: m.decisions.join('\n'),
          actions: m.actions.map(actionLine).join('\n'),
          source: 'line', created: stamp, updated: stamp,
        },
      }, { by: c.member.nickname, member: c.member }); // the member: the store checks the role too
      for (const [i, d] of (addDecisions ? m.decisions : []).entries()) {
        await this.store.write({
          op: 'set', path: `decisions/${m.id}-${i}`,
          data: { title: cut(d, 160), area: 'Meeting', status: 'agreed', outcome: `${m.title} · ${m.date}`, owner: '', due: '', meeting: m.id, source: 'line', created: stamp, updated: stamp },
        }, { by: c.member.nickname, member: c.member });
      }
    } catch (err) {
      if (err?.status === 403) return this.reply(c, F.textMsg(NO_MEETING_EDIT));
      console.error('meeting save failed', err?.message || err);
      return this.reply(c, F.textMsg("I couldn't save the meeting just now. Tap Save again in a minute."));
    }
    await this.db.kvDel('meeting:' + id);
    await this.db.log(c.member.nickname, c.chat, 'meeting_saved', scrub(m.title));
    const liffId = this.cfg.board?.liffId;
    return this.reply(c, [
      F.meetingMessage(m, this.today(), { saved: true, ...(await this.meetingCardView(c)), recorded: addDecisions }),
      liffId ? F.textMsg(addDecisions ? 'See it on the board: Meetings and Decisions pages.' : 'See it on the board: Meetings page.', F.quickReply([{ type: 'uri', label: 'Open board', uri: `https://liff.line.me/${liffId}` }])) : null,
    ]);
  }

  /** "When was this meeting?" answered (Today / Yesterday / Pick a day): the same checks as Save. */
  async setMeetingDay(c, id, day) {
    const m = id ? await this.db.kvGet('meeting:' + id, null) : null;
    if (!m || m.chat !== c.chatId || Date.now() - (m.created || 0) > MEETING_TTL_MS) return this.reply(c, F.textMsg('This meeting card was already saved or cancelled, or it expired (24 h).'));
    if (!canWrite(c.member, `meetings/${m.id}`)) return this.reply(c, F.textMsg(NO_MEETING_EDIT));
    const today = this.today();
    if (!isDayKey(day)) return;
    if (day > today) return this.reply(c, F.textMsg('That day is still to come. Pick the day the meeting was held.'));
    m.date = day;
    await this.db.kvSet('meeting:' + m.id, m);
    return this.reply(c, F.meetingMessage(m, today, await this.meetingCardView(c)));
  }

  /**
   * May the meeting card in this chat show the decided lines? { showDecisions, hiddenForGroup }.
   * 1:1: the member's own role. Group: also everyone there (a tutor in the group never gets the
   * lines); `hiddenForGroup` = this member may see them, the group may not, so the card says where to read them.
   */
  async decisionsOnCard(c) {
    const own = can(c.member, 'decisions');
    const all = await this.groupCanSee(c, 'decisions');
    return { showDecisions: all, hiddenForGroup: own && !all };
  }

  /**
   * How the meeting card may look in this chat: the decided lines by decisionsOnCard, and the rest
   * (title, people, summary, action lines, questions) only when everyone here may see Meetings
   * (`hidden`: the page name otherwise, the same rule as the item cards).
   */
  async meetingCardView(c) {
    const hidden = (await this.groupCanSee(c, 'meetings')) ? '' : PAGE_NAMES.meetings;
    return { ...(await this.decisionsOnCard(c)), hidden };
  }

  /**
   * May everyone who reads this chat see `page`? The one rule for what Delta repeats under its own
   * name: 1:1, the member's role; the group, also everyone there (the least access, groupPages).
   */
  async groupCanSee(c, page) {
    return can(c.member, page) && await this.groupMay(c, page);
  }

  /** '' when this chat may see the page of a typed item; else that page's name (its card hides title and words). */
  async itemHidden(c, kind) {
    const page = pageOfPath(`${ITEM_COLL[kind]}/x`);
    return page && !(await this.groupCanSee(c, page)) ? PAGE_NAMES[page] : '';
  }

  /** In the group everyone reads the reply: may everyone there see this page? (1:1: true) */
  async groupMay(c, page) {
    if (c.chat !== 'group') return true;
    return atLeast((await this.groupPages(c.chatId))[page], 'view');
  }
  /** May everyone in this group see `page` (a group post: the least access there)? */
  async groupSees(groupId, page) {
    return atLeast((await this.groupPages(groupId))[page], 'view');
  }
  /** The pages everyone in this group may see (team.groupPages with LINE's head count). */
  async groupPages(groupId, members = null) {
    return this.team.groupPages({ members, groupSize: await this.line.groupSize(groupId) });
  }

  // ======================================================================
  // Classes, decisions and tutor pay (board documents; no AI, no pushes)
  async boardDocs() {
    if (!this.store) return {};
    return (await this.store.snapshot()).docs;
  }
  boardUri() { return this.cfg.board?.liffId ? `https://liff.line.me/${this.cfg.board.liffId}` : ''; }

  /** "classes": the team's next 7 days; "my classes": only the sender's, next 14 days. */
  async classesCard(c, mine) {
    const today = this.today();
    const docs = await this.boardDocs();
    if (mine) {
      const list = upcomingClasses(docs, today, 14, { tutor: c.member.nickname });
      return F.classesMessage(list, today, { title: `${c.member.nickname}'s classes · 14 days`, empty: 'You have no classes in the next 14 days', boardUri: this.boardUri() });
    }
    return F.classesMessage(upcomingClasses(docs, today, 7), today, { boardUri: this.boardUri() });
  }

  /**
   * "pay 10 students 10h 300": the tutor share by the ladder on the board. Private
   * money talk, so only in the 1:1 chat. Never guesses a missing number.
   */
  async payCard(c, { students, hours, price, problem = '' }) {
    if (!can(c.member, 'finance')) return F.textMsg(NO_ACCESS('pay or money'));
    if (c.chat === 'group') return F.textMsg('Pay is private: ask me in our 1:1 chat, e.g. "pay 10 students 10h 300".');
    // Zero, a negative number or part of a student (parsePay): said as it is, never asked as "missing".
    if (problem) return F.textMsg(`${problem} e.g. "pay 10 students 10h 300"`);
    const bands = ladderBands((await this.boardDocs())['settings/pay']);
    if (!bands.length) return F.textMsg('No pay ladder yet. Add the bands your partners agreed on the board (Classes page > Pay ladder), then ask again.');
    const missing = [students == null && 'number of students', hours == null && 'hours', price == null && 'price per student-hour (THB)'].filter(Boolean);
    if (missing.length) return F.textMsg(`I need the ${missing.join(', ')}. e.g. "pay 10 students 10h 300" (students, hours, THB per student-hour).`);
    return F.payMessage({ students, hours, price, result: payout(bands, { students, hours, price }), fmt: thb });
  }

  /** Card with a button that opens the web board inside LINE (LIFF). */
  boardCard() {
    const liffId = this.cfg.board?.liffId;
    if (!liffId) return F.textMsg("The web board isn't switched on yet (the admin sets up LIFF, see README).");
    return F.infoMessage({
      title: 'δelta Edu. board', sub: 'Tasks · Classes · Decisions · Meetings · Timeline', alt: 'Open the δelta Edu. board',
      lines: [`Same data as in LINE: changes on the board are announced here by ${this.name}.`],
      buttons: [{ type: 'uri', label: 'Open board', uri: `https://liff.line.me/${liffId}` }],
    });
  }

  /**
   * The group card for a blocked task: what is in the way, who marked it (when not an owner), and an
   * Unblocked button. Built from the reason as typed; a phone number or email in it is masked when
   * the card is sent to the group (src/line.js), like every group message.
   */
  blockedCard(task, reason, { by = '' } = {}) {
    const owners = ownersOf(task);
    const who = owners.length ? `${owners.join(', ')} ${owners.length > 1 ? 'are' : 'is'} blocked` : 'Blocked';
    const marked = by && !owners.includes(by) ? ` · marked by ${by}` : '';
    const why = String(reason || '').trim();
    return F.resultMessage({
      kind: 'blocked', task, today: this.today(), headline: `${who}${marked} · who can help? 🙋`,
      note: why ? `🚧 ${why}` : 'No reason given yet: what is in the way?',
      noteColor: why ? undefined : '#5F6B5B',
      buttons: [F.postback('Unblocked', `a=tu&t=${task.id}`, `${task.title} unblocked`)],
    });
  }

  // ======================================================================
  // Changes made on the web board: tell people in LINE the same way as chat changes.
  //   new owner      -> private "new task" DM (same once-a-day rule as chat)
  //   marked done    -> ✓ line for the group (rides on the next free reply / 18:00)
  //   marked blocked -> 🚧 card to the group right away
  // Every change also goes to the Log tab (who, what changed), so "why is it blocked?" can be answered:
  // tasks with what changed; meetings, decisions, classes and milestones by title only. Money, pay
  // and notes are never logged.
  async boardChanged({ path, before, after, member }) {
    const [coll, id] = String(path).split('/');
    if (coll !== 'tasks') {
      const doc = after || before;
      const title = doc ? String(doc.title || doc.course || '').trim() : '';
      if (LOGGED[coll] && title) await this.db.log(member.nickname, 'board', 'board_item', logDetail({ coll, op: !after ? 'delete' : before ? 'update' : 'create', title }));
      return;
    }
    if (!after) {
      if (before?.title) await this.db.log(member.nickname, 'board', 'board_delete', logDetail({ title: before.title }));
      return;
    }
    const task = await this.team.task(id);
    if (!task) return;
    const was = before ? ownersOf({ owner: /^unassigned$/i.test(before.owner || '') ? '' : before.owner }) : [];
    const added = ownersOf(task).filter((n) => !was.includes(n));
    await this.db.log(member.nickname, 'board', before ? 'board_update' : 'board_create',
      logDetail(before ? taskChange(before, after) : { title: task.title, owner: ownersOf(task).join(', '), due: task.due }));
    if (added.length && task.status !== 'done') {
      if (/^(no|false|0|off)$/i.test(String(task.notify ?? ''))) {
        // "Notify in LINE: Off" on the board: no new-task DM, and the 08:00 digest won't list it as new either.
        await this.team.updateTask(task.id, (cur) => ({ reminded: added.reduce((r, n) => addToken(r, 'a:' + n), cur.reminded) }));
      } else await this.notifyAssigned([task], member.nickname, { only: added });
    }
    if (task.status === 'done' && before?.status !== 'done') await this.queueNotice(`✓ ${ownersOf(task).join(', ')} · ${task.title}`);
    if (task.status === 'blocked' && before?.status !== 'blocked') {
      const group = await this.db.kvGet('team_group', '');
      if (group && await this.groupSees(group, 'tasks')) await this.line.push(group, this.blockedCard(task, task.blocker, { by: member.nickname }), { essential: true, kind: 'blocked' });
    }
  }

  // ======================================================================
  // Typed answers we asked for (blocker reason, new title, brand)
  /** The typed answer we are waiting for from this person, only in the chat where we asked. */
  async peekAwait(c) {
    const a = await this.db.kvGet('await:' + c.uid, null);
    if (!a) return null;
    if (Date.now() - (a.at || 0) > AWAIT_TTL_MS) { await this.db.kvDel('await:' + c.uid); return null; }
    if (a.chat !== c.chatId) return null; // asked in another chat: leave it for there
    return a;
  }

  async onAwaited(c, text) {
    const a = await this.peekAwait(c);
    await this.db.kvDel('await:' + c.uid);
    const value = String(text).trim();
    if (!a || !value) return;
    if (a.type === 'meeting') return this.processMeeting(c, { text: value });
    if (a.type === 'blocker') {
      const task = await this.team.task(a.taskId);
      if (!task) return this.reply(c, F.textMsg("I can't find that task any more."));
      return this.markBlocked(c, task, value);
    }
    const draft = await this.loadDraft(a.draftId);
    if (!draft) return this.reply(c, F.textMsg('This task card expired or was already confirmed.'));
    const task = draft.tasks[a.i];
    if (!task) return;
    if (a.type === 'draft_title') task.title = cut(value, 120);
    if (a.type === 'draft_stream') task.stream = normBrand(value) || value.slice(0, 40);
    return this.saveDraftAndShow(c, draft);
  }

  // ======================================================================
  // Buttons
  async onPostback(c) {
    const p = new URLSearchParams(c.event.postback?.data || '');
    const params = c.event.postback?.params || {};
    const a = p.get('a');
    if (a === 'kbd') return; // menu bar "New task": it only opens the keyboard
    // "Who are you?" card: tap your own name (same checks as typing "I am …").
    if (a === 'lk') {
      if (c.member) return this.reply(c, F.textMsg(`You're already linked, ${c.member.nickname} 🙂`));
      return this.link(c, (p.get('n') || ''));
    }
    if (!c.member) return this.reply(c, c.chat === 'direct' ? await this.whoAreYou(c.uid) : F.textMsg(`We haven't met yet. Open a 1:1 chat with me to link your account first.`));
    if (c.chat === 'group' && !c.isTeamGroup) return;

    // ---- meeting card buttons ----
    if (a === 'mok' || a === 'mx') return this.finishMeeting(c, p.get('m'), a === 'mok');
    if (a === 'mdy' || a === 'mdp') return this.setMeetingDay(c, p.get('m'), a === 'mdy' ? p.get('v') : params.date);

    // ---- meeting / class / decision / milestone / note to confirm ----
    if (['iok', 'ix', 'idt', 'ids', 'itm', 'its', 'int', 'ibr', 'ipp', 'ips', 'ipa'].includes(a)) return this.onItemPostback(c, a, p, params);

    // ---- task buttons in a group where not everyone may see Tasks: nothing about the task there ----
    if (c.chat === 'group' && (a === 'uy' || a === 'pick' || p.get('t') || (a?.startsWith('d') && p.get('d'))) && !(await this.groupMay(c, 'tasks'))) {
      return this.reply(c, F.textMsg(PRIVATE_HERE('Tasks')));
    }

    // ---- "Mark X (Pure) done?" Yes / Cancel ----
    if (a === 'uy' || a === 'un') {
      const u = p.get('u') ? await this.db.kvGet('upd:' + p.get('u'), null) : null;
      if (!u || u.chat !== c.chatId || Date.now() - (u.at || 0) > DRAFT_TTL_MS) return this.reply(c, F.textMsg('This question was already answered, or it expired (24 h).'));
      const target = await this.team.task(u.taskId);
      // Only someone who may change the task (or, to cancel, the person who asked) answers the card;
      // a tap by anyone else leaves it for them.
      const allowed = !target || await this.canEdit(c, target) || (a === 'un' && u.by === c.member.nickname);
      if (!allowed) return this.reply(c, F.textMsg(can(c.member, 'tasks', 'edit') ? `${NOT_YOURS} The card is still there for ${u.by}.` : NO_TASK_EDIT));
      await this.db.kvDel('upd:' + p.get('u'));
      if (a === 'un') return this.reply(c, F.textMsg('OK, nothing changed.'));
      if (!target) return this.reply(c, F.textMsg("I can't find this task any more (maybe deleted in the Sheet)."));
      return this.applyUpdate(c, target, u.action, { text: u.text, aiDate: u.aiDate, reason: u.reason, people: u.people });
    }

    // ---- draft buttons ----
    if (a?.startsWith('d') && p.get('d')) {
      const draft = await this.loadDraft(p.get('d'));
      if (!draft || draft.chat !== c.chatId) return this.reply(c, F.textMsg('This card was already confirmed or cancelled, or it expired (24 h).'));
      // Same rule as the meeting / class cards: every button needs the role, not only Confirm.
      if (!can(c.member, 'tasks', 'edit')) return this.reply(c, F.textMsg(NO_TASK_EDIT));
      const i = Number(p.get('i') || 0);
      const task = draft.tasks[i];
      const today = this.today();
      switch (a) {
        case 'dok': return this.confirmDraft(c, draft);
        case 'dx':
          await this.db.kvDel('draft:' + draft.id);
          return this.reply(c, F.textMsg('Cancelled.'));
        case 'ddt':
          if (!task || !isDayKey(params.date)) return;
          if (params.date < today) return this.reply(c, F.textMsg('That day has passed.'));
          task.due = params.date;
          return this.saveDraftAndShow(c, draft);
        case 'dsd':
          if (!task || !isDayKey(p.get('v'))) return;
          task.due = p.get('v');
          return this.saveDraftAndShow(c, draft);
        case 'dnd':
          if (!task) return;
          task.due = '';
          task.noDue = true;
          return this.saveDraftAndShow(c, draft);
        case 'dow':
          return this.reply(c, this.ownerPicker(draft, i, await this.team.members()));
        case 'dso': {
          if (!task) return;
          const n = (p.get('n') || '');
          const m = await this.team.memberByName(n);
          if (!m) return;
          task.owners = task.owners.includes(m.nickname) ? task.owners.filter((x) => x !== m.nickname) : [...task.owners, m.nickname];
          await this.db.kvSet('draft:' + draft.id, draft);
          return this.reply(c, [F.draftMessage(draft, today), this.ownerPicker(draft, i, await this.team.members(), `Now on it: ${task.owners.join(', ') || '-'} (tap to add / remove)`)]);
        }
        case 'dti':
          await this.db.kvSet('await:' + c.uid, { type: 'draft_title', draftId: draft.id, i, chat: c.chatId, at: Date.now() });
          return this.reply(c, F.textMsg('Type the new title.'));
        case 'dst':
          return this.reply(c, F.textMsg('Which brand?', F.quickReply([
            ...BRANDS.map((s) => F.postback({ Uni: 'Uni (δelta Edu.)', LITE: 'LITE', Both: 'Both' }[s], `a=dss&d=${draft.id}&i=${i}&v=${encodeURIComponent(s)}`, s)),
            F.postback('Type my own', `a=dsw&d=${draft.id}&i=${i}`),
          ])));
        case 'dss':
          if (!task) return;
          task.stream = p.get('v') || DEFAULT_BRAND;
          return this.saveDraftAndShow(c, draft);
        case 'dsw':
          await this.db.kvSet('await:' + c.uid, { type: 'draft_stream', draftId: draft.id, i, chat: c.chatId, at: Date.now() });
          return this.reply(c, F.textMsg('Type the tag (e.g. Uni, LITE, Both).'));
        default: return;
      }
    }

    // ---- task buttons ----
    const task = p.get('t') ? await this.team.task(p.get('t')) : null;
    if (p.get('t') && !task) return this.reply(c, F.textMsg("I can't find this task any more (maybe deleted in the Sheet)."));
    switch (a) {
      case 'td': return this.applyUpdate(c, task, 'done');
      case 'tp':
        if (!isDayKey(params.date)) return;
        if (!await this.canEdit(c, task)) return this.reply(c, F.textMsg("This isn't your task."));
        return this.postpone(c, task, params.date);
      case 'tps':
        if (!isDayKey(p.get('v')) || !await this.canEdit(c, task)) return;
        return this.postpone(c, task, p.get('v'));
      case 'tb':
        if (!await this.canEdit(c, task)) return this.reply(c, F.textMsg("This isn't your task."));
        return this.askBlocker(c, task);
      case 'tbr':
        if (!await this.canEdit(c, task)) return;
        await this.db.kvDel('await:' + c.uid);
        return this.markBlocked(c, task, (p.get('r') || 'Blocked'));
      case 'tu': return this.applyUpdate(c, task, 'unblock');
      case 'pick': {
        const pending = await this.db.kvGet('pendingtext:' + c.uid, null);
        await this.db.kvDel('pendingtext:' + c.uid);
        const opts = { text: pending?.text || '', people: pending?.people || [], aiDate: pending?.aiDate || '', reason: pending?.reason || '', offer: pending?.offer || null };
        const x = UPDATE_ACTIONS[p.get('x')];
        if (!x) return;
        // Their own task: the tap is the yes. Someone else's: the confirm card first (as when typed).
        if (ownersOf(task).includes(c.member.nickname)) return this.applyUpdate(c, task, x, opts);
        if (!await this.canEdit(c, task)) return this.reply(c, F.textMsg(can(c.member, 'tasks', 'edit') ? NOT_YOURS : NO_TASK_EDIT));
        return this.confirmUpdate(c, task, x, opts);
      }
      default: return;
    }
  }

  // ======================================================================
  // Group ✓ lines: sent with the next free reply in the group, or once in the evening.
  async queueNotice(line) {
    await this.db.kvUpdate('group_notices', (list) => [...(list || []), line].slice(-30), []);
  }
  /** The queued ✓ lines, for `groupId`: they name tasks, so only when everyone there may see Tasks (else they wait). */
  async takeNotices(groupId = '') {
    const list = await this.db.kvGet('group_notices', []);
    if (!list?.length) return '';
    if (groupId && !(await this.groupSees(groupId, 'tasks'))) return '';
    await this.db.kvDel('group_notices');
    return list.join('\n');
  }
}

// ---- helpers ---------------------------------------------------------------
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Text that starts with "@Delta" typed by hand (no LINE mention picked). The "@" is required:
 * "Delta is a nice name" is not a call. Not followed by a letter or digit ("@Deltas"), but
 * "@Delta, team" and Thai right after the name are fine.
 */
export const typedMention = (botName) => new RegExp(`^\\s*@${escapeRe(botName)}(?![A-Za-z0-9_])`, 'i');

/** Remove the bot's @mention; turn teammates' @DisplayName into their nickname. */
export function stripMentions(text, mentionees, botName, nickByUid = {}) {
  let s = String(text);
  const spans = [...mentionees].sort((a, b) => b.index - a.index);
  for (const m of spans) {
    const repl = m.isSelf ? '' : nickByUid[m.userId] ? `@${nickByUid[m.userId]}` : s.slice(m.index, m.index + m.length);
    s = s.slice(0, m.index) + repl + s.slice(m.index + m.length);
  }
  // Only a typed "@Delta" is cut: after a real mention, "Delta Edu LITE price?" keeps its first word.
  s = s.replace(typedMention(botName), '');
  // "@Delta, team" / "@Delta: my tasks": what is left starts with the command, not with ", ".
  return s.replace(/^[\s,:;.!\-–—]+/, '').trim();
}

// A person the message rules out: "not / but not / without / except / no / other than Best",
// "Best not there / wasn't there / can't come / is out / absent", Thai "ยกเว้น Best", "Best ไม่มา".
const NOT_BEFORE = String.raw`(?:(?<![\p{L}\p{M}\d])(?:not|without|except(?:\s+for)?|excluding|minus|other\s+than|apart\s+from|no)\s+@?|ยกเว้น\s*@?|ไม่เอา\s*@?)`;
const NOT_AFTER = String.raw`(?:\s*(?:is|was|['’]s)?\s*(?:not\s+(?:there|here|in\s+it|coming|joining)|(?:was|is)n['’]t\s+(?:there|here|coming|joining)|absent|away|out|missed\s+it|(?:(?:couldn|can|didn|wouldn)['’]t|(?:could|can|did|would)\s+not)\s+(?:come|make\s+it|join|attend)|cannot\s+(?:come|make\s+it|join|attend))(?![\p{L}\p{M}])|\s*(?:ไม่มา|ไม่ได้มา|ไม่อยู่|ไม่ว่าง|ไม่ได้เข้า|ไม่เข้า))`;
/**
 * The message with every person it rules out blanked (same length): "with Kiak but not Best" ->
 * "with Kiak but        ". Also "not me" / "without us" (then the sender is not in it either).
 */
export function unsaidPeople(text, members = []) {
  let s = String(text ?? '');
  const names = [...new Set(members.flatMap((m) => [m.nickname, ...(m.aliases || [])]).map((n) => String(n || '').trim()).filter(Boolean)), 'me', 'myself', 'us'];
  for (const n of names) {
    const e = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${NOT_BEFORE}${e}(?![\\p{L}\\p{M}\\d])|(?<![\\p{L}\\p{M}\\d])${e}${NOT_AFTER}`, 'giu');
    s = s.replace(re, (x) => ' '.repeat(x.length));
  }
  return s;
}

/**
 * Does the message put the sender in it: me / I / us / we / myself / our / my / let's, or Thai
 * ผม / ฉัน / เรา (whole words)? "a meeting for Kiak" does not: "@me" from the AI is dropped then.
 * "I" right after a capitalised word is a course number ("Thermo I"), not the sender.
 */
export function saysSelf(text) {
  const s = String(text ?? '');
  for (const m of s.matchAll(/(?<![\p{L}\p{M}\d'’])(?:me|us|we|we['’](?:re|ll)|myself|our|ours|ourselves|my|mine|let['’]?s)(?![\p{L}\p{M}\d])/giu)) {
    // "US" (the country) is never "us"; "Us" only where a sentence starts.
    if (m[0] === 'US' || (m[0] === 'Us' && !/(?:^|[.!?:])\s*$/.test(s.slice(0, m.index)))) continue;
    return true;
  }
  if (/ผม|ฉัน|เรา/.test(s)) return true;
  for (const m of s.matchAll(/(?<![\p{L}\p{M}\d])[Ii](?:['’](?:m|ll|d|ve))?(?![\p{L}\p{M}\d])/gu)) {
    if (!/\p{Lu}[\p{L}\p{M}]*\s+$/u.test(s.slice(0, m.index))) return true;
  }
  return false;
}

export function addToken(list, token) {
  const set = new Set(String(list || '').split(',').map((x) => x.trim()).filter(Boolean));
  set.add(token);
  return [...set].join(',');
}
export const hasToken = (list, token) => String(list || '').split(',').map((x) => x.trim()).includes(token);

export { mentionText };

function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
