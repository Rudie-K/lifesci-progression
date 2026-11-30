// Coding workbook: runs R (webR) or Python (Pyodide) in the browser, so nothing needs installing.
// Each exercise gets a code box with Run, Check, Hint, Show answer and Start again.
{
  const WEBR_URL = 'https://webr.r-wasm.org/v0.6.1/webr.mjs';
  const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.js';
  const book = window.WORKBOOK || {};
  const R_PACKAGES = book.rPackages || [];
  const PY_PACKAGES = book.pyPackages || [];
  const DATA_FILES = book.dataFiles || [];
  const PY_HELPER = book.pyHelper || '';
  const root = document.querySelector('[data-workbook]');
  if (!root) throw new Error('No workbook on this page');
  const pageKey = root.dataset.workbook;
  const NAMES = { r: 'R', py: 'Python' };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };

  // ---------- Language ----------
  const fixed = root.dataset.lang;
  let lang = fixed || store.get('wb-lang') || 'r';
  if (!NAMES[lang]) lang = 'r';
  const toggle = root.querySelector('.wb-toggle');

  function setLang(l) {
    lang = l;
    root.dataset.wbLang = l;
    if (!fixed) store.set('wb-lang', l);
    if (toggle) toggle.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === l ? 'true' : 'false'));
    boxes.forEach(b => b.load());
    Promise.resolve(startEngine(l)).catch(() => {});
  }

  // ---------- Status ----------
  const statusEl = root.querySelector('.wb-status');
  const state = { r: 'idle', py: 'idle' };
  function setStatus(l, s, text) {
    state[l] = s;
    if (l !== lang || !statusEl) return;
    statusEl.dataset.state = s;
    statusEl.textContent = text;
    boxes.forEach(b => b.refreshButtons());
  }

  // ---------- Engines ----------
  const engines = {};
  function startEngine(l) {
    if (!engines[l]) {
      engines[l] = (l === 'r' ? startR() : startPy()).catch(err => {
        setStatus(l, 'error', NAMES[l] + ' could not start. Check your internet connection, then reload the page. (' + (err && err.message ? err.message : err) + ')');
        engines[l] = null;
        throw err;
      });
    } else if (state[l] === 'ready') {
      setStatus(l, 'ready', NAMES[l] + ' is ready. Your code runs here in the browser.');
    } else if (state[l] === 'loading') {
      setStatus(l, 'loading', 'Starting ' + NAMES[l] + ' in your browser. The first time can take up to a minute.');
    }
    return engines[l];
  }

  async function fetchData() {
    const files = [];
    for (const f of DATA_FILES) {
      const res = await fetch(f);
      if (!res.ok) throw new Error('could not load ' + f);
      files.push([f, new Uint8Array(await res.arrayBuffer())]);
    }
    return files;
  }

  const tidyR = s => String(s)
    .replace(/^Error: <text>:(\d+):\d+: /, 'Error on line $1: ')
    .replace(/^Error in eval\(ei, envir\)\s*:\s*/, 'Error: ')
    .replace(/^Warning in eval\(ei, envir\)\s*:\s*/, 'Warning: ');

  async function startR() {
    setStatus('r', 'loading', 'Starting R in your browser. The first time can take up to a minute.');
    const { WebR, ChannelType } = await import(WEBR_URL);
    const webR = new WebR({ channelType: ChannelType.PostMessage });
    await webR.init();
    if (R_PACKAGES.length) {
      setStatus('r', 'loading', 'Getting the R packages ready (' + R_PACKAGES.join(', ') + ')...');
      await webR.installPackages(R_PACKAGES, { quiet: true });
    }
    for (const [name, bytes] of await fetchData()) await webR.FS.writeFile('/home/web_user/' + name, bytes);
    await webR.evalRVoid('options(width = 70)');
    setStatus('r', 'ready', 'R is ready. Your code runs here in the browser.');
    return {
      async run(code) {
        const shelter = await new webR.Shelter();
        try {
          const res = await shelter.captureR(code, { withAutoprint: true, captureStreams: true, captureConditions: false });
          return res.output.map(o => ({ type: o.type === 'stdout' ? 'out' : 'err', text: tidyR(o.data) }));
        } catch (e) {
          return [{ type: 'err', text: tidyR('Error: ' + String(e && e.message ? e.message : e).replace(/^Error:\s*/, '')) }];
        } finally {
          shelter.purge();
        }
      },
      async check(code) {
        try { return String(await webR.evalRString(code)); }
        catch (e) { return 'Not yet: run your code without errors first.'; }
      },
      async clear(names) {
        if (names && names.length) await webR.evalRVoid('suppressWarnings(rm(list = c(' + names.map(n => JSON.stringify(n)).join(', ') + ')))');
      }
    };
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function pyError(e) {
    const msg = String(e && e.message ? e.message : e).trim();
    const lines = msg.split('\n');
    const last = lines.filter(l => l.trim()).pop() || msg;
    let lineNo = null;
    lines.forEach(l => { const m = l.match(/File "<exec>", line (\d+)/); if (m) lineNo = m[1]; });
    return (lineNo ? 'Line ' + lineNo + ': ' : '') + last.trim();
  }

  async function startPy() {
    setStatus('py', 'loading', 'Starting Python in your browser. The first time can take up to a minute.');
    await loadScript(PYODIDE_URL);
    const py = await window.loadPyodide();
    if (PY_PACKAGES.length) {
      setStatus('py', 'loading', 'Getting the Python packages ready (' + PY_PACKAGES.join(', ') + ')...');
      await py.loadPackage(PY_PACKAGES);
    }
    for (const [name, bytes] of await fetchData()) py.FS.writeFile(name, bytes);
    if (PY_HELPER) py.FS.writeFile('workshop.py', PY_HELPER);
    let sink = null;
    py.setStdout({ batched: s => { if (sink) sink.push({ type: 'out', text: s }); } });
    py.setStderr({ batched: s => { if (sink) sink.push({ type: 'err', text: s }); } });
    setStatus('py', 'ready', 'Python is ready. Your code runs here in the browser.');
    return {
      async run(code) {
        sink = [];
        try {
          await py.loadPackagesFromImports(code, { messageCallback: () => {} });
          const result = await py.runPythonAsync(code);
          if (result !== undefined && result !== null) {
            sink.push({ type: 'out', text: String(result) });
            if (result && typeof result.destroy === 'function') result.destroy();
          }
        } catch (e) {
          sink.push({ type: 'err', text: pyError(e) });
        }
        const out = sink; sink = null;
        return out;
      },
      async check(code) {
        try { return String(await py.runPythonAsync(code)); }
        catch (e) { return 'Not yet: run your code without errors first.'; }
      },
      async clear(names) {
        if (names && names.length) await py.runPythonAsync('for _n in ' + JSON.stringify(names) + ':\n    globals().pop(_n, None)');
      }
    };
  }

  // ---------- Error explanations ----------
  const EXPLAIN = {
    r: [
      [/object '([^']+)' not found/, m => `R can't find anything called <code>${esc(m[1])}</code>. Check the spelling (R cares about capital letters) and that the line that creates it has run.`],
      [/could not find function "([^"]+)"/, m => `R doesn't know a function called <code>${esc(m[1])}</code>. Check the spelling. If it comes from a package, switch the package on first with <code>library()</code>.`],
      [/there is no package called/, () => `That package isn't installed. Check the spelling of its name. In RStudio you install a package once with <code>install.packages("name")</code>.`],
      [/cannot open (file|the connection)|No such file/, () => `R can't find that file. Check the name is spelled exactly right and sits inside quotation marks, for example <code>"penguins.csv"</code>.`],
      [/unexpected end of input|INCOMPLETE/, () => `Something was opened but never closed: usually a bracket <code>(</code> or <code>{</code>, or a quotation mark. Count them in pairs.`],
      [/unexpected/, () => `R couldn't read that line. Look for a missing or extra bracket, comma or quotation mark, or two things written next to each other with nothing between them.`],
      [/non-numeric argument to binary operator/, () => `You tried to do maths with text. Numbers shouldn't have quotation marks around them.`],
      [/NAs introduced by coercion/, () => `R tried to turn text into a number and couldn't, so it used <code>NA</code> (missing) instead.`]
    ],
    py: [
      [/NameError: name '([^']+)' is not defined/, m => `Python can't find anything called <code>${esc(m[1])}</code>. Check the spelling (capital letters matter) and that the line that creates it has run.`],
      [/IndentationError/, () => `Python uses spaces at the start of a line to see what belongs inside a loop. Each line inside a <code>for</code> loop needs 4 spaces in front. Press Tab to add them.`],
      [/SyntaxError/, () => `Python couldn't read that line. Look for a missing bracket, quotation mark, comma, or the colon <code>:</code> at the end of a <code>for</code> line.`],
      [/ModuleNotFoundError: No module named '([^']+)'/, m => `There's no package called <code>${esc(m[1])}</code>. Check the spelling after <code>import</code>.`],
      [/ImportError: cannot import name '([^']+)'/, m => `There's nothing called <code>${esc(m[1])}</code> to import. Check the spelling: Python often suggests the right name at the end of the red line.`],
      [/FileNotFoundError/, () => `Python can't find that file. Check the name is spelled exactly right and sits inside quotation marks, for example <code>"penguins.csv"</code>.`],
      [/KeyError: '([^']+)'/, m => `There's no column called <code>${esc(m[1])}</code>. Print <code>penguins.columns</code> to see the exact names.`],
      [/TypeError: (unsupported operand|can only concatenate|can't multiply)/, () => `You tried to do maths with text. Numbers shouldn't have quotation marks around them.`],
      [/AttributeError/, () => `That name doesn't belong to this kind of object. Check the spelling after the dot.`]
    ]
  };
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function explain(l, text) {
    for (const [re, fn] of EXPLAIN[l]) { const m = text.match(re); if (m) return fn(m); }
    return null;
  }

  // ---------- Exercise boxes ----------
  const boxes = [];
  let busy = false;

  function makeBox(holder) {
    const id = holder.dataset.ex;
    const ex = (book.exercises || {})[id];
    if (!ex) return null;
    holder.innerHTML = `
      <div class="wb-editor">
        <div class="wb-gutter" aria-hidden="true"></div>
        <textarea class="wb-code" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Code for exercise ${esc(id.replace(/\D/g, ''))}"></textarea>
      </div>
      <p class="wb-keys">Run: Ctrl + Enter (Cmd + Enter on a Mac). Tab adds spaces; press Esc, then Tab, to leave the box.</p>
      <div class="wb-btns">
        <button type="button" class="btn dark wb-run">Run</button>
        <button type="button" class="btn line wb-check">Check</button>
        <button type="button" class="btn line wb-hint-btn" aria-expanded="false">Hint</button>
        <button type="button" class="btn line wb-ans-btn" aria-expanded="false">Show answer</button>
        <button type="button" class="btn plain wb-reset">Start again</button>
      </div>
      <div class="wb-hint" hidden></div>
      <div class="wb-answer" hidden>
        <pre class="code"><code></code></pre>
        <button type="button" class="btn line wb-use">Put this answer in the box</button>
      </div>
      <div class="wb-result" role="status" hidden></div>
      <div class="wb-output" hidden>
        <p class="wb-out-label">Output</p>
        <pre class="wb-out" aria-live="polite"></pre>
      </div>
      <div class="wb-explain" hidden></div>`;
    const ta = holder.querySelector('.wb-code');
    const gutter = holder.querySelector('.wb-gutter');
    const q = s => holder.querySelector(s);
    const key = () => 'wb:' + pageKey + ':' + lang + ':' + id;
    const cur = () => ex[lang];

    function sizeUp() {
      const n = Math.max(ta.value.split('\n').length, 3);
      ta.rows = n;
      gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
    }
    let saveTimer = null;
    ta.addEventListener('input', () => { sizeUp(); clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set(key(), ta.value), 300); });

    let escaped = false;
    ta.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(false); return; }
      if (e.key === 'Escape') { escaped = true; return; }
      if (e.key === 'Tab' && !escaped && !e.shiftKey) {
        e.preventDefault();
        const spaces = lang === 'py' ? '    ' : '  ';
        const s = ta.selectionStart, en = ta.selectionEnd;
        ta.setRangeText(spaces, s, en, 'end');
        ta.dispatchEvent(new Event('input'));
        return;
      }
      escaped = false;
    });
    ta.addEventListener('blur', () => { escaped = false; });

    function showOutput(lines) {
      const out = q('.wb-out');
      out.textContent = '';
      let firstErr = null;
      lines.forEach(l => {
        const span = document.createElement('span');
        const t = l.text;
        let cls = 'o-out';
        if (l.type === 'err') cls = /^(Error|Line \d+:|\w*Error)/.test(t) ? 'o-err' : (/^Warning/.test(t) ? 'o-warn' : 'o-msg');
        if (cls === 'o-err' && !firstErr) firstErr = t;
        span.className = cls;
        span.textContent = t + '\n';
        out.appendChild(span);
      });
      if (!lines.length) {
        const span = document.createElement('span');
        span.className = 'o-none';
        span.textContent = 'The code ran, but printed nothing.';
        out.appendChild(span);
      }
      q('.wb-output').hidden = false;
      const ex2 = q('.wb-explain');
      const why = firstErr ? explain(lang, firstErr) : null;
      if (why) { ex2.innerHTML = '<p class="wb-out-label">What this error means</p><p>' + why + '</p>'; ex2.hidden = false; }
      else { ex2.hidden = true; ex2.innerHTML = ''; }
      return !!firstErr;
    }

    function showResult(text) {
      const r = q('.wb-result');
      const ok = /^Correct/.test(text);
      r.dataset.ok = ok ? 'yes' : 'no';
      r.textContent = text;
      r.hidden = false;
    }

    async function run(withCheck) {
      if (busy) return;
      const eng = await startEngine(lang).catch(() => null);
      if (!eng || state[lang] !== 'ready') return;
      busy = true; boxes.forEach(b => b.refreshButtons());
      q('.wb-result').hidden = true;
      try {
        const spec = cur();
        if (withCheck) await eng.clear(spec.clear || []);
        const hadError = showOutput(await eng.run(ta.value));
        if (withCheck) {
          let verdict = await eng.check(spec.check);
          if (/^Correct/.test(verdict) && spec.mustInclude && !new RegExp(spec.mustInclude).test(ta.value)) verdict = spec.mustIncludeMsg || 'Nearly: the answer is right, but try it the way the exercise asks.';
          if (hadError) verdict = /^Correct/.test(verdict)
            ? 'Nearly: the answer is right, but there is still an error. Have a look at the red line in the output.'
            : 'Not yet: there is an error in your code. Fix the red line in the output first, then press Check again.';
          showResult(verdict);
        }
      } finally {
        busy = false; boxes.forEach(b => b.refreshButtons());
      }
    }

    q('.wb-run').addEventListener('click', () => run(false));
    q('.wb-check').addEventListener('click', () => run(true));
    q('.wb-hint-btn').addEventListener('click', e => {
      const box = q('.wb-hint'); box.hidden = !box.hidden;
      e.currentTarget.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      e.currentTarget.textContent = box.hidden ? 'Hint' : 'Hide hint';
    });
    q('.wb-ans-btn').addEventListener('click', e => {
      const box = q('.wb-answer'); box.hidden = !box.hidden;
      e.currentTarget.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      e.currentTarget.textContent = box.hidden ? 'Show answer' : 'Hide answer';
    });
    q('.wb-use').addEventListener('click', () => { ta.value = cur().answer; ta.dispatchEvent(new Event('input')); ta.focus(); });
    q('.wb-reset').addEventListener('click', () => {
      ta.value = cur().starter; ta.dispatchEvent(new Event('input'));
      q('.wb-result').hidden = true; q('.wb-output').hidden = true; q('.wb-explain').hidden = true;
    });

    const api = {
      load() {
        const spec = cur();
        if (!spec) return;
        const saved = store.get(key());
        ta.value = saved !== null ? saved : spec.starter;
        sizeUp();
        q('.wb-hint').innerHTML = spec.hint;
        q('.wb-answer code').textContent = spec.answer;
        ['.wb-result', '.wb-output', '.wb-explain', '.wb-hint', '.wb-answer'].forEach(s => { q(s).hidden = true; });
        q('.wb-hint-btn').textContent = 'Hint'; q('.wb-hint-btn').setAttribute('aria-expanded', 'false');
        q('.wb-ans-btn').textContent = 'Show answer'; q('.wb-ans-btn').setAttribute('aria-expanded', 'false');
      },
      refreshButtons() {
        const ready = state[lang] === 'ready';
        holder.querySelectorAll('.wb-run, .wb-check').forEach(b => { b.disabled = !ready || busy; });
        q('.wb-run').textContent = busy ? 'Running...' : (ready ? 'Run' : 'Waiting for ' + NAMES[lang] + '...');
      }
    };
    return api;
  }

  root.querySelectorAll('.wb[data-ex]').forEach(h => { const b = makeBox(h); if (b) boxes.push(b); });
  if (toggle && !fixed) {
    toggle.hidden = false;
    toggle.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang)));
  }
  setLang(lang);
}
