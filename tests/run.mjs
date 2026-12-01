// Automated checks for the demo version. Start the server first:
//   RATE_PER_MIN=100 node tests/server.mjs 8808 8807 0.2 &
//   node tests/run.mjs
// Needs Playwright (npm i playwright && npx playwright install chromium).
import { chromium } from "playwright";

const PAGE = "http://localhost:8808/", API = "http://localhost:8807";
const results = [];
const check = (name, ok, info = "") => { results.push({ name, ok: !!ok, info: String(info).slice(0, 200) }); };
const api = async (p) => (await fetch(API + p)).json().catch(() => ({}));
const hook = (p) => fetch(API + p);

const browser = await chromium.launch();
const errors = [];
async function newPage(opts = {}, init) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, ...opts });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: PAGE.slice(0, -1) });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(PAGE); await p.waitForTimeout(250);
  return p;
}
// Types a message with the given settings, presses Translate, waits until the answer (and any review) is done.
async function tr(p, m) {
  return p.evaluate(async (m) => {
    const $ = (s) => document.querySelector(s);
    $("#clearBtn").click();
    const set = (sel, v) => { const e = $(sel); e.value = v; e.dispatchEvent(new Event("change", { bubbles: true })); };
    if (m.ui) set("#notesLang", m.ui);
    set("#fromLang", "auto"); set("#toLang", m.to || "en");
    $('[data-mode="' + (m.mode || "same_vibe") + '"]').click();
    $('[data-aud="' + (m.aud || "friend") + '"]').click();
    $("#ctxText").value = m.ctx || "";
    $("#srcText").value = m.text; $("#srcText").dispatchEvent(new Event("input", { bubbles: true }));
    $("#goBtn").click();
    for (let i = 0; i < 3000; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const tag = $("#exTag");
      if (!$("#goBtn").disabled && !(tag.classList.contains("pending") && !tag.hidden) && $("#outBody").textContent.trim()) break;
    }
    return { out: $("#outBody").innerText, tag: $("#exTag").hidden ? "" : $("#exTag").textContent,
             badge: $("#maskBadge").hidden ? "" : $("#maskBadge").textContent, card: !!$("#outBody .err-card") };
  }, m);
}
const visibleText = (p) => p.evaluate(() => document.body.innerText);
const RAW_KEYS = /\b(x_same_vibe|x_neutral|x_explain|exLabel|copiedReply|copyMine|errOffline|againAria|maskOne|maskMany|maskList|maskOpt|k_phone|stopped|retry)\b/;

await hook("/__reset");

// --- old data survives: history and phrasebook saved by the previous version
const OLD = { id: "t1700000000000", ts: 1700000000000, text: "Mdr je suis au sol", from: "auto", to: "en", mode: "same_vibe",
  r: { detected_language: "fr", translation: "lmao I'm dead", pinyin: "", explanation: "Laughing.", register: 5, tone_label: "Playful", good_for: "Friends", careful_with: "", slang: [], alternatives: [] } };
const seed = `localStorage.setItem("samevibe.history", ${JSON.stringify(JSON.stringify([OLD]))});
  localStorage.setItem("samevibe.saved", ${JSON.stringify(JSON.stringify([OLD]))});`;
let p = await newPage({}, `if(!sessionStorage.getItem("seeded")){ ${seed} sessionStorage.setItem("seeded","1"); }`);
check("old history still loads", (await p.textContent("#libList")).includes("lmao I'm dead"));
await p.click("#tabSaved");
check("old phrasebook still loads", (await p.textContent("#libList")).includes("lmao I'm dead"));
await p.click("#tabRecent");

