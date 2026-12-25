#!/usr/bin/env node
/* Model compatibility regression tests. Node only, no PS4, no primitive,
 * no browser module execution and no kernel calls. */
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const html = read("index.html");
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
const modelScript = scripts.find((s) => s.includes("var LABELS="));
const runnerScript = scripts.find((s) => s.includes("armed=false,pressed=false"));
const payload = readFileSync(join(ROOT, "patches/goldhen_1404.bin"));
let count = 0;
function test(label, fn) { fn(); count++; console.log("PASS " + label); }
function node(id) {
  return { id, value: "", disabled: false, textContent: "", className: "", style: {},
    scrollHeight: 0, scrollTop: 0, focus() {}, addEventListener() {}, onclick: null };
}
function environment({ ua = "Mozilla/5.0 (PlayStation 4 14.04)", query = "", saved = "", storageThrows = false, badPayload = false } = {}) {
  const elements = Object.fromEntries(["model-select", "modelnote", "modeltop", "gobtn", "pro-dmem-btn", "gostat", "fill", "diag", "r"].map((id) => [id, node(id)]));
  const modules = [], requests = [], intervals = [], timeouts = [];
  const store = new Map(saved ? [["fw1404_console_model_v1", saved]] : []);
  const location = { origin: "https://example.test", protocol: "https:", host: "example.test", pathname: "/model-test/index.html", search: query };
  location.href = location.origin + location.pathname + query;
  const storage = {
    getItem(k) { if (storageThrows) throw new Error("storage disabled"); return store.get(k) || null; },
    setItem(k, v) { if (storageThrows) throw new Error("storage disabled"); store.set(k, v); },
    removeItem(k) { store.delete(k); }
  };
  function XHR() {}
  XHR.prototype.open = function (method, url, async = true) { this.method = method; this.url = url; this.async = async; };
  XHR.prototype.send = function () {
    requests.push(this.url);
    if (this.url.includes("goldhen_1404.bin")) {
      this.status = badPayload ? 404 : 200;
      this.response = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      if (this.onload) this.onload();
    } else if (this.url.includes("jbstat")) {
      this.readyState = 4; this.status = 200; this.responseText = '{"page_alive":true}';
      if (this.onreadystatechange) this.onreadystatechange();
    }
  };
  for (const k of ["setRequestHeader", "abort", "overrideMimeType", "addEventListener", "removeEventListener"]) XHR.prototype[k] = function () {};
  XHR.prototype.getResponseHeader = function () { return null; };
  XHR.prototype.getAllResponseHeaders = function () { return ""; };
  const context = vm.createContext({ console, Uint8Array, ArrayBuffer, URL, Promise, Date, JSON, XMLHttpRequest: XHR,
    confirm: () => true,
    navigator: { userAgent: ua }, location, localStorage: storage,
    history: { replaceState(a, b, value) { const u = new URL(value, location.href); Object.assign(location, { pathname: u.pathname, search: u.search, href: u.href }); } },
    document: { getElementById(id) { return elements[id] || (elements[id] = node(id)); },
      createElement(tag) { return { tagName: tag }; }, body: { className: "", appendChild(m) { modules.push(m); } } },
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
    setTimeout(fn) { timeouts.push(fn); return timeouts.length; }, clearTimeout() {}
  });
  context.window = context;
  context.__BUILD = /var BUILD = "([^"]+)"/.exec(html)[1];
  return { context, elements, modules, requests, store, intervals, timeouts };
}
function init(options) {
  const env = environment(options);
  vm.runInContext(modelScript, env.context);
  vm.runInContext(runnerScript, env.context);
  return env;
}

