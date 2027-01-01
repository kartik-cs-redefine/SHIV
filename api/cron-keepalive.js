// SHIV Academic Excellence — Supabase Anti-Pause Keep-Alive & Scheduled Deadline Dispatcher
// Triggered daily by Vercel Hobby cron (vercel.json) and/or every 15-30m by an external free cron (e.g. cron-job.org).

const {
  isValidEmail,
  getSmtpConfig,
  sendGmailSmtp,
  sendTelegramMessage,
  buildNotificationEmail,
  escHtml,
} = require("./feedback");
const { fetchGitHubProfile, fetchLeetCodeProfile } = require("./coding-profile");
const { getAlertsBotToken, getResetCountdown, getSupabaseEnv, buildSupabaseHeaders } = require("./alerts");

function getIstMeta() {
  const istNow = new Date(Date.now() + 330 * 60 * 1000);
  return {
    istToday: istNow.toISOString().slice(0, 10),
    istHour: istNow.getUTCHours(),
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const cronSecret = (process.env.CRON_SECRET || "").trim();
  if (!cronSecret) {
    return res.status(500).json({ error: "CRON_SECRET is not configured on server." });
  }
  const authHeader = String(req.headers.authorization || "").trim();
  if (authHeader !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: "Unauthorized cron trigger." });
  }

  const { url: sbUrl, anonKey: sbAnon, serviceKey: sbService } = getSupabaseEnv();

  // 1) Keep-Alive Heartbeat Ping against Supabase (prevents 7-day free-tier auto-pause)
  let supabasePing = "skipped";
  if (sbUrl && (sbService || sbAnon)) {
    const key = sbService || sbAnon;
    try {
      const pingResp = await fetch(`${sbUrl}/rest/v1/user_progress?select=user_id&limit=1`, {
        headers: buildSupabaseHeaders(key),
        signal: AbortSignal.timeout(6000),
      });
      supabasePing = pingResp.ok ? "alive" : `http_${pingResp.status}`;
    } catch {
      supabasePing = "network_error";
    }
  }

  const countdown = getResetCountdown();
  const { istToday, istHour } = getIstMeta();

  // 2) Deadline Alert Dispatch (requires SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY)
  if (!sbUrl || !sbService) {
    return res.status(200).json({
      ok: true,
      supabasePing,
      countdown,
      alertsEvaluated: 0,
      notificationsSent: 0,
      note: "SUPABASE_SERVICE_ROLE_KEY not configured yet — keep-alive heartbeat ran cleanly.",
    });
  }

  let subs = [];
  try {
    const subResp = await fetch(
      `${sbUrl}/rest/v1/alert_subscriptions?select=*&or=(email_enabled.eq.true,telegram_enabled.eq.true)`,
      {
        headers: buildSupabaseHeaders(sbService),
        signal: AbortSignal.timeout(8000),
      }
    );
    if (subResp.ok) {
      const parsed = await subResp.json().catch(() => []);
      if (Array.isArray(parsed)) subs = parsed;
    } else {
      return res.status(200).json({
        ok: true,
        supabasePing,
        alertsEvaluated: 0,
        note: `alert_subscriptions query status ${subResp.status} (verify schema applied).`,
      });
    }
  } catch (err) {
    return res.status(502).json({ error: "Failed querying alert_subscriptions.", supabasePing });
  }

  const smtp = getSmtpConfig();
  const botToken = getAlertsBotToken();
  const ghCache = new Map();
  const lcCache = new Map();

  let notificationsSent = 0;
  let updatedSubs = 0;

  async function processSub(sub) {
    const prevNotified = sub.last_notified && typeof sub.last_notified === "object" ? { ...sub.last_notified } : {};
    const emailAlerts = [];
    const tgAlerts = [];

    if (sub.github_handle && (sub.alert_gh_6h || sub.alert_gh_1h)) {
      if (!ghCache.has(sub.github_handle)) {
        ghCache.set(sub.github_handle, await fetchGitHubProfile(sub.github_handle));
      }
      const gh = ghCache.get(sub.github_handle);
      const ghCalAvailable = Boolean(gh?.found && Array.isArray(gh.days84) && gh.days84.length > 0);
      if (ghCalAvailable && !gh.todayActive) {
        if (sub.alert_gh_1h && countdown.hoursFloat <= 1.25) {
          const item = {
            key: "gh_1h",
            val: countdown.utcToday,
            label: `GitHub Final Warning (${countdown.label} left)`,
            detail: `No commit logged yet for @${gh.handle}. Resets at ${countdown.istResetTime}.`,
          };
          if (sub.email_enabled && prevNotified.gh_1h_mail !== countdown.utcToday && prevNotified.gh_1h !== countdown.utcToday) emailAlerts.push(item);
          if (sub.telegram_enabled && prevNotified.gh_1h_tg !== countdown.utcToday && prevNotified.gh_1h !== countdown.utcToday) tgAlerts.push(item);
        } else if (sub.alert_gh_6h && countdown.hoursFloat <= 6.25 && countdown.hoursFloat > 1.25) {
          const item = {
            key: "gh_6h",
            val: countdown.utcToday,
            label: `GitHub Streak Check (${countdown.label} left)`,
            detail: `Keep your green box alive for @${gh.handle} (${gh.currentStreak || 0}d streak).`,
          };
          if (sub.email_enabled && prevNotified.gh_6h_mail !== countdown.utcToday && prevNotified.gh_6h !== countdown.utcToday) emailAlerts.push(item);
          if (sub.telegram_enabled && prevNotified.gh_6h_tg !== countdown.utcToday && prevNotified.gh_6h !== countdown.utcToday) tgAlerts.push(item);
        }
      }
    }

    if (sub.leetcode_handle && (sub.alert_lc_6h || sub.alert_lc_1h)) {
      if (!lcCache.has(sub.leetcode_handle)) {
        lcCache.set(sub.leetcode_handle, await fetchLeetCodeProfile(sub.leetcode_handle));
      }
      const lc = lcCache.get(sub.leetcode_handle);
      if (lc?.found && !lc.todayActive) {
        if (sub.alert_lc_1h && countdown.hoursFloat <= 1.25) {
          const item = {
            key: "lc_1h",
            val: countdown.utcToday,
            label: `LeetCode Final Warning (${countdown.label} left)`,
            detail: `Submit 1 accepted problem on @${lc.handle} before ${countdown.istResetTime}.`,
          };
          if (sub.email_enabled && prevNotified.lc_1h_mail !== countdown.utcToday && prevNotified.lc_1h !== countdown.utcToday) emailAlerts.push(item);
          if (sub.telegram_enabled && prevNotified.lc_1h_tg !== countdown.utcToday && prevNotified.lc_1h !== countdown.utcToday) tgAlerts.push(item);
        } else if (sub.alert_lc_6h && countdown.hoursFloat <= 6.25 && countdown.hoursFloat > 1.25) {
          const item = {
            key: "lc_6h",
            val: countdown.utcToday,
            label: `LeetCode Daily Check (${countdown.label} left)`,
            detail: `Daily submission still open for @${lc.handle} (${lc.streak || 0}d streak).`,
          };
          if (sub.email_enabled && prevNotified.lc_6h_mail !== countdown.utcToday && prevNotified.lc_6h !== countdown.utcToday) emailAlerts.push(item);
          if (sub.telegram_enabled && prevNotified.lc_6h_tg !== countdown.utcToday && prevNotified.lc_6h !== countdown.utcToday) tgAlerts.push(item);
        }
      }
    }

    const pendingCount = Math.max(0, Number(sub.pending_todos_count) || 0);
    const todoHour = Math.min(23, Math.max(6, Number(sub.todo_alert_hour_ist) || 20));
    if (sub.alert_todo_daily && pendingCount > 0 && istHour >= todoHour) {
      const item = {
        key: "todo",
        val: istToday,
        label: "My To-Do Daily Summary",
        detail: `You still have ${pendingCount} pending study task${pendingCount === 1 ? "" : "s"} in SHIV.`,
      };
      if (sub.email_enabled && prevNotified.todo_mail !== istToday && prevNotified.todo !== istToday) emailAlerts.push(item);
      if (sub.telegram_enabled && prevNotified.todo_tg !== istToday && prevNotified.todo !== istToday) tgAlerts.push(item);
    }

    if (!emailAlerts.length && !tgAlerts.length) return;

    let changed = false;
    if (emailAlerts.length && sub.email_enabled && smtp.ready && isValidEmail(sub.email)) {
      try {
        const { html, text } = buildNotificationEmail({
          title: "SHIV · Academic Excellence — Streak & Task Reminder",
          eyebrow: "Automated Study Reminder",
          badge: `${emailAlerts.length} Due`,
          badgeTone: "warn",
          heading: "Quick heads-up before today's reset.",
          intro: `Here is your scheduled summary (${countdown.label} remaining until ${countdown.istResetTime}).`,
          rows: emailAlerts.map((a) => ({ label: a.label, value: a.detail })),
          theme: "light",
        });
        await sendGmailSmtp({
          ...smtp,
          to: sub.email,
          subject: `Action Needed (${emailAlerts.length}) — SHIV · Academic Excellence`,
          text,
          html,
        });
        for (const a of emailAlerts) prevNotified[`${a.key}_mail`] = a.val;
        changed = true;
        notificationsSent++;
      } catch (err) {
        console.warn("[cron] email notify failed:", err?.message || "err");
      }
    }

    if (tgAlerts.length && sub.telegram_enabled && botToken && sub.telegram_chat_id) {
      const tgText = [
        `<b>SHIV · Academic Excellence — Reminder</b>`,
        ``,
        ...tgAlerts.map((a) => `• <b>${escHtml(a.label)}:</b> ${escHtml(a.detail)}`),
        ``,
        `<i>Reset window: ${escHtml(countdown.istResetTime)} (${escHtml(countdown.label)} left)</i>`,
      ].join("\n");
      const tg = await sendTelegramMessage(botToken, sub.telegram_chat_id, tgText);
      if (tg.ok) {
        for (const a of tgAlerts) prevNotified[`${a.key}_tg`] = a.val;
        changed = true;
        notificationsSent++;
      }
    }

    if (changed) {
      try {
        const pResp = await fetch(`${sbUrl}/rest/v1/alert_subscriptions?user_id=eq.${encodeURIComponent(sub.user_id)}`, {
          method: "PATCH",
          headers: buildSupabaseHeaders(sbService, "", { "Content-Type": "application/json" }),
          body: JSON.stringify({ last_notified: prevNotified, updated_at: new Date().toISOString() }),
          signal: AbortSignal.timeout(5000),
        });
        if (pResp.ok) updatedSubs++;
      } catch {}
    }
  }

  for (let i = 0; i < subs.length; i += 4) {
    await Promise.allSettled(subs.slice(i, i + 4).map(processSub));
  }

  return res.status(200).json({
    ok: true,
    supabasePing,
    countdown,
    alertsEvaluated: subs.length,
    updatedSubs,
    notificationsSent,
  });
};
