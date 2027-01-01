// SHIV Feedback — Server-Side Support Dispatch & Gmail SMTP Auto-Reply
// Keeps TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, GMAIL_SMTP_USER, and GMAIL_SMTP_APP_PASSWORD strictly on the server.

const tls = require("node:tls");
const net = require("node:net");
const crypto = require("node:crypto");

const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_CLIENT = 10;
const MAX_PER_IP = 40;
const buckets = new Map();

function checkLimit(ip, clientId, { prefix = "fb", maxClient = MAX_PER_CLIENT, maxIp = MAX_PER_IP } = {}) {
  const now = Date.now();
  if (buckets.size > 4000) {
    for (const [k, v] of buckets) if (v.end <= now) buckets.delete(k);
  }
  const checks = [
    clientId ? { key: `${prefix}:c:${clientId}`, max: maxClient } : null,
    ip ? { key: `${prefix}:ip:${ip}`, max: maxIp } : null,
  ].filter(Boolean);

  for (const c of checks) {
    const cur = buckets.get(c.key);
    const entry = cur && cur.end > now ? cur : { end: now + WINDOW_MS, count: 0 };
    if (entry.count >= c.max) {
      return { ok: false, retryAfterSec: Math.ceil((entry.end - now) / 1000) };
    }
    c.entry = entry;
  }
  for (const c of checks) {
    c.entry.count += 1;
    buckets.set(c.key, c.entry);
  }
  return { ok: true };
}

function escHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseJsonBody(req) {
  let body = req?.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  return body && typeof body === "object" ? body : {};
}