test("all inline scripts parse", () => { for (const script of scripts) new vm.Script(script); });
test("aliases are byte-identical", () => { assert.equal(read("h.html"), html); assert.equal(read("lite.html"), html); });
test("no automatic module, network or JB before selection", () => {
  const e = init(); e.intervals.forEach((fn) => fn());
  assert.equal(e.elements.gobtn.disabled, true); assert.equal(e.modules.length, 0); assert.equal(e.requests.length, 0);
});
for (const model of ["pro", "slim", "fat"]) {
  test(model + " selection starts exactly one module after payload preload", () => {
    const e = init(); e.elements["model-select"].value = model; e.elements["model-select"].onchange();
    assert.equal(e.elements.gobtn.textContent, "START LOADER"); assert.equal(e.modules.length, 0);
    e.elements.gobtn.onclick(); e.context.__startModelLoader();
    assert.equal(e.modules.length, 1); assert.equal(e.elements["model-select"].disabled, true);
    assert.equal(e.context.__PS4_MODEL.id, model); assert.equal(e.context.__PS4_MODEL.foreignDmemRelease, false);
    assert.equal(e.store.get("fw1404_console_model_v1"), model);
    const params = new URL(e.context.location.href).searchParams;
    assert.equal(params.get("model"), model); assert.equal(params.get("slots"), "5000000");
    assert.equal(params.get("primattempts"), "3"); assert.equal(params.get("h1"), "1");
    assert.equal(e.context.__H4_PAYLOAD.bytes.length, 324984);
    assert.equal(e.modules[0].src, "./chain_afunix.js?v=" + e.context.__BUILD);
    assert.equal(e.requests.length, 1); assert.equal(e.requests[0], "patches/goldhen_1404.bin");
    e.intervals[0](); assert.equal(e.elements.gobtn.textContent, "JB");
    assert.equal(e.context.location.search, "?model=" + model);
  });
}
test("Pro DMEM experiment button is hidden for non-Pro and off by default", () => {
  const e = init({ query: "?model=slim" }); assert.equal(e.elements["pro-dmem-btn"].style.display, "none");
  const p = init({ query: "?model=pro" }); assert.equal(p.context.__PS4_MODEL.foreignDmemRelease, false);
  const params = new URL(p.context.location.href).searchParams; assert.equal(params.has("pro_dmem_manual"), false);
});
test("Pro DMEM experiment sets pro_dmem_manual=1 only after confirmation", () => {
  const e = init({ query: "?model=pro" });
  let asked = false; e.context.confirm = (msg) => { asked = /PRO DMEM TEST/.test(msg); return true; };
  e.elements["pro-dmem-btn"].onclick();
  const p = new URL(e.context.location.href).searchParams;
  assert.equal(asked, true); assert.equal(p.get("pro_dmem_manual"), "1"); assert.equal(p.get("model"), "pro");
  assert.equal(e.context.__PS4_MODEL.foreignDmemRelease, true);
  const c = init({ query: "?model=pro" });
  c.context.confirm = () => false; c.elements["pro-dmem-btn"].onclick();
  assert.equal(c.modules.length, 0); assert.equal(new URL(c.context.location.href).searchParams.has("pro_dmem_manual"), false);
});
test("query model overrides saved model without autostart", () => {
  const e = init({ query: "?model=pro", saved: "slim" }); assert.equal(e.elements["model-select"].value, "pro"); assert.equal(e.modules.length, 0);
});
test("saved model restored without autostart", () => {
  const e = init({ saved: "fat" }); assert.equal(e.context.__PS4_MODEL.id, "fat"); assert.equal(e.modules.length, 0);
});
test("invalid model rejected", () => {
  const e = init({ query: "?model=unknown", saved: "invalid" }); e.context.__startModelLoader();
  assert.equal(e.elements.gobtn.disabled, true); assert.equal(e.context.__PS4_MODEL, null); assert.equal(e.modules.length, 0);
});
test("storage unavailable does not stop manual selection", () => {
  const e = init({ query: "?model=pro", storageThrows: true }); e.elements.gobtn.onclick(); assert.equal(e.modules.length, 1);
});
test("failed payload preload blocks module and JB", () => {
  const e = init({ query: "?model=pro", badPayload: true }); e.elements.gobtn.onclick();
  assert.equal(e.modules.length, 0); assert.equal(e.context.__MODEL_LOADER_STARTED, undefined); assert.equal(e.elements.gobtn.textContent, "STOP");
});
test("custom bootstrap settings preserved, foreign-DMEM option stripped", () => {
  const e = init({ query: "?model=pro&slots=5000000&primattempts=2&verbose=0&fresh=9&pro_dmem_manual=1&h1=0&repl=0" });
  e.elements.gobtn.onclick(); const p = new URL(e.context.location.href).searchParams;
  assert.equal(p.get("primattempts"), "2"); assert.equal(p.get("verbose"), "0"); assert.equal(p.has("fresh"), false); assert.equal(p.has("pro_dmem_manual"), false);
  assert.equal(p.get("h1"), "1"); assert.equal(p.get("repl"), "1");
});
for (const ua of ["Mozilla/5.0", "PlayStation 4 14.02", "PlayStation 4 14.040", "PlayStation 5 14.04"]) {
  test("firmware gate blocks " + ua, () => { const e = init({ ua, query: "?model=pro" }); e.context.__startModelLoader(); assert.equal(e.elements.gobtn.disabled, true); assert.equal(e.modules.length, 0); });
}
const offsetsModule = await import("data:text/javascript;base64," + Buffer.from(read("ps4_offsets.js")).toString("base64"));
for (const ua of ["PlayStation 4 14.04", "PlayStation(R)4 14.04", "PlayStation\u00ae4 14.04", "PlayStation 4/14.04", "PlayStation 4 14.4"]) {
  test("UI and offsets agree for " + ua, () => { const e = init({ ua, query: "?model=pro" }); assert.equal(e.context.__PS4_MODEL.firmware, "14.04"); assert.equal(offsetsModule.offsetsFor(ua).key, "14.04"); assert.ok(offsetsModule.offsetsFor(ua).off); });
}
test("GoldHEN bytes unchanged", () => { assert.equal(createHash("sha256").update(payload).digest("hex"), "7d5985ae6ffd22d66f2a25dd56d0ce3212f87fdd4e67bd7d309401bba2991870"); });
for (const corrupt of [false, true]) {
  test(corrupt ? "same-length corrupt payload fails original allowlist" : "H4.load shares preloaded bytes and passes original allowlist", () => {
    const e = environment(); const b = new Uint8Array(payload); if (corrupt) b[0] = 0;
    e.context.__H4_PAYLOAD = { url: "patches/goldhen_1404.bin", bytes: b };
    vm.runInContext(read("stages/02_hen_def.js"), e.context);
    const result = JSON.parse(e.context.H4.load()); assert.equal(result.passed, !corrupt);
    assert.equal(result.source, "preloaded-arraybuffer"); assert.equal(e.context.H4.bin, b);
    assert.equal(e.requests.some((r) => r.includes("goldhen_1404.bin")), false);
  });
}
test("one lazy own 8 MiB eviction allocation shared by three users", () => {
  const src = read("stages/01_fire_bh.js");
  assert.equal((src.match(/alloc\(8 \* 1024 \* 1024\)/g) || []).length, 1);
  assert.ok(src.includes("srEV = modelEvictAlloc()")); assert.ok(src.includes("EVB = modelEvictAlloc()")); assert.ok(src.includes("KEV = modelEvictAlloc()"));
});
test("failure view builds a copyable test report with a failure code", () => {
  const idx = read("index.html");
  assert.ok(idx.includes("TEST REPORT v1")); assert.ok(idx.includes("buildReport"));
  assert.ok(idx.includes("PRO_NO_PLAN")); assert.ok(idx.includes("PRIMITIVE_FAIL"));
  assert.ok(idx.includes("GATE_FAILED")); assert.ok(idx.includes("PRO_DMEM_HALT"));
  assert.ok(idx.includes("__TEST_REPORT"));
});
test("experimental Pro DMEM release is opt-in only", () => {
  const src = read("stages/01_fire_bh.js");
  assert.ok(src.includes("0x80108015")); assert.ok(src.includes("0xC0208004"));
  assert.ok(src.includes("PRO_DMEM_MANUAL"));
  assert.ok(src.includes("PRO-DMEM-MANUAL-READY"));
  assert.ok(src.includes("PRO-DMEM-MANUAL-RELEASED"));
  assert.ok(src.includes('_dmemParams.get("pro_dmem_manual") === "1"'));
  const idx = read("index.html");
  assert.ok(idx.includes("pro-dmem-btn"));
  assert.ok(idx.includes("pro_dmem_manual=1"));
});
test("service-worker cache and manual clear are site-scoped", () => {
  assert.ok(read("sw.js").includes("key.indexOf(CACHE_PREFIX) === 0")); assert.ok(html.includes("rs[i].scope===(location.origin+location.pathname.replace"));
  assert.equal(html.includes('ks[i].indexOf("fw1404-")===0'), false);
});
test("manifest hashes match exact final files", () => {
  for (const line of read("cache.appcache").split("\n")) {
    const m = /^(\S+) #([0-9a-f]{64})$/.exec(line); if (!m) continue;
    assert.equal(createHash("sha256").update(readFileSync(join(ROOT, m[1].split("?")[0]))).digest("hex"), m[2]);
  }
});

