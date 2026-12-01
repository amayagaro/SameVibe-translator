// Local test server: serves ../index.html and runs ../worker.js with a simulated Workers AI model
// and an in-memory KV. Nothing here is deployed; it only exists to test the site before a demo.
// Usage: node tests/server.mjs [pagePort=8808] [apiPort=8807] [scale=0.2]
// Test hooks on the Worker port: /__state, /__reset, /__quota, /__down, /__up
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const [pagePort = "8808", apiPort = "8807", scaleArg = "0.2"] = process.argv.slice(2);
const SCALE = Number(scaleArg);
// Simulated model: first token after 0.45 s, then 50 tokens/s (an assumption, not a measurement).
const M = { ttft: 0.45, rate: 50, rtt: 0.12, kv: 0.02 };
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000 * SCALE));
const est = (s) => { s = String(s || ""); const c = (s.match(/[㐀-鿿]/g) || []).length; return Math.ceil(c + (s.length - c) / 4); };
const state = { calls: [], bodies: [], logs: [], quota: false, down: false };

function between(s, a, b) { const i = s.indexOf(a); if (i < 0) return ""; const j = s.indexOf(b, i + a.length); return s.slice(i + a.length, j < 0 ? undefined : j); }
// The fake translation echoes the message, so tests can check that placeholders are put back on screen.
function answerFor(prompt) {
  const msg = between(prompt, "<message>\n", "\n</message>");
  if (prompt.startsWith("You review")) {
    if (/nsdd/.test(msg)) return { kind: "check", text: JSON.stringify({ verdict: "fix", issue: "nsdd is ironic here", translation: "Sure, whatever, but this plan really won't work", pinyin: "" }) };
    return { kind: "check", text: '{"verdict":"ok"}' };
  }
  if (prompt.startsWith("You help")) {
    return { kind: "replies", text: JSON.stringify({ replies: [
      { text: "好的，那明天见", pinyin: "Hǎo de, nà míngtiān jiàn", meaning: "OK, see you tomorrow", label: "Agree" },
      { text: "Call me at " + (msg.match(/\[phone \d+\]/) || ["later"])[0], pinyin: "", meaning: "Asks for a call", label: "Ask" },
      { text: "Pas ce soir dsl", pinyin: "", meaning: "Not tonight, sorry", label: "Decline" }] }) };
  }
  const quick = /Keep it short/.test(prompt);
  // Test hooks: "reword" makes the fake model rename a placeholder, "drop" makes it lose it.
  let tr = "TR: " + msg;
  if (/reword/.test(msg)) tr = tr.replace(/\[phone (\d+)\]/g, "[téléphone $1]");
  if (/drop/.test(msg)) tr = tr.replace(/\[(phone|email|link|mention|wechat) \d+\]/g, "").replace(/\s+/g, " ");
  const o = { detected_language: "fr", translation: tr, pinyin: "", explanation: "fake meaning ".repeat(quick ? 5 : 15).trim(), register: 4, tone_label: "Casual",
    slang: [{ term: "mdr", reading: "", meaning: "laughing", equivalent: "lol", uncertain: false }] };
  if (!quick) Object.assign(o, { good_for: "Friends", careful_with: "", alternatives: [{ text: "Alt: " + msg, pinyin: "", label: "Softer" }, { text: "Alt 2", pinyin: "", label: "Formal" }] });
  return { kind: quick ? "quick" : "full", text: JSON.stringify(o) };
}

const AI = {
  async run(model, input) {
    if (state.quota) throw new Error("4006: you have used up your daily free allocation of 10,000 neurons");
    const prompt = input.messages[0].content;
    const a = answerFor(prompt);
    state.calls.push({ kind: a.kind, prompt });
    if (!input.stream) { await sleep(M.ttft + est(a.text) / M.rate); return { response: a.text }; }
    const enc = new TextEncoder();
    return new ReadableStream({ async start(c) {
      await sleep(M.ttft);
      for (let i = 0; i < a.text.length; i += 16) { c.enqueue(enc.encode("data: " + JSON.stringify({ response: a.text.slice(i, i + 16) }) + "\n\n")); await sleep(4 / M.rate); }
      c.enqueue(enc.encode("data: [DONE]\n\n")); c.close();
    } });
  },
};
const kv = new Map();
const CACHE = { async get(k) { await sleep(M.kv); return kv.get(k) || null; }, async put(k, v) { kv.set(k, v); } };

// The Worker keeps some state in memory (rate limit, "quota used up"): /__reset loads a fresh copy.
fs.copyFileSync(path.join(ROOT, "worker.js"), path.join(HERE, ".worker.mjs"));
const loadWorker = async () => (await import(pathToFileURL(path.join(HERE, ".worker.mjs")).href + "?t=" + Date.now())).default;
let worker = await loadWorker();
const origin = "http://localhost:" + pagePort;
const env = { AI, CACHE, ALLOWED_ORIGIN: origin, RATE_PER_MIN: process.env.RATE_PER_MIN || "" };
const log0 = console.log;
console.log = (...a) => { const s = a.join(" "); if (s.startsWith('{"sv"')) state.logs.push(JSON.parse(s)); else log0(...a); };

http.createServer(async (req, res) => {
  const u = req.url;
  if (u.startsWith("/__state")) { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ calls: state.calls, bodies: state.bodies, logs: state.logs, kv: kv.size })); }
  if (u.startsWith("/__reset")) { Object.assign(state, { calls: [], bodies: [], logs: [], quota: false, down: false }); kv.clear(); worker = await loadWorker(); return res.end("ok"); }
  if (u.startsWith("/__quota")) { state.quota = true; return res.end("ok"); }
  if (u.startsWith("/__down")) { state.down = true; return res.end("ok"); }
  if (u.startsWith("/__up")) { state.down = false; return res.end("ok"); }
  if (state.down) return req.socket.destroy();          // the Worker cannot be reached
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks).toString();
  if (req.method === "POST") state.bodies.push(body);
  await sleep(M.rtt / 2);
  const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  headers.set("CF-Connecting-IP", "10.0.0.1");
  const r = await worker.fetch(new Request("http://worker" + u, { method: req.method, headers, body: req.method === "POST" ? body : undefined }), env, { waitUntil() {} });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (r.body) { const rd = r.body.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; res.write(Buffer.from(x.value)); } }
  res.end();
}).listen(Number(apiPort));

const page = () => fs.readFileSync(path.join(ROOT, "index.html"), "utf8")
  .replace(/<meta name="samevibe-api" content="[^"]*">/, `<meta name="samevibe-api" content="http://localhost:${apiPort}">`);
http.createServer((req, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(page()); }).listen(Number(pagePort));
log0(`SameVibe test server: page http://localhost:${pagePort}, Worker http://localhost:${apiPort}, time scale ${SCALE}`);