async function resolveSupabaseUser(req, bodyObj = null) {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  const bearerHeader = String(req?.headers?.authorization || "").replace(/^Bearer\s+/i, "").trim();
  const accessToken = bearerHeader || cleanStr(bodyObj?.accessToken, 4096);
  if (!url || !anonKey || !accessToken) return null;
  try {
    const resp = await fetch(`${url}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    const u = await resp.json().catch(() => null);
    if (!u || !u.id) return null;
    const meta = u.user_metadata || {};
    const name = String(meta.full_name || meta.name || meta.user_name || (u.email ? u.email.split("@")[0] : "")).trim();
    return {
      id: String(u.id),
      email: cleanStr(u.email || "", 140),
      name: cleanStr(name, 80),
      accessToken,
    };
  } catch {
    return null;
  }
}

function truncateTelegramHtml(htmlText, maxLen = 4000) {
  const str = String(htmlText || "");
  if (str.length <= maxLen) return str;
  const lines = str.split("\n");
  const out = [];
  let len = 0;
  for (const line of lines) {
    if (len + line.length + 1 > maxLen - 40) break;
    out.push(line);
    len += line.length + 1;
  }
  const openTags = [];
  const joined = out.join("\n");
  for (const m of joined.matchAll(/<\/?(b|i|code|pre)>/g)) {
    const tag = m[1];
    if (m[0].startsWith("</")) {
      const idx = openTags.lastIndexOf(tag);
      if (idx >= 0) openTags.splice(idx, 1);
    } else {
      openTags.push(tag);
    }
  }
  const closing = openTags.reverse().map(t => `</${t}>`).join("");
  return joined + (joined ? "\n" : "") + "…" + closing;
}

function cleanStr(val, maxLen) {
  return String(val || "").replace(/\r\n/g, "\n").trim().slice(0, maxLen);
}

function isValidEmail(email) {
  const s = String(email || "").trim();
  if (!s || s.length > 254 || /[;,()'"\\\s<>]/.test(s)) return false;
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(s);
}

function stripCtl(str) {
  return String(str || "").replace(/[\r\n\0]+/g, " ").trim();
}

function encodeMimeHeader(str) {
  const clean = stripCtl(str);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function wrapBase64(text) {
  const b64 = Buffer.from(String(text || ""), "utf8").toString("base64");
  const lines = b64.match(/.{1,76}/g);
  return lines ? lines.join("\r\n") : "";
}

async function sendGmailSmtp({
  host = "smtp.gmail.com",
  port = 465,
  rejectUnauthorized = true,
  user,
  appPassword,
  fromName = "SHIV Study Portal",
  to,
  subject,
  text,
  html,
  timeoutMs = 12000,
}) {
  const cleanUser = stripCtl(user);
  const cleanTo = stripCtl(to);
  const cleanPass = String(appPassword || "").replace(/\s+/g, "").trim();
  const cleanSubj = stripCtl(subject);
  const safeFromName = stripCtl(fromName).replace(/["\\]/g, "");

  if (!isValidEmail(cleanUser) || !isValidEmail(cleanTo) || !cleanPass) {
    const err = new Error("Invalid SMTP configuration or recipient.");
    err.smtpNote = "invalid_config";
    throw err;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = "";
    let waitResolve = null;
    let waitReject = null;
    const replyQueue = [];

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (waitReject && err) {
        const rj = waitReject;
        waitResolve = null;
        waitReject = null;
        rj(err);
      }
      try { socket.destroy(); } catch {}
      if (err) reject(err);
      else resolve(result);
    };

    let socket = Number(port) === 587
      ? net.connect({ host, port })
      : tls.connect({
          host,
          port,
          ...(net.isIP(host) ? {} : { servername: host }),
          rejectUnauthorized,
        });
    let isTlsSocket = Number(port) !== 587;

    const timer = setTimeout(() => {
      const err = new Error("SMTP connection timed out.");
      err.smtpNote = "smtp_timeout";
      finish(err);
    }, timeoutMs);

    const onLineBatch = () => {
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        if (!line) continue;
        replyQueue.push(line);
      }
      checkCompleteReply();
    };

    let collected = [];
    const checkCompleteReply = () => {
      while (replyQueue.length) {
        const line = replyQueue.shift();
        collected.push(line);
        if (/^\d{3} /.test(line)) {
          const full = collected.join("\n");
          const code = Number(line.slice(0, 3));
          collected = [];
          if (waitResolve) {
            const rs = waitResolve;
            waitResolve = null;
            waitReject = null;
            rs({ code, text: full });
            return;
          }
        }
      }
    };

    const attachSocketListeners = (sock) => {
      sock.on("data", (chunk) => {
        if (sock !== socket) return;
        buf += chunk.toString("utf8");
        onLineBatch();
      });

      sock.on("error", (err) => {
        if (sock !== socket) return;
        err.smtpNote = "network_error";
        finish(err);
      });

      sock.on("close", () => {
        if (sock !== socket) return;
        if (!settled) {
          const err = new Error("SMTP socket closed unexpectedly.");
          err.smtpNote = "socket_closed";
          finish(err);
        }
      });
    };
    attachSocketListeners(socket);

    const readReply = () =>
      new Promise((res, rej) => {
        waitResolve = res;
        waitReject = rej;
        checkCompleteReply();
      });

    const cmd = async (line, expectedCodes) => {
      if (line !== null) {
        socket.write(`${line}\r\n`);
      }
      const reply = await readReply();
      if (!expectedCodes.includes(reply.code)) {
        const err = new Error(`SMTP ${reply.code}: ${reply.text.slice(0, 180)}`);
        err.smtpCode = reply.code;
        err.smtpNote =
          reply.code === 534 || reply.code === 535
            ? "gmail_auth_failed"
            : reply.code === 421 || reply.code === 550
            ? "gmail_rejected"
            : "smtp_error";
        throw err;
      }
      return reply;
    };

    const runSmtpSession = async () => {
      try {
        await cmd(null, [220]);
        await cmd("EHLO shiv-portal.local", [250]);
        if (!isTlsSocket) {
          await cmd("STARTTLS", [220]);
          await new Promise((resTls, rejTls) => {
            const upgraded = tls.connect({
              socket,
              ...(net.isIP(host) ? {} : { servername: host }),
              rejectUnauthorized,
            });
            upgraded.once("error", rejTls);
            upgraded.once("secureConnect", () => {
              upgraded.removeListener("error", rejTls);
              socket = upgraded;
              isTlsSocket = true;
              attachSocketListeners(upgraded);
              resTls();
            });
          });
          await cmd("EHLO shiv-portal.local", [250]);
        }
        await cmd("AUTH LOGIN", [334]);
        await cmd(Buffer.from(cleanUser, "utf8").toString("base64"), [334]);
        await cmd(Buffer.from(cleanPass, "utf8").toString("base64"), [235]);
        await cmd(`MAIL FROM:<${cleanUser}>`, [250]);
        await cmd(`RCPT TO:<${cleanTo}>`, [250]);
        await cmd("DATA", [354]);

        const boundary = `shiv_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
        const msgId = `<${crypto.randomBytes(10).toString("hex")}.${Date.now()}@gmail.com>`;
        const encodedFrom = encodeMimeHeader(safeFromName);
        const fromHeader = encodedFrom.startsWith("=?") ? `${encodedFrom} <${cleanUser}>` : `"${safeFromName}" <${cleanUser}>`;
        const mimeBody = [
          `From: ${fromHeader}`,
          `To: <${cleanTo}>`,
          `Reply-To: <${cleanUser}>`,
          `Subject: ${encodeMimeHeader(cleanSubj)}`,
          `Date: ${new Date().toUTCString()}`,
          `Message-ID: ${msgId}`,
          `Auto-Submitted: auto-replied`,
          `MIME-Version: 1.0`,
          `Content-Type: multipart/alternative; boundary="${boundary}"`,
          ``,
          `--${boundary}`,
          `Content-Type: text/plain; charset="UTF-8"`,
          `Content-Transfer-Encoding: base64`,
          ``,
          wrapBase64(text),
          ``,
          `--${boundary}`,
          `Content-Type: text/html; charset="UTF-8"`,
          `Content-Transfer-Encoding: base64`,
          ``,
          wrapBase64(html),
          ``,
          `--${boundary}--`,
        ]
          .join("\r\n")
          .replace(/(^|\r\n)\./g, "$1..");
        const mime = `${mimeBody}\r\n.`;

        const dataReply = await cmd(mime, [250]);
        try {
          socket.write("QUIT\r\n");
          socket.end();
        } catch {}
        finish(null, { messageId: msgId, smtpReply: dataReply.text });
      } catch (err) {
        finish(err);
      }
    };

    socket.once(isTlsSocket ? "secureConnect" : "connect", runSmtpSession);
  });
}

