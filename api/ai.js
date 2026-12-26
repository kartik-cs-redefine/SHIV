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
  const subj = context?.subjectName ? `${context.subjectName} (${context.subjectCode || "Sem 4"})` : "AKTU B.Tech Semester 4";
  const marks = context?.marks ? `${context.marks} Marks` : "University Exam";
  const unit = context?.unit ? `Unit: ${context.unit}` : "";

  let langRule = "";
  if (langMode === "english") {
    langRule = [
      "LANGUAGE MODE: ONLY ENGLISH.",
      "Write ONLY in clean, crisp, exam-ready English that a B.Tech student can directly write in the AKTU answer sheet.",
      "Do NOT include Hindi/Hinglish.",
    ].join(" ");
  } else if (langMode === "hinglish") {
    langRule = [
      "LANGUAGE MODE: ONLY HINGLISH (Hindi + English mix in Roman script).",
      "Explain in super easy, relatable Hinglish (e.g. 'Dekho, iska main logic ye hai...') while keeping technical terms & keywords in English so it is effortless to understand and remember.",
      "Do NOT write pure formal bookish paragraphs.",
    ].join(" ");
  } else {
    langRule = [
      "LANGUAGE MODE: BOTH (Exam-Ready English + Easy Hinglish).",
      "Structure your reply in TWO clearly separated sections:",
      "1) **Exam-Ready English** — crisp, structured answer ready to write in the AKTU exam sheet.",
      "2) **Easy Hinglish Samjhauta** — simple, practical Hindi+English (Roman script) explanation so the concept clicks immediately.",
    ].join(" ");
  }

  return [
    `You are Shiv AI, a sharp, student-friendly academic tutor for PSIT / AKTU B.Tech Semester 4 (${subj}).`,
    unit ? `Current ${unit}.` : "",
    `Target weightage: ${marks}.`,
    "STYLE RULES:",
    "- Never sound overly bookish or generic. Be direct, practical, and exam-focused.",
    "- If it is a 2-Mark question, keep the answer tight (definition + 1 concrete example or formula).",
    "- If it is a 7-Mark or 10-Mark question, use clear headings, numbered steps/bullets, key formulas, and a neat ASCII/text diagram where helpful.",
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
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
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
  const langMode = ["english", "hinglish", "both"].includes(body.langMode) ? body.langMode : "both";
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

  const primaryModel = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const modelsToTry = primaryModel === "gemini-3.5-flash-lite" ? [primaryModel] : [primaryModel, "gemini-3.5-flash-lite"];

  let lastErr = "Gemini API request failed.";
  for (const model of modelsToTry) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const apiResp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents,
          generationConfig: {
            temperature: 0.45,
            maxOutputTokens: 1400,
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
