// Cloudflare Worker entry for nsqd-site.
// Responsibilities:
//   1. POST /api/contact  → forward form submission to Resend, routed by Subject dropdown.
//   2. Anything else      → delegate to the ASSETS binding (static site under dist/).
//
// Why this exists: Cloudflare's newer Workers Static Assets deployment model does NOT
// auto-detect the Pages-style /functions/ directory convention. We need an explicit
// worker entry to handle dynamic routes. Static pages still serve from /dist directly.
//
// Settings:
//   RESEND_API_KEY      [Secret, Cloudflare → Settings → Variables and Secrets]
//                       re_xxx from resend.com/api-keys. Never in this repo.
//   CONTACT_TO_PROJECTS, CONTACT_TO_QUOTES, CONTACT_FROM
//                       Not secret. They live in wrangler.jsonc `vars`, because a
//                       deploy wipes plaintext variables that exist only in the
//                       dashboard (that broke the form once).
//   CONTACT_LIMITER     Rate limit binding, also in wrangler.jsonc.
//
// Hardening on /api/contact: same-origin POST only, 5 sends a minute per IP,
// size and length caps, control characters stripped, every value HTML-escaped
// before it goes into the email.

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  RESEND_API_KEY: string;
  CONTACT_TO_PROJECTS: string;
  CONTACT_TO_QUOTES: string;
  CONTACT_FROM: string;
  CONTACT_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

const MAX_BODY_BYTES = 20_000;
const LIMITS = { name: 120, email: 254, phone: 30, message: 5000 };

// Single-line fields: drop control characters (incl. CR/LF, so nothing can be
// smuggled into the email subject) and collapse whitespace.
const oneLine = (v: unknown) =>
  String(v ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
// Message keeps its line breaks but loses other control characters.
const multiLine = (v: unknown) =>
  String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();

type Subject = "new_project" | "quote_request" | "partnership" | "other";

const SUBJECT_LABELS: Record<Subject, string> = {
  new_project: "New project",
  quote_request: "Quote request",
  partnership: "Partnership",
  other: "Other",
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)
  );

function json(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

async function handleContact(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  // Only the site's own pages may post here. Browsers always send Origin on a
  // POST, so this drops other sites' forms and most scripted spam.
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return json({ ok: false, error: "Forbidden" }, 403);
  }

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) {
    return json({ ok: false, error: "Message too large" }, 413);
  }

  if (env.CONTACT_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    // If the limiter itself errors, let the message through rather than
    // lose an enquiry.
    const allowed = await env.CONTACT_LIMITER.limit({ key: ip }).then(
      (r) => r.success,
      () => true,
    );
    if (!allowed) {
      return json({ ok: false, error: "Too many requests" }, 429);
    }
  }

  // Fail loudly during local dev if env wiring is missing. In production this
  // will only fire if Cloudflare secrets weren't saved correctly.
  if (!env.RESEND_API_KEY || !env.CONTACT_FROM || !env.CONTACT_TO_PROJECTS || !env.CONTACT_TO_QUOTES) {
    console.error("Missing env vars", {
      hasKey: !!env.RESEND_API_KEY,
      hasFrom: !!env.CONTACT_FROM,
      hasProjects: !!env.CONTACT_TO_PROJECTS,
      hasQuotes: !!env.CONTACT_TO_QUOTES,
    });
    return json({ ok: false, error: "Server misconfigured" }, 500);
  }

  try {
    const form = await request.formData();

    const honeypot = String(form.get("website") ?? "");
    if (honeypot.trim() !== "") {
      // Bot submission. Silently succeed so spammers don't probe.
      return json({ ok: true }, 200);
    }

    const name = oneLine(form.get("name"));
    const email = oneLine(form.get("email"));
    const countryCode = oneLine(form.get("country_code"));
    const phone = oneLine(form.get("phone"));
    const subject = oneLine(form.get("subject")) as Subject;
    const message = multiLine(form.get("message"));

    if (!name || !email || !message || !subject) {
      return json({ ok: false, error: "Missing required fields" }, 400);
    }
    if (
      name.length > LIMITS.name ||
      email.length > LIMITS.email ||
      phone.length > LIMITS.phone ||
      message.length > LIMITS.message
    ) {
      return json({ ok: false, error: "Field too long" }, 400);
    }
    if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(email)) {
      return json({ ok: false, error: "Invalid email" }, 400);
    }
    if (phone && (!/^[0-9 ()+.\-]+$/.test(phone) || !/^\+\d{1,4}$/.test(countryCode))) {
      return json({ ok: false, error: "Invalid phone" }, 400);
    }
    if (!(subject in SUBJECT_LABELS)) {
      return json({ ok: false, error: "Invalid subject" }, 400);
    }

    const to =
      subject === "quote_request" ? env.CONTACT_TO_QUOTES : env.CONTACT_TO_PROJECTS;

    const phoneLine = phone ? `${countryCode} ${phone}` : "—";
    const subjectLabel = SUBJECT_LABELS[subject];

    const text = [
      `New ${subjectLabel.toLowerCase()} via nsqd.co`,
      "",
      `Name:    ${name}`,
      `Email:   ${email}`,
      `Phone:   ${phoneLine}`,
      `Subject: ${subjectLabel}`,
      "",
      "Message:",
      message,
    ].join("\n");

    const html = `
      <div style="font-family:Poppins,-apple-system,system-ui,sans-serif;color:#0A0A0A;line-height:1.55">
        <h2 style="margin:0 0 12px;font-size:18px">New ${escapeHtml(subjectLabel)} via nsqd.co</h2>
        <table style="font-size:14px;border-collapse:collapse">
          <tr><td style="padding:4px 12px 4px 0;color:#666">Name</td><td>${escapeHtml(name)}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#666">Email</td><td><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#666">Phone</td><td>${escapeHtml(phoneLine)}</td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#666">Subject</td><td>${escapeHtml(subjectLabel)}</td></tr>
        </table>
        <hr style="border:0;border-top:1px solid #eee;margin:18px 0" />
        <pre style="white-space:pre-wrap;font:14px/1.6 Poppins,system-ui,sans-serif;margin:0">${escapeHtml(message)}</pre>
      </div>
    `;

    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.CONTACT_FROM,
        to: [to],
        reply_to: email,
        subject: `[nsqd.co] ${subjectLabel} — ${name}`,
        text,
        html,
      }),
    });

    if (!resendRes.ok) {
      const body = await resendRes.text();
      console.error("Resend error", resendRes.status, body);
      return json({ ok: false, error: "Email provider failed" }, 502);
    }

    return json({ ok: true }, 200);
  } catch (err) {
    console.error("contact handler error", err);
    return json({ ok: false, error: "Server error" }, 500);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/contact") {
      return handleContact(request, env);
    }

    // Everything else: static assets (handles index.html, /work/*, 404, etc.)
    return env.ASSETS.fetch(request);
  },
};
