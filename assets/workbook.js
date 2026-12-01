// Coding workbook: runs R (webR) or Python (Pyodide) in the browser, so nothing needs installing.
// Each exercise gets a code box with Run, Check, Hint, Show answer and Start again.
{
  const book = window.WORKBOOK || {};
  // Where the engines come from. Both load from cdn.jsdelivr.net (the same service the
  // university's Python course uses), so the page contacts as few sites as possible.
  // rRepo, if set, is where R packages come from (e.g. a copy on this site); otherwise webR's own server.
  const R_BASE = book.rBase || 'https://cdn.jsdelivr.net/npm/webr@0.6.1/dist/';
  const R_REPO = book.rRepo ? new URL(book.rRepo, location.href).href : null;
  const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.js';
  const R_PACKAGES = book.rPackages || [];
  const PY_PACKAGES = book.pyPackages || [];
  const DATA_FILES = book.dataFiles || [];
  const PY_HELPER = book.pyHelper || '';
  const root = document.querySelector('[data-workbook]');
  if (!root) throw new Error('No workbook on this page');
  const pageKey = root.dataset.workbook;
  const NAMES = { r: 'R', py: 'Python' };
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };

  // ---------- Language ----------
  const fixed = root.dataset.lang;
  let lang = fixed || store.get('wb-lang') || 'r';
  if (!NAMES[lang]) lang = 'r';
  const toggle = root.querySelector('.wb-toggle');
  const restartBtn = root.querySelector('.wb-restart');

  function setLang(l) {
    lang = l;
    root.dataset.wbLang = l;
    document.documentElement.dataset.wbLang = l; // so R/Python text outside the exercises switches too
    if (!fixed) store.set('wb-lang', l);
    if (toggle) toggle.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === l ? 'true' : 'false'));
    if (restartBtn) restartBtn.textContent = 'Restart ' + NAMES[l];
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
    if (restartBtn) restartBtn.disabled = s !== 'ready';
    boxes.forEach(b => b.refreshButtons());
  }
  const READY = l => NAMES[l] + ' is ready. Your code runs here in the browser.';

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
      setStatus(l, 'ready', READY(l));
    } else if (state[l] === 'loading') {
      setStatus(l, 'loading', 'Starting ' + NAMES[l] + ' in your browser. The first time can take up to a minute.');
    }
    return engines[l];
  }

  async function fetchData() {
    const files = [];
    // Give each file its full path (/prototype/penguins.csv), so it loads whether or not the
    // page address ends in a slash. Students see it under its short name (penguins.csv).
    for (const f of DATA_FILES) {
      const res = await fetch(f);
      if (!res.ok) throw new Error('could not load ' + f);
      files.push([f.split('/').pop(), new Uint8Array(await res.arrayBuffer())]);
    }
    return files;
  }

  const tidyR = s => String(s)
    .replace(/^Error: <text>:(\d+):\d+: /, 'Error on line $1: ')
    .replace(/^Error in eval\(ei, envir\)\s*:\s*/, 'Error: ')
    .replace(/^Warning in eval\(ei, envir\)\s*:\s*/, 'Warning: ');

  function bitmapToUrl(bmp) {
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    return c.toDataURL('image/png');
  }

  async function startR() {
    setStatus('r', 'loading', 'Starting R in your browser. The first time can take up to a minute.');
    const { WebR, ChannelType } = await import(R_BASE + 'webr.js');
    const options = { channelType: ChannelType.PostMessage, baseUrl: R_BASE };
    if (R_REPO) options.repoUrl = R_REPO;
    const webR = new WebR(options);
    await webR.init();
    if (R_PACKAGES.length) {
      setStatus('r', 'loading', 'Getting the R packages ready (' + R_PACKAGES.join(', ') + ')...');
      await webR.installPackages(R_PACKAGES, R_REPO ? { quiet: true, repos: [R_REPO] } : { quiet: true });
    }
    for (const [name, bytes] of await fetchData()) await webR.FS.writeFile('/home/web_user/' + name, bytes);
    await webR.evalRVoid('options(width = 70)');
    // Bigger plot text, so ggplot labels stay readable when the picture is scaled to fit.
    if (R_PACKAGES.includes('ggplot2')) await webR.evalRVoid('ggplot2::theme_set(ggplot2::theme_grey(base_size = 14))').catch(() => {});
    setStatus('r', 'ready', READY('r'));
    return {
      async run(code) {
        const shelter = await new webR.Shelter();
        try {
          const res = await shelter.captureR(code, { withAutoprint: true, captureStreams: true, captureConditions: false, captureGraphics: { width: 480, height: 320 } });
          return {
            lines: res.output.map(o => ({ type: o.type === 'stdout' ? 'out' : 'err', text: tidyR(o.data) })),
            images: (res.images || []).map(bitmapToUrl)
          };
        } catch (e) {
          return { lines: [{ type: 'err', text: tidyR('Error: ' + String(e && e.message ? e.message : e).replace(/^Error:\s*/, '')) }], images: [] };
        } finally {
          shelter.purge();
        }
      },
      async exec(code) {
        try { await webR.evalRVoid(code); } catch (e) {}
      },
      async check(code) {
        try { return String(await webR.evalRString(code)); }
        catch (e) { return 'Not yet: run your code without errors first.'; }
      },
      async clear(names) {
        if (names && names.length) await webR.evalRVoid('suppressWarnings(rm(list = c(' + names.map(n => JSON.stringify(n)).join(', ') + ')))');
      },
      async reset() {
        await webR.evalRVoid(`rm(list = ls(globalenv(), all.names = TRUE), envir = globalenv())
keep <- paste0("package:", c("stats", "graphics", "grDevices", "utils", "datasets", "methods", "base"))
for (p in setdiff(grep("^package:", search(), value = TRUE), keep)) try(detach(p, character.only = TRUE), silent = TRUE)
suppressWarnings(rm(keep, p))`);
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
    // Plots are drawn off-screen (Agg) and handed back as pictures after each run.
    // Deprecation and future-change warnings are hidden: they're for package authors, not beginners.
    py.runPython(`import os, warnings
os.environ["MPLBACKEND"] = "AGG"
warnings.filterwarnings("ignore", category=DeprecationWarning)
warnings.filterwarnings("ignore", category=FutureWarning)
warnings.filterwarnings("ignore", message=".*non-interactive.*")


def _wb_hide(x):
    """True for plotting objects, which would otherwise print as Axes(...)."""
    m = type(x).__module__ or ""
    if isinstance(x, (list, tuple)) and x:
        m = type(x[0]).__module__ or ""
    return m.startswith("matplotlib")


def _wb_capture():
    """Hand back any plots as pictures, and note what the first one shows (for Check)."""
    import sys
    globals()["_wb_plot"] = None
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    import io, base64
    import numpy as np
    out = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        for n in plt.get_fignums():
            fig = plt.figure(n)
            if fig.axes and globals()["_wb_plot"] is None:
                ax = fig.axes[0]
                pts = None
                if ax.collections:
                    pts = np.ma.filled(ax.collections[0].get_offsets(), np.nan)
                elif ax.lines:
                    pts = ax.lines[0].get_xydata()
                if pts is not None:
                    pts = np.asarray(pts, dtype=float)
                    pts = pts[~np.isnan(pts).any(axis=1)]
                globals()["_wb_plot"] = {"points": pts, "xlabel": ax.get_xlabel(), "ylabel": ax.get_ylabel(), "title": ax.get_title()}
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=150, bbox_inches="tight", facecolor="white")
            out.append("data:image/png;base64," + base64.b64encode(buf.getvalue()).decode())
        plt.close("all")
    return out
`);
    const startNames = py.runPython('list(globals().keys())').toJs();
    setStatus('py', 'ready', READY('py'));
    return {
      async run(code) {
        sink = [];
        let images = [];
        try {
          await py.loadPackagesFromImports(code, { messageCallback: () => {} });
          const result = await py.runPythonAsync(code);
          if (result !== undefined && result !== null) {
            const isProxy = typeof result === 'object' && typeof result.destroy === 'function';
            if (!(isProxy && py.globals.get('_wb_hide')(result))) sink.push({ type: 'out', text: String(result) });
            if (isProxy) result.destroy();
          }
        } catch (e) {
          sink.push({ type: 'err', text: pyError(e) });
        }
        try {
          const got = py.globals.get('_wb_capture')();
          images = got.toJs(); got.destroy();
        } catch (e) {}
        const out = sink; sink = null;
        return { lines: out, images };
      },
      async exec(code) {
        try { await py.runPythonAsync(code); } catch (e) {}
      },
      async check(code) {
        try { return String(await py.runPythonAsync(code)); }
        catch (e) { return 'Not yet: run your code without errors first.'; }
      },
      async clear(names) {
        if (names && names.length) await py.runPythonAsync('for _n in ' + JSON.stringify(names) + ':\n    globals().pop(_n, None)');
      },
      async reset() {
        await py.runPythonAsync('_keep = set(' + JSON.stringify(startNames) + ')\nfor _n in [k for k in list(globals()) if k not in _keep]:\n    globals().pop(_n, None)\nglobals().pop("_n", None)\nglobals().pop("_keep", None)');
      }
    };
  }

  // ---------- Explanations ----------
  // Checked in order. "err" is matched against the first error line, "code" against the student's code.
  // The first match explains the error in plain English.
  const EXPLAIN = {
    r: [
      { err: /object '[^']+\.(csv|txt)' not found/, why: () => `File names need quotation marks around them, like <code>read.csv("penguins.csv")</code>. Without them, R looks for something you've saved with that name.` },
      { err: /could not find function "clean_names"/, why: () => `<code>clean_names()</code> comes from the <code>janitor</code> package. Add <code>library(janitor)</code> on a line above it.` },
      { err: /could not find function "(ggplot|aes|geom_\w+)"/, why: m => `<code>${esc(m[1])}()</code> comes from the <code>ggplot2</code> package. Add <code>library(ggplot2)</code> on a line above it.` },
      { err: /object '(true|false|True|False)' not found/, why: () => `In R, <code>TRUE</code> and <code>FALSE</code> are written in capital letters, like <code>na.rm = TRUE</code>.` },
      { err: /Cannot use `\+` with a single argument/, why: () => `In ggplot, the <code>+</code> goes at the end of a line, never at the start of the next one. Move it up to the end of the line above.` },
      { err: /Problem while computing aesthetics/, why: () => `One of the names inside <code>aes()</code> isn't a column in the table. Check the spelling: it has to match the column names exactly, like <code>flipper_length_mm</code>.` },
      { err: /unexpected/, code: /\bfor\s+[A-Za-z._]\w*\s+in\b/, why: () => `In R, a <code>for</code> loop needs round brackets and curly braces: <code>for (m in masses) { ... }</code>` },
      { err: /object '([^']+)' not found/, when: (m, code) => new RegExp('<-\\s*' + escRe(m[1]) + '\\s*$', 'm').test(code), why: m => `R can't find anything called <code>${esc(m[1])}</code>. If it's meant to be text, like a name, it needs quotation marks around it: <code>"${esc(m[1])}"</code>` },
      { err: /object '([^']+)' not found/, why: m => `R can't find anything called <code>${esc(m[1])}</code>. Check the spelling (R cares about capital letters) and that the line that creates it has run.` },
      { err: /could not find function "([^"]+)"/, why: m => `R doesn't know a function called <code>${esc(m[1])}</code>. Check the spelling. If it comes from a package, switch the package on first with <code>library()</code>.` },
      { err: /there is no package called/, why: () => `That package isn't installed. Check the spelling of its name. In RStudio you install a package once with <code>install.packages("name")</code>.` },
      { err: /cannot open (file|the connection)|No such file/, why: () => `R can't find that file. Check the name is spelled exactly right and sits inside quotation marks, for example <code>"penguins.csv"</code>.` },
      { err: /argument is not numeric or logical/, why: () => `<code>mean()</code> wasn't given a column of numbers, so it returned <code>NA</code>. Check the column name after <code>$</code> is spelled exactly as in the table, like <code>body_mass_g</code> (all lower case).` },
      { err: /unexpected ','/, code: /\)\s*,\s*na\.rm/, why: () => `<code>na.rm = TRUE</code> needs to go inside the brackets of <code>mean()</code>, before the closing <code>)</code>, like <code>mean(penguins$body_mass_g, na.rm = TRUE)</code>.` },
      { err: /unexpected (symbol|string constant|input)/, when: (m, code) => code.split('\n').some(l => ((l.replace(/#.*$/, '').match(/"/g) || []).length % 2) === 1), why: () => `A quotation mark is missing. Text needs one at the start and one at the end, like <code>"Ada"</code>.` },
      { err: /INCOMPLETE_STRING/, why: () => `A quotation mark is missing. Text needs one at the start and one at the end, like <code>"Ada"</code>.` },
      { err: /unexpected end of input|INCOMPLETE/, why: () => `Something was opened but never closed: usually a bracket <code>(</code> or <code>{</code>, or a quotation mark. Count them in pairs.` },
      { err: /unexpected/, why: () => `R couldn't read that line. Look for a missing or extra bracket, comma or quotation mark, or two things written next to each other with nothing between them.` },
      { err: /non-numeric argument to binary operator/, why: () => `You tried to do maths with text. Numbers shouldn't have quotation marks around them.` },
      { err: /NAs introduced by coercion/, why: () => `R tried to turn text into a number and couldn't, so it used <code>NA</code> (missing) instead.` },
      { err: /Removed (\d+) rows? containing (missing|non-finite)/, why: m => `This is a warning, not an error: your plot still worked. ${m[1] === '1' ? 'One penguin is' : esc(m[1]) + ' penguins are'} missing measurements (<code>NA</code>), so ggplot left ${m[1] === '1' ? 'it' : 'them'} out.` },
      { err: /^Warning/, why: () => `This is a warning, not an error: your code still ran. R is pointing out something it thinks you should know.` }
    ],
    py: [
      { err: /NameError/, code: /<-/, why: () => `In Python you save a value with <code>=</code>, not <code>&lt;-</code> (that's R). Change <code>&lt;-</code> to <code>=</code>.` },
      { err: /NameError: name 'pd'/, why: () => `<code>pd</code> only exists if you switch on pandas with its nickname: <code>import pandas as pd</code>` },
      { err: /NameError: name 'clean_names'/, why: () => `<code>clean_names()</code> comes from our workshop file. Add <code>from workshop import clean_names</code> on a line above it.` },
      { err: /NameError/, code: /read_csv\(\s*[A-Za-z_]/, why: () => `File names need quotation marks around them, like <code>pd.read_csv("penguins.csv")</code>.` },
      { err: /(SyntaxError|IndentationError)/, code: /\bfor\s*\(|\{\s*$/m, why: () => `Python loops don't use round brackets or curly braces (that's R). Write <code>for m in masses:</code> and put 4 spaces in front of each line inside the loop.` },
      { err: /NameError: name '([^']+)' is not defined/, when: (m, code) => new RegExp('[=\\[]\\s*' + escRe(m[1]) + '\\s*[,)\\]]').test(code), why: m => `Column names need quotation marks around them: <code>"${esc(m[1])}"</code>` },
      { err: /NameError: name 'plt'/, why: () => `<code>plt</code> only exists if you switch on matplotlib with its nickname: <code>import matplotlib.pyplot as plt</code>` },
      { err: /NameError: name '(ax|fig)'/, why: () => `<code>fig</code> and <code>ax</code> are made by <code>fig, ax = plt.subplots()</code>. Keep that line above the plotting lines.` },
      { err: /unterminated string literal/, why: () => `A quotation mark is missing. Text needs one at the start and one at the end, like <code>"Ada"</code>.` },
      { err: /NameError: name '([^']+)' is not defined/, when: (m, code) => new RegExp('=\\s*' + escRe(m[1]) + '\\s*$', 'm').test(code), why: m => `Python can't find anything called <code>${esc(m[1])}</code>. If it's meant to be text, like a name, it needs quotation marks around it: <code>"${esc(m[1])}"</code>` },
      { err: /NameError: name '([^']+)' is not defined/, why: m => `Python can't find anything called <code>${esc(m[1])}</code>. Check the spelling (capital letters matter) and that the line that creates it has run.` },
      { err: /IndentationError/, why: () => `Python uses spaces at the start of a line to see what belongs inside a loop. Each line inside a <code>for</code> loop needs 4 spaces in front. Press Tab to add them.` },
      { err: /Missing parentheses in call to 'print'/, why: () => `<code>print</code> needs round brackets around what you want to show: <code>print(mass_kg)</code>` },
      { err: /SyntaxError/, why: () => `Python couldn't read that line. Look for a missing bracket, quotation mark, comma, or the colon <code>:</code> at the end of a <code>for</code> line.` },
      { err: /ModuleNotFoundError: No module named '([^']+)'/, why: m => `There's no package called <code>${esc(m[1])}</code>. Check the spelling after <code>import</code>.` },
      { err: /ImportError: cannot import name '([^']+)'/, why: m => `There's nothing called <code>${esc(m[1])}</code> to import. Check the spelling: Python often suggests the right name at the end of the red line.` },
      { err: /FileNotFoundError/, why: () => `Python can't find that file. Check the name is spelled exactly right and sits inside quotation marks, for example <code>"penguins.csv"</code>.` },
      { err: /KeyError: '([^']+)'/, why: m => `There's no column called <code>${esc(m[1])}</code>. Print <code>list(penguins.columns)</code> to see the exact names.` },
      { err: /is not callable/, why: () => `You've put round brackets <code>()</code> after something that isn't a function. For example, <code>penguins.columns</code> doesn't need brackets.` },
      { err: /TypeError: (unsupported operand|can only concatenate|can't multiply)/, why: () => `You tried to do maths with text. Numbers shouldn't have quotation marks around them.` },
      { err: /AttributeError/, why: () => `That name doesn't belong to this kind of object. Check the spelling after the dot.` }
    ]
  };
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function explain(l, errText, code) {
    for (const rule of EXPLAIN[l]) {
      const m = errText.match(rule.err);
      if (!m) continue;
      if (rule.code && !rule.code.test(code)) continue;
      if (rule.when && !rule.when(m, code)) continue;
      return rule.why(m);
    }
    return null;
  }

  // ---------- Exercise boxes ----------
  const boxes = [];
  let busy = false;
  let indexNoteShown = false;

  function makeBox(holder) {
    const id = holder.dataset.ex;
    const ex = (book.exercises || {})[id];
    if (!ex) return null;
    const num = holder.dataset.num || id.replace(/\D/g, '');
    // Code and output go in the holder (right-hand column on wide screens).
    holder.innerHTML = `
      <div class="wb-pad">
        <div class="wb-code-bar">
          <p class="wb-out-label">Your code</p>
          <button type="button" class="btn plain wb-reset">Start again</button>
        </div>
        <div class="wb-editor">
          <div class="wb-gutter" aria-hidden="true"></div>
          <textarea class="wb-code" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Code for exercise ${esc(num)}" aria-describedby="wb-keys"></textarea>
        </div>
      </div>
      <div class="wb-output" hidden>
        <p class="wb-out-label">Output</p>
        <pre class="wb-out" aria-live="polite"></pre>
        <div class="wb-plots"></div>
        <p class="wb-out-note" hidden></p>
      </div>
      <div class="wb-explain" hidden></div>`;
    // Buttons, hint, answer and the Check result go with the instructions (left-hand column).
    const ctrl = document.createElement('div');
    ctrl.className = 'wb-controls';
    ctrl.innerHTML = `
      <div class="wb-btns">
        <button type="button" class="btn dark wb-run">Run</button>
        <button type="button" class="btn line wb-check">Check</button>
        <button type="button" class="btn line wb-hint-btn" aria-expanded="false">Hint</button>
        <button type="button" class="btn line wb-ans-btn" aria-expanded="false">Show answer</button>
      </div>
      <div class="wb-result" role="status" hidden></div>
      <div class="wb-hint" hidden></div>
      <div class="wb-answer" hidden>
        <p class="wb-ans-note">Try typing it in yourself. If you'd rather not, the button copies it into the box.</p>
        <pre class="code"><code></code></pre>
        <button type="button" class="btn line wb-use">Copy this answer into the box</button>
      </div>`;
    holder.parentNode.insertBefore(ctrl, holder);
    const ta = holder.querySelector('.wb-code');
    const gutter = holder.querySelector('.wb-gutter');
    const q = s => holder.querySelector(s) || ctrl.querySelector(s);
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

    function showOutput(res) {
      const lines = res.lines || [];
      const images = res.images || [];
      const out = q('.wb-out');
      out.textContent = '';
      let firstErr = null, firstWarn = null;
      // Long printouts (a whole table) bury the feedback, so show the first 30 lines only.
      const MAX_LINES = 40, KEEP_LINES = 30;
      const outCount = lines.reduce((n, l) => n + (l.type === 'out' ? String(l.text).split('\n').length : 0), 0);
      let shown = 0, hidden = 0, moreNote = null;
      const addMoreNote = () => {
        if (moreNote) return;
        moreNote = document.createElement('span');
        moreNote.className = 'o-none';
        out.appendChild(moreNote);
      };
      let follow = null;   // 'err' or 'warn': the next indented line belongs to that message
      lines.forEach(l => {
        const span = document.createElement('span');
        let t = l.text;
        if (follow && l.type === 'err' && /^\s+\S/.test(t)) {
          if (follow === 'err') firstErr += '\n' + t.trim(); else firstWarn += '\n' + t.trim();
        }
        follow = null;
        let cls = 'o-out';
        if (l.type === 'err') cls = /^(Error|Line \d+:|\w*Error)/.test(t) ? 'o-err' : (/^Warning/.test(t) ? 'o-warn' : 'o-msg');
        if (cls === 'o-err' && !firstErr) { firstErr = t; follow = 'err'; }
        if (cls === 'o-warn' && !firstWarn) { firstWarn = t; follow = 'warn'; }
        if (cls === 'o-out' && outCount > MAX_LINES) {
          const parts = String(t).split('\n');
          const room = KEEP_LINES - shown;
          if (room <= 0) { hidden += parts.length; addMoreNote(); return; }
          shown += Math.min(parts.length, room);
          if (parts.length > room) {
            hidden += parts.length - room;
            t = parts.slice(0, room).join('\n');
            span.className = cls; span.textContent = t + '\n'; out.appendChild(span);
            addMoreNote();
            return;
          }
        }
        span.className = cls;
        span.textContent = t + '\n';
        out.appendChild(span);
      });
      if (moreNote) {
        moreNote.textContent = '...and ' + hidden + ' more lines, not shown here. To see just the first few rows of a table, use '
          + (lang === 'r' ? 'head(), like head(penguins).' : '.head(), like penguins.head().') + '\n';
      }
      // Plots: only shown when the code ran without an error.
      const plots = q('.wb-plots');
      plots.textContent = '';
      const showPlots = !firstErr && images.length > 0;
      if (showPlots) {
        images.forEach((src, i) => {
          const img = document.createElement('img');
          img.src = src;
          img.alt = images.length > 1 ? 'Plot ' + (i + 1) + ' drawn by your code' : 'The plot drawn by your code';
          plots.appendChild(img);
        });
      }
      plots.hidden = !showPlots;
      out.hidden = !lines.length && showPlots;
      if (!lines.length && !showPlots) {
        const span = document.createElement('span');
        span.className = 'o-none';
        span.textContent = 'The code ran, but printed nothing.';
        out.appendChild(span);
      }
      q('.wb-output').hidden = false;
      // A one-off note the first time R prints its [1] counter.
      const note = q('.wb-out-note');
      if (lang === 'r' && !indexNoteShown && lines.some(l => l.type === 'out' && /^\s*\[1\]/.test(l.text))) {
        note.textContent = 'The [1] at the start of a line just means "first value". You can ignore it.';
        note.hidden = false;
        indexNoteShown = true;
      } else {
        note.hidden = true;
      }
      const box = q('.wb-explain');
      const problem = firstErr || firstWarn;
      const why = problem ? explain(lang, problem, ta.value) : null;
      if (why) {
        box.dataset.kind = firstErr ? 'error' : 'warning';
        box.innerHTML = '<p class="wb-out-label">' + (firstErr ? 'What this error means' : 'What this warning means') + '</p><p>' + why + '</p>';
        box.hidden = false;
      } else { box.hidden = true; box.innerHTML = ''; }
      return !!firstErr;
    }

    function showResult(text) {
      const r = q('.wb-result');
      r.dataset.ok = /^Correct/.test(text) ? 'yes' : 'no';
      r.textContent = text;
      r.hidden = false;
    }

    // Bring the newest feedback into view. The result and the output can sit in different
    // columns, so aim for whichever one reaches lowest down the page.
    function revealFeedback() {
      const parts = ['.wb-result', '.wb-output', '.wb-explain'].map(q).filter(el => el && !el.hidden);
      if (!parts.length) return;
      const lowest = parts.reduce((a, b) => (b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a));
      const r = lowest.getBoundingClientRect();
      if (r.bottom > window.innerHeight || r.top < 0) lowest.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
    }

    function verdictFor(spec, verdict, code) {
      if (/^Correct/.test(verdict)) {
        for (const [re, msg] of spec.require || []) if (!new RegExp(re).test(code)) return msg;
        return verdict;
      }
      for (const tip of spec.tips || []) {
        if (new RegExp(tip.code, 'm').test(code) && !(tip.not && new RegExp(tip.not, 'm').test(code))) return 'Not yet: ' + tip.msg;
      }
      return verdict;
    }

    async function run(withCheck) {
      if (busy) return;
      const eng = await startEngine(lang).catch(() => null);
      if (!eng || state[lang] !== 'ready') return;
      busy = true; boxes.forEach(b => b.refreshButtons());
      q('.wb-result').hidden = true;
      try {
        const spec = cur();
        if (withCheck) {
          await eng.clear(spec.clear || []);
          if (spec.before) await eng.exec(spec.before);
        }
        const hadError = showOutput(await eng.run(ta.value));
        if (withCheck) {
          let verdict = hadError
            ? 'Not yet: there is an error in your code. Read the red line in the output, fix it, then press Check again.'
            : verdictFor(spec, await eng.check(spec.check), ta.value);
          showResult(verdict);
        }
      } finally {
        busy = false; boxes.forEach(b => b.refreshButtons());
        revealFeedback();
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

    return {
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
        ctrl.querySelectorAll('.wb-run, .wb-check').forEach(b => { b.disabled = !ready || busy; });
        q('.wb-run').textContent = busy ? 'Running...' : (ready ? 'Run' : 'Waiting for ' + NAMES[lang] + '...');
      }
    };
  }

  root.querySelectorAll('.wb[data-ex]').forEach(h => { const b = makeBox(h); if (b) boxes.push(b); });
  if (toggle && !fixed) {
    toggle.hidden = false;
    toggle.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang)));
  }
  if (restartBtn) {
    restartBtn.hidden = false;
    restartBtn.addEventListener('click', async () => {
      const eng = await Promise.resolve(engines[lang]).catch(() => null);
      if (!eng || busy || state[lang] !== 'ready') return;
      busy = true; restartBtn.disabled = true; boxes.forEach(b => b.refreshButtons());
      let ok = true;
      try { await eng.reset(); } catch (e) { ok = false; } finally { busy = false; }
      indexNoteShown = false;
      setStatus(lang, 'ready', ok
        ? NAMES[lang] + ' has restarted and forgotten everything you ran. Your code is still in the boxes.'
        : NAMES[lang] + " couldn't restart. Reload the page to start fresh. Your code is still in the boxes.");
    });
  }
  setLang(lang);
}
