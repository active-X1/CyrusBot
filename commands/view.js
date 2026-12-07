// commands/view.js
//
// Reply to a view-once message with ".view" (or ".v" / "!view" / "!v")
// and the bot sends the media back as a normal message in the same chat.
//
// Owner-only on purpose: view-once exists to protect the sender's
// privacy, and this command defeats it. Restricting it to the bot's
// owner stops group members from using your bot to save other people's
// view-once media.
//
// How it works:
//   1. lib/viewOnceCache.js grabs and decrypts view-once media the
//      INSTANT it arrives (see index.js), because WhatsApp now revokes
//      it from its servers almost as soon as it's opened - sometimes
//      before a reply reaches the bot. We check that cache first.
//   2. If nothing was cached (e.g. the bot was offline when it arrived),
//      fall back to the old path: unwrap the quoted message's viewOnce
//      wrapper and download it live. This still works as long as
//      WhatsApp hasn't revoked it yet, but is no longer the main path.

const {
  downloadMediaMessage,
  normalizeMessageContent,
  getContentType,
} = require('@whiskeysockets/baileys');

const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'audioMessage'];

const ui = require('../lib/ui');
const viewOnceCache = require('../lib/viewOnceCache');

async function sendMedia(send, type, buffer, caption, mimetype, ptt) {
  if (type === 'imageMessage') {
    return send({
      image: buffer,
      caption: ui.box('👁️ VIEW ONCE', ['🖼️ Image saved']) + (caption ? `\n${caption}` : ''),
    });
  }
  if (type === 'videoMessage') {
    return send({ video: buffer, caption, mimetype: mimetype || 'video/mp4' });
  }
  return send({
    audio: buffer,
    mimetype: mimetype || 'audio/ogg; codecs=opus',
    ptt: Boolean(ptt),
  });
}

module.exports = {
  name: 'view',
  aliases: ['v'],
  description: 'Save a view-once media (reply)',
  emoji: '👁️',
  category: 'utility',
  ownerOnly: true,
  async execute(sock, msg, args, ctx) {
    const send = (content) => ctx.safeSend(sock, ctx.chatId, content, { quoted: msg });

    const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = contextInfo?.quotedMessage;
    if (!quoted) {
      return send({ text: ui.usage('view', '', 'Reply to a view-once message') });
    }

    // Fast path: already grabbed when the message first arrived.
    const cached = viewOnceCache.take(contextInfo.stanzaId);
    if (cached) {
      return sendMedia(send, cached.type, cached.buffer, cached.caption, cached.mimetype, cached.ptt);
    }

    // Fallback: unwrap view-once / ephemeral wrappers and try a live download.
    const content = normalizeMessageContent(quoted);
    const type = content && getContentType(content);
    if (!type || !MEDIA_TYPES.includes(type)) {
      return send({ text: ui.error('That message has no image, video or voice note to save.') });
    }
    const media = content[type];

    try {
      // downloadMediaMessage wants a message-shaped object. We rebuild
      // one from the quoted data (key.id = the quoted message's id).
      const fakeMsg = {
        key: {
          remoteJid: ctx.chatId,
          id: contextInfo.stanzaId,
          participant: contextInfo.participant,
        },
        message: content,
      };
      const buffer = await downloadMediaMessage(
        fakeMsg,
        'buffer',
        {},
        { logger: ctx.logger, reuploadRequest: sock.updateMediaMessage }
      );

      if (!buffer?.length) throw new Error('Downloaded media was empty');

      await sendMedia(send, type, buffer, media.caption, media.mimetype, media.ptt);
    } catch (err) {
      ctx.logger.error({ err: err.message }, 'view command failed to download media');
      await send({
        text: ui.error(
          "Couldn't download that media - WhatsApp has likely already revoked it.\n" +
          'From now on .view will catch new view-once media automatically the moment it arrives, even before you reply.'
        ),
      });
    }
  },
};
