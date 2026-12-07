// commands/iq.js
//   .iq                   -> a new short "Mentalist"-style story + question
//   .iq answer <guess>    -> checks your guess against that story
// AI-generated and counts toward the chat's daily AI limit (same as .ai).
// lib/iqGame.js picks a fresh theme every time and remembers the last
// few used in this chat, so you won't get the same kind of puzzle twice
// in a row - it keeps reshuffling.
const ui = require('../lib/ui');
const { askAI, AIProviderError } = require('../lib/aiProvider');
const rateLimiter = require('../lib/rateLimiter');
const iqGame = require('../lib/iqGame');

const TITLE = '🧠 IQ TEST';

const GRADER_SYSTEM =
  "You grade one answer to a comprehension puzzle. Judge the PLAYER'S ANSWER against the expected " +
  'answer and reasoning - accept it if it captures the same idea, even in different words; a close, ' +
  'partial read deserves partial credit, not a flat reject. Reply with 2-4 short lines: start with ' +
  '"Correct ✅", "Close ⚠️" or "Not quite ❌", then 1-2 sentences giving the actual answer and pointing ' +
  'at the exact detail in the story that gives it away. Plain text, no markdown.';

async function withLimitAndErrors(ctx, reply, run) {
  const limit = rateLimiter.checkLimit(ctx.chatId);
  if (!limit.allowed) {
    return reply(ui.notice('⏳', 'LIMIT REACHED', `Daily AI limit hit (${limit.limit}/day for this chat).\nTry again tomorrow 🌙`));
  }
  try {
    return await run();
  } catch (err) {
    ctx.logger.error({ err: err.message }, 'iq command failed');
    return reply(ui.error(err instanceof AIProviderError ? err.userMessage : 'Something went wrong. Please try again later.'));
  }
}

module.exports = {
  name: 'iq',
  aliases: ['iqtest'],
  description: 'A short story + question that rewards reading closely',
  usage: '[answer <guess>]',
  emoji: '🧠',
  category: 'games',
  ownerOnly: false,
  async execute(sock, msg, args, ctx) {
    const reply = (text) => ctx.safeSend(sock, ctx.chatId, { text }, { quoted: msg });

    if ((args[0] || '').toLowerCase() === 'answer') {
      const guess = args.slice(1).join(' ').trim();
      if (!guess) return reply(ui.usage('iq', 'answer <guess>', 'Give your answer to the current puzzle'));

      const puzzle = iqGame.current(ctx.chatId);
      if (!puzzle) {
        return reply(ui.box(TITLE, ['No puzzle is active here.', `Start one with ${ctx.config.prefix}iq`]));
      }

      return withLimitAndErrors(ctx, reply, async () => {
        sock.sendPresenceUpdate('composing', ctx.chatId).catch(() => {});
        const verdict = await askAI(
          `Story: ${puzzle.story}\n` +
            `Question: ${puzzle.question}\n` +
            `Expected answer: ${puzzle.answer}\n` +
            `Why: ${puzzle.explanation}\n` +
            `Player's answer: ${guess}`,
          { system: GRADER_SYSTEM, maxTokens: 300 }
        );
        rateLimiter.recordUsage(ctx.chatId);
        iqGame.clear(ctx.chatId); // one guess per puzzle, then a fresh one with .iq
        return reply(ui.box(TITLE, [verdict]));
      });
    }

    return withLimitAndErrors(ctx, reply, async () => {
      sock.sendPresenceUpdate('composing', ctx.chatId).catch(() => {});
      const puzzle = await iqGame.newPuzzle(ctx.chatId);
      rateLimiter.recordUsage(ctx.chatId);
      if (!puzzle) {
        return reply(ui.error("Couldn't generate a puzzle right now. Please try again."));
      }
      return reply(
        ui.box(TITLE, [
          puzzle.story,
          '',
          `❓ ${puzzle.question}`,
          '',
          `Reply with ${ctx.config.prefix}iq answer <your guess>`,
        ])
      );
    });
  },
};