function buildFeedbackReplyEmail({ name, email, issues, message, pageContext, theme, nowIst }) {
  const isDark = String(theme || "").toLowerCase() === "dark";
  const p = isDark
    ? {
        bg: "#050506",
        surface: "#0b0b0e",
        surfaceSubtle: "#121216",
        border: "#26262e",
        borderStrong: "#353540",
        ink: "#f5f5f7",
        muted: "#9e9ea9",
        accent: "#d41420",
        accentText: "#ff4d58",
        okBg: "#0d231c",
        okBorder: "#144030",
        okText: "#34d399",
        scheme: "dark",
      }
    : {
        bg: "#ebeff4",
        surface: "#fcfdfe",
        surfaceSubtle: "#f3f6fa",
        border: "#cad4df",
        borderStrong: "#b3c0cf",
        ink: "#14202a",
        muted: "#556677",
        accent: "#3b4cca",
        accentText: "#2e3da8",
        okBg: "#e9f6ef",
        okBorder: "#9ad5b7",
        okText: "#106c4d",
        scheme: "light",
      };

  const safeName = escHtml(name);
  const safeEmail = escHtml(email);
  const safeCtx = escHtml(pageContext);
  const safeTime = escHtml(nowIst);
  const safeIssues = issues.length ? escHtml(issues.join(" · ")) : "General Feedback";
  const safeMsg = message
    ? escHtml(message).replace(/\n/g, "<br />")
    : "Submitted quick feedback tag(s) without an additional note.";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="${p.scheme}" />
<meta name="supported-color-schemes" content="${p.scheme}" />
<title>Thank you for your feedback — SHIV Study Portal</title>
</head>
<body bgcolor="${p.bg}" style="margin:0;padding:0;background-color:${p.bg};color:${p.ink};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${p.bg}" style="background-color:${p.bg};width:100%;margin:0;padding:28px 14px;">
    <tr>
      <td align="center" valign="top">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${p.surface};border:1px solid ${p.border};border-top:3px solid ${p.accent};border-radius:3px;border-collapse:separate;overflow:hidden;">
          <tr>
            <td style="padding:20px 24px 16px 24px;border-bottom:1px solid ${p.border};background-color:${p.surface};">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle" style="font-size:15px;font-weight:800;letter-spacing:0.06em;color:${p.ink};">
                    SHIV <span style="color:${p.muted};font-weight:600;">· ACADEMIC EXCELLENCE</span>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display:inline-block;padding:4px 8px;background-color:${p.okBg};border:1px solid ${p.okBorder};border-radius:2px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:10px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${p.okText};">
                      Submitted
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 24px 20px 24px;background-color:${p.surface};">
              <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${p.accentText};margin-bottom:8px;">
                Feedback Confirmation
              </div>
              <h1 style="margin:0 0 12px 0;font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-0.015em;color:${p.ink};">
                Thank you for your feedback, ${safeName}.
              </h1>
              <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:${p.muted};">
                Your feedback is submitted successfully. Thank you for helping keep SHIV · Academic Excellence Portal clean, accurate, and dependable.
              </p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:${p.surfaceSubtle};border:1px solid ${p.border};border-radius:3px;border-collapse:separate;">
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid ${p.border};">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${p.muted};padding-bottom:3px;">
                          Topic
                        </td>
                        <td align="right" style="font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${p.muted};padding-bottom:3px;">
                          Section
                        </td>
                      </tr>
                      <tr>
                        <td style="font-size:13px;font-weight:600;color:${p.ink};">
                          ${safeIssues}
                        </td>
                        <td align="right" style="font-size:13px;font-weight:600;color:${p.ink};">
                          ${safeCtx}
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td style="padding:14px 16px;border-bottom:1px solid ${p.border};">
                    <div style="font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${p.muted};margin-bottom:6px;">
                      Your Submitted Summary
                    </div>
                    <div style="font-size:13px;line-height:1.6;color:${p.ink};word-break:break-word;">
                      ${safeMsg}
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:10px 16px;">
                    <div style="font-family:'SFMono-Regular',Consolas,monospace;font-size:11px;color:${p.muted};">
                      Recorded on ${safeTime} IST
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px;border-top:1px solid ${p.border};background-color:${p.surfaceSubtle};">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="top" style="font-size:12px;line-height:1.5;color:${p.muted};">
                    <strong style="color:${p.ink};font-weight:600;">SHIV · Academic Excellence</strong> · Study &amp; Exam Workspace
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:6px;font-size:11px;line-height:1.5;color:${p.muted};">
                    This automated transactional confirmation was sent to ${safeEmail} because you submitted feedback while signed in to your SHIV account.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    "SHIV STUDY PORTAL — FEEDBACK CONFIRMATION",
    "",
    `Thank you for your feedback, ${name}.`,
    "Your feedback is submitted successfully.",
    "",
    `Topic: ${issues.length ? issues.join(", ") : "General Feedback"}`,
    `Section: ${pageContext}`,
    `Recorded: ${nowIst} IST`,
    "",
    "Submitted message:",
    message || "(Selected feedback tag(s) submitted without extra text)",
    "",
    "---",
    "SHIV · Academic Excellence",
    "Automated Support & Feedback Receipt",
    `Sent to ${email} for your signed-in account submission.`,
  ].join("\n");

  return { html, text };
}

