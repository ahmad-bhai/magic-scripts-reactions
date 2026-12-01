const express = require('express');
const fetch = require('node-fetch');
const app = express();

app.use(express.json());

/* ═══════════════════════════════════════════════════════════
   CONFIG
   ═══════════════════════════════════════════════════════════ */
const DEVELOPER = "@Magic\\_Scripts";
const DEVELOPER_PLAIN = "@Magic_Scripts";
const LOG_CHANNEL_ID = "-1005685023335";

/* Log / install bot (jo BOT_INSTALL log bhejta hai) */
const SYSTEM_BOT_TOKEN = "9161977187:AAHiFEyM35FSjsQw-3_d72xr2d-JYzimUOg";

/* 🔐 NAYA OTP BOT — @REACTIONS_MAKER_OTP_BOT (ID 9036197151) */
const OTP_BOT_TOKEN = "9036197151:AAHC9-ceOk_d3pgHacB86JyNN23UNZHnwbI9036197151:AAHC9-ceOk_d3pgHacB86JyNN23UNZHnwbI";  // 👈 apna real token daal
const OTP_BOT_USERNAME = "REACTIONS_MAKER_OTP_BOT";

const DEFAULT_EMOJIS = ["❤️", "👍", "🔥", "🥰", "👏", "😍", "💯", "⚡", "💋", "🏆", "❤️‍🔥", "🤝", "😎", "😘", "🆒", "💘", "🤗", "🫡", "👌", "🤩", "🎉", "🕊️", "🦄"];

const OTP_TTL = 5 * 60 * 1000;
const SESSION_TTL = 24 * 60 * 60 * 1000;

/* ═══════════════════════════════════════════════════════════
   STORE
   ═══════════════════════════════════════════════════════════ */
const store = {
  otps: new Map(),          // userId -> {otp, exp}
  sessions: new Map(),      // sessionId -> {userId, exp}
  users: new Map(),         // adminId -> user object
  installed: new Map(),     // adminId -> true
  recovered: false,         // log channel scrape ho chuka?
};

function getUser(id){
  const key = String(id);
  if(!store.users.has(key)){
    store.users.set(key,{
      id:key, name:"User", username:"",
      avatar: "",
      welcome:"Hello {name}, reaction bot is active!",
      channel:"", emojis:DEFAULT_EMOJIS.slice(),
      bots:[]
    });
  }
  return store.users.get(key);
}

/* ═══════════════════════════════════════════════════════════
   TELEGRAM HELPERS
   ═══════════════════════════════════════════════════════════ */
async function tg(token, method, body){
  try{
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`,{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body)
    });
    return await r.json();
  }catch(e){ return {ok:false, error:e.message}; }
}

/* Avatar — user ne kisi bhi installed bot ko /start kiya ho tab */
async function fetchAvatar(botToken, userId){
  try{
    const photos = await tg(botToken, 'getUserProfilePhotos', {user_id: userId, limit: 1});
    if(photos.ok && photos.result && photos.result.total_count > 0){
      const fileId = photos.result.photos[0][0].file_id;
      const file = await tg(botToken, 'getFile', {file_id: fileId});
      if(file.ok && file.result && file.result.file_path){
        return `https://api.telegram.org/file/bot${botToken}/${file.result.file_path}`;
      }
    }
  }catch(e){}
  return "";
}

function checkFsub(token, channel, userId){
  let chatId = channel.trim();
  if(chatId.includes("t.me/")) chatId = "@" + chatId.split("t.me/")[1].split("/")[0];
  else if(chatId.includes("telegram.me/")) chatId = "@" + chatId.split("telegram.me/")[1].split("/")[0];
  if(!chatId.startsWith("@") && !chatId.startsWith("-100") && isNaN(chatId)) chatId = "@" + chatId;
  return tg(token,'getChatMember',{chat_id:chatId, user_id:userId})
    .then(r => r.ok && r.result ? ['creator','administrator','member'].includes(r.result.status) : false)
    .catch(()=>false);
}

function formatChannelLink(c){
  let s = c.trim();
  if(s.startsWith("http")) return s;
  if(s.startsWith("@")) s = s.substring(1);
  return `https://t.me/${s}`;
}

function parseCookies(req){
  const h = req.headers.cookie || ""; const o = {};
  h.split(";").forEach(p => { const [k,...v] = p.trim().split("="); if(k) o[k] = decodeURIComponent(v.join("=")); });
  return o;
}

