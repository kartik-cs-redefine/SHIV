// SHIV Academic Excellence — Deadline & Streak Alerts API
// Supports Email (Gmail SMTP) + Telegram Deep-Link / QR Opt-In + Live Coding Streak Diagnostics + Supabase Sync.

const {
  checkLimit,
  escHtml,
  cleanStr,
  isValidEmail,
  getSmtpConfig,
  sendGmailSmtp,
  sendTelegramMessage,
  buildNotificationEmail,
  parseJsonBody,
  resolveSupabaseUser,
} = require("./feedback");
const {
  parseGitHubHandle,
  parseLeetCodeHandle,
  fetchGitHubProfile,
  fetchLeetCodeProfile,
} = require("./coding-profile");

const botMetaCache = { token: "", data: null, exp: 0 };
// In-memory link store & polling cursor for single-instance / polling setups
const verifiedLinks = new Map();
let lastTgUpdateOffset = 0;

function getAlertsBotToken() {
  return (process.env.TELEGRAM_ALERTS_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();
}

function getSupabaseEnv() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  const serviceKey = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return { url, anonKey, serviceKey };
}

function buildSupabaseHeaders(apiKey, userJwt = "", extra = {}) {
  const headers = { ...extra, apikey: apiKey };
  const bearer = userJwt || (apiKey && !String(apiKey).startsWith("sb_") ? apiKey : "");
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  return headers;
}

async function getBotMeta(botToken) {
  if (!botToken) return { configured: false, username: "", firstName: "" };
  const now = Date.now();
  if (botMetaCache.token === botToken && botMetaCache.data && botMetaCache.exp > now) {
    return botMetaCache.data;
  }
  try {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, {
      signal: AbortSignal.timeout(5000),
    });
    const json = await resp.json().catch(() => ({}));
    if (resp.ok && json.ok && json.result?.username) {
      const data = {
        configured: true,
        username: String(json.result.username),
        firstName: String(json.result.first_name || "SHIV Alerts"),
      };
      botMetaCache.token = botToken;
      botMetaCache.data = data;
      botMetaCache.exp = now + 10 * 60 * 1000;
      return data;
    }
  } catch {}
  return { configured: true, username: "", firstName: "SHIV Alerts" };
}

