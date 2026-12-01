const express = require('express');
const fetch = require('node-fetch');
const app = express();

app.use(express.json());

/* ═══════════════════════════════════════════════════════════
   CONFIG (sab Vercel Environment Variables se aayega)
   ═══════════════════════════════════════════════════════════ */
const DEVELOPER = "@Magic\\_Scripts";
const DEVELOPER_PLAIN = "@Magic_Scripts";
const LOG_CHANNEL_ID = "-1005685023335";
const SYSTEM_BOT_TOKEN = "9161977187:AAHiFEyM35FSjsQw-3_d72xr2d-JYzimUOg";
const OTP_BOT_TOKEN = "9036197151:AAEKYiUZGk20Qban_Z3aUznPrz4AQCZ9ihY";
const OTP_BOT_USERNAME = "REACTIONS_MAKER_OTP_BOT";

const DEFAULT_EMOJIS = ["❤️", "👍", "🔥", "🥰", "👏", "😍", "💯", "⚡", "💋", "🏆", "❤️‍🔥", "🤝", "😎", "😘", "🆒", "💘", "🤗", "🫡", "👌", "🤩", "🎉", "🕊️", "🦄"];

const OTP_TTL = 5 * 60;          // seconds
const SESSION_TTL = 30 * 24 * 60 * 60; // 30 din

/* ═══════════════════════════════════════════════════════════
   PERSISTENT STORE (Upstash Redis REST API — koi SDK nahi chahiye)
   Agar env vars set nahi hain to in-memory fallback chalega,
   lekin wo Vercel restart/cold-start par reset ho jayega — isliye
   production ke liye UPSTASH_REDIS_REST_URL aur
   UPSTASH_REDIS_REST_TOKEN zaroor set karein.
   ═══════════════════════════════════════════════════════════ */
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || "";
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const hasRedis = !!(REDIS_URL && REDIS_TOKEN);

const mem = new Map(); // fallback only

async function redisCmd(parts) {
  const url = REDIS_URL + "/" + parts.map(p => encodeURIComponent(p)).join("/");
  const r = await fetch(url, { headers: { Authorization: `Bearer ${REDIS_TOKEN}` } });
  const j = await r.json();
  return j.result;
}

async function rSet(key, value, exSeconds) {
  if (hasRedis) {
    const parts = exSeconds ? ["set", key, value, "EX", String(exSeconds)] : ["set", key, value];
    await redisCmd(parts);
  } else {
    mem.set(key, { v: value, exp: exSeconds ? Date.now() + exSeconds * 1000 : 0 });
  }
}
async function rGet(key) {
  if (hasRedis) return await redisCmd(["get", key]);
  const e = mem.get(key);
  if (!e) return null;
  if (e.exp && e.exp < Date.now()) { mem.delete(key); return null; }
  return e.v;
}
async function rDel(key) {
  if (hasRedis) return await redisCmd(["del", key]);
  mem.delete(key);
}

/* ═══════════════════════════════════════════════════════════
   USER / BOT DATA HELPERS
   ═══════════════════════════════════════════════════════════ */
async function getUser(id) {
  const key = String(id);
  const raw = await rGet(`user:${key}`);
  if (raw) {
    try { return JSON.parse(raw); } catch (e) {}
  }
  return {
    id: key, name: "User", username: "", avatar: "",
    welcome: "Hello {name}, reaction bot is active!",
    channel: "", emojis: DEFAULT_EMOJIS.slice(), bots: []
  };
}
async function saveUser(u) {
  await rSet(`user:${u.id}`, JSON.stringify(u)); // permanent, no TTL
}
async function setBotOwner(token, adminId) { await rSet(`bot:${token}`, String(adminId)); }
async function getBotOwner(token) { return await rGet(`bot:${token}`); }

/* ═══════════════════════════════════════════════════════════
   SESSIONS / OTP
   ═══════════════════════════════════════════════════════════ */
async function newSession(userId) {
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  await rSet(`sess:${id}`, String(userId), SESSION_TTL);
  return id;
}
async function getSession(req) {
  const c = parseCookies(req);
  if (!c.session) return null;
  return await rGet(`sess:${c.session}`);
}
async function destroySession(req) {
  const c = parseCookies(req);
  if (c.session) await rDel(`sess:${c.session}`);
}
async function setOtp(userId, otp) { await rSet(`otp:${userId}`, otp, OTP_TTL); }
async function getOtp(userId) { return await rGet(`otp:${userId}`); }
async function delOtp(userId) { await rDel(`otp:${userId}`); }

