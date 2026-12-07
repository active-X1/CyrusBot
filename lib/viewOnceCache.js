// lib/viewOnceCache.js
//
// WhatsApp changed how view-once media is served: the media now gets
// revoked from WhatsApp's servers almost as soon as it's opened on a
// phone - sometimes before a reply to it even reaches the bot. That's
// why .view started showing "expired" even when you replied within a
// few seconds: by the time it tried to download, WhatsApp had already
// pulled it.
//
// Fix: don't wait for the reply. The moment a view-once message
// arrives, grab and decrypt its media and hold it here for a while.
// commands/view.js checks this cache first and only falls back to a
// live re-download if nothing was captured.
//
// Same privacy boundary as before (see commands/view.js): this only
// ever sees messages that already land in the owner's own linked
// WhatsApp account, and only the owner can pull anything back out via
// .view. Nothing here is written to disk - it's in memory only, and
// every entry is dropped after TTL_MS (or sooner, once .view uses it).

const {
  normalizeMessageContent,
  getContentType,
  downloadMediaMessage,
} = require('@whiskeysockets/baileys');
const logger = require('./logger');

const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'audioMessage'];
const TTL_MS = 3 * 60 * 60 * 1000; // 3 hours - plenty of time to reply, short enough not to pile up
const MAX_ENTRIES = 500; // hard cap so a quiet memory leak can't grow unbounded

const cache = new Map(); // messageId -> { buffer, type, mimetype, caption, ptt, ts }

function prune() {
  const cutoff = Date.now() - TTL_MS;
  for (const [id, entry] of cache) {
    if (entry.ts < cutoff) cache.delete(id);
  }
  while (cache.size > MAX_ENTRIES) {
    cache.delete(cache.keys().next().value); // drop the oldest entry
  }
}

/**
 * Call this for every incoming message (index.js does, in
 * messages.upsert). It's a no-op unless the message is a view-once
 * image/video/voice note, and it never throws - safe to fire-and-forget.
 */
async function capture(msg) {
  try {
    if (!msg?.message || !msg.key?.id) return;
    if (cache.has(msg.key.id)) return; // already captured

    const content = normalizeMessageContent(msg.message);
    const type = content && getContentType(content);
    if (!type || !MEDIA_TYPES.includes(type)) return;

    // normalizeMessageContent() also unwraps plain/ephemeral messages,
    // so confirm this one was actually sent as view-once before we
    // bother downloading and holding on to it.
    const raw = msg.message;
    const isViewOnce =
      Boolean(raw.viewOnceMessage || raw.viewOnceMessageV2 || raw.viewOnceMessageV2Extension) ||
      Boolean(content[type]?.viewOnce);
    if (!isViewOnce) return;

    const media = content[type];
    const buffer = await downloadMediaMessage(
      { key: msg.key, message: content },
      'buffer',
      {},
      { logger }
    );
    if (!buffer?.length) return;

    cache.set(msg.key.id, {
      buffer,
      type,
      mimetype: media.mimetype,
      caption: media.caption,
      ptt: Boolean(media.ptt),
      ts: Date.now(),
    });
    prune();
  } catch (err) {
    logger.error({ err: err.message }, 'Failed to pre-cache a view-once message');
  }
}

/** One-time hand-off: returns the cached entry (or null) and removes it. */
function take(messageId) {
  if (!messageId) return null;
  const entry = cache.get(messageId) || null;
  if (entry) cache.delete(messageId);
  return entry;
}

module.exports = { capture, take };