function getResetCountdown() {
  const now = new Date();
  const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
  const msLeft = Math.max(0, nextUtcMidnight - now.getTime());
  const totalMin = Math.floor(msLeft / 60000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return {
    utcToday: now.toISOString().slice(0, 10),
    hoursFloat: Number((msLeft / 3600000).toFixed(2)),
    label: `${hours}h ${String(mins).padStart(2, "0")}m`,
    istResetTime: "05:30 AM IST",
  };
}

async function resolveSupabaseUserId(accessToken) {
  const { url, anonKey } = getSupabaseEnv();
  if (!url || !anonKey || !accessToken) return "";
  try {
    const resp = await fetch(`${url}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return "";
    const user = await resp.json().catch(() => null);
    return user?.id ? String(user.id) : "";
  } catch {
    return "";
  }
}

async function upsertAlertSubscription({ accessToken, row }) {
  const { url, anonKey, serviceKey } = getSupabaseEnv();
  if (!url || (!anonKey && !serviceKey)) return { ok: false, reason: "supabase_unconfigured" };
  const apiKey = serviceKey || anonKey;
  if (!apiKey || (!serviceKey && !accessToken)) return { ok: false, reason: "no_auth_token" };

  try {
    const resp = await fetch(`${url}/rest/v1/alert_subscriptions?on_conflict=user_id`, {
      method: "POST",
      headers: buildSupabaseHeaders(apiKey, serviceKey ? "" : accessToken, {
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=representation",
      }),
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(6500),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      return { ok: false, status: resp.status, error: errText.slice(0, 220) };
    }
    const saved = await resp.json().catch(() => []);
    return { ok: true, row: Array.isArray(saved) ? saved[0] || null : saved };
  } catch (err) {
    return { ok: false, error: err?.message || "network_error" };
  }
}

async function getSubByUserId(userId) {
  const { url, serviceKey } = getSupabaseEnv();
  if (!url || !serviceKey || !userId) return null;
  try {
    const resp = await fetch(`${url}/rest/v1/alert_subscriptions?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`, {
      headers: buildSupabaseHeaders(serviceKey),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const rows = await resp.json().catch(() => []);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

async function getSubByTelegramToken(token) {
  const { url, serviceKey } = getSupabaseEnv();
  if (!url || !serviceKey || !token) return null;
  try {
    const resp = await fetch(`${url}/rest/v1/alert_subscriptions?telegram_token=eq.${encodeURIComponent(token)}&select=*&limit=1`, {
      headers: buildSupabaseHeaders(serviceKey),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const rows = await resp.json().catch(() => []);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

async function updateSubByTelegramToken(token, chatId, telegramUsername) {
  const { url, serviceKey } = getSupabaseEnv();
  if (!url || !serviceKey || !token) return { ok: false };
  try {
    const resp = await fetch(`${url}/rest/v1/alert_subscriptions?telegram_token=eq.${encodeURIComponent(token)}`, {
      method: "PATCH",
      headers: buildSupabaseHeaders(serviceKey, "", { "Content-Type": "application/json" }),
      body: JSON.stringify({
        telegram_chat_id: String(chatId),
        telegram_username: cleanStr(telegramUsername, 64),
        telegram_enabled: true,
        updated_at: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(6000),
    });
    return { ok: resp.ok };
  } catch {
    return { ok: false };
  }
}

async function sendTelegramLinkedWelcome(botToken, chatId, usernameLabel) {
  return sendTelegramMessage(
    botToken,
    chatId,
    [
      `<b>SHIV · Academic Excellence — Alerts Linked</b>`,
      ``,
      `Hey ${escHtml(usernameLabel || "Student")}! Your Telegram is now connected for automated study & streak reminders.`,
      ``,
      `• GitHub green-box reset warnings (6h & 1h before 05:30 AM IST)`,
      `• LeetCode daily question & streak reminders`,
      `• My To-Do evening pending task summary`,
      ``,
      `<i>You can customize or pause any rule anytime inside the Alerts panel on SHIV.</i>`,
    ].join("\n")
  );
}

async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  const botToken = getAlertsBotToken();
  const smtp = getSmtpConfig();
  const sb = getSupabaseEnv();
  let reqUrl;
  try {
    reqUrl = new URL(req.url || "/", "http://localhost");
  } catch {
    return res.status(400).json({ error: "Invalid request URL." });
  }

  if (req.method === "GET") {
    const action = cleanStr(reqUrl.searchParams.get("action") || "bot_info", 32);
    if (action !== "bot_info") {
      return res.status(400).json({ error: "Unsupported GET action." });
    }
    const meta = await getBotMeta(botToken);
    return res.status(200).json({
      ok: true,
      telegramReady: Boolean(botToken && meta.username),
      botUsername: meta.username || "",
      botFirstName: meta.firstName || "SHIV Alerts",
      deepLinkBase: meta.username ? `https://t.me/${meta.username}` : "",
      emailReady: smtp.ready,
      cronServiceReady: Boolean(sb.serviceKey),
      countdown: getResetCountdown(),
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const body = parseJsonBody(req);
  const action = cleanStr(body.action || reqUrl.searchParams.get("action") || "", 32);

  // Telegram Bot Webhook receiver (fail-closed unless TELEGRAM_WEBHOOK_SECRET is configured and matches)
  if (action === "webhook") {
    const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
    if (!expectedSecret || req.headers["x-telegram-bot-api-secret-token"] !== expectedSecret) {
      return res.status(403).json({ error: "Invalid or unconfigured webhook secret" });
    }
    const msg = body.message || body.edited_message || null;
    const text = cleanStr(msg?.text, 128);
    const chatId = msg?.chat?.id ? String(msg.chat.id) : "";
    const uname = cleanStr(msg?.from?.username ? `@${msg.from.username}` : msg?.from?.first_name || "Student", 64);
    const match = text.match(/^\/start(?:@\S+)?\s+([A-Za-z0-9_-]{8,48})/);
    if (chatId && match) {
      const token = match[1];
      verifiedLinks.set(token, { chatId, telegramUsername: uname, linkedAt: new Date().toISOString() });
      await Promise.allSettled([
        updateSubByTelegramToken(token, chatId, uname),
        sendTelegramLinkedWelcome(botToken, chatId, uname),
      ]);
    }
    return res.status(200).json({ ok: true });
  }

  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.socket?.remoteAddress || "unknown";
  const clientId = cleanStr(req.headers["x-shiv-client"], 64);
  const bearerHeader = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const accessToken = bearerHeader || cleanStr(body.accessToken, 4096);

  if (action === "check_now") {
    const lim = checkLimit(ip, clientId, { prefix: "al_chk", maxClient: 20, maxIp: 60 });
    if (!lim.ok) {
      res.setHeader("Retry-After", String(lim.retryAfterSec));
      return res.status(429).json({ error: "Rate limit reached. Please wait a minute and retry." });
    }
    const gh = parseGitHubHandle(body.githubHandle || "");
    const lc = parseLeetCodeHandle(body.leetcodeHandle || "");
    const countdown = getResetCountdown();
    const [github, leetcode] = await Promise.all([
      gh ? fetchGitHubProfile(gh) : Promise.resolve({ configured: false }),
      lc ? fetchLeetCodeProfile(lc) : Promise.resolve({ configured: false }),
    ]);
    return res.status(200).json({
      ok: true,
      countdown,
      github: github.configured
        ? { found: Boolean(github.found), handle: github.handle, todayActive: Boolean(github.todayActive), currentStreak: Number(github.currentStreak) || 0 }
        : { found: false },
      leetcode: leetcode.configured
        ? { found: Boolean(leetcode.found), handle: leetcode.handle, todayActive: Boolean(leetcode.todayActive), streak: Number(leetcode.streak) || 0 }
        : { found: false },
      pendingTodosCount: Math.max(0, Number(body.pendingTodosCount) || 0),
    });
  }

  const verifiedUser = await resolveSupabaseUser(req, body);
  if (["verify_telegram", "sync_sub", "test_email", "test_telegram"].includes(action) && !verifiedUser) {
    return res.status(401).json({
      error: "Please sign in to configure and use Email & Telegram Alerts.",
      code: "AUTH_REQUIRED",
    });
  }

  if (action === "verify_telegram") {
    const lim = checkLimit(ip, verifiedUser.id, { prefix: "al_vfy", maxClient: 30, maxIp: 90 });
    if (!lim.ok) {
      return res.status(429).json({ error: "Verification rate limit reached. Wait a moment and retry." });
    }
    const token = cleanStr(body.token, 64);
    if (!/^[A-Za-z0-9_-]{8,48}$/.test(token)) {
      return res.status(400).json({ error: "Invalid Telegram link token." });
    }
    if (!botToken) {
      return res.status(503).json({ error: "Telegram alerts bot is not configured on the server yet." });
    }

    let found = verifiedLinks.get(token) || null;
    if (found && found.userId && found.userId !== verifiedUser.id) {
      return res.status(409).json({ error: "This Telegram link token belongs to another account." });
    }
    let webhookActive = false;

    if (!found) {
      const dbRow = await getSubByTelegramToken(token);
      if (dbRow && dbRow.user_id !== verifiedUser.id) {
        return res.status(409).json({ error: "This Telegram link token belongs to another account." });
      }
      if (dbRow && dbRow.telegram_chat_id) {
        found = {
          userId: verifiedUser.id,
          chatId: String(dbRow.telegram_chat_id),
          telegramUsername: cleanStr(dbRow.telegram_username || "Student", 64),
          linkedAt: dbRow.updated_at || new Date().toISOString(),
        };
      }
    }

    if (!found) {
      try {
        const offsetParam = lastTgUpdateOffset ? `&offset=${lastTgUpdateOffset}` : "";
        const upResp = await fetch(`https://api.telegram.org/bot${botToken}/getUpdates?limit=60${offsetParam}`, {
          signal: AbortSignal.timeout(6000),
        });
        const upData = await upResp.json().catch(() => ({}));
        if (upResp.status === 409) {
          webhookActive = true;
        } else if (upResp.ok && upData.ok && Array.isArray(upData.result)) {
          if (upData.result.length) {
            const maxId = Math.max(...upData.result.map(u => Number(u.update_id) || 0));
            if (maxId > 0) lastTgUpdateOffset = maxId + 1;
          }
          for (let i = upData.result.length - 1; i >= 0; i--) {
            const upd = upData.result[i];
            const msg = upd?.message || upd?.edited_message;
            const txt = String(msg?.text || "").trim();
            if (!msg?.chat?.id || !txt) continue;
            if (txt === `/start ${token}` || txt === token || new RegExp(`^/start(?:@\\S+)?\\s+${token}$`).test(txt)) {
              const uname = cleanStr(msg?.from?.username ? `@${msg.from.username}` : msg?.from?.first_name || "Student", 64);
              found = { userId: verifiedUser.id, chatId: String(msg.chat.id), telegramUsername: uname, linkedAt: new Date().toISOString() };
              verifiedLinks.set(token, found);
              break;
            }
          }
        }
      } catch {}
    }

    if (!found) {
      return res.status(200).json({
        ok: true,
        linked: false,
        webhookActive,
        message: webhookActive
          ? "Telegram bot webhook is active; save alerts first, tap Start in Telegram, then click Verify."
          : "Waiting for /start in Telegram. Open the link or scan the QR code, tap Start in Telegram, then click Verify.",
      });
    }

    found.userId = verifiedUser.id;
    verifiedLinks.set(token, found);
    await Promise.allSettled([
      upsertAlertSubscription({
        accessToken,
        row: {
          user_id: verifiedUser.id,
          telegram_token: token,
          telegram_chat_id: found.chatId,
          telegram_username: found.telegramUsername,
          telegram_enabled: true,
          updated_at: new Date().toISOString(),
        },
      }),
      sendTelegramLinkedWelcome(botToken, found.chatId, found.telegramUsername),
    ]);
    return res.status(200).json({
      ok: true,
      linked: true,
      chatId: found.chatId,
      telegramUsername: found.telegramUsername,
    });
  }

  if (action === "sync_sub") {
    const existing = await getSubByUserId(verifiedUser.id);
    const gh = parseGitHubHandle(body.githubHandle || "");
    const lc = parseLeetCodeHandle(body.leetcodeHandle || "");
    const safeEmail = isValidEmail(verifiedUser.email) ? verifiedUser.email : "";
    const reqToken = cleanStr(body.telegramToken, 64);
    const cachedLink = reqToken ? verifiedLinks.get(reqToken) : null;
    const ownsExistingChat = existing && existing.telegram_chat_id && existing.telegram_chat_id === cleanStr(body.telegramChatId, 48);
    const ownsCachedLink = cachedLink && (!cachedLink.userId || cachedLink.userId === verifiedUser.id);

    let verifiedChatId = "";
    let verifiedTgUser = "";
    if (body.telegramChatId) {
      if (ownsExistingChat) {
        verifiedChatId = existing.telegram_chat_id;
        verifiedTgUser = existing.telegram_username || cleanStr(body.telegramUsername, 64);
      } else if (ownsCachedLink && cachedLink.chatId === cleanStr(body.telegramChatId, 48)) {
        verifiedChatId = cachedLink.chatId;
        verifiedTgUser = cachedLink.telegramUsername;
      }
    }

    const subRow = {
      user_id: verifiedUser.id,
      email: safeEmail,
      email_enabled: Boolean(body.emailEnabled && safeEmail),
      telegram_token: reqToken || null,
      telegram_chat_id: verifiedChatId,
      telegram_username: verifiedChatId ? verifiedTgUser : "",
      telegram_enabled: Boolean(body.telegramEnabled && verifiedChatId),
      github_handle: gh,
      leetcode_handle: lc,
      alert_gh_6h: body.alertGh6h !== false,
      alert_gh_1h: body.alertGh1h !== false,
      alert_lc_6h: body.alertLc6h !== false,
      alert_lc_1h: body.alertLc1h !== false,
      alert_todo_daily: body.alertTodoDaily !== false,
      todo_alert_hour_ist: Math.min(23, Math.max(6, Number(body.todoAlertHourIst) || 20)),
      pending_todos_count: Math.max(0, Number(body.pendingTodosCount) || 0),
      updated_at: new Date().toISOString(),
    };

    const synced = await upsertAlertSubscription({ accessToken, row: subRow });
    return res.status(200).json({
      ok: true,
      cloudSynced: synced.ok,
      verifiedEmail: safeEmail,
      syncError: synced.ok ? "" : (synced.error || synced.reason || "table_missing"),
    });
  }

  if (action === "test_email") {
    const lim = checkLimit(ip, verifiedUser.id, { prefix: "al_mail", maxClient: 8, maxIp: 25 });
    if (!lim.ok) {
      return res.status(429).json({ error: `Rate limit reached. Wait ${Math.ceil(lim.retryAfterSec / 60)} min.` });
    }
    const email = isValidEmail(verifiedUser.email) ? verifiedUser.email : "";
    const name = verifiedUser.name || cleanStr(body.name, 80) || "Student";
    const theme = cleanStr(body.theme, 16) || "light";
    if (!email) {
      return res.status(400).json({ error: "Your signed-in account does not have a verified email address." });
    }
    if (!smtp.ready) {
      return res.status(503).json({ error: "Email delivery is not configured on the server yet." });
    }
    const countdown = getResetCountdown();
    const { html, text } = buildNotificationEmail({
      title: "SHIV · Academic Excellence — Test Alert",
      eyebrow: "Deadline & Streak Alerts",
      badge: "Verified",
      badgeTone: "ok",
      heading: `Email alerts are active, ${name}.`,
      intro: "This test confirms your email reminder channel is ready for GitHub, LeetCode, and My To-Do deadline alerts.",
      rows: [
        { label: "Daily Coding Reset Window", value: `${countdown.istResetTime} (in ${countdown.label})` },
        { label: "Configured Handles", value: `GitHub: ${parseGitHubHandle(body.githubHandle) || "Not set"} · LeetCode: ${parseLeetCodeHandle(body.leetcodeHandle) || "Not set"}` },
        { label: "Pending To-Dos", value: `${Math.max(0, Number(body.pendingTodosCount) || 0)} open task(s)` },
      ],
      theme,
    });
    try {
      await sendGmailSmtp({
        ...smtp,
        to: email,
        subject: "Test Alert Active — SHIV · Academic Excellence",
        text,
        html,
      });
      return res.status(200).json({ ok: true, sentTo: email });
    } catch (err) {
      return res.status(502).json({ error: `Email delivery failed (${err?.smtpNote || "smtp_error"}).` });
    }
  }

  if (action === "test_telegram") {
    const lim = checkLimit(ip, verifiedUser.id, { prefix: "al_tg", maxClient: 8, maxIp: 25 });
    if (!lim.ok) {
      return res.status(429).json({ error: `Rate limit reached. Wait ${Math.ceil(lim.retryAfterSec / 60)} min.` });
    }
    const existing = await getSubByUserId(verifiedUser.id);
    const reqToken = cleanStr(body.token, 64);
    const cachedLink = reqToken ? verifiedLinks.get(reqToken) : null;
    const chatId = existing?.telegram_chat_id || (cachedLink && (!cachedLink.userId || cachedLink.userId === verifiedUser.id) ? cachedLink.chatId : "");
    if (!botToken || !chatId) {
      return res.status(400).json({ error: "Connect Telegram first via QR or Start link before testing." });
    }
    const countdown = getResetCountdown();
    const tg = await sendTelegramMessage(
      botToken,
      chatId,
      [
        `<b>SHIV · Academic Excellence — Test Alert</b>`,
        ``,
        `Your instant Telegram deadline channel is working cleanly.`,
        `<b>Next Coding Reset:</b> ${countdown.istResetTime} (in ${countdown.label})`,
      ].join("\n")
    );
    if (!tg.ok) {
      return res.status(502).json({ error: "Telegram test failed. Re-verify your bot link and try again." });
    }
    return res.status(200).json({ ok: true, messageId: tg.messageId });
  }

  return res.status(400).json({ error: "Unsupported POST action." });
}

handler.getAlertsBotToken = getAlertsBotToken;
handler.getResetCountdown = getResetCountdown;
handler.getSupabaseEnv = getSupabaseEnv;
handler.buildSupabaseHeaders = buildSupabaseHeaders;
module.exports = handler;
