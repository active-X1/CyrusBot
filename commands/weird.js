// commands/weird.js
//   .weird "I like you" "I don't" "I think I do" "I love you"
//   .weird 1 - 20        -> types 1, then edits itself up through 20
//   .weird a - z         -> same, but walks a letter range instead
//
// Deletes your trigger message, sends the first item, then "composing…"
// + edits its own message through the rest of the sequence - so it
// looks like one message is being typed, deleted and retyped on its
// own, landing on each value in turn.
//
// Quoted phrases are read straight from the raw message text (not the
// pre-split `args`, which would mangle multi-word quotes), so any
// number of "phrase" "phrase" "phrase" works, in the order given.

const ui = require('../lib/ui');
const { extractText, matchPrefix } = require('../lib/helpers');

const MAX_STEPS = 40; // safety cap for number/letter ranges so ".weird 1 - 99999" can't flood the chat
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Everything the user typed after ".weird " (or the alias), with quoting intact. */
function rawArgsText(msg, ctx) {
  const fullText = extractText(msg);
  const match = matchPrefix(fullText, ctx.config.prefixes);
  if (!match) return '';
  return match.rest.replace(/^\S+\s*/, ''); // drop the command word itself
}

/**
 * Turns raw text into the list of values to cycle through, or null if it
 * doesn't match either accepted form.
 *   - Two or more "quoted phrases"
 *   - A single "<number> - <number>" or "<letter> - <letter>" range
 */
function parseSequence(raw) {
  const text = raw.trim();
  if (!text) return null;

  const quotes = [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean);
  if (quotes.length >= 2) return quotes.slice(0, 20);

  const rangeMatch = text.match(/^([A-Za-z]|\d+)\s*-\s*([A-Za-z]|\d+)$/);
  if (!rangeMatch) return null;
  const [, a, b] = rangeMatch;

  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const start = parseInt(a, 10);
    const end = parseInt(b, 10);
    const dir = end >= start ? 1 : -1;
    const count = Math.min(MAX_STEPS, Math.abs(end - start) + 1);
    const values = [];
    for (let i = 0, n = start; i < count; i++, n += dir) values.push(String(n));
    return values;
  }

  if (/^[A-Za-z]$/.test(a) && /^[A-Za-z]$/.test(b)) {
    const upperCase = a === a.toUpperCase();
    const startCode = a.toUpperCase().charCodeAt(0);
    const endCode = b.toUpperCase().charCodeAt(0);
    const dir = endCode >= startCode ? 1 : -1;
    const count = Math.min(MAX_STEPS, Math.abs(endCode - startCode) + 1);
    const values = [];
    for (let i = 0, c = startCode; i < count; i++, c += dir) {
      const letter = String.fromCharCode(c);
      values.push(upperCase ? letter : letter.toLowerCase());
    }
    return values;
  }

  return null;
}

const TYPE_DELAY_MS = 700; // brief "composing..." before each send/edit
const STEP_DELAY_MS = 1000; // ~1s between edits, so each value is readable

async function playSequence(sock, chatId, values) {
  await sock.sendPresenceUpdate('composing', chatId).catch(() => {});
  await delay(TYPE_DELAY_MS);
  const first = await sock.sendMessage(chatId, { text: values[0] });
  let key = first?.key;

  for (let i = 1; i < values.length; i++) {
    await sock.sendPresenceUpdate('composing', chatId).catch(() => {});
    await delay(STEP_DELAY_MS);

    if (!key) {
      // Shouldn't normally happen, but never let a missing key stall the sequence.
      const sent = await sock.sendMessage(chatId, { text: values[i] });
      key = sent?.key;
      continue;
    }
    const edited = await sock.sendMessage(chatId, { text: values[i], edit: key });
    if (edited?.key) key = edited.key;
  }
}

module.exports = {
  name: 'weird',
  aliases: [],
  description: 'A message that edits itself through a sequence of lines',
  usage: '"a" "b" "c"  |  1 - 20  |  a - z',
  emoji: '🌀',
  category: 'utility',
  ownerOnly: false,
  async execute(sock, msg, args, ctx) {
    const reply = (text) => ctx.safeSend(sock, ctx.chatId, { text }, { quoted: msg });

    const values = parseSequence(rawArgsText(msg, ctx));
    if (!values || values.length < 2) {
      return reply(
        ui.usage(
          'weird',
          '"a" "b" "c"  |  1 - 20  |  a - z',
          'Give 2+ "quoted phrases", or a number/letter range to cycle through'
        )
      );
    }

    // Best-effort: remove the trigger message so the sequence looks like
    // it appeared on its own. This only works for your own message (or
    // in a group where the bot is admin) - silently skipped otherwise.
    try {
      await sock.sendMessage(ctx.chatId, { delete: msg.key });
    } catch (err) {
      ctx.logger.warn({ err: err.message }, "weird: couldn't delete the trigger message");
    }

    try {
      await playSequence(sock, ctx.chatId, values);
    } catch (err) {
      ctx.logger.error({ err: err.message }, 'weird command failed mid-sequence');
    }
  },
};
