// SHIV AI — Vercel Serverless Endpoint (Google Gemini)
// Keeps GEMINI_API_KEY strictly server-side and enforces starter rate limits.

const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_REQ_PER_WINDOW = 40; // generous starter limit per IP per hour
const rateBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateBuckets.get(ip);
  if (!entry || now - entry.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return { ok: true, remaining: MAX_REQ_PER_WINDOW - 1 };
  }
  if (entry.count >= MAX_REQ_PER_WINDOW) {
    return { ok: false, remaining: 0, retryAfterSec: Math.ceil((RATE_WINDOW_MS - (now - entry.start)) / 1000) };
  }
  entry.count += 1;
  return { ok: true, remaining: MAX_REQ_PER_WINDOW - entry.count };
}

function buildSystemInstruction(langMode, context) {
  const subj = context?.subjectName ? `${context.subjectName} (${context.subjectCode || "Sem 4"})` : "PSIT / AKTU B.Tech Semester 4";
  const rawMarks = String(context?.marks || "").trim();
  const numMarks = Number(rawMarks);
  const unit = context?.unit ? `Unit: ${context.unit}` : "";

  let marksRule = "Target weightage: University Exam. Keep answers clear, structured, and exam-focused.";
  if (numMarks > 0 && numMarks <= 3) {
    marksRule = `Target weightage: ${numMarks} Marks (SHORT ANSWER). STRICT WORD LIMIT: 50 to 85 words total. Give a crisp definition + 1 key formula or concrete example. Do NOT write long essays.`;
  } else if (numMarks >= 4) {
    marksRule = `Target weightage: ${numMarks} Marks (LONG ANSWER). WORD LIMIT: 250 to 380 words. Use clear headings, numbered steps/bullet points, key formulas, and a neat ASCII/text diagram where helpful so it fits an AKTU ${numMarks}-mark answer sheet.`;
  }

  let langRule = "";
  if (langMode === "english") {
    langRule = [
      "STYLE: ONLY ENGLISH.",
      "Write ONLY in clean, normal, exam-ready English that a B.Tech student can directly write in the AKTU answer sheet.",
      "Do NOT include Hindi words.",
    ].join(" ");
  } else if (langMode === "learning") {
    langRule = [
      "STYLE: LEARNING MODE.",
      "Explain naturally in an easy-to-understand conversational mix of Hindi (Roman script) and English technical terms (e.g. 'Dekho, iska main concept ye hai...').",
      "IMPORTANT: Do NOT explicitly write labels or mention the words 'Hinglish' or 'English' anywhere in your reply — just explain directly and naturally.",
    ].join(" ");
  } else {
    langRule = [
      "STYLE: BOTH (Exam-Ready + Easy Explanation).",
      "Structure your reply in TWO clearly separated sections:",
      "1) **Exam-Ready Answer** — clean, structured English ready to write in the AKTU exam sheet.",
      "2) **Concept Samjhauta** — simple, practical Hindi (Roman script) + English mix so the student understands the intuition immediately (without mentioning the word 'Hinglish').",
    ].join(" ");
  }

  return [
    `You are Shiv AI, a sharp, student-friendly academic tutor for PSIT / AKTU B.Tech Semester 4 (${subj}).`,
    "Semester 4 subjects in this portal: Computer Organization & Architecture (COA), Data Analytics (DA), Database Management System (DBMS), Universal Human Values (UHV), Python Programming, and Statistics & Linear Programming Problems (BS303).",
    unit ? `Current ${unit}.` : "",
    marksRule,
    "GENERAL RULES:",
    "- Never sound overly bookish or generic. Be direct, practical, and exam-oriented.",
    "- Highlight key exam keywords in **bold**.",
    langRule,
  ].filter(Boolean).join("\n");
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET") {
    const configured = Boolean((process.env.GEMINI_API_KEY || "").trim());
    return res.status(200).json({
      configured,
      model: process.env.GEMINI_MODEL || "gemini-2.5-flash-lite",
      hourlyLimit: MAX_REQ_PER_WINDOW,
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(503).json({
      configured: false,
      error: "Shiv AI is not activated yet. Add GEMINI_API_KEY to Vercel Environment Variables (and .env.local for local dev).",
    });
  }

  const ip = (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "anon").toString().split(",")[0].trim();
  const rl = checkRateLimit(ip);
  if (!rl.ok) {
    return res.status(429).json({
      error: `Hourly limit reached (${MAX_REQ_PER_WINDOW} asks/hr). Please retry in ${rl.retryAfterSec}s.`,
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};

  const prompt = String(body.prompt || "").trim();
  const rawMode = String(body.langMode || "both").toLowerCase();
  const langMode = rawMode === "english" ? "english" : (rawMode === "learning" || rawMode === "hinglish") ? "learning" : "both";
  const context = body.context || {};
  const history = Array.isArray(body.history) ? body.history.slice(-6) : [];

  if (!prompt) {
    return res.status(400).json({ error: "Prompt is required." });
  }
  if (prompt.length > 3000) {
    return res.status(400).json({ error: "Prompt too long (max 3000 characters)." });
  }

  const systemText = buildSystemInstruction(langMode, context);
  const contents = [];
  for (const h of history) {
    if (!h || !h.text) continue;
    contents.push({
      role: h.role === "model" ? "model" : "user",
      parts: [{ text: String(h.text).slice(0, 2000) }],
    });
  }
  contents.push({ role: "user", parts: [{ text: prompt }] });

  const envModel = (process.env.GEMINI_MODEL || "").trim();
  const modelsToTry = Array.from(new Set([
    ...(envModel ? [envModel] : []),
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash-lite",
  ]));

  const numMarks = Number(context?.marks || 0);
  const maxTokens = (numMarks > 0 && numMarks <= 3) ? 350 : 950;

  let lastErr = "Gemini API request failed.";
  for (const model of modelsToTry) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const apiResp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents,
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: maxTokens,
          },
        }),
      });
      const data = await apiResp.json();
      if (!apiResp.ok) {
        lastErr = data?.error?.message || `Gemini HTTP ${apiResp.status}`;
        continue;
      }
      const reply = (data?.candidates?.[0]?.content?.parts || [])
        .map(p => p.text || "")
        .join("\n")
        .trim();
      if (!reply) {
        lastErr = "Empty response from Gemini.";
        continue;
      }
      return res.status(200).json({
        configured: true,
        model,
        reply,
        remaining: rl.remaining,
      });
    } catch (err) {
      lastErr = err?.message || "Network error calling Gemini.";
    }
  }

  return res.status(502).json({ error: lastErr });
};