/* ═══════════════════════════════════════════════════════════
   TELEGRAM HELPERS
   ═══════════════════════════════════════════════════════════ */
async function tg(token, method, body) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return await r.json();
  } catch (e) { return { ok: false, error: e.message }; }
}

async function fetchAvatar(botToken, userId) {
  try {
    const photos = await tg(botToken, 'getUserProfilePhotos', { user_id: userId, limit: 1 });
    if (photos.ok && photos.result && photos.result.total_count > 0) {
      const fileId = photos.result.photos[0][0].file_id;
      const file = await tg(botToken, 'getFile', { file_id: fileId });
      if (file.ok && file.result && file.result.file_path) {
        return `https://api.telegram.org/file/bot${botToken}/${file.result.file_path}`;
      }
    }
  } catch (e) {}
  return "";
}

function checkFsub(token, channel, userId) {
  let chatId = channel.trim();
  if (chatId.includes("t.me/")) chatId = "@" + chatId.split("t.me/")[1].split("/")[0];
  else if (chatId.includes("telegram.me/")) chatId = "@" + chatId.split("telegram.me/")[1].split("/")[0];
  if (!chatId.startsWith("@") && !chatId.startsWith("-100") && isNaN(chatId)) chatId = "@" + chatId;
  return tg(token, 'getChatMember', { chat_id: chatId, user_id: userId })
    .then(r => r.ok && r.result ? ['creator', 'administrator', 'member'].includes(r.result.status) : false)
    .catch(() => false);
}

function formatChannelLink(c) {
  let s = c.trim();
  if (s.startsWith("http")) return s;
  if (s.startsWith("@")) s = s.substring(1);
  return `https://t.me/${s}`;
}

function parseCookies(req) {
  const h = req.headers.cookie || ""; const o = {};
  h.split(";").forEach(p => { const [k, ...v] = p.trim().split("="); if (k) o[k] = decodeURIComponent(v.join("=")); });
  return o;
}

function actionOf(req) {
  if (req.query.action) return req.query.action;
  if (req.query.token) return "install";
  return null;
}
function merge(req) { return Object.assign({}, req.query, req.body || {}); }

