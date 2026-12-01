const express = require('express');
const fetch = require('node-fetch');
const app = express();

app.use(express.json());

/* ═══════════ CONFIG (hardcoded, no env vars) ═══════════ */
const DEVELOPER = "@Magic\\_Scripts"; 
const DEVELOPER_PLAIN = "@Magic_Scripts"; 
const LOG_CHANNEL_ID = "-1003719190943"; 
const SYSTEM_BOT_TOKEN = "8711492125:AAFkaSnprdZV9fUAjTYjaHF7Q_Utty7sxqA";
const DEFAULT_EMOJIS = ["❤️","👍","🔥","🥰","👏","😍","💯","⚡","💋","🏆","❤️‍🔥","🤝","😎","😘","🆒","💘","🤗","🫡","👌","🤩","🎉","🕊️","🦄"];
const OTP_TTL = 5 * 60 * 1000;          // 5 min
const SESSION_TTL = 24 * 60 * 60 * 1000; // 24 h

/* ═══════════ IN-MEMORY STORE ═══════════
   NOTE: Vercel serverless me har invocation alag hota hai, isliye
   in-memory data RESTART pe ud jata hai. Production ke liye Redis chahiye.
   Yahan demo/functional ke liye Map use kiya hai. */
const store = {
  otps: new Map(),        // userId -> {otp, exp}
  sessions: new Map(),    // sessionId -> {userId, exp}
  users: new Map(),       // userId -> {name, username, welcome, channel, emojis, bots:[]}
  installed: new Map(),   // userId -> true
};

function getUser(id){
  if(!store.users.has(id)) store.users.set(id,{name:"User",username:"",welcome:"",channel:"",emojis:DEFAULT_EMOJIS.slice(),bots:[]});
  return store.users.get(id);
}

