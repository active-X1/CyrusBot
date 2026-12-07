// commands/pytest.js
//   .pytest                -> a new beginner/intermediate Python question
//   .pytest hint           -> reveal the hint for the current question
//   .pytest answer <text>  -> checks your answer against it
// AI-generated and counts toward the chat's daily AI limit (same as .ai).
// lib/pyTestGame.js picks a fresh topic every time and remembers the last
// few used in this chat, so questions keep reshuffling instead of
// repeating the same topic back to back.
const ui = require('../lib/ui');
const { askAI, AIProviderError } = require('../lib/aiProvider');
const rateLimiter = require('../lib/rateLimiter');
const pyTestGame = require('../lib/pyTestGame');

const TITLE = '🐍 PYTEST';

const GRADER_SYSTEM =
  "You grade one answer to a beginner/intermediate Python quiz question. Judge the PLAYER'S ANSWER " +
  'against the expected answer and reasoning - accept it if it is functionally the same (e.g. an ' +
  'equivalent fixed line of code, or the same bug described in different words), not just an exact ' +
  'string match. Reply with 2-4 short lines: start with "Correct ✅", "Close ⚠️" or "Not quite ❌", then ' +
  '1-2 sentences giving the actual answer and a one-line reason why. Wrap any code in a fenced block ' +
  'using three backticks on their own lines. Plain text otherwise, no markdown tables.';

async function withLimitAndErrors(ctx, reply, run) {
  const limit = rateLimiter.checkLimit(ctx.chatId);
  if (!limit.allowed) {
    return reply(ui.notice('⏳', 'LIMIT REACHED', `Daily AI limit hit (${limit.limit}/day for this chat).\nTry again tomorrow 🌙`));
  }
  try {
    return await run();
  } catch (err) {
    ctx.logger.error({ err: err.message }, 'pytest command failed');
    return reply(ui.error(err instanceof AIProviderError ? err.userMessage : 'Something went wrong. Please try again later.'));
  }
}

module.exports = {
  name: 'pytest',
  aliases: ['pyquiz'],
  description: 'A random beginner/intermediate Python question, with a hint',
  usage: '[hint | answer <text>]',
  emoji: '🐍',
  category: 'ai',
  ownerOnly: false,
  async execute(sock, msg, args, ctx) {
    const reply = (text) => ctx.safeSend(sock, ctx.chatId, { text }, { quoted: msg });
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'hint') {
      const quiz = pyTestGame.current(ctx.chatId);
      if (!quiz) return reply(ui.box(TITLE, ['No question is active here.', `Start one with ${ctx.config.prefix}pytest`]));
      return reply(ui.box(TITLE, [`💡 ${quiz.hint}`]));
    }

    if (sub === 'answer') {
      const guess = args.slice(1).join(' ').trim();
      if (!guess) return reply(ui.usage('pytest', 'answer <your answer>', 'Give your answer to the current question'));

      const quiz = pyTestGame.current(ctx.chatId);
      if (!quiz) {
        return reply(ui.box(TITLE, ['No question is active here.', `Start one with ${ctx.config.prefix}pytest`]));
      }

      return withLimitAndErrors(ctx, reply, async () => {
        sock.sendPresenceUpdate('composing', ctx.chatId).catch(() => {});
        const verdict = await askAI(
          `Question: ${quiz.question}\n` +
            `Expected answer: ${quiz.answer}\n` +
            `Why: ${quiz.explanation}\n` +
            `Player's answer: ${guess}`,
          { system: GRADER_SYSTEM, maxTokens: 350 }
        );
        rateLimiter.recordUsage(ctx.chatId);
        pyTestGame.clear(ctx.chatId); // one go per question, then a fresh one with .pytest
        return reply(ui.box(TITLE, [verdict]));
      });
    }

    return withLimitAndErrors(ctx, reply, async () => {
      sock.sendPresenceUpdate('composing', ctx.chatId).catch(() => {});
      const quiz = await pyTestGame.newQuiz(ctx.chatId);
      rateLimiter.recordUsage(ctx.chatId);
      if (!quiz) {
        return reply(ui.error("Couldn't generate a question right now. Please try again."));
      }
      return reply(
        ui.box(TITLE, [
          quiz.question,
          '',
          `Reply with ${ctx.config.prefix}pytest hint for a hint,`,
          `or ${ctx.config.prefix}pytest answer <your answer>`,
        ])
      );
    });
  },
};
