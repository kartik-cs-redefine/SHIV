// SHIV AI — Multi-Agent Serverless Endpoint (Gemini Vision + Groq)
// Keeps API keys strictly server-side, requires Supabase user auth on POST, reads cropped images cleanly,
// and applies exam-focused formatting for PSIT Kanpur (Autonomous) B.Tech CSE.

const { cleanStr, parseJsonBody, resolveSupabaseUser } = require("./feedback");

const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_REQ_PER_USER = 45; // per signed-in user per hour
const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_AUDIO_MIMES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg", "audio/mp3"]);
const MAX_IMAGE_B64_LEN = 750000;
const MAX_AUDIO_B64_LEN = 1850000;

const limits = {
  chat: [MAX_REQ_PER_USER, Number(process.env.CHAT_NETWORK_HOURLY) || 1200],
  voice: [120, Number(process.env.VOICE_NETWORK_HOURLY) || 1200],
};
const rateBuckets = new Map();
function checkRateLimit(ip, userId, kind) {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [key, entry] of rateBuckets) if (entry.end <= now) rateBuckets.delete(key);
  }
  const buckets = [userId && "user:" + userId, "network:" + ip].map((id, i) => {
    if (!id) return null;
    const key = kind + ":" + id;
    const old = rateBuckets.get(key);
    return { key, limit: limits[kind][i], entry: old?.end > now ? old : { end: now + RATE_WINDOW_MS, count: 0 } };
  }).filter(Boolean);
  for (const { key, limit, entry } of buckets) {
    if (entry.count >= limit) {
      return {
        ok: false,
        scope: key.includes(":network:") ? "Shared network" : "Account",
        retryAfterSec: Math.ceil((entry.end - now) / 1000),
      };
    }
  }
  return {
    ok: true,
    remaining: Math.min(...buckets.map(({ key, limit, entry }) => {
      rateBuckets.set(key, entry);
      return limit - ++entry.count;
    })),
  };
}

