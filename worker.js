// SameVibe translation proxy for Cloudflare Workers (free plan).
// The website sends its prompt here; this Worker asks a free AI model and streams the answer back,
// so the translation shows up early. No key is placed in the website.
//
// Workflow role (see README, "Workflow design"):
//   - the page routes each message to a tier (quick, full, check, replies); the Worker gives each
//     tier its own output budget, so a short message never pays for a long answer;
//   - a shared cache (Cloudflare KV) answers a message that someone already translated, in about 0.1 s
//     and for 0 neurons, even when the daily AI allowance is used up;
//   - a per-user rate limit keeps one person from using up the shared free allowance;
//   - one log line per request records tier, cache, latency, tokens and neurons (Workers Logs).
//
// Settings in the Cloudflare dashboard (Worker > Settings):
//   Bindings > Workers AI, variable name: AI          (required, free: 10,000 neurons a day, reset 00:00 UTC)
//   Bindings > KV namespace, variable name: CACHE     (optional but recommended: the shared cache)
//   Variables > ALLOWED_ORIGIN (text)                 your site, e.g. https://your-username.github.io
// Optional variables:
//   RATE_PER_MIN  (text)  model calls allowed per user and per minute, default 12
//   MODEL         (text)  another Workers AI model for every tier
//   MODEL_QUICK   (text)  another model for the quick tier only
//   API_KEY (secret) + API_URL (text)  use an OpenAI-compatible API instead of Workers AI

const ZHIPU_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const ZHIPU_MODEL = "glm-4.7-flash";
const CF_MODEL = "@cf/zai-org/glm-4.7-flash";
const MAX_PROMPT = 12000;
const CACHE_TTL = 7 * 24 * 3600;            // seconds a shared answer is kept
const NO_CONTEXT = "<context>\n(none)\n</context>";
const MASKED = /\[(phone|email|link|mention|wechat) \d+\]/;   // placeholders the page puts in place of personal details
// Workers AI price of GLM-4.7-Flash, in neurons per token (5,500 per million in, 36,400 per million out).
const NEURONS_IN = 5500 / 1e6, NEURONS_OUT = 36400 / 1e6;

// Output budget of each tier, in tokens.
const TIERS = { quick: 700, full: 2500, check: 900, replies: 900 };
// Only the prompts the website builds are accepted, so the proxy is not an open AI endpoint.
const PREFIXES = [
  ["You are the translation engine of SameVibe", "full"],
  ["You review a SameVibe translation", "check"],
  ["You help an international university student answer a text message", "replies"],
];

// Kept in memory by each Worker instance. Good enough for a class project: an instance serves
// many requests in a row, and the limits only need to stop one person from flooding the model.
const recent = new Map();   // rate-limit key -> timestamps of the last minute
let quotaUntil = 0;         // set when Workers AI says the daily allowance is used up

