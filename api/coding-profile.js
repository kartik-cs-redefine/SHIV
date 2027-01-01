// SHIV Coding Profile — Official GitHub Public API + Public LeetCode Profile Resolver
// Clean 5-minute TTL cache & graceful fallbacks so external timeouts never crash the UI.

const { checkLimit } = require("./feedback");

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map();

function cleanHandle(raw) {
  return String(raw || "").trim().slice(0, 140);
}

function parseGitHubHandle(raw) {
  const s = cleanHandle(raw).replace(/^@+/, "");
  if (!s) return "";
  try {
    if (/^https?:\/\//i.test(s) || /^github\.com\//i.test(s)) {
      const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      if (!/github\.com$/i.test(u.hostname.replace(/^www\./, ""))) return "";
      const seg = u.pathname.split("/").filter(Boolean)[0] || "";
      return /^[a-zA-Z0-9-]{1,39}$/.test(seg) ? seg : "";
    }
  } catch {
    return "";
  }
  return /^[a-zA-Z0-9-]{1,39}$/.test(s) ? s : "";
}

function parseLeetCodeHandle(raw) {
  const s = cleanHandle(raw).replace(/^@+/, "");
  if (!s) return "";
  try {
    if (/^https?:\/\//i.test(s) || /^leetcode\.com\//i.test(s)) {
      const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
      if (!/leetcode\.com$/i.test(u.hostname.replace(/^www\./, ""))) return "";
      const parts = u.pathname.split("/").filter(Boolean);
      const handle = parts[0] === "u" ? parts[1] || "" : parts[0] || "";
      return /^[a-zA-Z0-9_-]{1,64}$/.test(handle) ? handle : "";
    }
  } catch {
    return "";
  }
  return /^[a-zA-Z0-9_-]{1,64}$/.test(s) ? s : "";
}

function computeStreaks(daysAsc) {
  if (!daysAsc.length) return { todayActive: false, currentStreak: 0, activeDaysLastYear: 0 };
  const utcToday = new Date().toISOString().slice(0, 10);
  const yestDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const byDate = new Map(daysAsc.map((d) => [d.date, d.level]));
  const todayLevel = byDate.get(utcToday) || 0;
  const todayActive = todayLevel > 0;

  let cursor = todayActive ? utcToday : yestDate;
  let streak = 0;
  while (byDate.has(cursor) && (byDate.get(cursor) || 0) > 0) {
    streak++;
    const ts = Date.parse(`${cursor}T00:00:00Z`) - 86400000;
    cursor = new Date(ts).toISOString().slice(0, 10);
  }
  const activeCount = daysAsc.filter((d) => d.level > 0).length;
  return { todayActive, currentStreak: streak, activeDaysLastYear: activeCount };
}