function cleanCtxToken(val, maxLen) {
  return String(val || "").replace(/[\r\n\0`]+/g, " ").trim().slice(0, maxLen);
}

function buildSystemInstruction(langMode, context, hasImage) {
  const rawName = cleanCtxToken(context?.subjectName, 80);
  const rawCode = cleanCtxToken(context?.subjectCode, 28);
  const rawUnit = cleanCtxToken(context?.unit, 64);
  const subj = rawName ? `${rawName} (${rawCode || "Core CSE"})` : "PSIT Kanpur (Autonomous) B.Tech CSE";
  const rawMarks = String(context?.marks || "").trim();
  const numMarks = Number(rawMarks);
  const unit = rawUnit ? `Unit: ${rawUnit}` : "";

  let marksRule = "Target weightage: University Exam. Keep answers structured, crisp, and easy to memorize.";
  if (numMarks > 0 && numMarks <= 3) {
    marksRule = [
      `Target weightage: ${numMarks} Marks (SHORT ANSWER).`,
      "STRICT WORD LIMIT: 55 to 95 words (unless showing exact code + exact line-by-line output).",
      "Format: 1 crisp definition sentence + 2-3 bullet points OR exact output/formula. No fluff.",
    ].join(" ");
  } else if (numMarks >= 4) {
    marksRule = [
      `Target weightage: ${numMarks} Marks (LONG ANSWER).`,
      "WORD LIMIT: 260 to 400 words.",
      "Format so the examiner awards FULL MARKS: (1) Clear 2-line Definition, (2) Structured numbered headings/points that a student can easily memorize, (3) Complete error-free code or ASCII diagram/dry-run trace if relevant, (4) Brief 1-line Exam Takeaway.",
    ].join(" ");
  }

  let langRule = "";
  if (langMode === "english") {
    langRule = [
      "STYLE: ONLY ENGLISH.",
      "Use balanced, human-friendly academic English: neither stiff textbook jargon nor overly casual slang.",
      "Write short, memorable sentences and clear bullet points so a student can read it twice, remember it effortlessly, and write it directly on the exam sheet for full marks.",
    ].join(" ");
  } else if (langMode === "learning") {
    langRule = [
      "STYLE: LEARNING MODE.",
      "Explain naturally in an intuitive conversational mix of Hindi (Roman script) and English technical terms (e.g. 'Dekho, iska main logic ye hai...') so the concept clicks instantly.",
      "Do NOT write labels or explicitly mention the words 'Hinglish' or 'English' anywhere in your reply.",
    ].join(" ");
  } else {
    langRule = [
      "STYLE: BOTH.",
      "Provide TWO clean sections:",
      "1) **Exam-Ready Answer** — clear, balanced, easy-to-memorize English written specifically to score full marks.",
      "2) **Concept Samjhauta** — simple, intuitive Hindi (Roman script) + English technical terms explaining how it works.",
    ].join(" ");
  }

  const visionRule = hasImage
    ? "CRITICAL IMAGE RULE: A cropped photo of the exact exam question paper is attached. Read EVERY line of code, syntax, indentation, numbers, matrices, or diagram directly from the image. Never guess or alter the code from the photo — trace and explain the EXACT code/problem shown in the image, including exact line-by-line output!"
    : "If the user asks about code or output, write complete, syntactically valid code and trace the exact output step by step without guessing.";

  return [
    `You are Shiv AI, a high-precision academic exam tutor for ${subj} under PSIT Kanpur (Autonomous).`,
    "Core B.Tech CSE Sem 4 subjects: Computer Organization & Architecture (COA), Design & Analysis of Algorithms (DAA), Database Management System (DBMS), Universal Human Values (UHV), Python Programming, and Statistics & LPP (BS303).",
    unit ? `Current ${unit}.` : "",
    marksRule,
    visionRule,
    "FORMATTING RULES:",
    "- NEVER use LaTeX dollar-sign syntax like `$3 \\times 3$` or `\\frac{}{}`. Always write clean Unicode math instead (`3 × 3 = 9`, `O(n log n)`, `≤`, `≥`, `→`, `²`).",
    "- Put multi-line code and multi-line exact program outputs inside fenced ``` blocks so indentation and line breaks stay exact.",
    "- Highlight key exam terms in **bold** so the student knows what to underline in the exam.",
    langRule,
  ].filter(Boolean).join("\n");
}

function getConfiguredProviders() {
  return {
    gemini: Boolean((process.env.GEMINI_API_KEY || "").trim()),
    groq: Boolean((process.env.GROQ_API_KEY || "").trim()),
  };
}

async function callGemini({ apiKey, systemText, history, prompt, imageData, maxTokens, deadline }) {
  const envModel = (process.env.GEMINI_MODEL || "").trim();
  const modelsToTry = Array.from(new Set([
    ...(envModel ? [envModel] : []),
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash-lite",
  ]));

  const contents = [];
  for (const h of history) {
    if (!h || !h.text) continue;
    contents.push({
      role: h.role === "model" ? "model" : "user",
      parts: [{ text: String(h.text).slice(0, 2000) }],
    });
  }

  const userParts = [{ text: prompt }];
  if (imageData && imageData.base64) {
    userParts.push({
      inlineData: {
        mimeType: imageData.mimeType || "image/jpeg",
        data: imageData.base64,
      },
    });
  }
  contents.push({ role: "user", parts: userParts });

  let lastErr = "Gemini request failed.";
  for (const model of modelsToTry) {
    deadline.throwIfAborted();
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const apiResp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([deadline, AbortSignal.timeout(10000)]),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents,
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: maxTokens,
          },
        }),
      });
      const data = await apiResp.json();
      if (!apiResp.ok) {
        if (apiResp.status === 401 || apiResp.status === 403) break;
        lastErr = data?.error?.message || `Gemini HTTP ${apiResp.status}`;
        continue;
      }
      const reply = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("\n").trim();
      if (!reply) {
        lastErr = "Empty response from Gemini.";
        continue;
      }
      return { reply, model };
    } catch (err) {
      if (deadline.aborted) throw err;
      lastErr = err?.message || "Network error calling Gemini.";
    }
  }
  throw new Error(lastErr);
}

