const express = require('express');
const fetch = require('node-fetch');
const app = express();

app.use(express.json());

/* ═══════════════════════════════════════════════════════════
   CONFIG  (hardcoded, no env vars)
   ═══════════════════════════════════════════════════════════ */
const DEVELOPER      = "@Magic\\_Scripts";
const DEVELOPER_PLAIN= "@Magic_Scripts";
const LOG_CHANNEL_ID = "-000000";                        // apna log channel id daal
const SYSTEM_BOT_TOKEN = "9036197151:AAEfMk4fVudl4M-zn9jA-GsDfU7Wj7UQ4mA"; // fallback only
const DEFAULT_EMOJIS = ["❤️","👍","🔥","🥰","👏","😍","💯","⚡","💋","🏆","❤️‍🔥","🤝","😎","😘","🆒","💘","🤗","🫡","👌","🤩","🎉","🕊️","🦄"];
const OTP_TTL     = 5 * 60 * 1000;
const SESSION_TTL = 24 * 60 * 60 * 1000;

/* ═══════════════════════════════════════════════════════════
   STORE (in-memory — demo ke liye; real pe Redis lagana)
   ═══════════════════════════════════════════════════════════ */
const store = {
  otps: new Map(),      // userId -> {otp, exp}
  sessions: new Map(),  // sessionId -> {userId, exp}
  users: new Map(),     // userId -> user object
  installed: new Map(), // userId -> true
};

