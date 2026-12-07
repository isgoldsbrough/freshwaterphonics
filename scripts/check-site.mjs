#!/usr/bin/env node
// Whole-site check, run at the end of every weekly refresh (before asking to push)
// and again after the push with --live.
//
//   node scripts/check-site.mjs          data checks + every week, day, tab and game in headless Chrome
//   node scripts/check-site.mjs --live   also confirm the live site serves exactly these files
//
// Exit code 0 = no errors (warnings are listed but don't fail). Anything marked ERROR must be fixed.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIVE = "https://freshwaterphonics.vercel.app";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const errors = [], warnings = [];
const err = m => errors.push(m), warn = m => warnings.push(m);
const json = p => JSON.parse(readFileSync(join(SITE, p), "utf8"));

// ---------- 1. data ----------
const IDX = json("weeks/index.json");
const PICS = json("pictures.json");
const html = readFileSync(join(SITE, "index.html"), "utf8");
const strokesBlock = html.slice(html.indexOf("const STROKES = {"), html.indexOf("};", html.indexOf("const STROKES = {")));
const STROKES = new Set([...strokesBlock.matchAll(/^\s*"?([a-z]{1,3})"?\s*:\s*\{/gm)].map(m => m[1]));

if (!IDX.weeks.some(w => w.weekOf === IDX.current)) err(`index.json: current ${IDX.current} has no week entry`);
const weeks = IDX.weeks.filter(w => w.file);
for (const w of IDX.weeks) {
  if (w.file && !existsSync(join(SITE, "weeks", w.file))) err(`index.json: ${w.weekOf} points at missing weeks/${w.file}`);
  if (w.book) {
    const f = join(SITE, w.book.file);
    if (!existsSync(f)) err(`index.json: ${w.weekOf} book file ${w.book.file} is missing`);
    else {
      const b = readFileSync(f, "utf8");
      if (!b.includes("Back to Freshwater Phonics")) err(`${w.book.file}: no "Back to Freshwater Phonics" link`);
      const bad = b.match(/\b(smed|smoo|bear|silly|spell|witch|nonsense) word\b/i);
      if (bad) err(`${w.book.file}: made-up words are called "${bad[0]}"; they must be "alien word"`);
      // a script that does not parse leaves the whole game blank, so check every inline script
      try { JSON.parse((b.match(/<script id="book-data" type="application\/json">([\s\S]*?)<\/script>/) || [])[1]); } catch (e) { err(`${w.book.file}: book data does not parse (${e.message}); the game would be blank`); }
      for (const m of b.matchAll(/<script>([\s\S]*?)<\/script>/g)) { try { new Function(m[1]); } catch (e) { err(`${w.book.file}: script error (${e.message}); the game would be blank`); } }
    }
  }
}
const cur = IDX.weeks.find(w => w.weekOf === IDX.current);
// a review week with no new sounds should only happen when school says it is revising
// a week file "note" says why (for example, every sound in the term's list has been taught), so no warning then
if (cur && cur.status === "review" && !(cur.focus || []).length && !JSON.parse(readFileSync(join(SITE, "weeks", cur.file), "utf8")).note)
  warn(`current week ${cur.weekOf} is a review week with no new sounds. If school didn't say it's revising, use the next group from "Expected order" in school/reception/phonics-progress.md, marked expected`);
if (cur && cur.file && readFileSync(join(SITE, "weeks/current.json"), "utf8") !== readFileSync(join(SITE, "weeks", cur.file), "utf8"))
  err(`weeks/current.json is not an exact copy of weeks/${cur.file}`);

// school asks drop off the page three weeks after their date, unless a later update repeats them
if (cur && cur.file) {
  const CW = json("weeks/" + cur.file), upd = new Date(CW.updated);
  for (const a of (CW.school && CW.school.asks) || []) {
    let d = new Date(`${a.since} ${upd.getFullYear()}`);
    if (d > upd) d = new Date(`${a.since} ${upd.getFullYear() - 1}`);
    if (!isNaN(d) && (upd - d) / 864e5 >= 21) warn(`${cur.file}: the ask "${a.text.slice(0, 50)}…" dates from ${a.since}, three weeks or more before this update. Drop it unless school repeated it`);
  }
}

const picWords = new Set();
const isWord = x => typeof x === "string" && /^[a-z][a-z-]*$/.test(x);
for (const w of weeks) {
  const W = json("weeks/" + w.file);
  const r = spawnSync("node", [join(SITE, "scripts/validate.mjs"), join(SITE, "weeks", w.file)], { encoding: "utf8" });
  if (r.status !== 0) err(`validate.mjs ${w.file}:\n    ` + (r.stdout + r.stderr).trim().split("\n").filter(l => /error/i.test(l)).join("\n    "));
  if (JSON.stringify(W.phonics.focus) !== JSON.stringify(w.focus)) err(`${w.file}: focus ${W.phonics.focus.join(" ")} differs from index.json (${w.focus.join(" ")})`);
  for (const g of W.phonics.focus) if (!STROKES.has(g)) err(`index.html STROKES: no letter-trace guide for "${g}" (${w.file})`);
  for (const [n, d] of Object.entries(W.phonics.days || {})) {
    if (!d.game) err(`${w.file} day ${n}: no main game`);
    if (!d.stretch) warn(`${w.file} day ${n}: no stretch game`);
    if (d.sound && !W.phonics.focus.includes(d.sound) && !W.phonics.taught.includes(d.sound)) err(`${w.file} day ${n}: sound ${d.sound} is not in focus or taught`);
    for (const g of [d.game, d.stretch, d.challenge].filter(Boolean)) {
      (g.items || []).forEach(i => { if (["hunt"].includes(g.type)) picWords.add(i.pic || i.word); });
      (g.words || []).forEach(i => { if (g.type === "blendpick") { picWords.add(i.pic || i.word); (i.distractors || []).forEach(x => picWords.add(x.pic || x.word)); } });
      if (g.type === "caption") (g.items || []).forEach(i => i.options.forEach(o => o.pics.forEach(p => picWords.add(p))));
    }
  }
  (W.phonics.memory || []).forEach(m => picWords.add(m.word));
  (W.phonics.rhymes || []).forEach(r => { picWords.add(r.target.word); r.options.forEach(o => picWords.add(o.word)); });
  for (const d of Object.values(W.maths.days || {}))
    for (const q of [d.check, d.stretch, d.challenge].filter(Boolean).flatMap(x => x.questions))
      [...(q.pattern || []), ...q.options.flat()].filter(isWord).forEach(x => picWords.add(x));
  for (const k of ["lastWeek", "asks", "standing"]) if (!W.school || !Array.isArray(W.school[k])) err(`${w.file}: school.${k} missing`);
  if (!W.journey || !W.journey.length) err(`${w.file}: journey missing`);
}
// the term's maths pool (half term, past weeks, shapes) needs its pictures too
for (const q of (json("term.json").maths.questions || [])) [...(q.pattern || []), ...q.options.flat()].filter(isWord).forEach(x => picWords.add(x));
// number trace needs a guide for every number 0 to 10
for (let n = 0; n <= 10; n++) if (!html.includes(`"${n}": { w:`)) err(`index.html STROKES: no number-trace guide for ${n}`);
for (const w of weeks) { const t = json("weeks/" + w.file).school?.term; if (t) for (const k of ["theme", "question", "word", "meaning", "home"]) if (!t[k]) err(`${w.file}: school.term.${k} is empty`); }
for (const p of picWords) {
  if (!(p in PICS)) err(`picture missing: "${p}" has no entry in pictures.json (the game would show the word instead)`);
  else if (!existsSync(join(SITE, "pictures", p + ".svg"))) err(`picture missing: pictures/${p}.svg (run scripts/build-pictures.mjs)`);
}

// ---------- 2. the page in Chrome ----------
const HARNESS = `<!doctype html><meta charset="utf-8"><pre id="out">running</pre>
<iframe id="f" src="index.html" style="width:1280px;height:1000px;border:0"></iframe>
<iframe id="p" src="index.html" style="width:390px;height:800px;border:0"></iframe>
<script>
const R = { errors: [], warnings: [], log: [] }, E = m => R.errors.push(m), Wn = m => R.warnings.push(m);
const wait = ms => new Promise(r => setTimeout(r, ms));
const loaded = el => new Promise(r => el.addEventListener("load", r, { once: true }));
const hook = (w, where) => {
  w.addEventListener("error", e => E(where + ": script error: " + e.message + " (line " + e.lineno + ")"));
  w.addEventListener("unhandledrejection", e => E(where + ": unhandled: " + (e.reason && e.reason.message || e.reason)));
  const ce = w.console.error; w.console.error = (...a) => { E(where + ": console.error: " + a.join(" ")); ce.apply(w.console, a); };
};
const visible = el => el && !el.hidden && !el.closest("[hidden]");
(async () => {
  const F = document.getElementById("f"), P = document.getElementById("p");
  await Promise.all([loaded(F), loaded(P)]);
  hook(F.contentWindow, "desktop"); hook(P.contentWindow, "phone");
  await wait(2000);
  const d = F.contentDocument, $ = id => d.getElementById(id);
  const IDX = await (await fetch("weeks/index.json")).json();
  const brokenImgs = () => [...d.querySelectorAll("img")].filter(i => i.complete && i.naturalWidth === 0 && visible(i)).map(i => i.getAttribute("src"));
  async function openAll(scope, where) {
    const btns = [...scope.querySelectorAll("button.play")].filter(visible);
    for (const b of btns) {
      const name = (b.closest(".launch") || b).querySelector("h3")?.textContent || b.dataset.launch;
      b.click(); await wait(400);
      if (!visible($("play"))) { E(where + ": game '" + name + "' did not open"); continue; }
      if (!$("stage").innerHTML.trim()) E(where + ": game '" + name + "' opened empty");
      const bi = brokenImgs(); if (bi.length) E(where + ": game '" + name + "' has broken pictures " + bi.join(", "));
      $("pm-close").click(); await wait(150);
    }
    return btns.length;
  }
  const tab = async t => { $("tab-btn-" + t).click(); await wait(250); };
  for (const entry of IDX.weeks.filter(w => w.file)) {
    const W = await (await fetch("weeks/" + entry.file)).json();
    const sel = $("week-select"); sel.value = entry.weekOf; sel.dispatchEvent(new Event("change")); await wait(700);
    const tag = W.weekOf;
    const head = $("week-letters").textContent.trim(), want = W.phonics.focus.length ? W.phonics.focus.join(" ") : "review";
    if (head !== want) E(tag + ": heading shows '" + head + "', expected '" + want + "'");
    await tab("today");
    const dayBtns = [...d.querySelectorAll("#daypick button")];
    if (W.phonics.days && W.phonics.days[1]) {
      if (dayBtns.length !== 5) E(tag + ": " + dayBtns.length + " day buttons, expected 5 (Monday to Friday)");
      for (let n = 1; n <= 5; n++) {
        const pd = W.phonics.days[n], md = W.maths.days[n], b = dayBtns[n - 1];
        if (!pd) { E(tag + ": no phonics day " + n); continue; }
        const lab = (b && b.querySelector(".l, span")?.textContent || b?.textContent || "").trim();
        const wantLab = pd.sound || (pd.review ? pd.review[0] + "…" : "✓");
        if (b && !b.textContent.includes(wantLab)) E(tag + " " + pd.name + ": day button shows '" + b.textContent.trim() + "', expected '" + wantLab + "'");
        b && b.click(); await wait(300);
        await tab("today");
        const where = tag + " " + pd.name + " phonics";
        const need = ["main" + n].concat(pd.stretch ? ["stretch" + n] : [], pd.challenge ? ["challenge" + n] : []);
        for (const id of need) if (!$("launch-" + id)) E(where + ": missing the " + id.replace(/\\d/, "") + " game on the right");
        if (!visible($("daypick-head"))) E(where + ": the 'Choose a day' heading is missing");
        if (!$("ph-script").textContent.trim()) E(where + ": the day plan on the left is empty");
        if (!d.querySelector("#ph-side .launch.book") && IDX.weeks.some(w => w.book && w.weekOf <= W.weekOf)) E(where + ": book of the week card missing");
        R.log.push(where + ": " + await openAll($("ph-side"), where) + " games opened");
        await tab("maths");
        const mw = tag + " " + pd.name + " maths";
        if (md) { const mb = d.querySelectorAll("#daypick button")[n - 1], want = md.short || md.title; if (!mb || !mb.textContent.includes(want)) E(mw + ": day button shows '" + (mb ? mb.textContent.trim() : "nothing") + "' on the maths tab, expected '" + want + "'"); if (!md.short) Wn(mw + ": no short label for the day button (the full title is used)"); }
        if (md) {
          for (const id of ["mcheck" + n, "mstretch" + n].concat(md.challenge ? ["mchallenge" + n] : [])) if (!$("launch-" + id)) E(mw + ": missing " + id.replace(/\\d/, ""));
          await openAll($("panel-maths"), mw);
        } else E(mw + ": no maths day");
      }
    }
    await tab("maths");
    if (!$("launch-mwrite")) E(tag + " maths tab: the Writing numbers card is missing");
    if (!$("launch-mlook")) E(tag + " maths tab: the Quick look card is missing");
    if (W.phonics.days[1] && !visible($("daypick-head"))) E(tag + ": the 'Choose a day' heading is missing on the maths tab");
    await tab("week");
    if (visible($("daypick-head"))) E(tag + ": the 'Choose a day' heading shows on the week tab");
    if (W.phonics.days && W.phonics.days[1] && $("wk-tt").children.length !== 5) E(tag + " week tab: timetable has " + $("wk-tt").children.length + " rows, expected 5");
    if (!$("wk-last").children.length) E(tag + " week tab: 'at school' list is empty");
    if (!$("wk-journey").children.length) E(tag + " week tab: 'sounds so far' is empty");
    if (visible($("wk-term-block"))) E(tag + ": 'This term at school' shows on the week tab; it belongs on the term tab");
    await tab("term");
    if (visible($("daypick-head"))) E(tag + ": the 'Choose a day' heading shows on the term tab");
    if (W.school.term && !visible($("wk-term-block"))) E(tag + " term tab: 'This term at school' is missing");
    const ORG = (await (await fetch("organisers.json")).json()).organisers.find(o => o.from <= W.weekOf && W.weekOf <= o.to);
    if (ORG && !$("org").textContent.includes("Words this term")) E(tag + " term tab: the organiser (" + ORG.term + ") is missing");
    if (!W.school.term && !ORG && !visible($("term-none"))) E(tag + " term tab: empty, with no 'no term notes' line");
    if (!$("panel-term").textContent.trim()) E(tag + " term tab is empty");
    const bi = brokenImgs(); if (bi.length) E(tag + ": broken pictures " + bi.join(", "));
  }
  // back to the current week: More ways to play, and help
  $("week-select").value = IDX.current; $("week-select").dispatchEvent(new Event("change")); await wait(700);
  await tab("today");
  const more = [...d.querySelectorAll("#more-nav button")].filter(visible);
  for (const m of more) { m.click(); await wait(300); if (!$("more-stage").innerHTML.trim()) E("More ways to play: '" + m.textContent.trim() + "' is empty"); }
  if (!more.some(m => /number trace/.test(m.textContent))) E("More ways to play: no number trace");
  await tab("help"); if (!$("panel-help").textContent.trim()) E("help tab is empty");
  if (visible($("daypick-head"))) E("the 'Choose a day' heading shows on the help tab");
  // phone width: nothing wider than the screen
  const pd = P.contentDocument, pe = pd.documentElement;
  if (pe.scrollWidth > pe.clientWidth + 2) {
    const wide = [...pd.querySelectorAll("body *")].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > pe.clientWidth + 2 && getComputedStyle(e).position !== "fixed" && !e.closest("[style*=overflow], .ribbon"); }).slice(0, 5).map(e => e.tagName.toLowerCase() + (e.className ? "." + String(e.className).split(" ")[0] : "") + (e.id ? "#" + e.id : ""));
    Wn("phone width: page is " + pe.scrollWidth + "px wide on a " + pe.clientWidth + "px screen" + (wide.length ? " (" + wide.join(", ") + ")" : ""));
  }
  // every book game, opened for real: title, sounds line, and every round draws something
  const go = async src => { const l = loaded(F); F.src = src; await l; hook(F.contentWindow, src); await wait(600); return F.contentDocument; };
  for (const file of [...new Set(IDX.weeks.filter(w => w.book).map(w => w.book.file))]) {
    const b = await go(file), q = s => b.querySelector(s);
    if (!q("#book-title") || !q("#book-title").textContent.trim()) { E(file + ": opens blank (no title)"); continue; }
    if (!q("#taught").textContent.trim()) E(file + ": the 'Sounds used' line is empty");
    const chips = [...b.querySelectorAll("#rounds button")];
    if (chips.length < 3) E(file + ": only " + chips.length + " rounds on the page");
    for (const chip of chips) { chip.click(); await wait(120); if (!q("#main") || !q("#main").textContent.trim()) E(file + ": round '" + chip.textContent.trim() + "' is empty"); }
    R.log.push(file + ": " + chips.length + " rounds opened");
  }
  // every holiday in index.json, previewed with ?today=: the holiday tab shows and its games open
  for (const br of IDX.breaks || []) {
    const b = await go("index.html?today=" + br.from); await wait(1500);
    const tabBtn = b.getElementById("tab-btn-half"), where = "holiday from " + br.from;
    if (!visible(tabBtn)) { E(where + ": the holiday tab does not show"); continue; }
    if (br.tab && tabBtn.textContent.trim() !== br.tab) E(where + ": tab says '" + tabBtn.textContent.trim() + "', expected '" + br.tab + "'");
    tabBtn.click(); await wait(300);
    if (!b.getElementById("half-script").textContent.includes(br.name || "Half term")) E(where + ": the holiday notes are missing");
    if (!b.querySelectorAll("#half-grid .sound").length) E(where + ": no sounds to pick");
    if (br.books && !b.querySelector("#half-side .launch.book")) E(where + ": book games are missing");
    if (visible(b.getElementById("stale-banner"))) E(where + ": the 'out of date' banner shows during the holiday");
    for (const pb of [...b.querySelectorAll("#half-side button.play")]) { pb.click(); await wait(400); if (!b.getElementById("stage").innerHTML.trim()) E(where + ": a holiday game opened empty"); b.getElementById("pm-close").click(); await wait(150); }
    const bi = [...b.querySelectorAll("img")].filter(i => i.complete && i.naturalWidth === 0 && visible(i)); if (bi.length) E(where + ": broken pictures");
  }
  R.done = true;
  document.getElementById("out").textContent = JSON.stringify(R);
})().catch(e => { R.errors.push("harness: " + e.message); document.getElementById("out").textContent = JSON.stringify(R); });
</script>`;

const TYPES = { ".html": "text/html", ".json": "application/json", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".m4a": "audio/mp4", ".css": "text/css" };
const server = createServer((q, s) => {
  const u = decodeURIComponent(q.url.split("?")[0]);
  if (u === "/__check.html") { s.writeHead(200, { "content-type": "text/html" }); return s.end(HARNESS); }
  const f = join(SITE, u === "/" ? "index.html" : u);
  if (!f.startsWith(SITE) || !existsSync(f)) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { "content-type": TYPES[extname(f)] || "application/octet-stream" }); s.end(readFileSync(f));
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
if (!existsSync(CHROME)) err("Google Chrome not found, so the page checks did not run");
else {
  const runChrome = () => new Promise(res => {
    import("node:child_process").then(({ execFile }) => execFile(CHROME, ["--headless=new", "--disable-gpu", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--virtual-time-budget=600000", "--dump-dom", `http://127.0.0.1:${port}/__check.html`], { maxBuffer: 1 << 26, timeout: 300000 }, (e, out) => res(out || "")));
  });
  // Chrome now and then returns nothing; one more go before calling it a failure
  let dom = await runChrome();
  if (!/<pre id="out">\{/.test(dom)) { console.log("page: no result from Chrome, trying once more"); dom = await runChrome(); }
  const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
  const raw = m ? m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&") : "";
  let R = null; try { R = JSON.parse(raw); } catch (e) {}
  if (!R || !R.done) err("page checks did not finish" + (R ? ": " + R.errors.join("; ") : " (no result from Chrome)"));
  if (R) { R.errors.forEach(err); R.warnings.forEach(warn); if (process.argv.includes("--verbose")) R.log.forEach(l => console.log("  " + l)); }
  if (R && R.log) console.log(`page: ${R.log.filter(l => / phonics: /.test(l)).length} phonics days checked, every game opened; ${R.log.filter(l => /rounds opened/.test(l)).length} book games opened`);
}
server.close();

// ---------- 3. live site ----------
if (process.argv.includes("--live")) {
  const files = ["index.html", "term.json", "pictures.json", "organisers.json", ...readdirSync(join(SITE, "weeks")).map(f => "weeks/" + f), ...readdirSync(join(SITE, "books")).filter(f => f.endsWith(".html")).map(f => "books/" + f)];
  let same = 0;
  for (const f of files) {
    try {
      const r = await fetch(`${LIVE}/${f}?check=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) { err(`live: ${f} returns ${r.status}`); continue; }
      const body = Buffer.from(await r.arrayBuffer());
      if (!body.equals(readFileSync(join(SITE, f)))) err(`live: ${f} differs from this copy (not pushed yet, or Vercel still deploying)`); else same++;
    } catch (e) { err(`live: could not fetch ${f}: ${e.message}`); }
  }
  console.log(`live: ${same} of ${files.length} files match`);
}

for (const w of warnings) console.log("warning: " + w);
for (const e of errors) console.log("ERROR: " + e);
console.log(errors.length ? `\n${errors.length} error(s), ${warnings.length} warning(s)` : `\nall clear (${warnings.length} warning(s))`);
process.exit(errors.length ? 1 : 0);