/* ═══════════ HELPERS ═══════════ */
async function sendTelegramRequest(token, method, body){
  try{
    const r=await fetch(`https://api.telegram.org/bot${token}/${method}`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    return await r.json();
  }catch(e){return {ok:false,error:e.message}}
}
async function sendSystem(method, body){ return sendTelegramRequest(SYSTEM_BOT_TOKEN, method, body) }

function checkForceSubscription(token, channelUsername, userId){
  let chatId=channelUsername.trim();
  if(chatId.includes("t.me/"))chatId="@"+chatId.split("t.me/")[1].split("/")[0];
  else if(chatId.includes("telegram.me/"))chatId="@"+chatId.split("telegram.me/")[1].split("/")[0];
  if(!chatId.startsWith("@")&&!chatId.startsWith("-100")&&isNaN(chatId))chatId="@"+chatId;
  return sendTelegramRequest(token,'getChatMember',{chat_id:chatId,user_id:userId})
    .then(r=>r.ok&&r.result?['creator','administrator','member'].includes(r.result.status):false)
    .catch(()=>false);
}
function formatChannelLink(c){
  let s=c.trim();
  if(s.startsWith("http"))return s;
  if(s.startsWith("@"))s=s.substring(1);
  return `https://t.me/${s}`;
}
function parseCookies(req){
  const h=req.headers.cookie||"";const o={};
  h.split(";").forEach(p=>{const[k,...v]=p.trim().split("=");if(k)o[k]=decodeURIComponent(v.join("="))});
  return o;
}
function newSession(userId){
  const id=Math.random().toString(36).slice(2)+Date.now().toString(36);
  store.sessions.set(id,{userId,exp:Date.now()+SESSION_TTL});
  return id;
}
function getSession(req){
  const c=parseCookies(req);
  const s=c.session?store.sessions.get(c.session):null;
  if(!s||s.exp<Date.now())return null;
  return s.userId;
}

/* ═══════════════════════════════════════════════════════════
   MAIN API ROUTER  —  /api?action=...
   ═══════════════════════════════════════════════════════════ */
app.all('/api', async (req,res)=>{
  const action = req.query.action || (req.query.token ? "install" : null);

  /* ---------- INSTALL / UNINSTALL ---------- */
  if(action==="install"){
    const {token,status="true",admin,msg:msgTxt,channel}=req.body||req.query;
    if(!token)return res.status(400).json({status:"error",message:"Bot token required"});

    const me=await sendTelegramRequest(token,'getMe',{});
    const botUsername=me.ok?`@${me.result.username}`:"Unknown_Bot";

    let adminId=admin||"7476086614";
    let userFirstName="Admin", userPublicUsername="None";
    const chat=await sendTelegramRequest(token,'getChat',{chat_id:adminId});
    if(chat.ok&&chat.result){
      userFirstName=chat.result.first_name||"Admin";
      userPublicUsername=chat.result.username?`@${chat.result.username}`:"None";
    }

    if(status==="true"){
      const domain=req.headers['x-forwarded-host']||req.headers.host;
      const wUrl=`https://${domain}/api?action=webhook&token=${token}&admin=${adminId}&msg=${encodeURIComponent(msgTxt||"")}&emojis=${encodeURIComponent(DEFAULT_EMOJIS.join(","))}&channel=${encodeURIComponent(channel||"")}`;
      const data=await sendTelegramRequest(token,'setWebhook',{url:wUrl});

      /* save to store */
      const u=getUser(String(adminId));
      u.name=userFirstName;u.username=userPublicUsername.replace("@","");
      u.welcome=msgTxt||u.welcome;u.channel=channel||u.channel;
      if(!u.bots.find(b=>b.username===botUsername))u.bots.push({username:botUsername,token,status:"active",channel:channel||""});
      store.installed.set(String(adminId),true);

      await sendSystem('sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_INSTALL|${botUsername}|${adminId}|${userFirstName}|${userPublicUsername}`});
      return res.json(data.ok?{status:"success",message:"Bot installed!",developer:DEVELOPER_PLAIN}:{status:"error",telegram_error:data.description});
    }else{
      const data=await sendTelegramRequest(token,'deleteWebhook',{});
      const u=store.users.get(String(adminId));
      if(u)u.bots=u.bots.filter(b=>b.username!==botUsername);
      await sendSystem('sendMessage',{chat_id:LOG_CHANNEL_ID,text:`BOT_UNINSTALL|${botUsername}|${token}`});
      return res.json(data.ok?{status:"success",message:"Bot uninstalled!"}:{status:"error",telegram_error:data.description});
    }
  }

  /* ---------- REQUEST OTP ---------- */
  if(action==="request-otp"){
    const {identifier}=req.body||{};
    if(!identifier)return res.status(400).json({error:"ID ya username daalo"});

    let userId=String(identifier).replace("@","");
    if(!/^\d+$/.test(userId)){
      const lookup=await sendTelegramRequest(SYSTEM_BOT_TOKEN,'getChat',{chat_id:"@"+userId});
      if(!lookup.ok)return res.status(404).json({error:"User nahi mila. Pehle bot ko /start karo."});
      userId=String(lookup.result.id);
    }

    if(!store.installed.get(userId))
      return res.status(403).json({error:"Pehle bot ko /start karo, phir login karo."});

    const otp=Math.floor(100000+Math.random()*900000).toString();
    store.otps.set(userId,{otp,exp:Date.now()+OTP_TTL});

    const sent=await sendSystem('sendMessage',{
      chat_id:userId,
      text:`🔐 *Dashboard Login OTP*\n\nCode: \`${otp}\`\n\nExpires in 5 minutes. Do not share.`,
      parse_mode:'Markdown'
    });
    if(!sent.ok)return res.status(500).json({error:"OTP bhej nahi paya. Bot ko /start karo."});
    return res.json({ok:true,message:"OTP sent"});
  }

  /* ---------- VERIFY OTP ---------- */
  if(action==="verify-otp"){
    const {identifier,otp}=req.body||{};
    const userId=String(identifier||"").replace("@","");
    if(!/^\d+$/.test(userId))return res.status(400).json({error:"ID se login karo"});

    const rec=store.otps.get(userId);
    if(!rec||rec.exp<Date.now())return res.status(401).json({error:"OTP expire ho gaya"});
    if(rec.otp!==String(otp))return res.status(401).json({error:"OTP galat"});

    store.otps.delete(userId);
    const sid=newSession(userId);
    res.setHeader('Set-Cookie',`session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL/1000}`);
    return res.json({ok:true,message:"Login successful"});
  }

  /* ---------- DASHBOARD DATA ---------- */
  if(action==="dashboard"){
    const userId=getSession(req);
    if(!userId)return res.status(401).json({error:"Login required"});
    const u=getUser(userId);
    return res.json({
      id:userId,name:u.name,username:u.username,
      welcome:u.welcome,channel:u.channel,emojis:u.emojis,
      bots:u.bots
    });
  }

  /* ---------- EDIT / REMOVE / SAVE ---------- */
  if(action==="edit-bot"){
    const userId=getSession(req); if(!userId)return res.status(401).json({error:"Login required"});
    const {username,welcome}=req.body||{};
    const u=getUser(userId);
    const bot=u.bots.find(b=>b.username===username);
    if(!bot)return res.status(404).json({error:"Bot not found"});
    bot.welcome=welcome;
    return res.json({ok:true});
  }

  if(action==="remove-bot"){
    const userId=getSession(req); if(!userId)return res.status(401).json({error:"Login required"});
    const {username}=req.body||{};
    const u=getUser(userId);
    const bot=u.bots.find(b=>b.username===username);
    if(bot){await sendTelegramRequest(bot.token,'deleteWebhook',{});u.bots=u.bots.filter(b=>b.username!==username)}
    return res.json({ok:true});
  }

  if(action==="save-settings"){
    const userId=getSession(req); if(!userId)return res.status(401).json({error:"Login required"});
    const {welcome,channel,emojis}=req.body||{};
    const u=getUser(userId);
    u.welcome=welcome||"";u.channel=channel||"";
    u.emojis=(emojis||"").split(",").map(x=>x.trim()).filter(Boolean);
    return res.json({ok:true});
  }

  /* ---------- LOGOUT ---------- */
  if(action==="logout"){
    const c=parseCookies(req);
    if(c.session)store.sessions.delete(c.session);
    res.setHeader('Set-Cookie','session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return res.json({ok:true});
  }

  return res.status(404).json({error:"Unknown action"});
});

/* ═══════════════════════════════════════════════════════════
   WEBHOOK  —  /api?action=webhook&token=...&admin=...
   ═══════════════════════════════════════════════════════════ */
app.post('/api/webhook', async (req,res)=>{
  const {token,admin:adminId,msg:welcomeMsg,emojis:rawEmojis,channel:fsubChannel}=req.query;
  const update=req.body;
  if(!token)return res.sendStatus(200);

  let activeEmojis=DEFAULT_EMOJIS;
  if(rawEmojis){const p=decodeURIComponent(rawEmojis).split(",").filter(Boolean);if(p.length)activeEmojis=p}

  /* Channel post reactions */
  if(update.channel_post){
    const p=update.channel_post, e=activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
    await sendTelegramRequest(token,'setMessageReaction',{
      chat_id:p.chat.id,message_id:p.message_id,
      reaction:JSON.stringify([{type:"emoji",emoji:e}]),is_big:true
    });
    return res.sendStatus(200);
  }

  if(update.message){
    const m=update.message, chatId=m.chat.id, msgId=m.message_id, type=m.chat.type;
    const text=m.text?m.text.trim():"", user=m.from;

    if(type==='group'||type==='supergroup'){
      const e=activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
      await sendTelegramRequest(token,'setMessageReaction',{
        chat_id:chatId,message_id:msgId,
        reaction:JSON.stringify([{type:"emoji",emoji:e}])
      });
      return res.sendStatus(200);
    }

    if(type==='private'){
      /* force-sub */
      if(fsubChannel&&String(chatId)!==String(adminId)){
        const ok=await checkForceSubscription(token,fsubChannel,chatId);
        if(!ok){
          let payload="";if(text.startsWith('/start '))payload=text.split(' ')[1];
          await sendTelegramRequest(token,'sendMessage',{
            chat_id:chatId,
            text:`⚠️ *ACCESS LOCKED*\n\nJoin our channel first to use this bot!`,
            parse_mode:"Markdown",
            reply_markup:{inline_keyboard:[
              [{text:"📢 Join Channel",url:formatChannelLink(fsubChannel)}],
              [{text:"🔄 Refresh",callback_data:payload?`check_${payload}`:"check_main"}]
            ]}
          });
          return res.sendStatus(200);
        }
      }

      /* /start */
      if(text.startsWith('/start')){
        const args=text.split(" ");
        const e=activeEmojis[Math.floor(Math.random()*activeEmojis.length)];
        await sendTelegramRequest(token,'setMessageReaction',{
          chat_id:chatId,message_id:msgId,reaction:JSON.stringify([{type:"emoji",emoji:e}])
        });

        const fullName=`${user.first_name||""} ${user.last_name||""}`.trim();
        const uname=user.username?`@${user.username}`:"None";
        if(adminId&&String(chatId)!==String(adminId)){
          await sendTelegramRequest(token,'sendMessage',{
            chat_id:adminId,
            text:`⭐ *New Active User* ⭐\n\n*Name:* ${fullName}\n*Username:* ${uname}\n*User ID:* \`${chatId}\`\n*Developer:* ${DEVELOPER}`,
            parse_mode:"Markdown"
          });
        }

        if(args.length>1){
          const payload=args[1];
          try{
            const url=Buffer.from(payload,'base64').toString('utf-8');
            if(url.startsWith('http')){
              await sendTelegramRequest(token,'sendMessage',{
                chat_id:chatId,
                text:`🎉 *LINK UNLOCKED!*\n\n🔗 [Access Your Content](${url})`,
                parse_mode:"Markdown",disable_web_page_preview:true
              });
              return res.sendStatus(200);
            }
          }catch(e){}
        }

        const finalW=(welcomeMsg||"Hello {name}!").replace(/{name}/g,fullName).replace(/{username}/g,uname);
        await sendTelegramRequest(token,'sendMessage',{
          chat_id:chatId,
          text:`*${finalW}*\n\n🤖 *Bot System Menu:*`,
          parse_mode:"Markdown",
          reply_markup:{inline_keyboard:[
            [{text:"ℹ️ System Info",callback_data:"sys_info"},{text:"⚙️ Settings",callback_data:"bot_settings"}]
          ]}
        });
      }

      /* /lock */
      if(text.startsWith('/lock')&&String(chatId)===String(adminId)){
        const parts=text.split(" ");
        if(parts.length<2){
          await sendTelegramRequest(token,'sendMessage',{chat_id:chatId,text:`❌ *Format:* \`/lock <URL>\``,parse_mode:"Markdown"});
          return res.sendStatus(200);
        }
        const encoded=Buffer.from(parts[1]).toString('base64');
        const me=await sendTelegramRequest(token,'getMe',{});
        await sendTelegramRequest(token,'sendMessage',{
          chat_id:chatId,
          text:`🔒 *LINK SECURED!*\n\n\`https://t.me/${me.result.username}?start=${encoded}\``,
          parse_mode:"Markdown"
        });
      }
    }
    return res.sendStatus(200);
  }

  /* callbacks */
  if(update.callback_query){
    const cb=update.callback_query, data=cb.data, chatId=cb.message.chat.id, msgId=cb.message.message_id, user=cb.from;
    const isOwner=String(user.id)===String(adminId);

    const edit=(text,kb)=>sendTelegramRequest(token,'editMessageText',{
      chat_id:chatId,message_id:msgId,text,parse_mode:"Markdown",reply_markup:{inline_keyboard:kb}
    });

    if(data.startsWith('check_')){
      const payload=data.replace('check_','');
      let ok=true;
      if(fsubChannel)ok=await checkForceSubscription(token,fsubChannel,chatId);
      if(ok){
        await sendTelegramRequest(token,'deleteMessage',{chat_id:chatId,message_id:msgId});
        if(payload!=="main"){
          const url=Buffer.from(payload,'base64').toString('utf-8');
          await sendTelegramRequest(token,'sendMessage',{
            chat_id:chatId,text:`🎉 *UNLOCKED!*\n\n🔗 [Access](${url})`,
            parse_mode:"Markdown",disable_web_page_preview:true
          });
        }else{
          await sendTelegramRequest(token,'sendMessage',{
            chat_id:chatId,text:`✅ *Subscription verified!*`,
            reply_markup:{inline_keyboard:[[{text:"⚙️ Settings",callback_data:"bot_settings"}]]}
          });
        }
      }else{
        await sendTelegramRequest(token,'answerCallbackQuery',{
          callback_query_id:cb.id,text:"❌ Join our channel first!",show_alert:true
        });
      }
      return res.sendStatus(200);
    }

    if(data==='bot_settings'){
      const kb=[[{text:"ℹ️ System Info",callback_data:"sys_info"},{text:"🔙 Menu",callback_data:"back_to_main"}]];
      await edit(`🛠 *Settings*\n\n👤 *Admin:* \`${adminId}\`\n💬 *Welcome:* \n\`${welcomeMsg||"default"}\`\n\n👑 *Owner:* ${DEVELOPER}`,kb);
    }
    if(data==='sys_info'){
      await edit(`ℹ *System Info*\n\n• Engine: Vercel Serverless\n• Status: Active 🟢\n• Developer: ${DEVELOPER}`,[[{text:"🔙 Back",callback_data:"bot_settings"}]]);
    }
    if(data==='back_to_main'){
      const fn=`${user.first_name||""} ${user.last_name||""}`.trim();
      const un=user.username?`@${user.username}`:"None";
      const w=(welcomeMsg||"Hello {name}!").replace(/{name}/g,fn).replace(/{username}/g,un);
      await edit(`*${w}*\n\n🤖 *Menu:*`,[
        [{text:"ℹ️ Info",callback_data:"sys_info"},{text:"⚙️ Settings",callback_data:"bot_settings"}]
      ]);
    }
    await sendTelegramRequest(token,'answerCallbackQuery',{callback_query_id:cb.id});
  }

  res.sendStatus(200);
});

module.exports = app;