function newSession(userId){
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  store.sessions.set(id, {userId, exp: Date.now() + SESSION_TTL});
  return id;
}

function getSession(req){
  const c = parseCookies(req);
  const s = c.session ? store.sessions.get(c.session) : null;
  if(!s || s.exp < Date.now()) return null;
  return s.userId;
}

function actionOf(req){
  if(req.query.action) return req.query.action;
  if(req.query.token) return "install";
  return null;
}
function merge(req){
  return Object.assign({}, req.query, req.body || {});
}

/* ═══════════════════════════════════════════════════════════
   📜 LOG CHANNEL SE PURANE BOTS RECOVER KARO
   Format: BOT_INSTALL|@bot|token|adminId|firstName|@username
   ═══════════════════════════════════════════════════════════ */
async function recoverFromLogs(){
  if(store.recovered) return;
  store.recovered = true;
  try{
    /* getUpdates nahi chalega (webhook active hai), to log channel ke
       messages forward karwa ke padhna padega. Lekin SYSTEM_BOT_TOKEN
       se getUpdates try karte hain — agar webhook off ho to kaam karega. */
    const updates = await tg(SYSTEM_BOT_TOKEN, 'getUpdates', {limit: 100, allowed_updates: ['channel_post']});
    if(updates.ok && updates.result){
      for(const u of updates.result){
        const text = u.channel_post && u.channel_post.text;
        if(!text) continue;
        parseInstallLog(text);
      }
    }
  }catch(e){}
}

function parseInstallLog(text){
  if(!text || !text.startsWith("BOT_INSTALL|")) return;
  const parts = text.split("|");
  if(parts.length < 6) return;
  const [, botUsername, botToken, adminId, firstName, username] = parts;
  if(!adminId || !botToken) return;
  const u = getUser(adminId);
  u.name = firstName || u.name;
  u.username = (username || "").replace("@","");
  if(!u.bots.find(b => b.username === botUsername)){
    u.bots.push({
      username: botUsername,
      token: botToken,
      status: "active",
      channel: "",
      welcome: u.welcome,
      recovered: true
    });
  }
  store.installed.set(String(adminId), true);
}

/* ═══════════════════════════════════════════════════════════
   MAIN API ROUTER
   ═══════════════════════════════════════════════════════════ */