function getSmtpConfig() {
  const user = stripCtl(process.env.GMAIL_SMTP_USER || "").trim();
  const appPassword = String(process.env.GMAIL_SMTP_APP_PASSWORD || "").replace(/\s+/g, "").trim();
  const fromName = stripCtl(process.env.GMAIL_FROM_NAME || "SHIV · Academic Excellence").trim() || "SHIV · Academic Excellence";
  const host = stripCtl(process.env.GMAIL_SMTP_HOST || "smtp.gmail.com").trim() || "smtp.gmail.com";
  const port = Number(process.env.GMAIL_SMTP_PORT || 465) || 465;
  const rejectUnauthorized = process.env.GMAIL_SMTP_ALLOW_SELF_SIGNED !== "1";
  const ready = Boolean(user && appPassword && isValidEmail(user));
  return { ready, user, appPassword, fromName, host, port, rejectUnauthorized };
}

async function sendTelegramMessage(botToken, chatId, htmlText, opts = {}) {
  if (!botToken || !chatId) return { ok: false, error: "telegram_unconfigured" };
  try {
    const safeText = truncateTelegramHtml(htmlText, 4000);
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(chatId),
        text: safeText,
        parse_mode: "HTML",
        disable_web_page_preview: opts.disablePreview !== false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await resp.json().catch(() => ({}));
    return resp.ok && data.ok
      ? { ok: true, messageId: data.result?.message_id || null }
      : { ok: false, error: data.description || `HTTP ${resp.status}`, errorCode: data.error_code || resp.status };
  } catch (err) {
    return { ok: false, error: err?.message || "network_error" };
  }
}