function getUser(id){
  if(!store.users.has(id)){
    store.users.set(id,{
      id:String(id), name:"User", username:"",
      welcome:"Hello {name}, reaction bot is active!",
      channel:"", emojis:DEFAULT_EMOJIS.slice(),
      bots:[]  // [{username, token, status, channel, welcome}]
    });
  }
  return store.users.get(id);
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

/* user ke saare installed bot tokens */
function userBotTokens(userId){
  const u = store.users.get(String(userId));
  if(!u) return [];
  return u.bots.filter(b => b.status === "active").map(b => b.token);
}

/* ═══════════════════════════════════════════════════════════
   MAIN API ROUTER  —  /api?action=...
   ═══════════════════════════════════════════════════════════ */
app.all('/api', async (req, res) => {

  /* ─────────────── INSTALL (NO LOGIN) ─────────────── */
  if(actionOf(req) === "install"){
    const {token, status = "true", admin, msg: msgTxt, channel} = merge(req);
    if(!token) return res.status(400).json({status:"error", message:"Bot token required"});

    // bot info
    const me = await tg(token, 'getMe', {});
    if(!me.ok) return res.status(400).json({status:"error", message:"Invalid bot token"});
    const botUsername = "@" + me.result.username;

    // admin info (agar admin diya hai)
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
      // webhook set
      const domain = req.headers['x-forwarded-host'] || req.headers.host;
      const webhookUrl = `https://${domain}/api?action=webhook&token=${token}` +
        `&admin=${encodeURIComponent(adminId)}` +
        `&msg=${encodeURIComponent(msgTxt || "")}` +
        `&emojis=${encodeURIComponent(DEFAULT_EMOJIS.join(","))}` +
        `&channel=${encodeURIComponent(channel || "")}`;

      const data = await tg(token, 'setWebhook', {url: webhookUrl});

      // save user + bot
      if(adminId){
        const u = getUser(String(adminId));
        u.name = userFirstName;
        u.username = userPublicUsername.replace("@","");
        if(msgTxt) u.welcome = msgTxt;
        if(channel) u.channel = channel;
        const existing = u.bots.find(b => b.username === botUsername);
        if(existing){
          existing.token = token; existing.status = "active"; existing.channel = channel || "";
        } else {
          u.bots.push({username: botUsername, token, status:"active", channel: channel || "", welcome: msgTxt || u.welcome});
        }
        store.installed.set(String(adminId), true);
      }

      // log (best-effort, silently fail if placeholder)
      tg(SYSTEM_BOT_TOKEN,'sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_INSTALL|${botUsername}|${adminId}|${userFirstName}`}).catch(()=>{});

      if(data.ok) return res.json({status:"success", message:"Bot installed successfully!", bot:botUsername, developer:DEVELOPER_PLAIN, adminId});
      return res.status(400).json({status:"error", telegram_error:data.description || "Webhook failed"});
    } else {
      const data = await tg(token, 'deleteWebhook', {});
      if(adminId){
        const u = store.users.get(String(adminId));
        if(u) u.bots = u.bots.filter(b => b.username !== botUsername);
      }
      tg(SYSTEM_BOT_TOKEN,'sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_UNINSTALL|${botUsername}|${adminId}`}).catch(()=>{});
      if(data.ok) return res.json({status:"success", message:"Bot uninstalled!"});
      return res.status(400).json({status:"error", telegram_error:data.description});
    }
  }

  /* ─────────────── REQUEST OTP ─────────────── */
  if(actionOf(req) === "request-otp"){
    const {identifier} = req.body || {};
    if(!identifier) return res.status(400).json({error:"ID ya @username daalo"});

    let userId = String(identifier).replace("@","").trim();
    if(!/^\d+$/.test(userId)){
      return res.status(400).json({error:"Telegram numeric ID use karo (username se OTP nahi jayega)"});
    }

    // installed check
    if(!store.installed.get(userId)){
      return res.status(403).json({error:"Pehle Install tab me apna bot install karo, phir login karo"});
    }

    // us user ke bots me se koi ek bot token nikal — usi se OTP bhejenge
    const tokens = userBotTokens(userId);
    if(!tokens.length){
      return res.status(403).json({error:"Koi active bot nahi mila. Dobara install karo."});
    }

    const otp = Math.floor(100000 + Math.random()*900000).toString();
    store.otps.set(userId, {otp, exp: Date.now() + OTP_TTL});

    // try each bot token until one succeeds
    let sent = false, lastErr = "";
    for(const t of tokens){
      const r = await tg(t,'sendMessage',{
        chat_id: userId,
        text:`🔐 *Dashboard Login OTP*\n\nCode: \`${otp}\`\n\nExpires in 5 minutes. Do not share.`,
        parse_mode:'Markdown'
      });
      if(r.ok){ sent = true; break; }
      lastErr = r.description || r.error || "unknown";
    }

    if(!sent) return res.status(500).json({error:"OTP bhej nahi paya. Bot ko /start karo. ("+lastErr+")"});
    return res.json({ok:true, message:"OTP sent to your Telegram"});
  }

  /* ─────────────── VERIFY OTP ─────────────── */
  if(actionOf(req) === "verify-otp"){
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

  /* ─────────────── DASHBOARD DATA ─────────────── */
  if(actionOf(req) === "dashboard"){
    const userId = getSession(req);
    if(!userId) return res.status(401).json({error:"Login required"});
    const u = getUser(userId);
    return res.json({
      id: userId, name: u.name, username: u.username,
      welcome: u.welcome, channel: u.channel, emojis: u.emojis,
      bots: u.bots
    });
  }

  /* ─────────────── EDIT BOT ─────────────── */
  if(actionOf(req) === "edit-bot"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {username, welcome, channel} = req.body || {};
    const u = getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if(!bot) return res.status(404).json({error:"Bot not found"});

    if(typeof welcome === "string") bot.welcome = welcome;
    if(typeof channel === "string") bot.channel = channel;

    // webhook re-set with updated values
    try{
      const domain = req.headers['x-forwarded-host'] || req.headers.host;
      const wUrl = `https://${domain}/api?action=webhook&token=${bot.token}` +
        `&admin=${encodeURIComponent(userId)}` +
        `&msg=${encodeURIComponent(bot.welcome || u.welcome || "")}` +
        `&emojis=${encodeURIComponent((u.emojis || DEFAULT_EMOJIS).join(","))}` +
        `&channel=${encodeURIComponent(bot.channel || "")}`;
      await tg(bot.token,'setWebhook',{url:wUrl});
    }catch(e){}

    return res.json({ok:true});
  }

  /* ─────────────── REMOVE BOT ─────────────── */
  if(actionOf(req) === "remove-bot"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {username} = req.body || {};
    const u = getUser(userId);
    const bot = u.bots.find(b => b.username === username);
    if(bot) await tg(bot.token,'deleteWebhook',{});
    u.bots = u.bots.filter(b => b.username !== username);
    return res.json({ok:true});
  }

  /* ─────────────── SAVE SETTINGS ─────────────── */
  if(actionOf(req) === "save-settings"){
    const userId = getSession(req); if(!userId) return res.status(401).json({error:"Login required"});
    const {welcome, channel, emojis} = req.body || {};
    const u = getUser(userId);
    if(typeof welcome === "string") u.welcome = welcome;
    if(typeof channel === "string") u.channel = channel;
    if(typeof emojis === "string") u.emojis = emojis.split(",").map(x=>x.trim()).filter(Boolean);
    return res.json({ok:true});
  }

  /* ─────────────── LOGOUT ─────────────── */
  if(actionOf(req) === "logout"){
    const c = parseCookies(req);
    if(c.session) store.sessions.delete(c.session);
    res.setHeader('Set-Cookie','session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return res.json({ok:true});
  }

  return res.status(404).json({error:"Unknown action"});
});

/* ═══════════════════════════════════════════════════════════
   WEBHOOK
   ═══════════════════════════════════════════════════════════ */
app.post('/api', async (req,res) => {
  // action=webhook bhi yahan aayega (same handler)
  if(req.query.action !== "webhook") return res.status(404).json({error:"Unknown action"});

  const {token, admin: adminId, msg: welcomeMsg, emojis: rawEmojis, channel: fsubChannel} = req.query;
  const update = req.body;
  if(!token) return res.sendStatus(200);

  let activeEmojis = DEFAULT_EMOJIS;
  if(rawEmojis){
    const p = decodeURIComponent(rawEmojis).split(",").filter(Boolean);
    if(p.length) activeEmojis = p;
  }

  /* Channel post reactions */
  if(update.channel_post){
    const p = update.channel_post;
    const e = activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
    await tg(token,'setMessageReaction',{
      chat_id: p.chat.id, message_id: p.message_id,
      reaction: JSON.stringify([{type:"emoji", emoji:e}]), is_big: true
    });
    return res.sendStatus(200);
  }

  /* Messages */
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
      // force-sub
      if(fsubChannel && String(chatId) !== String(adminId)){
        const ok = await checkFsub(token, fsubChannel, chatId);
        if(!ok){
          let payload = ""; if(text.startsWith('/start ')) payload = text.split(' ')[1];
          await tg(token,'sendMessage',{
            chat_id: chatId,
            text:`⚠️ *ACCESS LOCKED*\n\nJoin our channel first to use this bot!`,
            parse_mode:"Markdown",
            reply_markup:{inline_keyboard:[
              [{text:"📢 Join Channel", url: formatChannelLink(fsubChannel)}],
              [{text:"🔄 Refresh", callback_data: payload ? `check_${payload}` : "check_main"}]
            ]}
          });
          return res.sendStatus(200);
        }
      }

      // /start
      if(text.startsWith('/start')){
        const args = text.split(" ");
        const e = activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
        await tg(token,'setMessageReaction',{
          chat_id: chatId, message_id: msgId,
          reaction: JSON.stringify([{type:"emoji", emoji:e}])
        });

        const fullName = `${user.first_name||""} ${user.last_name||""}`.trim();
        const uname = user.username ? `@${user.username}` : "None";

        if(adminId && String(chatId) !== String(adminId)){
          await tg(token,'sendMessage',{
            chat_id: adminId,
            text:`⭐ *New Active User* ⭐\n\n*Name:* ${fullName}\n*Username:* ${uname}\n*User ID:* \`${chatId}\`\n*Developer:* ${DEVELOPER}`,
            parse_mode:"Markdown"
          });
        }

        // unlock link
        if(args.length > 1){
          const payload = args[1];
          try{
            const url = Buffer.from(payload,'base64').toString('utf-8');
            if(url.startsWith('http')){
              await tg(token,'sendMessage',{
                chat_id: chatId,
                text:`🎉 *LINK UNLOCKED!*\n\n🔗 [Access Your Content](${url})`,
                parse_mode:"Markdown", disable_web_page_preview:true
              });
              return res.sendStatus(200);
            }
          }catch(e){}
        }

        const finalW = (welcomeMsg || "Hello {name}!").replace(/{name}/g, fullName).replace(/{username}/g, uname);
        await tg(token,'sendMessage',{
          chat_id: chatId,
          text:`*${finalW}*\n\n🤖 *Bot System Menu:*`,
          parse_mode:"Markdown",
          reply_markup:{inline_keyboard:[
            [{text:"ℹ️ System Info", callback_data:"sys_info"}, {text:"⚙️ Settings", callback_data:"bot_settings"}]
          ]}
        });
      }

      // /lock
      if(text.startsWith('/lock') && String(chatId) === String(adminId)){
        const parts = text.split(" ");
        if(parts.length < 2){
          await tg(token,'sendMessage',{chat_id:chatId, text:`❌ *Format:* \`/lock <URL>\``, parse_mode:"Markdown"});
          return res.sendStatus(200);
        }
        const encoded = Buffer.from(parts[1]).toString('base64');
        const me = await tg(token,'getMe',{});
        await tg(token,'sendMessage',{
          chat_id: chatId,
          text:`🔒 *LINK SECURED!*\n\n\`https://t.me/${me.result.username}?start=${encoded}\``,
          parse_mode:"Markdown"
        });
      }
    }
    return res.sendStatus(200);
  }

  /* Callbacks */
  if(update.callback_query){
    const cb = update.callback_query, data = cb.data;
    const chatId = cb.message.chat.id, msgId = cb.message.message_id, user = cb.from;

    const edit = (text, kb) => tg(token,'editMessageText',{
      chat_id: chatId, message_id: msgId, text, parse_mode:"Markdown", reply_markup:{inline_keyboard: kb}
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
            chat_id: chatId, text:`🎉 *UNLOCKED!*\n\n🔗 [Access](${url})`,
            parse_mode:"Markdown", disable_web_page_preview:true
          });
        }else{
          await tg(token,'sendMessage',{
            chat_id: chatId, text:`✅ *Subscription verified!*`,
            reply_markup:{inline_keyboard:[[{text:"⚙️ Settings", callback_data:"bot_settings"}]]}
          });
        }
      }else{
        await tg(token,'answerCallbackQuery',{
          callback_query_id: cb.id, text:"❌ Join our channel first!", show_alert:true
        });
      }
      return res.sendStatus(200);
    }

    if(data === 'bot_settings'){
      await edit(`🛠 *Settings*\n\n👤 *Admin:* \`${adminId}\`\n💬 *Welcome:* \n\`${welcomeMsg || "default"}\`\n\n👑 *Owner:* ${DEVELOPER}`,
        [[{text:"ℹ️ Info", callback_data:"sys_info"}, {text:"🔙 Menu", callback_data:"back_to_main"}]]);
    }
    if(data === 'sys_info'){
      await edit(`ℹ *System Info*\n\n• Engine: Vercel Serverless\n• Status: Active 🟢\n• Developer: ${DEVELOPER}`,
        [[{text:"🔙 Back", callback_data:"bot_settings"}]]);
    }
    if(data === 'back_to_main'){
      const fn = `${user.first_name||""} ${user.last_name||""}`.trim();
      const un = user.username ? `@${user.username}` : "None";
      const w = (welcomeMsg || "Hello {name}!").replace(/{name}/g, fn).replace(/{username}/g, un);
      await edit(`*${w}*\n\n🤖 *Menu:*`, [
        [{text:"ℹ️ Info", callback_data:"sys_info"}, {text:"⚙️ Settings", callback_data:"bot_settings"}]
      ]);
    }
    await tg(token,'answerCallbackQuery',{callback_query_id: cb.id});
  }

  res.sendStatus(200);
});

/* ═══════════════════════════════════════════════════════════
   HELPERS
   ═══════════════════════════════════════════════════════════ */
function actionOf(req){
  if(req.query.action) return req.query.action;
  // legacy: /api?token=... (install)
  if(req.query.token) return "install";
  return null;
}
function merge(req){
  return Object.assign({}, req.query, req.body || {});
}

module.exports = app;