export default {
  async fetch(request, env, ctx) {
    const t0 = Date.now();
    const origin = request.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : allowed[0] || "null",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Expose-Headers": "x-sv-cache, x-sv-tier",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };

    if (request.method === "OPTIONS") return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    if (request.method !== "POST" || !okOrigin) return json({ error: "forbidden" }, 403, cors);

    let prompt = "", wantStream = false, askedTier = "", client = "";
    try {
      const body = JSON.parse(await request.text());
      prompt = String(body.prompt || "");
      wantStream = body.stream === true;
      askedTier = String(body.tier || "");
      client = String(body.client || "").slice(0, 40);
    } catch { /* handled below */ }
    const known = PREFIXES.find(([p]) => prompt.startsWith(p));
    if (!prompt || prompt.length > MAX_PROMPT || !known) return json({ error: "bad request" }, 400, cors);

    // The tier comes from the prompt itself; the page can only ask for the smaller "quick" budget.
    const tier = known[1] === "full" && askedTier === "quick" ? "quick" : known[1];
    const model = (tier === "quick" && env.MODEL_QUICK) || env.MODEL || (env.API_KEY ? ZHIPU_MODEL : CF_MODEL);
    const headers = { ...cors, "x-sv-tier": tier };
    const log = (extra) => console.log(JSON.stringify({ sv: "req", tier, ms: Date.now() - t0, ...extra }));

    // 1. Shared cache. Only messages sent without context are shared: the context may hold private details.
    //    A message where the page hid personal details ([phone 1], [email 1]...) is never shared either.
    const cacheable = !!env.CACHE && tier !== "replies" && prompt.includes(NO_CONTEXT) && !MASKED.test(prompt);
    const key = cacheable ? "sv1:" + (await sha256(model + "|" + tier + "|" + prompt)) : "";
    if (cacheable) {
      const hit = await env.CACHE.get(key).catch(() => null);
      if (hit) {
        log({ cache: "HIT", status: 200, in_tok: 0, out_tok: 0, neurons: 0 });
        headers["x-sv-cache"] = "HIT";
        return wantStream ? text(hit, headers) : json({ text: hit }, 200, headers);
      }
    }
    headers["x-sv-cache"] = cacheable ? "MISS" : "BYPASS";

    // 2. Daily allowance already used up: answer at once instead of waiting for the model to refuse.
    if (Date.now() < quotaUntil) {
      log({ cache: headers["x-sv-cache"], status: 429, error: "daily_quota" });
      return json({ error: "daily_quota", reset: new Date(quotaUntil).toISOString() }, 429, headers);
    }

    // 3. Per-user rate limit. Reviews follow a translation automatically, so they are not counted.
    //    The client id is per browser. The IP limit only stops someone who clears that id in a loop:
    //    a whole class on the same campus Wi-Fi shares one IP address, so it is ten times looser.
    if (tier !== "check") {
      const perMin = Math.max(1, Number(env.RATE_PER_MIN) || 12);
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      const wait = (client && overLimit("c:" + client, perMin)) || overLimit("ip:" + ip, perMin * 10);
      if (wait) {
        log({ cache: headers["x-sv-cache"], status: 429, error: "slow_down" });
        return json({ error: "slow_down", retry: wait }, 429, { ...headers, "retry-after": String(wait) });
      }
    }

    // 4. The model.
    const messages = [{ role: "user", content: prompt }];
    const done = (answer, usage) => {
      const inTok = usage?.prompt_tokens || estimateTokens(prompt);
      const outTok = usage?.completion_tokens || estimateTokens(answer);
      log({ cache: headers["x-sv-cache"], status: 200, in_tok: inTok, out_tok: outTok, estimated: !usage,
            neurons: Math.round((inTok * NEURONS_IN + outTok * NEURONS_OUT) * 10) / 10 });
      if (cacheable && looksComplete(answer)) {
        ctx.waitUntil(env.CACHE.put(key, answer, { expirationTtl: CACHE_TTL }).catch(() => {}));
      }
    };
    try {
      let out; // a ReadableStream of model events, or a finished answer object
      if (env.API_KEY) out = await callApi(env, model, messages, wantStream, TIERS[tier]);
      else if (env.AI) out = await callWorkersAI(env, model, messages, wantStream, TIERS[tier]);
      else return json({ error: "No AI configured: add the Workers AI binding named AI, or an API_KEY." }, 500, cors);

      if (out instanceof Response) return withCors(out, headers);
      if (out instanceof ReadableStream) {
        return new Response(eventsToText(out, done), {
          headers: { ...headers, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      const answer = out?.choices?.[0]?.message?.content || (typeof out?.response === "string" ? out.response : "");
      if (!answer) return json({ error: "empty answer" }, 502, headers);
      done(answer, out?.usage);
      return json({ text: answer }, 200, headers);
    } catch (e) {
      const msg = String((e && e.message) || e);
      const kind = classify(msg);
      log({ cache: headers["x-sv-cache"], status: kind ? 429 : 502, error: kind || msg.slice(0, 120) });
      if (kind === "daily_quota") {
        quotaUntil = nextUtcMidnight();
        return json({ error: "daily_quota", reset: new Date(quotaUntil).toISOString() }, 429, headers);
      }
      if (kind === "busy") return json({ error: "busy" }, 429, headers);
      return json({ error: msg.slice(0, 300) }, 502, headers);
    }
  },
};

// Workers AI error 4006 means the free daily neurons are used up; other limits mean "try again soon".
function classify(msg) {
  if (/4006|daily free allocation|neuron|quota/i.test(msg)) return "daily_quota";
  if (/429|rate.?limit|too many|capacity|3040/i.test(msg)) return "busy";
  return "";
}

function overLimit(key, max) {
  const now = Date.now();
  const list = (recent.get(key) || []).filter((t) => now - t < 60000);
  if (list.length >= max) { recent.set(key, list); return Math.ceil((60000 - (now - list[0])) / 1000); }
  list.push(now); recent.set(key, list);
  if (recent.size > 5000) recent.clear();
  return 0;
}

function nextUtcMidnight() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// Only complete answers go to the shared cache: a cut or broken answer would be served to everyone.
function looksComplete(answer) {
  const s = String(answer).replace(/<think>[\s\S]*?<\/think>/g, "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return false;
  try { const v = JSON.parse(s.slice(a, b + 1)); return !!(v && (v.translation || v.verdict)); } catch { return false; }
}

// Rough count when the model does not report usage: one token per Chinese character, one per 4 other characters.
function estimateTokens(s) {
  s = String(s || "");
  const cjk = (s.match(/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  return Math.ceil(cjk + (s.length - cjk) / 4);
}

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Thinking is switched off for speed; if the model refuses that setting, ask again without it.
async function callWorkersAI(env, model, messages, stream, maxTokens) {
  const base = { messages, max_tokens: maxTokens, temperature: 0.3, stream };
  try {
    return await env.AI.run(model, { ...base, chat_template_kwargs: { enable_thinking: false } });
  } catch (e) {
    if (classify(String((e && e.message) || e))) throw e;
    return await env.AI.run(model, base);
  }
}

// Any OpenAI-compatible API, Zhipu by default.
async function callApi(env, model, messages, stream, maxTokens) {
  const url = env.API_URL || ZHIPU_URL;
  const body = { model, messages, max_tokens: maxTokens, temperature: 0.3, stream };
  if (stream) body.stream_options = { include_usage: true };
  if (url === ZHIPU_URL) body.thinking = { type: "disabled" };
  const r = await fetch(url, {
    method: "POST",
    headers: { "Authorization": "Bearer " + env.API_KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 429) return json({ error: "busy" }, 429, {});
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 300);
    console.log("SameVibe upstream error:", r.status, detail);
    return json({ error: "upstream " + r.status, detail }, 502, {});
  }
  return stream ? r.body : await r.json();
}

// Turns the model's event stream ("data: {...}" lines) into plain text: only the answer, no reasoning.
// When the stream ends, onDone gets the whole answer and the token usage, if the model reported it.
function eventsToText(stream, onDone) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "", all = "", usage = null;
  const emit = (line, ctl) => {
    if (!line.startsWith("data:")) return;
    const d = line.slice(5).trim();
    if (!d || d === "[DONE]") return;
    try {
      const j = JSON.parse(d);
      if (j.usage) usage = j.usage;
      const t = j.choices?.[0]?.delta?.content ?? j.response ?? "";
      if (typeof t === "string" && t) { all += t; ctl.enqueue(enc.encode(t)); }
    } catch { /* incomplete or non-JSON line: skip */ }
  };
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      buf += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { emit(buf.slice(0, i).trim(), ctl); buf = buf.slice(i + 1); }
    },
    flush(ctl) {
      emit(buf.trim(), ctl);
      try { onDone && onDone(all, usage); } catch { /* logging must never break the answer */ }
    },
  }));
}

function withCors(res, cors) {
  const h = new Headers(res.headers);
  for (const k in cors) h.set(k, cors[k]);
  return new Response(res.body, { status: res.status, headers: h });
}

function text(body, headers) {
  return new Response(body, { status: 200, headers: { ...headers, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, "content-type": "application/json" } });
}