function buildNotificationEmail({
  title = "SHIV · Academic Excellence",
  eyebrow = "Deadline & Streak Alert",
  badge = "Action Needed",
  badgeTone = "warn",
  heading = "Heads up on your daily streak",
  intro = "",
  rows = [],
  ctaLabel = "",
  ctaUrl = "",
  footerNote = "Manage or pause deadline alerts anytime from the Alerts panel inside SHIV · Academic Excellence.",
  theme = "light",
}) {
  const isDark = String(theme || "").toLowerCase() === "dark";
  const p = isDark
    ? { bg: "#050506", surface: "#0b0b0e", subtle: "#121216", border: "#26262e", ink: "#f5f5f7", muted: "#9e9ea9", accent: "#ef4444", badgeBg: badgeTone === "ok" ? "#0d231c" : "#271417", badgeBd: badgeTone === "ok" ? "#144030" : "#5c2026", badgeInk: badgeTone === "ok" ? "#34d399" : "#fca5a5" }
    : { bg: "#ebeff4", surface: "#fcfdfe", subtle: "#f3f6fa", border: "#cad4df", ink: "#14202a", muted: "#556677", accent: "#3b4cca", badgeBg: badgeTone === "ok" ? "#e9f6ef" : "#fff2ed", badgeBd: badgeTone === "ok" ? "#9ad5b7" : "#f5c2a8", badgeInk: badgeTone === "ok" ? "#106c4d" : "#9a3412" };

  const rowsHtml = (rows || []).map((r) => `
    <tr>
      <td style="padding:11px 15px;border-bottom:1px solid ${p.border};">
        <div style="font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${p.muted};margin-bottom:3px;">${escHtml(r.label)}</div>
        <div style="font-size:13px;font-weight:600;color:${p.ink};line-height:1.5;">${escHtml(r.value)}</div>
      </td>
    </tr>`).join("");

  const ctaHtml = ctaLabel && ctaUrl
    ? `<div style="margin-top:18px;"><a href="${escHtml(ctaUrl)}" style="display:inline-block;padding:10px 18px;background-color:${p.accent};color:#ffffff;font-size:13px;font-weight:700;text-decoration:none;border-radius:3px;">${escHtml(ctaLabel)}</a></div>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escHtml(title)}</title></head>
<body bgcolor="${p.bg}" style="margin:0;padding:0;background-color:${p.bg};color:${p.ink};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${p.bg}" style="width:100%;margin:0;padding:28px 14px;">
    <tr><td align="center" valign="top">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:${p.surface};border:1px solid ${p.border};border-top:3px solid ${p.accent};border-radius:3px;overflow:hidden;">
        <tr><td style="padding:18px 24px;border-bottom:1px solid ${p.border};">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td style="font-size:15px;font-weight:800;letter-spacing:0.06em;color:${p.ink};">SHIV <span style="color:${p.muted};font-weight:600;">· ACADEMIC EXCELLENCE</span></td>
            <td align="right"><span style="display:inline-block;padding:4px 8px;background-color:${p.badgeBg};border:1px solid ${p.badgeBd};border-radius:2px;font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;text-transform:uppercase;color:${p.badgeInk};">${escHtml(badge)}</span></td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:22px 24px;">
          <div style="font-family:'SFMono-Regular',Consolas,monospace;font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${p.accent};margin-bottom:8px;">${escHtml(eyebrow)}</div>
          <h1 style="margin:0 0 10px 0;font-size:20px;line-height:1.3;font-weight:700;color:${p.ink};">${escHtml(heading)}</h1>
          <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:${p.muted};">${escHtml(intro)}</p>
          ${rowsHtml ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:${p.subtle};border:1px solid ${p.border};border-radius:3px;">${rowsHtml}</table>` : ""}
          ${ctaHtml}
        </td></tr>
        <tr><td style="padding:14px 24px;border-top:1px solid ${p.border};background-color:${p.subtle};font-size:11px;line-height:1.5;color:${p.muted};">${escHtml(footerNote)}</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `${eyebrow.toUpperCase()} — ${title}`,
    heading,
    intro,
    "",
    ...(rows || []).map((r) => `${r.label}: ${r.value}`),
    ctaUrl ? `\nOpen: ${ctaUrl}` : "",
    `\n---\n${footerNote}`,
  ].filter(Boolean).join("\n");

  return { html, text };
}

