/* SSJ-1404HAN virtual server: replaces serve_1404.py in-page.
   Intercepts the chain's XHR endpoints (/cmd /result /jb /jbstat /t /out
   /send) and runs the same 7 JB stages with the same gates, in order.
   Everything else (static .js/.bin/.jpg) goes to the real XHR, with
   absolute paths rewritten relative so subpath hosting works. ES5. */
(function () {
  var RealXHR = window.XMLHttpRequest;

  var STAGES = [
    { label: "kernel chain + .text patches", file: "stages/01_fire_bh.js",
      gates: ['"JLE":true', '"bad":0,"sy_call":true'] },
    { label: "safe-exit gate",
      lit: "(function(){return JSON.stringify({safe:window.__SR_SAFE===true," +
           "verdict:(window.__SR&&window.__SR.VERDICT)||null});})()",
      gates: ['"verdict":"SAFE-TO-DIE"'] },
    { label: "HEN loader", file: "stages/02_hen_def.js", gates: ["H4 ready"] },
    { label: "payload allowlist", lit: "H4.load()", gates: ['"passed":true'] },
    { label: "map RWX + copy", lit: "H4.mapit()", gates: ['"spotBad":0'] },
    { label: "byte read-back", lit: "H4.check()", gates: ['"ready":true'] },
    { label: "launch", lit: "H4.go('LAUNCH')", gates: ['"started":true'] }
  ];

  var cmdQueue = [], cmdWaiters = [], inflight = false, lastPoll = 0;
  var resultWaiter = null;
  var jb = { state: "idle", step: 0, total: STAGES.length, phase: "",
             ok: null, err: null, steps: [] };

  function now() { return +new Date(); }
  function routeOf(url) {
    var u = String(url).split("?")[0];
    u = u.replace(/^https?:\/\/[^\/]+/, "").replace(/^\.?\//, "");
    return u;
  }
  function isVirtual(r) {
    return r === "cmd" || r === "result" || r === "jb" || r === "jbstat" ||
           r === "t" || r === "out" || r === "send" || r === "stat";
  }

  function deliverCmd(text) {
    if (cmdWaiters.length) {
      inflight = true;
      var w = cmdWaiters.shift();
      clearTimeout(w.timer);
      w.respond(200, text);
    } else {
      cmdQueue.push(text);
    }
  }

  function cands(raw) {
    var out = [raw], s = raw, i, t;
    for (i = 0; i < 4; i++) {
      t = String(s).replace(/^\s+|\s+$/g, "");
      if (t.length < 2 || t.charAt(0) !== '"' || t.charAt(t.length - 1) !== '"') break;
      try { s = JSON.parse(t); } catch (e) { break; }
      if (typeof s !== "string") break;
      out.push(s);
    }
    return out;
  }
  function gatesPass(gates, raw) {
    var cs = cands(raw), i, j, found;
    for (i = 0; i < gates.length; i++) {
      found = false;
      for (j = 0; j < cs.length; j++)
        if (cs[j].indexOf(gates[i]) >= 0) { found = true; break; }
      if (!found) return false;
    }
    return true;
  }

  function fetchText(path, cb) {
    var x = new RealXHR();
    x.open("GET", path + "?v=" + now(), true);
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      if (x.status === 200 || x.status === 0) cb(null, x.responseText);
      else cb(new Error("http " + x.status + " for " + path), null);
    };
    x.onerror = function () { cb(new Error("fetch failed: " + path), null); };
    x.send(null);
  }

  function runStage(i) {
    if (i >= STAGES.length) {
      jb.state = "done"; jb.ok = true; jb.phase = "HEN launched";
      return;
    }
    var st = STAGES[i];
    jb.step = i + 1; jb.phase = st.label; jb.state = "running";
    var send = function (text) {
      var timeoutMs = st.file ? 600000 : 180000;
      var timer = setTimeout(function () {
        if (!resultWaiter) return;
        resultWaiter = null; inflight = false;
        jb.state = "failed"; jb.ok = false;
        jb.err = "step " + (i + 1) + " (" + st.label + ") returned nothing";
      }, timeoutMs);
      resultWaiter = function (raw) {
        clearTimeout(timer);
        var good = gatesPass(st.gates, raw);
        jb.steps.push({ n: i + 1, label: st.label, ok: good,
                        res: String(raw).slice(0, 400) });
        if (!good) {
          jb.state = "failed"; jb.ok = false;
          jb.err = "step " + (i + 1) + " (" + st.label +
                   "): answer does not contain gate -- stopping";
          return;
        }
        runStage(i + 1);
      };
      deliverCmd(text);
    };
    if (st.file) {
      fetchText(st.file, function (err, text) {
        if (err) {
          jb.state = "failed"; jb.ok = false;
          jb.err = "cannot read " + st.file + ": " + err.message;
          return;
        }
        send(text);
      });
    } else {
      send(st.lit);
    }
  }

  function handle(method, route, body, respond) {
    if (route === "cmd") {
      lastPoll = now();
      if (cmdQueue.length && !inflight) {
        inflight = true;
        respond(200, cmdQueue.shift());
      } else if (cmdQueue.length && inflight) {
        respond(204, "");
      } else {
        var w = { respond: respond, timer: null };
        w.timer = setTimeout(function () {
          var idx = cmdWaiters.indexOf(w);
          if (idx >= 0) cmdWaiters.splice(idx, 1);
          lastPoll = now();
          respond(204, "");
        }, 25000);
        cmdWaiters.push(w);
      }
      return;
    }
    if (route === "result") {
      inflight = false;
      var rw = resultWaiter; resultWaiter = null;
      respond(200, "ok");
      if (rw) rw(body == null ? "" : String(body));
      return;
    }
    if (route === "jb") {
      if (jb.state === "running" || jb.state === "done") {
        respond(200, JSON.stringify({ ok: false, state: jb.state,
                                      why: "already " + jb.state }));
        return;
      }
      jb = { state: "running", step: 0, total: STAGES.length,
             phase: "starting", ok: null, err: null, steps: [] };
      respond(200, JSON.stringify({ ok: true, state: "running",
                                    total: STAGES.length }));
      setTimeout(function () { runStage(0); }, 0);
      return;
    }
    if (route === "jbstat" || route === "stat") {
      var j = { state: jb.state, step: jb.step, total: jb.total,
                phase: jb.phase, ok: jb.ok, err: jb.err, steps: jb.steps,
                page_alive: !!(lastPoll && (now() - lastPoll) < 32000) ||
                            cmdWaiters.length > 0 };
      respond(200, JSON.stringify(j));
      return;
    }
    if (route === "send") {
      var cmd = String(body || "").replace(/^\s+|\s+$/g, "");
      if (cmd) deliverCmd(cmd);
      respond(200, JSON.stringify({ ok: !!cmd, pending: cmdQueue.length }));
      return;
    }
    if (route === "out") {
      respond(200, JSON.stringify({ n: 0, items: [],
                                    pending: cmdQueue.length }));
      return;
    }
    /* t: telemetry log sink */
    respond(200, "ok");
  }

  function FakeXHR() {
    this.readyState = 0; this.status = 0; this.responseText = "";
    this.onreadystatechange = null; this.onerror = null;
    this.ontimeout = null; this.timeout = 0;
    this._method = "GET"; this._url = ""; this._async = true;
    this._headers = []; this._mime = null; this._real = null;
  }
  FakeXHR.prototype.open = function (method, url, async) {
    this._method = method; this._url = url;
    this._async = async !== false; this.readyState = 1;
  };
  FakeXHR.prototype.setRequestHeader = function (k, v) {
    this._headers.push([k, v]);
  };
  FakeXHR.prototype.overrideMimeType = function (m) { this._mime = m; };
  FakeXHR.prototype.send = function (body) {
    var self = this, route = routeOf(this._url);
    if (!isVirtual(route)) {
      var url = String(this._url).replace(/^\//, "");
      var x = new RealXHR(); this._real = x;
      x.open(this._method, url, this._async);
      for (var i = 0; i < this._headers.length; i++)
        try { x.setRequestHeader(this._headers[i][0], this._headers[i][1]); } catch (e) {}
      if (this._mime) try { x.overrideMimeType(this._mime); } catch (e) {}
      if (this.timeout) try { x.timeout = this.timeout; } catch (e) {}
      var sync = function () {
        self.readyState = x.readyState; self.status = x.status;
        try { self.responseText = x.responseText; } catch (e) {}
      };
      x.onreadystatechange = function () {
        sync();
        if (self.onreadystatechange) self.onreadystatechange();
      };
      x.onerror = function () { sync(); if (self.onerror) self.onerror(); };
      x.ontimeout = function () { if (self.ontimeout) self.ontimeout(); };
      x.send(body == null ? null : body);
      sync();
      return;
    }
    var done = false;
    var respond = function (status, text) {
      if (done) return; done = true;
      self.status = status; self.responseText = text; self.readyState = 4;
      if (self.onreadystatechange) self.onreadystatechange();
    };
    if (this._async) {
      /* /cmd may legitimately wait (long-poll); others answer next tick */
      if (route === "cmd") handle(this._method, route, body, respond);
      else setTimeout(function () { handle(self._method, route, body, respond); }, 0);
    } else {
      handle(this._method, route, body, respond);
    }
  };

  window.XMLHttpRequest = FakeXHR;
  window.__SSJ_VSERVER__ = { jb: function () { return jb; },
                             stages: STAGES, gatesPass: gatesPass };
})();