function setSessionCookie(res, sid) {
  res.setHeader('Set-Cookie', `session=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
}

/* ═══════════════════════════════════════════════════════════
   MAIN API ROUTER
   ═══════════════════════════════════════════════════════════ */
app.all('/api', async (req, res) => {
  const action = actionOf(req);

  /* ─────────── INSTALL ─────────── */
  if (action === "install") {
    const { token, status = "true", admin, msg: msgTxt, channel } = merge(req);
    if (!token) return res.status(400).json({ status: "error", message: "Bot token required" });

    const me = await tg(token, 'getMe', {});
    if (!me.ok) return res.status(400).json({ status: "error", message: "Invalid bot token" });
    const botUsername = "@" + me.result.username;
    const botTgId = me.result.id;

    let adminId = admin || "";
    let userFirstName = "Admin", userPublicUsername = "None";
    if (adminId) {
      const chat = await tg(token, 'getChat', { chat_id: adminId });
      if (chat.ok && chat.result) {
        userFirstName = chat.result.first_name || "Admin";
        userPublicUsername = chat.result.username ? "@" + chat.result.username : "None";
      }
    }

    if (status === "true") {
      if (!adminId) return res.status(400).json({ status: "error", message: "Admin Telegram ID required" });

      const domain = req.headers['x-forwarded-host'] || req.headers.host;
      // Webhook URL ab sirf token carry karta hai — emojis/welcome/channel
      // har request par live Redis se check hote hain, isliye settings
      // badalne par webhook dobara set karne ki zaroorat nahi.
      const webhookUrl = `https://${domain}/api/webhook?token=${token}`;
      const data = await tg(token, 'setWebhook', { url: webhookUrl });

      const u = await getUser(String(adminId));
      u.name = userFirstName;
      u.username = userPublicUsername.replace("@", "");
      if (msgTxt) u.welcome = msgTxt;
      if (channel) u.channel = channel;

      const av = await fetchAvatar(token, adminId);
      if (av) u.avatar = av;

      const existing = u.bots.find(b => b.username === botUsername);
      if (existing) {
        existing.token = token; existing.status = "active"; existing.tgId = botTgId;
      } else {
        u.bots.push({ username: botUsername, token, tgId: botTgId, status: "active", channel: "", welcome: "" });
      }
      await saveUser(u);
      await setBotOwner(token, adminId);

      if (SYSTEM_BOT_TOKEN && LOG_CHANNEL_ID) {
        tg(SYSTEM_BOT_TOKEN, 'sendMessage', { chat_id: LOG_CHANNEL_ID, text: `New install: ${botUsername} by ${adminId}` }).catch(() => {});
      }

      if (data.ok) return res.json({ status: "success", message: "Bot installed successfully!", bot: botUsername, developer: DEVELOPER_PLAIN, adminId, storage: hasRedis ? "persistent" : "memory" });
      return res.status(400).json({ status: "error", telegram_error: data.description || "Webhook failed" });
    } else {
      const data = await tg(token, 'deleteWebhook', {});
      if (adminId) {
        const u = await getUser(String(adminId));
        u.bots = u.bots.filter(b => b.username !== botUsername);
        await saveUser(u);
      }
      await rDel(`bot:${token}`);
      if (data.ok) return res.json({ status: "success", message: "Bot uninstalled!" });
      return res.status(400).json({ status: "error", telegram_error: data.description });
    }
  }

  /* ─────────── REQUEST OTP ─────────── */
  if (action === "request-otp") {
    const { identifier } = req.body || {};
    if (!identifier) return res.status(400).json({ error: "Telegram numeric ID daalo" });
    const userId = String(identifier).replace("@", "").trim();
    if (!/^\d+$/.test(userId)) return res.status(400).json({ error: "Sirf numeric Telegram ID use karo" });
    if (!OTP_BOT_TOKEN) return res.status(500).json({ error: "OTP bot configure nahi hai (OTP_BOT_TOKEN missing)" });

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    await setOtp(userId, otp);

    const sent = await tg(OTP_BOT_TOKEN, 'sendMessage', {
      chat_id: userId,
      text: `🔐 Dashboard Login OTP\n\nCode: ${otp}\n\nExpires in 5 minutes. Do not share.`
    });
    const delivered = !!(sent && sent.ok);
    return res.json({
      ok: true, delivered,
      message: delivered ? "OTP Telegram pe bheja gaya" : "OTP request process ho gayi. Agar OTP na aaye to @" + OTP_BOT_USERNAME + " ko /start karo."
    });
  }

  /* ─────────── VERIFY OTP ─────────── */
  if (action === "verify-otp") {
    const { identifier, otp } = req.body || {};
    const userId = String(identifier || "").replace("@", "").trim();
    if (!/^\d+$/.test(userId)) return res.status(400).json({ error: "Numeric ID required" });

    const real = await getOtp(userId);
    if (!real) return res.status(401).json({ error: "OTP expire ho gaya, dobara bhejo" });
    if (real !== String(otp)) return res.status(401).json({ error: "OTP galat" });

    await delOtp(userId);
    const sid = await newSession(userId);
    setSessionCookie(res, sid);
    return res.json({ ok: true, message: "Login successful" });
  }

  /* ─────────── SESSION CHECK (silent, front-end init ke liye) ─────────── */
  if (action === "whoami") {
    const userId = await getSession(req);
    return res.json({ loggedIn: !!userId });
  }

  /* ─────────── DASHBOARD ─────────── */
  if (action === "dashboard") {
    const userId = await getSession(req);
    if (!userId) return res.status(401).json({ error: "Login required" });
    const u = await getUser(userId);

    if (!u.avatar && u.bots.length) {
      for (const b of u.bots) {
        const av = await fetchAvatar(b.token, userId);
        if (av) { u.avatar = av; break; }
      }
    }

    const bots = await Promise.all(u.bots.map(async b => {
      let botAvatar = "";
      try {
        const tgId = b.tgId || (await tg(b.token, 'getMe', {})).result?.id;
        if (tgId) {
          const photos = await tg(b.token, 'getUserProfilePhotos', { user_id: tgId, limit: 1 });
          if (photos.ok && photos.result && photos.result.total_count > 0) {
            const fid = photos.result.photos[0][0].file_id;
            const f = await tg(b.token, 'getFile', { file_id: fid });
            if (f.ok && f.result?.file_path) botAvatar = `https://api.telegram.org/file/bot${b.token}/${f.result.file_path}`;
          }
        }
      } catch (e) {}
      return { ...b, avatar: botAvatar };
    }));

    await saveUser(u);
    return res.json({
      id: userId, name: u.name, username: u.username, avatar: u.avatar || "",
      welcome: u.welcome, channel: u.channel, emojis: u.emojis, bots,
      storage: hasRedis ? "persistent" : "memory"
    });
  }

  /* ─────────── EDIT BOT (per-bot welcome/channel override) ─────────── */
  if (action === "edit-bot") {
    const userId = await getSession(req); if (!userId) return res.status(401).json({ error: "Login required" });
    const { username, welcome, channel } = req.body || {};
    const u = await getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if (!bot) return res.status(404).json({ error: "Bot not found" });
    if (typeof welcome === "string") bot.welcome = welcome;
    if (typeof channel === "string") bot.channel = channel;
    await saveUser(u); // koi webhook reset nahi chahiye — agli request se hi asar hoga
    return res.json({ ok: true });
  }

  /* ─────────── REMOVE BOT ─────────── */
  if (action === "remove-bot") {
    const userId = await getSession(req); if (!userId) return res.status(401).json({ error: "Login required" });
    const { username } = req.body || {};
    const u = await getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if (bot) { await tg(bot.token, 'deleteWebhook', {}); await rDel(`bot:${bot.token}`); }
    u.bots = u.bots.filter(b => b.username !== username);
    await saveUser(u);
    return res.json({ ok: true });
  }

  /* ─────────── SAVE SETTINGS (global defaults + emojis) ─────────── */
  if (action === "save-settings") {
    const userId = await getSession(req); if (!userId) return res.status(401).json({ error: "Login required" });
    const { welcome, channel, emojis } = req.body || {};
    const u = await getUser(userId);
    if (typeof welcome === "string") u.welcome = welcome;
    if (typeof channel === "string") u.channel = channel;
    if (typeof emojis === "string") u.emojis = emojis.split(",").map(x => x.trim()).filter(Boolean);
    await saveUser(u); // sab bots par turant asar — webhook URL yahan involved hi nahi
    return res.json({ ok: true });
  }

  /* ─────────── LOGOUT ─────────── */
  if (action === "logout") {
    await destroySession(req);
    clearSessionCookie(res);
    return res.json({ ok: true });
  }

  return res.status(404).json({ error: "Unknown action" });
});

