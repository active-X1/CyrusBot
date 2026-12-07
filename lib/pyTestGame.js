// lib/pyTestGame.js
//
// Backs .pytest - a random beginner-to-intermediate Python question,
// with a hint available on request. Sometimes a plain concept question,
// sometimes a short snippet with a deliberate bug or a non-obvious
// output to spot. Nothing advanced (no decorators internals,
// metaclasses, async, numpy/pandas, etc).
//
// Same shape as lib/iqGame.js: one question "in play" per chat, and the
// last few TOPICS used per chat are remembered so .pytest keeps
// reshuffling instead of repeating the same kind of question back to back.

const { askAI } = require('./aiProvider');

const TOPICS = [
  'variables, assignment, and basic data types (int, float, str, bool)',
  'string methods and f-strings',
  'lists: indexing, slicing, and common methods like append/sort',
  "dictionaries: keys, values, and .get()",
  'for loops and while loops',
  'the range() and enumerate() built-ins',
  'if/elif/else conditionals',
  'functions, parameters, and default arguments',
  'the classic mutable-default-argument pitfall (def f(x=[]):)',
  'tuples vs lists and when each is the right choice',
  'basic exception handling with try/except',
  'simple recursion (factorial or fibonacci style)',
  'local vs global variable scope',
  'list comprehensions',
  'a short snippet with an off-by-one or indentation mistake to spot',
  'truthy/falsy values and == vs is mistakes',
];

const RECENT_LIMIT = 3;
const QUIZ_TTL_MS = 60 * 60 * 1000; // an hour

const recentTopicsByChat = new Map(); // chatId -> [topic, ...] (most recent first)
const activeQuizByChat = new Map(); // chatId -> { question, hint, answer, explanation, topic, ts }

function pickTopic(chatId) {
  const recent = recentTopicsByChat.get(chatId) || [];
  const pool = TOPICS.filter((t) => !recent.includes(t));
  const choices = pool.length ? pool : TOPICS;
  const topic = choices[Math.floor(Math.random() * choices.length)];

  recentTopicsByChat.set(chatId, [topic, ...recent].slice(0, RECENT_LIMIT));
  return topic;
}

function extractJson(raw) {
  const text = String(raw || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function isValidQuiz(data) {
  return Boolean(
    data &&
      typeof data.question === 'string' && data.question.trim() &&
      typeof data.hint === 'string' && data.hint.trim() &&
      typeof data.answer === 'string' && data.answer.trim() &&
      typeof data.explanation === 'string' && data.explanation.trim()
  );
}

const SYSTEM_PROMPT =
  'You write short Python quiz questions for a WhatsApp bot, strictly for someone at a BEGINNER to ' +
  'INTERMEDIATE level - never advanced (no decorators internals, metaclasses, async/threading, ' +
  'numpy/pandas, or anything needing packages beyond the standard library basics). ' +
  'Sometimes ask a short conceptual question. Other times show a SHORT Python snippet (5-12 lines) ' +
  "with one deliberate bug, or whose output isn't obvious, and ask what it prints, what's wrong, or " +
  'how to fix it - wrap any code in a fenced block using three backticks on their own lines. ' +
  'Always include exactly one hint: something that nudges the player toward the answer without ' +
  'giving it away outright. ' +
  'Reply with ONLY a single JSON object - no markdown, no code fences around the JSON itself, no ' +
  'commentary - in exactly this shape: {"question":"...","hint":"...","answer":"...","explanation":"..."} ' +
  '"question" may itself contain a fenced code block. "answer" is the short correct answer (an output ' +
  'value, the name of the bug, or the fixed line). "explanation" is 1-3 sentences on why.';

/**
 * Generate a new question for this chat (replaces any question already
 * in play there) and store it so .pytest answer/hint can use it later.
 * @returns {Promise<{ question: string } | null>}
 */
async function newQuiz(chatId) {
  const topic = pickTopic(chatId);
  let data = null;

  for (let attempt = 0; attempt < 2 && !data; attempt++) {
    const raw = await askAI(`Write one quiz question. Focus it on: ${topic}.`, {
      system: SYSTEM_PROMPT,
      maxTokens: 650, // a bit more room than .iq - code snippets eat tokens fast
    });
    const parsed = extractJson(raw);
    if (isValidQuiz(parsed)) data = parsed;
  }

  if (!data) return null;

  const quiz = {
    question: data.question.trim(),
    hint: data.hint.trim(),
    answer: data.answer.trim(),
    explanation: data.explanation.trim(),
    topic,
    ts: Date.now(),
  };
  activeQuizByChat.set(chatId, quiz);
  return { question: quiz.question };
}

/** The question currently in play for this chat, or null if there isn't one (or it expired). */
function current(chatId) {
  const quiz = activeQuizByChat.get(chatId);
  if (!quiz) return null;
  if (Date.now() - quiz.ts > QUIZ_TTL_MS) {
    activeQuizByChat.delete(chatId);
    return null;
  }
  return quiz;
}

function clear(chatId) {
  activeQuizByChat.delete(chatId);
}

module.exports = { newQuiz, current, clear };