async function callOpenAICompat({ endpoint, apiKey, extraHeaders, modelsToTry, systemText, history, prompt, imageData, maxTokens, deadline }) {
  const baseHistory = [];
  for (const h of history) {
    if (!h || !h.text) continue;
    baseHistory.push({
      role: h.role === "model" ? "assistant" : "user",
      content: String(h.text).slice(0, 2000),
    });
  }

  let lastErr = "AI provider request failed.";
  for (const entry of modelsToTry) {
    deadline.throwIfAborted();
    const model = typeof entry === "string" ? entry : entry.id;
    const canVision = Boolean(imageData && imageData.base64 && (typeof entry === "object" ? entry.vision : false));
    const messages = [{ role: "system", content: systemText }, ...baseHistory];
    if (canVision) {
      messages.push({
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: { url: `data:${imageData.mimeType || "image/jpeg"};base64,${imageData.base64}` },
          },
        ],
      });
    } else {
      messages.push({ role: "user", content: prompt });
    }

    try {
      const apiResp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
          ...(extraHeaders || {}),
        },
        signal: AbortSignal.any([deadline, AbortSignal.timeout(10000)]),
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.35,
          max_tokens: maxTokens,
        }),
      });
      const data = await apiResp.json();
      if (!apiResp.ok) {
        if (apiResp.status === 401 || apiResp.status === 403) break;
        lastErr = data?.error?.message || `Provider HTTP ${apiResp.status}`;
        continue;
      }
      const reply = (data?.choices?.[0]?.message?.content || "").trim();
      if (!reply) {
        lastErr = "Empty response from provider.";
        continue;
      }
      return { reply, model, usedVision: canVision };
    } catch (err) {
      if (deadline.aborted) throw err;
      lastErr = err?.message || "Network error calling AI provider.";
    }
  }
  throw new Error(lastErr);
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  const providers = getConfiguredProviders();

  if (req.method === "GET") {
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
    return res.status(200).json({
      configured: providers.gemini || providers.groq,
      providers,
      authRequired: true,
      hourlyLimit: MAX_REQ_PER_USER,
      voiceHourlyLimit: limits.voice[0],
    });
  }

  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const bodyObj = parseJsonBody(req);
  const verifiedUser = await resolveSupabaseUser(req, bodyObj);
  if (!verifiedUser) {
    return res.status(401).json({
      error: "Please sign in to unlock Shiv AI Tutor & cloud voice features.",
      code: "AUTH_REQUIRED",
    });
  }

  const ip = (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "anon").toString().split(",")[0].trim();
  function reserve(kind) {
    const result = checkRateLimit(ip, verifiedUser.id, kind);
    if (result.ok) return result;
    res.setHeader("Retry-After", String(result.retryAfterSec));
    res.status(429).json({
      error: result.scope + " " + kind + " limit reached. Retry in " + result.retryAfterSec + "s.",
      remaining: 0,
    });
    return null;
  }

  let body = bodyObj;
  const started = Date.now();
  const operation = bodyObj.action === "transcribe" ? "voice" : "chat";
  res.once?.("finish", () => {
    const durationMs = Date.now() - started;
    if (res.statusCode >= 400 || durationMs >= 10000) {
      console.warn(JSON.stringify({
        event: "ai_request", operation, status: res.statusCode, durationMs,
      }));
    }
  });
  const disconnected = new AbortController();
  res.once?.("close", () => { if (!res.writableEnded) disconnected.abort(); });
  const deadline = AbortSignal.any([
    disconnected.signal,
    AbortSignal.timeout(bodyObj.action === "transcribe" ? 16000 : 24000),
  ]);

  if (bodyObj.action === "transcribe") {
    const rawB64 = String(bodyObj.audioData?.base64 || "");
    const rawMime = String(bodyObj.audioData?.mimeType || "audio/webm").split(";")[0].trim().toLowerCase();
    if (!rawB64) {
      return res.status(400).json({ error: "Audio clip required for transcription." });
    }
    if (rawB64.length > MAX_AUDIO_B64_LEN) {
      return res.status(413).json({ error: "Audio clip exceeds max allowed size." });
    }
    const audioMime = ALLOWED_AUDIO_MIMES.has(rawMime) ? rawMime : "audio/webm";
    const audio = { base64: rawB64, mimeType: audioMime };
    const rl = reserve("voice");
    if (!rl) return;
    const buf = Buffer.from(audio.base64, "base64");
    const ext = audio.mimeType.includes("mp4") ? "mp4" : audio.mimeType.includes("ogg") ? "ogg" : audio.mimeType.includes("wav") ? "wav" : "webm";


    const groqKey = (process.env.GROQ_API_KEY || "").trim();
    if (groqKey) {
      try {
        const form = new FormData();
        form.append("file", new Blob([buf], { type: audio.mimeType }), `clip.${ext}`);
        form.append("model", "whisper-large-v3-turbo");
        form.append("response_format", "verbose_json");
        form.append("temperature", "0");
        const gr = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { "Authorization": `Bearer ${groqKey}` },
          signal: AbortSignal.any([deadline, AbortSignal.timeout(10000)]),
          body: form,
        });
        const gData = await gr.json();
        if (gr.ok) {
          const segs = Array.isArray(gData?.segments) ? gData.segments : [];
          let cleanTxt = "";
          if (segs.length > 0) {
            cleanTxt = segs
              .filter(seg =>
                (typeof seg.no_speech_prob !== "number" || seg.no_speech_prob <= 0.55) &&
                (typeof seg.avg_logprob !== "number" || seg.avg_logprob >= -1.15) &&
                (typeof seg.compression_ratio !== "number" || seg.compression_ratio <= 2.4)
              )
              .map(seg => String(seg.text || "").trim())
              .filter(Boolean)
              .join(" ")
              .trim();
          } else {
            cleanTxt = String(gData?.text || "").trim();
          }
          const lower = cleanTxt.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
          const phantomSet = new Set(["thank you", "thanks for watching", "thank you for watching", "bye", "you", "subtitles by", "amaraorg", "btech cs study notes", "b tech cs study notes"]);
          if (phantomSet.has(lower)) cleanTxt = "";
          return res.status(200).json({ text: cleanTxt, provider: "groq-whisper", model: "whisper-large-v3-turbo", remaining: rl.remaining });
        }
      } catch {
        // Try the backup within the same voice deadline.
      }
    }

    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (geminiKey) {
      try {
        const gemRes = await callGemini({ deadline,
          apiKey: geminiKey,
          systemText: "You are a strict speech transcriber. Output ONLY clearly audible human speech verbatim as plain text. If there is only silence, breathing, fan/background noise, or unintelligible sound, output strictly an empty string.",
          history: [],
          prompt: "Transcribe clearly spoken words only (empty string if silent):",
          imageData: { base64: audio.base64, mimeType: audio.mimeType },
          maxTokens: 320,
        });
        return res.status(200).json({ text: String(gemRes.reply || "").trim(), provider: "gemini-audio", model: gemRes.model, remaining: rl.remaining });
      } catch {
        // Both providers unavailable.
      }
    }
    return res.status(deadline.aborted ? 504 : 502).json({error:"Voice service unavailable. Please try again."});
  }

  body = bodyObj;

  const provider = ["gemini", "groq"].includes(body.provider) ? body.provider : "gemini";
  const prompt = String(body.prompt || "").trim();
  const rawMode = String(body.langMode || "english").toLowerCase();
  const langMode = rawMode === "english" ? "english" : (rawMode === "learning" || rawMode === "hinglish") ? "learning" : "both";
  const context = body.context || {};
  const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  const rawImgB64 = String(body.imageData?.base64 || "");
  const rawImgMime = String(body.imageData?.mimeType || "image/jpeg").split(";")[0].trim().toLowerCase();
  if (rawImgB64 && rawImgB64.length > MAX_IMAGE_B64_LEN) {
    return res.status(413).json({ error: "Attached image exceeds max allowed size." });
  }
  const imageData = rawImgB64 ? {
    base64: rawImgB64,
    mimeType: ALLOWED_IMAGE_MIMES.has(rawImgMime) ? rawImgMime : "image/jpeg",
  } : null;

  if (!prompt) {
    return res.status(400).json({ error: "Prompt is required." });
  }
  if (prompt.length > 3000) {
    return res.status(400).json({ error: "Prompt too long (max 3000 characters)." });
  }

  const numMarks = Number(context?.marks || 0);
  const maxTokens = (numMarks > 0 && numMarks <= 3) ? 450 : 1050;
  const systemText = buildSystemInstruction(langMode, context, Boolean(imageData));

  async function invokeProvider(targetProv) {
    if (targetProv === "groq") {
      const groqKey = (process.env.GROQ_API_KEY || "").trim();
      if (!groqKey) throw new Error("GROQ_API_KEY missing");
      const groqModels = [
        { id: "qwen/qwen3-32b", vision: false },
        { id: "openai/gpt-oss-120b", vision: false },
        { id: "openai/gpt-oss-20b", vision: false },
      ];
      return callOpenAICompat({ deadline,
        endpoint: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: groqKey,
        modelsToTry: groqModels,
        systemText: buildSystemInstruction(langMode, context, false),
        history,
        prompt,
        imageData: null,
        maxTokens: Math.max(maxTokens, 1400),
      });
    }
    const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!geminiKey) throw new Error("GEMINI_API_KEY missing");
    const r = await callGemini({ deadline,
      apiKey: geminiKey,
      systemText,
      history,
      prompt,
      imageData,
      maxTokens,
    });
    r.usedVision = Boolean(imageData);
    return r;
  }

  // Ordered failover chain: requested provider first, then backup
  const fallbackOrder = [provider, provider === "gemini" ? "groq" : "gemini"];
  const tryOrder = Array.from(new Set(fallbackOrder)).filter(p => providers[p]);

  if (!tryOrder.length) {
    return res.status(503).json({
      configured: false,
      error: "No AI provider keys configured on server.",
    });
  }


  const rl = reserve("chat");
  if (!rl) return;
  for (const activeProv of tryOrder) {
    if (deadline.aborted) break;
    try {
      const result = await invokeProvider(activeProv);
      return res.status(200).json({
        configured: true,
        provider: activeProv,
        failoverFrom: activeProv !== provider ? provider : undefined,
        model: result.model,
        reply: result.reply,
        usedVision: Boolean(result.usedVision),
        remaining: rl.remaining,
      });
    } catch {
      // Continue with the next configured provider.
    }
  }

  return res.status(deadline.aborted ? 504 : 502).json({error:deadline.aborted ? "AI timed out. Please retry." : "AI service temporarily unavailable. Please retry."});
};