/* Execute the existing fake-console selftest using native-file XHR mocks.
   Own timers are tracked and cancelled when the selftest finishes. */
const e = environment(); const timers = new Set();
e.context.setTimeout = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
e.context.clearTimeout = (t) => { clearTimeout(t); timers.delete(t); };
e.context.fetch = async (path) => ({ ok: true, status: 200, text: async () => read(String(path)) });
e.context.XMLHttpRequest.prototype.send = function () {
  let file = this.url.replace(/^\//, "").split("?")[0];
  try { this.responseText = read(file); this.status = 200; } catch { this.responseText = "not found"; this.status = 404; }
  const done = () => { this.readyState = 4; if (this.onreadystatechange) this.onreadystatechange(); };
  if (this.async) e.context.setTimeout(done, 0); else done();
};
const selfScripts = [...read("selftest.html").matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((s) => s.trim());
try {
  vm.runInContext(selfScripts[0], e.context);
  vm.runInContext(read("host.js"), e.context);
  // Guard is checked without handing any command to the fake console.
  const fixture = e.context.__PS4_MODEL; e.context.__PS4_MODEL = null;
  const guard = new e.context.XMLHttpRequest(); guard.open("GET", "/jb", false); guard.send(null);
  test("host rejects JB without selected model", () => { assert.equal(JSON.parse(guard.responseText).ok, false); assert.equal(e.context.__HOST.queue.length, 0); });
  e.context.__PS4_MODEL = fixture;
  vm.runInContext(selfScripts[1], e.context);
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 30000;
    const tick = () => {
      if (e.context.__SELFTEST?.done) return resolve();
      if (Date.now() > deadline) return reject(new Error("fake-console selftest timeout"));
      setTimeout(tick, 20);
    }; tick();
  });
  console.log(e.elements.r.textContent);
  test("fake-console selftest has no failures", () => { assert.equal(e.context.__SELFTEST.fail, 0); });
  test("fake-console status includes selected model", () => { assert.equal(e.context.__HOST.jb.model, "pro"); });
} finally { for (const t of timers) clearTimeout(t); }
console.log("MODEL TESTS ALL PASS: " + count + "; fake-console checks: " + e.context.__SELFTEST.pass);