app.all('/api', async (req, res) => {
  await recoverFromLogs();  // pehli baar purane bots load karo
  const action = actionOf(req);

  /* ─────────── INSTALL ─────────── */
  if(action === "install"){
    const {token, status = "true", admin, msg: msgTxt, channel} = merge(req);
    if(!token) return res.status(400).json({status:"error", message:"Bot token required"});

    const me = await tg(token, 'getMe', {});
    if(!me.ok) return res.status(400).json({status:"error", message:"Invalid bot token"});
    const botUsername = "@" + me.result.username;

    let adminId = admin || "";
    let userFirstName = "Admin", userPublicUsername = "None";
    if(adminId){
      const chat = await tg(token, 'getChat', {chat_id: adminId});
      if(chat.ok && chat.result){
        userFirstName = chat.result.first_name || "Admin";
        userPublicUsername = chat.result.username ? "@" + chat.result.username : "None";
      }
    }

    if(status === "true"){
      const domain = req.headers['x-forwarded-host'] || req.headers.host;
      const webhookUrl = `https://${domain}/api/webhook?token=${token}` +
        `&admin=${encodeURIComponent(adminId)}` +
        `&msg=${encodeURIComponent(msgTxt || "")}` +
        `&emojis=${encodeURIComponent(DEFAULT_EMOJIS.join(","))}` +
        `&channel=${encodeURIComponent(channel || "")}`;

      const data = await tg(token, 'setWebhook', {url: webhookUrl});

      if(adminId){
        const u = getUser(String(adminId));
        u.name = userFirstName;
        u.username = userPublicUsername.replace("@","");
        if(msgTxt) u.welcome = msgTxt;
        if(channel) u.channel = channel;

        const av = await fetchAvatar(token, adminId);
        if(av) u.avatar = av;

        const existing = u.bots.find(b => b.username === botUsername);
        if(existing){
          existing.token = token; existing.status = "active"; existing.channel = channel || "";
        } else {
          u.bots.push({username: botUsername, token, status:"active", channel: channel || "", welcome: msgTxt || u.welcome});
        }
        store.installed.set(String(adminId), true);
      }

      tg(SYSTEM_BOT_TOKEN,'sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_INSTALL|${botUsername}|${token}|${adminId}|${userFirstName}|${userPublicUsername}`}).catch(()=>{});

      if(data.ok) return res.json({status:"success", message:"Bot installed successfully!", bot:botUsername, developer:DEVELOPER_PLAIN, adminId});
      return res.status(400).json({status:"error", telegram_error:data.description || "Webhook failed"});
    } else {
      const data = await tg(token, 'deleteWebhook', {});
      if(adminId){
        const u = store.users.get(String(adminId));
        if(u) u.bots = u.bots.filter(b => b.username !== botUsername);
      }
      tg(SYSTEM_BOT_TOKEN,'sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_UNINSTALL|${botUsername}|${token}`}).catch(()=>{});
      if(data.ok) return res.json({status:"success", message:"Bot uninstalled!"});
      return res.status(400).json({status:"error", telegram_error:data.description});
    }
  }

  /* ─────────── REQUEST OTP (install check NAHI, bas OTP bot /start) ─────────── */
if(action === "request-otp"){
  const {identifier} = req.body || {};
  if(!identifier) return res.status(400).json({error:"Telegram numeric ID daalo"});

  const userId = String(identifier).replace("@","").trim();
  if(!/^\d+$/.test(userId)){
    return res.status(400).json({error:"Sirf numeric Telegram ID use karo"});
  }

  /* OTP banao */
  const otp = Math.floor(100000 + Math.random()*900000).toString();
  store.otps.set(userId, {otp, exp: Date.now() + OTP_TTL});

  /* OTP BOT se bhejo (install check nahi) */
  const sent = await tg(OTP_BOT_TOKEN,'sendMessage',{
    chat_id: userId,
    text: `🔐 Dashboard Login OTP\n\nCode: ${otp}\n\nExpires in 5 minutes. Do not share.`,
    parse_mode: 'HTML'
  });

  /* Telegram 403 de sakta hai agar user ne bot start nahi kiya.
     Lekin hum frontend ko error nahi denge — bas delivered flag bhejenge. */
  const delivered = !!(sent && sent.ok);

  return res.json({
    ok: true,
    delivered: delivered,
    message: delivered
      ? "OTP Telegram pe bheja gaya"
      : "OTP request process ho gayi. Agar OTP na aaye to @" + OTP_BOT_USERNAME + " ko /start karo."
  });
}

  /* ─────────── VERIFY OTP ─────────── */
  if(action === "verify-otp"){
    const {identifier, otp} = req.body || {};
    const userId = String(identifier || "").replace("@","").trim();
    if(!/^\d+$/.test(userId)) return res.status(400).json({error:"Numeric ID required"});

    const rec = store.otps.get(userId);
    if(!rec || rec.exp < Date.now()) return res.status(401).json({error:"OTP expire ho gaya, dobara bhejo"});
    if(rec.otp !== String(otp)) return res.status(401).json({error:"OTP galat"});

    store.otps.delete(userId);
    const sid = newSession(userId);
    res.setHeader('Set-Cookie',`session=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL/1000}`);
    return res.json({ok:true, message:"Login successful"});
  }

  /* ─────────── DASHBOARD (sab bots + avatar + token) ─────────── */
  if(action === "dashboard"){
    const userId = getSession(req);
    if(!userId) return res.status(401).json({error:"Login required"});
    const u = getUser(userId);

    /* avatar agar empty hai to installed bots se try karo */
    if(!u.avatar && u.bots.length){
      for(const b of u.bots){
        const av = await fetchAvatar(b.token, userId);
        if(av){ u.avatar = av; break; }
      }
    }

    /* bot-level avatar (bot ka apna logo) fetch karo */
    const bots = await Promise.all(u.bots.map(async b => {
      let botAvatar = "";
      try{
        const photos = await tg(b.token, 'getUserProfilePhotos', {user_id: (await tg(b.token,'getMe',{})).result?.id, limit:1});
        if(photos.ok && photos.result && photos.result.total_count > 0){
          const fid = photos.result.photos[0][0].file_id;
          const f = await tg(b.token,'getFile',{file_id:fid});
          if(f.ok && f.result?.file_path){
            botAvatar = `https://api.telegram.org/file/bot${b.token}/${f.result.file_path}`;
          }
        }
      }catch(e){}
      return {...b, avatar: botAvatar};
    }));

    return res.json({
      id: userId, name: u.name, username: u.username,
      avatar: u.avatar || "",
      welcome: u.welcome, channel: u.channel, emojis: u.emojis,
      bots
    });
  }

  /* ─────────── EDIT / REMOVE / SETTINGS ─────────── */
  if(action === "edit-bot"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {username, welcome, channel} = req.body || {};
    const u = getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if(!bot) return res.status(404).json({error:"Bot not found"});
    if(typeof welcome === "string") bot.welcome = welcome;
    if(typeof channel === "string") bot.channel = channel;
    try{
      const domain = req.headers['x-forwarded-host'] || req.headers.host;
      const wUrl = `https://${domain}/api/webhook?token=${bot.token}` +
        `&admin=${encodeURIComponent(userId)}` +
        `&msg=${encodeURIComponent(bot.welcome || u.welcome || "")}` +
        `&emojis=${encodeURIComponent((u.emojis || DEFAULT_EMOJIS).join(","))}` +
        `&channel=${encodeURIComponent(bot.channel || "")}`;
      await tg(bot.token,'setWebhook',{url:wUrl});
    }catch(e){}
    return res.json({ok:true});
  }

  if(action === "remove-bot"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {username} = req.body || {};
    const u = getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if(bot) await tg(bot.token,'deleteWebhook',{});
    u.bots = u.bots.filter(b => b.username !== username);
    return res.json({ok:true});
  }

  if(action === "save-settings"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {welcome, channel, emojis} = req.body || {};
    const u = getUser(userId);
    if(typeof welcome === "string") u.welcome = welcome;
    if(typeof channel === "string") u.channel = channel;
    if(typeof emojis === "string") u.emojis = emojis.split(",").map(x=>x.trim()).filter(Boolean);
    return res.json({ok:true});
  }

  if(action === "logout"){
    const c = parseCookies(req);
    if(c.session) store.sessions.delete(c.session);
    res.setHeader('Set-Cookie','session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return res.json({ok:true});
  }

  return res.status(404).json({error:"Unknown action"});
});

/* ═══════════════════════════════════════════════════════════
   WEBHOOK (same as before)
   ═══════════════════════════════════════════════════════════ */
app.post('/api/webhook', async (req,res) => {
  const {token, admin: adminId, msg: welcomeMsg, emojis: rawEmojis, channel: fsubChannel} = req.query;
  const update = req.body;
  if(!token) return res.sendStatus(200);

  let activeEmojis = DEFAULT_EMOJIS;
  if(rawEmojis){
    const p = decodeURIComponent(rawEmojis).split(",").filter(Boolean);
    if(p.length) activeEmojis = p;
  }

  if(update.channel_post){
    const p = update.channel_post;
    const e = activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
    await tg(token,'setMessageReaction',{
      chat_id: p.chat.id, message_id: p.message_id,
      reaction: JSON.stringify([{type:"emoji", emoji:e}]), is_big: true
    });
    return res.sendStatus(200);
  }

  if(update.message){
    const m = update.message;
    const chatId = m.chat.id, msgId = m.message_id, type = m.chat.type;
    const text = m.text ? m.text.trim() : "", user = m.from;

    if(type === 'group' || type === 'supergroup'){
      const e = activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
      await tg(token,'setMessageReaction',{
        chat_id: chatId, message_id: msgId,
        reaction: JSON.stringify([{type:"emoji", emoji:e}])
      });
      return res.sendStatus(200);
    }

    if(type === 'private'){
      if(fsubChannel && String(chatId) !== String(adminId)){
        const ok = await checkFsub(token, fsubChannel, chatId);
        if(!ok){
          let payload = ""; if(text.startsWith('/start ')) payload = text.split(' ')[1];
          await tg(token,'sendMessage',{
            chat_id: chatId,
            text:`ACCESS LOCKED\n\nJoin our channel first to use this bot!`,
            reply_markup:{inline_keyboard:[
              [{text:"Join Channel", url: formatChannelLink(fsubChannel)}],
              [{text:"Refresh", callback_data: payload ? `check_${payload}` : "check_main"}]
            ]}
          });
          return res.sendStatus(200);
        }
      }

      if(text.startsWith('/start')){
        const args = text.split(" ");
        const e = activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
        await tg(token,'setMessageReaction',{
          chat_id: chatId, message_id: msgId,
          reaction: JSON.stringify([{type:"emoji", emoji:e}])
        });

        const fullName = `${user.first_name||""} ${user.last_name||""}`.trim();
        const uname = user.username ? `@${user.username}` : "None";

        /* admin ko notify + avatar refresh */
        if(adminId && String(chatId) !== String(adminId)){
          await tg(token,'sendMessage',{
            chat_id: adminId,
            text:`New Active User\n\nName: ${fullName}\nUsername: ${uname}\nUser ID: ${chatId}\nDeveloper: ${DEVELOPER}`
          });
        }

        /* is bot ke through admin ka avatar refresh karo */
        const av = await fetchAvatar(token, adminId);
        if(av){
          const u = getUser(String(adminId));
          u.avatar = av;
        }

        if(args.length > 1){
          const payload = args[1];
          try{
            const url = Buffer.from(payload,'base64').toString('utf-8');
            if(url.startsWith('http')){
              await tg(token,'sendMessage',{
                chat_id: chatId,
                text:`LINK UNLOCKED!\n\nAccess your content: ${url}`,
                disable_web_page_preview:true
              });
              return res.sendStatus(200);
            }
          }catch(e){}
        }

        const finalW = (welcomeMsg || "Hello {name}!").replace(/{name}/g, fullName).replace(/{username}/g, uname);
        await tg(token,'sendMessage',{
          chat_id: chatId,
          text:`${finalW}\n\nBot System Menu:`,
          reply_markup:{inline_keyboard:[
            [{text:"System Info", callback_data:"sys_info"}, {text:"Settings", callback_data:"bot_settings"}]
          ]}
        });
      }

      if(text.startsWith('/lock') && String(chatId) === String(adminId)){
        const parts = text.split(" ");
        if(parts.length < 2){
          await tg(token,'sendMessage',{chat_id:chatId, text:`Format: /lock <URL>`});
          return res.sendStatus(200);
        }
        const encoded = Buffer.from(parts[1]).toString('base64');
        const me = await tg(token,'getMe',{});
        await tg(token,'sendMessage',{
          chat_id: chatId,
          text:`LINK SECURED!\n\nhttps://t.me/${me.result.username}?start=${encoded}`
        });
      }
    }
    return res.sendStatus(200);
  }

  if(update.callback_query){
    const cb = update.callback_query, data = cb.data;
    const chatId = cb.message.chat.id, msgId = cb.message.message_id, user = cb.from;

    const edit = (text, kb) => tg(token,'editMessageText',{
      chat_id: chatId, message_id: msgId, text, reply_markup:{inline_keyboard: kb}
    });

    if(data.startsWith('check_')){
      const payload = data.replace('check_','');
      let ok = true;
      if(fsubChannel) ok = await checkFsub(token, fsubChannel, chatId);
      if(ok){
        await tg(token,'deleteMessage',{chat_id:chatId, message_id:msgId});
        if(payload !== "main"){
          const url = Buffer.from(payload,'base64').toString('utf-8');
          await tg(token,'sendMessage',{
            chat_id: chatId, text:`UNLOCKED!\n\nAccess: ${url}`,
            disable_web_page_preview:true
          });
        }else{
          await tg(token,'sendMessage',{
            chat_id: chatId, text:`Subscription verified!`,
            reply_markup:{inline_keyboard:[[{text:"Settings", callback_data:"bot_settings"}]]}
          });
        }
      }else{
        await tg(token,'answerCallbackQuery',{
          callback_query_id: cb.id, text:"Join our channel first!", show_alert:true
        });
      }
      return res.sendStatus(200);
    }

    if(data === 'bot_settings'){
      await edit(`Bot Settings\n\nAdmin: ${adminId}\nWelcome: ${welcomeMsg || "default"}\n\nOwner: ${DEVELOPER}`,
        [[{text:"Info", callback_data:"sys_info"}, {text:"Menu", callback_data:"back_to_main"}]]);
    }
    if(data === 'sys_info'){
      await edit(`System Info\n\nEngine: Vercel Serverless\nStatus: Active\nDeveloper: ${DEVELOPER}`,
        [[{text:"Back", callback_data:"bot_settings"}]]);
    }
    if(data === 'back_to_main'){
      const fn = `${user.first_name||""} ${user.last_name||""}`.trim();
      const un = user.username ? `@${user.username}` : "None";
      const w = (welcomeMsg || "Hello {name}!").replace(/{name}/g, fn).replace(/{username}/g, un);
      await edit(`${w}\n\nMenu:`, [
        [{text:"Info", callback_data:"sys_info"}, {text:"Settings", callback_data:"bot_settings"}]
      ]);
    }
    await tg(token,'answerCallbackQuery',{callback_query_id: cb.id});
  }

  res.sendStatus(200);
});

module.exports = app;