/* ═══════════════════════════════════════════════════════════
   WEBHOOK — settings ab URL se nahi, Redis se live load hoti hain
   ═══════════════════════════════════════════════════════════ */
app.post('/api/webhook', async (req, res) => {
  const { token } = req.query;
  const update = req.body;
  if (!token) return res.sendStatus(200);

  const adminId = await getBotOwner(token);
  let u = null, botEntry = null;
  if (adminId) {
    u = await getUser(adminId);
    botEntry = u.bots.find(b => b.token === token) || null;
  }
  const activeEmojis = (u && u.emojis && u.emojis.length) ? u.emojis : DEFAULT_EMOJIS;
  const welcomeMsg = (botEntry && botEntry.welcome) || (u && u.welcome) || "Hello {name}, reaction bot is active!";
  const fsubChannel = (botEntry && botEntry.channel) || (u && u.channel) || "";

  if (update.channel_post) {
    const p = update.channel_post;
    const e = activeEmojis[Math.floor(Math.random() * activeEmojis.length)];
    await tg(token, 'setMessageReaction', {
      chat_id: p.chat.id, message_id: p.message_id,
      reaction: JSON.stringify([{ type: "emoji", emoji: e }]), is_big: true
    });
    return res.sendStatus(200);
  }

  if (update.message) {
    const m = update.message;
    const chatId = m.chat.id, msgId = m.message_id, type = m.chat.type;
    const text = m.text ? m.text.trim() : "", user = m.from;

    if (type === 'group' || type === 'supergroup') {
      const e = activeEmojis[Math.floor(Math.random() * activeEmojis.length)];
      await tg(token, 'setMessageReaction', {
        chat_id: chatId, message_id: msgId,
        reaction: JSON.stringify([{ type: "emoji", emoji: e }])
      });
      return res.sendStatus(200);
    }

    if (type === 'private') {
      const isOwner = String(chatId) === String(adminId);

      if (fsubChannel && !isOwner) {
        const ok = await checkFsub(token, fsubChannel, chatId);
        if (!ok) {
          let payload = ""; if (text.startsWith('/start ')) payload = text.split(' ')[1];
          await tg(token, 'sendMessage', {
            chat_id: chatId,
            text: `⚠️ ACCESS LOCKED\n\nJoin our channel first to use this bot!`,
            reply_markup: { inline_keyboard: [
              [{ text: "📢 Join Channel", url: formatChannelLink(fsubChannel) }],
              [{ text: "🔄 Refresh", callback_data: payload ? `check_${payload}` : "check_main" }]
            ] }
          });
          return res.sendStatus(200);
        }
      }

      /* Owner-only text commands: edit seedha bot se */
      if (isOwner && text.startsWith('/setwelcome ') && u && botEntry) {
        botEntry.welcome = text.slice('/setwelcome '.length).trim();
        await saveUser(u);
        await tg(token, 'sendMessage', { chat_id: chatId, text: "✅ Welcome message updated for this bot." });
        return res.sendStatus(200);
      }
      if (isOwner && text.startsWith('/setchannel') && u && botEntry) {
        const val = text.replace('/setchannel', '').trim();
        botEntry.channel = (val.toLowerCase() === 'off' || val === '') ? "" : val;
        await saveUser(u);
        await tg(token, 'sendMessage', { chat_id: chatId, text: botEntry.channel ? `✅ Force-subscribe set to ${botEntry.channel}` : "✅ Force-subscribe removed." });
        return res.sendStatus(200);
      }

      if (text.startsWith('/start')) {
        const args = text.split(" ");
        const e = activeEmojis[Math.floor(Math.random() * activeEmojis.length)];
        await tg(token, 'setMessageReaction', {
          chat_id: chatId, message_id: msgId,
          reaction: JSON.stringify([{ type: "emoji", emoji: e }])
        });

        const fullName = `${user.first_name || ""} ${user.last_name || ""}`.trim();
        const uname = user.username ? `@${user.username}` : "None";

        if (adminId && !isOwner) {
          await tg(token, 'sendMessage', {
            chat_id: adminId,
            text: `⭐ New Active User\n\nName: ${fullName}\nUsername: ${uname}\nUser ID: ${chatId}\nDeveloper: ${DEVELOPER}`
          });
        }

        if (u) {
          const av = await fetchAvatar(token, adminId);
          if (av) { u.avatar = av; await saveUser(u); }
        }

        if (args.length > 1) {
          const payload = args[1];
          try {
            const url = Buffer.from(payload, 'base64').toString('utf-8');
            if (url.startsWith('http')) {
              await tg(token, 'sendMessage', {
                chat_id: chatId, text: `🎉 LINK UNLOCKED!\n\nAccess your content: ${url}`,
                disable_web_page_preview: true
              });
              return res.sendStatus(200);
            }
          } catch (e) {}
        }

        const finalW = welcomeMsg.replace(/{name}/g, fullName).replace(/{username}/g, uname);
        await tg(token, 'sendMessage', {
          chat_id: chatId,
          text: `${finalW}\n\n🤖 Bot System Menu:`,
          reply_markup: { inline_keyboard: [
            [{ text: "ℹ️ System Info", callback_data: "sys_info" }, { text: "⚙️ Settings", callback_data: "bot_settings" }]
          ] }
        });
      }

      if (isOwner && text.startsWith('/lock')) {
        const parts = text.split(" ");
        if (parts.length < 2) {
          await tg(token, 'sendMessage', { chat_id: chatId, text: `❌ Format: /lock <URL>` });
          return res.sendStatus(200);
        }
        const encoded = Buffer.from(parts[1]).toString('base64');
        const me = await tg(token, 'getMe', {});
        await tg(token, 'sendMessage', {
          chat_id: chatId,
          text: `🔒 LINK SECURED!\n\nhttps://t.me/${me.result.username}?start=${encoded}`
        });
      }
    }
    return res.sendStatus(200);
  }

  if (update.callback_query) {
    const cb = update.callback_query, data = cb.data;
    const chatId = cb.message.chat.id, msgId = cb.message.message_id, user = cb.from;
    const isOwner = String(user.id) === String(adminId);

    const edit = (text, kb) => tg(token, 'editMessageText', {
      chat_id: chatId, message_id: msgId, text, reply_markup: { inline_keyboard: kb }
    });

    if (data.startsWith('check_')) {
      const payload = data.replace('check_', '');
      let ok = true;
      if (fsubChannel) ok = await checkFsub(token, fsubChannel, chatId);
      if (ok) {
        await tg(token, 'deleteMessage', { chat_id: chatId, message_id: msgId });
        if (payload !== "main") {
          const url = Buffer.from(payload, 'base64').toString('utf-8');
          await tg(token, 'sendMessage', { chat_id: chatId, text: `🎉 UNLOCKED!\n\nAccess: ${url}`, disable_web_page_preview: true });
        } else {
          await tg(token, 'sendMessage', {
            chat_id: chatId, text: `✅ Subscription verified!`,
            reply_markup: { inline_keyboard: [[{ text: "⚙️ Settings", callback_data: "bot_settings" }]] }
          });
        }
      } else {
        await tg(token, 'answerCallbackQuery', { callback_query_id: cb.id, text: "❌ Join our channel first!", show_alert: true });
      }
      return res.sendStatus(200);
    }

    if (data === 'bot_settings') {
      const text = `🛠 Bot Settings\n\nAdmin: ${adminId}\nWelcome: ${welcomeMsg}\nChannel: ${fsubChannel || "none"}\n\nOwner: ${DEVELOPER}`;
      const kb = [];
      if (isOwner) kb.push([{ text: "🎭 Customize Emojis", callback_data: "cust_emojis" }]);
      kb.push([{ text: "ℹ️ System Info", callback_data: "sys_info" }]);
      kb.push([{ text: "🔙 Back to Menu", callback_data: "back_to_main" }]);
      await edit(text, kb);
    }

    if (data === 'cust_emojis' || data.startsWith('tgl_')) {
      if (!isOwner) {
        await tg(token, 'answerCallbackQuery', { callback_query_id: cb.id, text: "⚠️ Only the bot owner can customize emojis.", show_alert: true });
        return res.sendStatus(200);
      }
      if (!u) {
        await tg(token, 'answerCallbackQuery', { callback_query_id: cb.id, text: "⚠️ Settings unavailable.", show_alert: true });
        return res.sendStatus(200);
      }

      if (data.startsWith('tgl_')) {
        const idx = parseInt(data.split('_')[1], 10);
        const emo = DEFAULT_EMOJIS[idx];
        if (emo) {
          let cur = (u.emojis && u.emojis.length) ? u.emojis.slice() : DEFAULT_EMOJIS.slice();
          cur = cur.includes(emo) ? cur.filter(e => e !== emo) : [...cur, emo];
          u.emojis = cur;
          await saveUser(u); // sab bots par turant asar
        }
      }

      const list = (u.emojis && u.emojis.length) ? u.emojis : DEFAULT_EMOJIS;
      let rows = [], row = [];
      for (let i = 0; i < DEFAULT_EMOJIS.length; i++) {
        const e = DEFAULT_EMOJIS[i];
        const sel = list.includes(e);
        row.push({ text: sel ? `${e} ✔️` : e, callback_data: `tgl_${i}` });
        if (row.length === 4 || i === DEFAULT_EMOJIS.length - 1) { rows.push(row); row = []; }
      }
      rows.push([{ text: "🔙 Save & Back", callback_data: "bot_settings" }]);
      await edit(`🎭 Customize Reaction Emojis\n\nTap to toggle. Changes apply instantly to ALL your bots.\n\nActive (${list.length}): ${list.join(" ")}`, rows);
    }

    if (data === 'sys_info') {
      await edit(`ℹ️ System Info\n\nEngine: Vercel Serverless\nStorage: ${hasRedis ? "Persistent (Redis)" : "⚠️ Memory only (not configured)"}\nDeveloper: ${DEVELOPER}`,
        [[{ text: "🔙 Back", callback_data: "bot_settings" }]]);
    }

    if (data === 'back_to_main') {
      const fn = `${user.first_name || ""} ${user.last_name || ""}`.trim();
      const un = user.username ? `@${user.username}` : "None";
      const w = welcomeMsg.replace(/{name}/g, fn).replace(/{username}/g, un);
      await edit(`${w}\n\n🤖 Bot System Menu:`, [
        [{ text: "ℹ️ System Info", callback_data: "sys_info" }, { text: "⚙️ Settings", callback_data: "bot_settings" }]
      ]);
    }

    await tg(token, 'answerCallbackQuery', { callback_query_id: cb.id });
  }

  res.sendStatus(200);
});

module.exports = app;
