// SHIV Academic Excellence — Multi-College Syllabus & PYQ Request Intake
// Dispatches validated student requests to TELEGRAM_REQUEST_BOT_TOKEN (fallback: TELEGRAM_BOT_TOKEN) without exposing Telegram to students.

const { checkLimit, escHtml, cleanStr, sendTelegramMessage, parseJsonBody, resolveSupabaseUser } = require("./feedback");

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const botToken = (process.env.TELEGRAM_REQUEST_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_REQUEST_CHAT_ID || process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!botToken || !chatId) {
    return res.status(503).json({
      error: "Request intake is temporarily unavailable. Please try again later.",
    });
  }

  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.socket?.remoteAddress || "unknown";
  const clientId = cleanStr(req.headers["x-shiv-client"], 64);
  const lim = checkLimit(ip, clientId, { prefix: "req", maxClient: 8, maxIp: 30 });
  if (!lim.ok) {
    res.setHeader("Retry-After", String(lim.retryAfterSec));
    return res.status(429).json({
      error: `Too many requests right now. Please wait ${Math.ceil(lim.retryAfterSec / 60)} min and retry.`,
    });
  }

  const body = parseJsonBody(req);
  const verifiedUser = await resolveSupabaseUser(req, body);
  const isGuest = !verifiedUser;
  const name = cleanStr(body.name, 80) || verifiedUser?.name || (isGuest ? "Guest Student" : "Signed-in Student");
  const college = cleanStr(body.college, 140);
  const course = cleanStr(body.course, 100);
  const semester = cleanStr(body.semester, 40);
  const subjects = cleanStr(body.subjects, 800);
  const pyqYears = cleanStr(body.pyqYears, 80);
  const contact = cleanStr(body.contact, 120);
  const accountEmail = verifiedUser?.email || "";
  const notes = cleanStr(body.notes, 600);

  if (college.length < 2) {
    return res.status(400).json({ error: "Please enter your college or university name." });
  }
  if (!semester) {
    return res.status(400).json({ error: "Please select or enter your semester / year." });
  }
  if (subjects.length < 3) {
    return res.status(400).json({ error: "Please list the subject name(s) or codes you want added." });
  }

  const refCode = `REQ-${Date.now().toString(36).slice(-5).toUpperCase()}`;
  const nowIst = new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

  const lines = [
    `<b>SHIV · Academic Excellence — Content Request</b> <code>${escHtml(refCode)}</code>`,
    ``,
    `<b>Student:</b> ${escHtml(name)} <i>(${isGuest ? "Guest" : "Logged In"})</i>`,
    `<b>College / University:</b> ${escHtml(college)}`,
  ];
  if (course) lines.push(`<b>Course / Branch:</b> ${escHtml(course)}`);
  lines.push(`<b>Semester / Year:</b> ${escHtml(semester)}`);
  lines.push(``, `<b>Requested Subjects / Syllabus:</b>`, escHtml(subjects));
  if (pyqYears) lines.push(``, `<b>PYQ Years / Exam Type:</b> ${escHtml(pyqYears)}`);
  if (notes) lines.push(`<b>Additional Context:</b> ${escHtml(notes)}`);

  const contactDisplay = [
    accountEmail || "",
    contact && contact !== accountEmail ? contact : "",
  ].filter(Boolean).join(" · ");
  if (contactDisplay) {
    lines.push(``, `<b>Reply Contact:</b> <code>${escHtml(contactDisplay)}</code>`);
  }
  lines.push(`<b>Time:</b> ${escHtml(nowIst)} IST`);

  const tg = await sendTelegramMessage(botToken, chatId, lines.join("\n"));
  if (!tg.ok) {
    return res.status(502).json({
      error: "Could not record your request right now. Please retry in a moment.",
    });
  }

  return res.status(200).json({
    ok: true,
    referenceCode: refCode,
    messageId: tg.messageId,
  });
};