async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!botToken || !chatId) {
    return res.status(503).json({
      error: "Feedback service is temporarily unavailable. Please try again later.",
    });
  }

  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.socket?.remoteAddress || "unknown";
  const clientId = cleanStr(req.headers["x-shiv-client"], 64);
  const lim = checkLimit(ip, clientId);
  if (!lim.ok) {
    res.setHeader("Retry-After", String(lim.retryAfterSec));
    return res.status(429).json({
      error: `Feedback limit reached. Please wait ${Math.ceil(lim.retryAfterSec / 60)} min and try again.`,
    });
  }

  const body = parseJsonBody(req);
  const verifiedUser = await resolveSupabaseUser(req, body);
  const email = verifiedUser ? cleanStr(verifiedUser.email, 120) : "";
  const isGuest = !verifiedUser || !email;
  const name = cleanStr(body.name, 80) || verifiedUser?.name || (isGuest ? "Guest Student" : "Signed-in Student");
  const message = cleanStr(body.message, 1500);
  const rawIssues = Array.isArray(body.issues) ? body.issues : [];
  const issues = rawIssues
    .map(item => cleanStr(item, 48))
    .filter(Boolean)
    .slice(0, 6);
  const pageContext = cleanStr(body.pageContext, 120) || "Workspace";
  const theme = cleanStr(body.theme, 16) || "light";
  const tabErrors = Number.isFinite(Number(body.tabErrors)) ? Math.max(0, Number(body.tabErrors)) : 0;

  if (!issues.length && !message) {
    return res.status(400).json({ error: "Please select at least one issue or type a feedback message." });
  }

  const nowIst = new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const lines = [
    `<b>SHIV Portal · New Feedback</b>`,
    ``,
    `<b>From:</b> ${escHtml(name)} <i>(${isGuest ? "Guest" : "Logged In"})</i>`,
  ];
  if (email) {
    lines.push(`<b>Account Email:</b> <code>${escHtml(email)}</code>`);
  }
  if (issues.length) {
    lines.push(`<b>Selected Issues:</b> ${issues.map(i => `<code>${escHtml(i)}</code>`).join(" · ")}`);
  }
  if (message) {
    lines.push(``, `<b>Message:</b>`, escHtml(message));
  }
  lines.push(
    ``,
    `<b>Context:</b> ${escHtml(pageContext)} · ${escHtml(theme)} mode${tabErrors ? ` · ${tabErrors} tab warning(s)` : ""}`,
    `<b>Time:</b> ${escHtml(nowIst)}`
  );

  const tg = await sendTelegramMessage(botToken, chatId, lines.join("\n"));
  if (!tg.ok) {
    return res.status(502).json({
      error: "Could not deliver your feedback right now. Please try again in a moment.",
    });
  }
  const messageId = tg.messageId || null;

  let emailSent = false;
  let emailNote = "skipped";
  const smtp = getSmtpConfig();

  if (!isGuest && smtp.ready && isValidEmail(email)) {
    try {
      const { html, text } = buildFeedbackReplyEmail({
        name,
        email,
        issues,
        message,
        pageContext,
        theme,
        nowIst,
      });
      await sendGmailSmtp({
        ...smtp,
        to: email,
        subject: "Thank you for your feedback — SHIV · Academic Excellence",
        text,
        html,
      });
      emailSent = true;
      emailNote = "sent";
    } catch (err) {
      emailNote = err?.smtpNote || "smtp_error";
      console.warn("[feedback] gmail auto-reply skipped:", emailNote);
    }
  } else if (isGuest) {
    emailNote = "guest_user";
  } else if (!smtp.ready) {
    emailNote = "email_not_configured";
  }

  return res.status(200).json({
    ok: true,
    messageId,
    emailSent,
    emailNote,
  });
}

handler.buildFeedbackReplyEmail = buildFeedbackReplyEmail;
handler.buildNotificationEmail = buildNotificationEmail;
handler.sendGmailSmtp = sendGmailSmtp;
handler.sendTelegramMessage = sendTelegramMessage;
handler.getSmtpConfig = getSmtpConfig;
handler.checkLimit = checkLimit;
handler.escHtml = escHtml;
handler.cleanStr = cleanStr;
handler.isValidEmail = isValidEmail;
handler.stripCtl = stripCtl;
handler.parseJsonBody = parseJsonBody;
handler.resolveSupabaseUser = resolveSupabaseUser;
handler.truncateTelegramHtml = truncateTelegramHtml;
module.exports = handler;
