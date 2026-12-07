// lib/iqGame.js
//
// Backs .iq - an AI-written "Mentalist"-style puzzle: a short story that
// reads like a normal anecdote but hides one small, specific detail a
// careless reader would skim right past, followed by a question that
// can only be answered by someone who actually read closely and reasoned
// about it.
//
// Each chat has at most one puzzle "in play" (asking for a new one just
// replaces it). We also remember the last few THEMES used per chat, so
// .iq keeps reshuffling - you won't get the same kind of story twice in
// a row, or get the one you just had back after a single detour.

const { askAI } = require('./aiProvider');

const THEMES = [
  "a workplace alibi with a timeline that almost but doesn't quite line up",
  'a misdirected text message that reveals more than the sender meant to say',
  "a dinner party where one guest's story about their evening has a small hole in it",
  "a missing family heirloom and three relatives' conflicting accounts",
  'a witness statement that contradicts one small piece of physical evidence',
  'a smooth pitch from a stranger that has one subtle inconsistency',
  'two siblings arguing over an inheritance, each leaving out one detail',
  "a detective noticing a suspect's body language doesn't match their words",
  'a customer complaint where the "victim" is quietly at fault',
  'an office email trail that quietly points to who really leaked the memo',
  'a road-trip story where someone is clearly lying about where they really were',
  "a birthday gift that accidentally reveals a secret the giver didn't mean to share",
  'a job interview answer that reveals more about the candidate than intended',
  "an apology that doesn't actually match what the person is supposed to be sorry for",
  "a lost-and-found report where the 'finder' knows a detail they shouldn't",
];

const RECENT_LIMIT = 3; // how many past themes to avoid repeating
const PUZZLE_TTL_MS = 60 * 60 * 1000; // an hour - long enough to think it over

const recentThemesByChat = new Map(); // chatId -> [theme, theme, ...] (most recent first)
const activePuzzleByChat = new Map(); // chatId -> { story, question, answer, explanation, theme, ts }

function pickTheme(chatId) {
  const recent = recentThemesByChat.get(chatId) || [];
  const pool = THEMES.filter((t) => !recent.includes(t));
  const choices = pool.length ? pool : THEMES; // every theme was "recent" - fall back to the full set
  const theme = choices[Math.floor(Math.random() * choices.length)];

  recentThemesByChat.set(chatId, [theme, ...recent].slice(0, RECENT_LIMIT));
  return theme;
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

function isValidPuzzle(data) {
  return Boolean(
    data &&
      typeof data.story === 'string' && data.story.trim() &&
      typeof data.question === 'string' && data.question.trim() &&
      typeof data.answer === 'string' && data.answer.trim() &&
      typeof data.explanation === 'string' && data.explanation.trim()
  );
}

const SYSTEM_PROMPT =
  'You write short "Mentalist"-style comprehension puzzles for a WhatsApp game. ' +
  'Write a short story (90-160 words) that reads like a normal, natural anecdote but hides one ' +
  'small, specific, inferable detail that a careless reader would miss - never state the twist ' +
  'outright, and never explain it inside the story. ' +
  'Then write ONE question whose answer is fully pinned down by the story once you catch that ' +
  'detail - there must be exactly one correct answer, derivable from what is actually written, ' +
  'with nothing left for the reader to guess or speculate beyond it. ' +
  'Before finalizing, check that the QUESTION and the hidden detail match exactly: if the detail ' +
  "you hid only proves that someone is LYING about something, the question must ask what that lie " +
  "reveals or contradicts (e.g. \"what does this prove about X's claim?\") - never ask something " +
  "broader the story can't actually settle (e.g. never ask where someone really was, what they " +
  'were really doing, or why, unless the story gives you enough to answer that exact thing and ' +
  'nothing else is left open). The question must be answerable correctly and completely by someone ' +
  'who read closely, and anyone who answers it should feel the matter is fully closed, not still ' +
  'wondering about something the puzzle never answers. Keep everything in plain, natural English. ' +
  'Reply with ONLY a single JSON object - no markdown, no code fences, no commentary - in exactly ' +
  'this shape: {"story":"...","question":"...","answer":"...","explanation":"..."} ' +
  '"answer" is the short correct answer (a few words). "explanation" is 1-2 sentences pointing out ' +
  'the exact detail in the story that gives it away.';

/**
 * Generate a new puzzle for this chat (replaces any puzzle already in
 * play there) and store it so .iq answer can grade against it later.
 * @returns {Promise<{ story: string, question: string } | null>}
 */
async function newPuzzle(chatId) {
  const theme = pickTheme(chatId);
  let data = null;

  // One retry: small/free models occasionally wrap the JSON in extra
  // prose despite instructions, or hand back something unparsable.
  for (let attempt = 0; attempt < 2 && !data; attempt++) {
    const raw = await askAI(`Write one puzzle. Build the story around: ${theme}.`, {
      system: SYSTEM_PROMPT,
      maxTokens: 600,
    });
    const parsed = extractJson(raw);
    if (isValidPuzzle(parsed)) data = parsed;
  }

  if (!data) return null;

  const puzzle = {
    story: data.story.trim(),
    question: data.question.trim(),
    answer: data.answer.trim(),
    explanation: data.explanation.trim(),
    theme,
    ts: Date.now(),
  };
  activePuzzleByChat.set(chatId, puzzle);
  return { story: puzzle.story, question: puzzle.question };
}

/** The puzzle currently in play for this chat, or null if there isn't one (or it expired). */
function current(chatId) {
  const puzzle = activePuzzleByChat.get(chatId);
  if (!puzzle) return null;
  if (Date.now() - puzzle.ts > PUZZLE_TTL_MS) {
    activePuzzleByChat.delete(chatId);
    return null;
  }
  return puzzle;
}

function clear(chatId) {
  activePuzzleByChat.delete(chatId);
}

module.exports = { newPuzzle, current, clear };