async function fetchGitHubProfile(handle) {
  if (!handle) return { configured: false };
  try {
    const ghToken = (process.env.GITHUB_TOKEN || "").trim();
    const headers = {
      "User-Agent": "SHIV-Study-Portal",
      Accept: "application/vnd.github+json",
      ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}),
    };
    const [uRes, rRes, cRes] = await Promise.allSettled([
      fetch(`https://api.github.com/users/${encodeURIComponent(handle)}`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }),
      fetch(`https://api.github.com/users/${encodeURIComponent(handle)}/repos?sort=updated&per_page=6`, {
        headers,
        signal: AbortSignal.timeout(6500),
      }),
      fetch(`https://github.com/users/${encodeURIComponent(handle)}/contributions`, {
        headers: { "User-Agent": "SHIV-Study-Portal" },
        signal: AbortSignal.timeout(6500),
      }),
    ]);

    if (uRes.status !== "fulfilled" || !uRes.value.ok) {
      const code = uRes.status === "fulfilled" ? uRes.value.status : 502;
      return {
        configured: true,
        found: false,
        handle,
        error: code === 404 ? "GitHub username not found." : "GitHub rate limit reached. Try again soon.",
      };
    }

    const user = await uRes.value.json();
    let repos = [];
    if (rRes.status === "fulfilled" && rRes.value.ok) {
      const rawRepos = await rRes.value.json().catch(() => []);
      if (Array.isArray(rawRepos)) {
        repos = rawRepos.slice(0, 5).map((r) => ({
          name: r.name,
          language: r.language || "Code",
          stars: Number(r.stargazers_count) || 0,
          updatedAt: r.updated_at || "",
          url: r.html_url || "",
        }));
      }
    }

    let days = [];
    if (cRes.status === "fulfilled" && cRes.value.ok) {
      const calHtml = await cRes.value.text().catch(() => "");
      const seen = new Map();
      for (const cellMatch of calHtml.matchAll(/<(?:td|rect)\b([^>]*)>/gi)) {
        const attrs = cellMatch[1] || "";
        const dateM = attrs.match(/\bdata-date="(\d{4}-\d{2}-\d{2})"/);
        const levelM = attrs.match(/\bdata-level="(\d+)"/);
        if (dateM && levelM) {
          seen.set(dateM[1], Math.min(4, Math.max(0, Number(levelM[1]) || 0)));
        }
      }
      days = [...seen.entries()]
        .map(([date, level]) => ({ date, level }))
        .sort((a, b) => a.date.localeCompare(b.date));
    }

    const stats = computeStreaks(days);
    return {
      configured: true,
      found: true,
      handle: user.login || handle,
      name: user.name || user.login || handle,
      avatar: user.avatar_url || "",
      bio: user.bio || "",
      publicRepos: Number(user.public_repos) || 0,
      followers: Number(user.followers) || 0,
      following: Number(user.following) || 0,
      profileUrl: user.html_url || `https://github.com/${encodeURIComponent(handle)}`,
      repos,
      days84: days.slice(-84),
      ...stats,
    };
  } catch {
    return { configured: true, found: false, handle, error: "Could not reach GitHub API right now." };
  }
}

async function fetchLeetCodeProfile(handle) {
  if (!handle) return { configured: false };
  try {
    const query =
      "query getUserProfile($username: String!) { matchedUser(username: $username) { username profile { ranking reputation userAvatar realName } submitStatsGlobal { acSubmissionNum { difficulty count } } userCalendar { streak totalActiveDays submissionCalendar } } activeDailyCodingChallengeQuestion { date link question { title difficulty } } }";
    const resp = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Referer: "https://leetcode.com",
        "User-Agent": "SHIV-Study-Portal",
      },
      body: JSON.stringify({ query, variables: { username: handle } }),
      signal: AbortSignal.timeout(7000),
    });

    if (!resp.ok) {
      return {
        configured: true,
        found: false,
        handle,
        profileUrl: `https://leetcode.com/u/${encodeURIComponent(handle)}/`,
        error: "LeetCode public profile lookup temporarily unavailable.",
      };
    }

    const json = await resp.json().catch(() => ({}));
    const mu = json?.data?.matchedUser;
    const dailyRaw = json?.data?.activeDailyCodingChallengeQuestion || null;
    const daily = dailyRaw?.question
      ? {
          date: dailyRaw.date || "",
          title: dailyRaw.question.title || "Daily Challenge",
          difficulty: dailyRaw.question.difficulty || "Medium",
          url: dailyRaw.link ? `https://leetcode.com${dailyRaw.link}` : "https://leetcode.com/problemset/",
        }
      : null;

    if (!mu) {
      return {
        configured: true,
        found: false,
        handle,
        profileUrl: `https://leetcode.com/u/${encodeURIComponent(handle)}/`,
        daily,
        error: "LeetCode username not found (or profile hidden).",
      };
    }

    const ac = Array.isArray(mu.submitStatsGlobal?.acSubmissionNum)
      ? mu.submitStatsGlobal.acSubmissionNum
      : [];
    const pick = (diff) => Number(ac.find((x) => x.difficulty === diff)?.count) || 0;

    let todayActive = false;
    let calendarDays = [];
    try {
      const calObj = JSON.parse(mu.userCalendar?.submissionCalendar || "{}");
      const utcToday = new Date().toISOString().slice(0, 10);
      const dayMap = new Map();
      for (const [secStr, cntRaw] of Object.entries(calObj)) {
        const sec = Number(secStr);
        const cnt = Number(cntRaw) || 0;
        if (!Number.isFinite(sec) || sec <= 0 || cnt <= 0) continue;
        const dStr = new Date(sec * 1000).toISOString().slice(0, 10);
        dayMap.set(dStr, (dayMap.get(dStr) || 0) + cnt);
        if (dStr === utcToday) todayActive = true;
      }
      calendarDays = [...dayMap.entries()]
        .map(([date, count]) => ({ date, count, level: count >= 6 ? 4 : count >= 3 ? 3 : count >= 1 ? 2 : 0 }))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-70);
    } catch {}

    return {
      configured: true,
      found: true,
      handle: mu.username || handle,
      realName: mu.profile?.realName || mu.username || handle,
      avatar: mu.profile?.userAvatar || "",
      ranking: Number(mu.profile?.ranking) || 0,
      solved: {
        all: pick("All"),
        easy: pick("Easy"),
        medium: pick("Medium"),
        hard: pick("Hard"),
      },
      streak: Number(mu.userCalendar?.streak) || 0,
      totalActiveDays: Number(mu.userCalendar?.totalActiveDays) || 0,
      todayActive,
      calendarDays,
      daily,
      profileUrl: `https://leetcode.com/u/${encodeURIComponent(mu.username || handle)}/`,
    };
  } catch {
    return {
      configured: true,
      found: false,
      handle,
      profileUrl: `https://leetcode.com/u/${encodeURIComponent(handle)}/`,
      error: "Could not reach LeetCode public profile right now.",
    };
  }
}