// --- first visit shows the example; branding and mode help
check("first visit shows the welcome example", (await p.textContent("#exTag")).length > 0 && (await p.inputValue("#srcText")).length > 0);
const body = await visibleText(p);
check("brand is SameVibe", (await p.title()).startsWith("SameVibe") && (await p.textContent(".brand")).trim() === "SameVibe" && !/SameVibe/.test(await p.textContent("#modeSeg")));
check("mode help shows an example", /Example: mdr → lol/.test(await p.textContent("#modeDesc")), await p.textContent("#modeDesc"));
await p.click('[data-mode="neutral"]');
check("mode help follows the mode", /that's funny/.test(await p.textContent("#modeDesc")));

// --- tiers unchanged
let r = await tr(p, { text: "tkt jsp" });
check("routing unchanged: tkt jsp → Quick", r.tag === "Quick", r.tag);
r = await tr(p, { text: "nsdd，但是这个方案真的不行" });
check("routing unchanged: nsdd → review and correction", r.tag === "Corrected", r.tag);

// --- one Reply block; tapping a reply copies it with the WeChat toast; pinyin shown
check("a single reply block", (await p.locator("#replyBox").count()) === 1 && (await p.locator("text=Suggest replies").count()) === 1);
await p.click("#replyBtn");
await p.waitForSelector("[data-reply]", { timeout: 15000 });
check("pinyin under a Chinese reply", (await p.textContent("#replyList")).includes("Hǎo de"));
await p.click('[data-reply="0"]'); await p.waitForTimeout(150);
check("reply copied with WeChat toast", /paste it in WeChat/.test(await p.textContent("#toast")), await p.textContent("#toast"));
check("clipboard holds the reply", (await p.evaluate(() => navigator.clipboard.readText())) === "好的，那明天见");

// --- masking
await hook("/__reset");
const PHONE = "+86 138 0013 8000";
r = await tr(p, { text: "mdr appelle-moi au " + PHONE + " ou écris à lea.martin@gmail.com" });
let st = await api("/__state");
check("phone and email never sent", st.bodies.every((b) => !b.includes("138 0013") && !b.includes("lea.martin")), st.bodies.join(" | "));
check("placeholders sent instead", st.bodies.some((b) => b.includes("[phone 1]") && b.includes("[email 1]")));
check("originals put back on screen", r.out.includes(PHONE) && r.out.includes("lea.martin@gmail.com"), r.out);
check("badge counts hidden details", r.badge === "2 details hidden", r.badge);
await p.click("#maskBadge"); await p.waitForTimeout(100);
check("badge opens the list", (await p.textContent("#toast")).includes(PHONE));
check("masked prompt not cached", st.logs.some((l) => l.cache === "BYPASS") && st.kv === 0, JSON.stringify(st.logs.map((l) => l.cache)));
await p.click("#replyBtn");
await p.waitForSelector("[data-reply]", { timeout: 15000 });
st = await api("/__state");
check("replies request is masked too, answer restored", st.bodies.every((b) => !b.includes("138 0013")) && (await p.textContent("#replyList")).includes(PHONE));
await hook("/__reset");
for (const code of ["5201314", "111", "520", "23333333"]) {
  await tr(p, { text: "哈哈 " + code + " 明天见", to: "fr" });
}
st = await api("/__state");
check("glossary codes are not masked", st.bodies.every((b) => !/\[phone/.test(b)) && ["5201314", "23333333"].every((c) => st.bodies.some((b) => b.includes(c))));
r = await tr(p, { text: "on se voit le 2026-12-08 à la BU ?" });
check("a date is not masked", !r.badge, r.badge);
await hook("/__reset");
r = await tr(p, { text: "ping @lucas et va sur https://example.com/x, mon wechat: amaya_garo88" });
st = await api("/__state");
check("@name, link and WeChat ID masked", st.bodies.every((b) => !b.includes("@lucas") && !b.includes("example.com") && !b.includes("amaya_garo88")) && r.badge === "3 details hidden", r.badge);
await p.click("summary");
await p.uncheck("#maskOpt");
await hook("/__reset");
await tr(p, { text: "mon numéro 13800138000" });
st = await api("/__state");
check("switch turns masking off", st.bodies.some((b) => b.includes("13800138000")));
await p.check("#maskOpt");

// --- manual test findings (1 Dec 2026)
await hook("/__reset");
r = await tr(p, { text: "reword appelle-moi au 06 12 34 56 78" });
check("reworded placeholder still restored", r.out.includes("06 12 34 56 78") && !/téléphone 1/.test(r.out), r.out);
r = await tr(p, { text: "drop appelle-moi au 06 12 34 56 78" });
check("dropped placeholder: number kept in the translation", r.out.includes("06 12 34 56 78"), r.out);
r = await tr(p, { text: "drop on se voit demain", ctx: "son numéro 06 12 34 56 78" });
check("a number from the context is not added to the translation", !r.out.includes("06 12 34 56 78"), r.out);
const lastPrompt = async (kind) => { const c = (await api("/__state")).calls.filter((x) => x.kind === kind); return c.length ? c[c.length - 1].prompt : ""; };
await hook("/__reset");
r = await tr(p, { text: "C'est grave ce qui s'est passé hier", to: "en" });
let pr = await lastPrompt("full");
check("'c'est grave': note on standard French + no-slang rule", /standard French/.test(pr) && /Keep standard words standard/.test(pr) && /Double-checked|Corrected/.test(r.tag), r.tag);
await tr(p, { text: "J'ai trop le seum frr", to: "en" });
pr = (await api("/__state")).calls.at(-1).prompt;
check("'le seum frr': glossary gives seum and frr = frère (bro)", /seum/.test(pr) && /frère/.test(pr) && /bro/.test(pr));
r = await tr(p, { text: "Slt tfk dm?", to: "en" });
pr = await lastPrompt("full");
check("'tfk dm': tu fais quoi + demain, full analysis with review", /tu fais quoi/.test(pr) && /demain/.test(pr) && /Double-checked|Corrected/.test(r.tag), r.tag);
r = await tr(p, { text: "It's giving", to: "fr" });
check("'It's giving' alone: instant slang answer", r.tag === "Instant · glossary" && /ça rend bien/.test(r.out), r.tag + " " + r.out);
r = await tr(p, { text: "It's giving, slayy", to: "fr" });
pr = await lastPrompt("full");
check("'It's giving, slayy': both terms found, full analysis with review", /it's giving/i.test(pr) && /tu gères/.test(pr) && /Double-checked|Corrected/.test(r.tag), r.tag);

// --- error card, retry, offline, quota
await hook("/__down");
r = await tr(p, { text: "test erreur réseau stp" });
check("Worker unreachable → error card", r.card, r.out);
await hook("/__up");
await p.click('[data-err="retry"]');
await p.waitForFunction(() => !document.querySelector("#goBtn").disabled && document.querySelector("#outBody .out-main"), null, { timeout: 15000 });
check("Try again works", (await p.textContent("#outBody")).includes("TR: test erreur"));
await hook("/__down");
await tr(p, { text: "test copie stp" });
await p.click('[data-err="copy"]'); await p.waitForTimeout(150);
check("Copy my message", (await p.evaluate(() => navigator.clipboard.readText())) === "test copie stp");
await hook("/__up");
await p.context().setOffline(true);
r = await tr(p, { text: "hors ligne stp" });
check("offline message", /You are offline/.test(r.out) && r.card, r.out);
r = await tr(p, { text: "mdr" });
check("glossary still works offline", r.tag === "Instant · glossary", r.tag);
await p.context().setOffline(false);
await hook("/__quota");
r = await tr(p, { text: "un message tout nouveau pour le quota" });
check("quota message in the card", /used up/.test(r.out) && /\d\d:\d\d/.test(r.out) && r.card, r.out);
await hook("/__reset");

// --- history: delete one item, translate again
await tr(p, { text: "message pour l'historique" });
const before = await p.locator("#libList li").count();
await p.locator("#libList [data-del]").nth(1).click();    // delete an older item, then re-run the newest one
check("delete one history item", (await p.locator("#libList li").count()) === before - 1);
await p.locator("#libList [data-again]").first().click();
await p.waitForFunction(() => !document.querySelector("#goBtn").disabled && document.querySelector("#outBody .out-main"), null, { timeout: 15000 });
check("Translate again reloads and translates", (await p.inputValue("#srcText")).length > 0 && (await p.textContent("#outBody .out-main")).includes("TR:"));

// --- remembered settings after reload
await tr(p, { text: "réglages à retenir", to: "zh", mode: "explain", aud: "classmate" });
await p.reload(); await p.waitForTimeout(300);
const kept = await p.evaluate(() => ({ to: document.querySelector("#toLang").value, mode: document.querySelector('[data-mode][aria-checked="true"]').dataset.mode,
  aud: document.querySelector('[data-aud][aria-checked="true"]').dataset.aud, src: document.querySelector("#srcText").value }));
check("settings remembered after reload", kept.to === "zh" && kept.mode === "explain" && kept.aud === "classmate", JSON.stringify(kept));
check("returning visit opens on an empty input", kept.src === "", kept.src);

// --- keyboard: Esc stops, C copies
await tr(p, { text: "copie au clavier", to: "en", mode: "same_vibe" });
await p.click("h1");
await p.keyboard.press("c"); await p.waitForTimeout(150);
check("C copies the translation", (await p.evaluate(() => navigator.clipboard.readText())).startsWith("TR: copie au clavier"));
await p.click("#srcView");                       // the result view hides the text box: tap the message to edit it
await p.fill("#srcText", "un message long ".repeat(30));
await p.click("#goBtn"); await p.waitForTimeout(60);
await p.keyboard.press("Escape"); await p.waitForTimeout(100);
check("Esc stops a running translation", /Translation stopped/.test(await p.textContent("#outBody")) && !(await p.isDisabled("#goBtn")));

// --- three languages, no raw keys
for (const ui of ["fr", "zh", "en"]) {
  await p.selectOption("#notesLang", ui); await p.waitForTimeout(150);
  check(`no untranslated labels (${ui})`, !RAW_KEYS.test(await visibleText(p)));
}
await p.selectOption("#notesLang", "fr");
r = await tr(p, { text: "appelle le 13800138000 stp" });
check("badge in French", r.badge === "1 info masquée", r.badge);
await p.selectOption("#notesLang", "en");

// --- layout: 375 px light and dark, no horizontal scroll
await p.screenshot({ path: "tests/shot-375-light.png" });
const dark = await newPage({ colorScheme: "dark" });
await tr(dark, { text: "mdr appelle le +86 138 0013 8000" });
await dark.screenshot({ path: "tests/shot-375-dark.png" });
check("no horizontal scroll at 375 px", await dark.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

check("no JavaScript errors", errors.length === 0, errors.join(" | "));
console.log(results.map((x) => (x.ok ? "PASS " : "FAIL ") + x.name + (x.ok ? "" : "  -> " + x.info)).join("\n"));
console.log(`${results.filter((x) => x.ok).length}/${results.length} passed`);
await browser.close();
process.exit(results.every((x) => x.ok) ? 0 : 1);