async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  let reqUrl;
  try {
    reqUrl = new URL(req.url || "/", "http://localhost");
  } catch {
    return res.status(400).json({ error: "Invalid request URL." });
  }
  const rawGh = reqUrl.searchParams.get("github") || "";
  const rawLc = reqUrl.searchParams.get("leetcode") || "";
  const gh = parseGitHubHandle(rawGh);
  const lc = parseLeetCodeHandle(rawLc);

  if (rawGh.trim() && !gh) {
    return res.status(400).json({ error: "Enter a valid GitHub username or github.com profile URL." });
  }
  if (rawLc.trim() && !lc) {
    return res.status(400).json({ error: "Enter a valid LeetCode username or leetcode.com/u/... URL." });
  }

  const utcToday = new Date().toISOString().slice(0, 10);
  const forceRefresh = reqUrl.searchParams.get("refresh") === "1";
  if (forceRefresh) {
    const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const ip = fwd || req.socket?.remoteAddress || "unknown";
    const lim = checkLimit(ip, "", { prefix: "cp_ref", maxClient: 15, maxIp: 25 });
    if (!lim.ok) {
      res.setHeader("Retry-After", String(lim.retryAfterSec));
      return res.status(429).json({ error: "Too many refresh requests. Please wait a minute and retry." });
    }
  }

  const cacheKey = `${utcToday}::${gh.toLowerCase()}::${lc.toLowerCase()}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && cached.exp > now && !forceRefresh) {
    return res.status(200).json({ ...cached.data, cached: true });
  }

  if (cache.size > 1200) {
    for (const [k, v] of cache) if (v.exp <= now) cache.delete(k);
  }

  const [github, leetcode] = await Promise.all([
    fetchGitHubProfile(gh),
    fetchLeetCodeProfile(lc),
  ]);

  const payload = {
    ok: true,
    fetchedAt: new Date().toISOString(),
    github,
    leetcode,
  };
  const ghTransient = github.configured && !github.found && !/not found/i.test(github.error || "");
  const lcTransient = leetcode.configured && !leetcode.found && !/not found/i.test(leetcode.error || "");
  if (!ghTransient && !lcTransient) {
    cache.set(cacheKey, { exp: now + CACHE_TTL_MS, data: payload });
  }
  return res.status(200).json({ ...payload, cached: false });
}

handler.parseGitHubHandle = parseGitHubHandle;
handler.parseLeetCodeHandle = parseLeetCodeHandle;
handler.fetchGitHubProfile = fetchGitHubProfile;
handler.fetchLeetCodeProfile = fetchLeetCodeProfile;
module.exports = handler;
