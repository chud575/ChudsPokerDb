/* ===========================================================================
   judgement.js — the Final judgement: every tournament the Tournament
   Overview's filters keep, reviewed as one, and a report card for your play.

   It is the single-tournament review run over many tournaments at once:
     review.js     each tournament's hands analysed (luck, money in bad,
                   starting hands) and its saved solver + X-ray scorecard
     luck.js       showdown equity and luck, cached per hand
   then merged, so the scorecard table and its lists are the same ones a
   tournament shows, over everything in range.

   The report card grades four things, each on fixed bands so one judgement
   can be held against a later one:
     Decisions       the solver score: its top play, or one it makes 25%+
     Blunders        plays the solver makes under 5% of the time, per 100
                     graded decisions
     X-ray           your equity against the hands they held, where they showed
     Hand selection  of the starting hands you played that the EV table rates,
                     the share that were below their fair share
   The overall grade is their weighted average (45 / 20 / 20 / 15).  A part
   with fewer than 30 decisions or hands behind it is left out and the rest
   re-weighted.  Luck and money are reported beside the grade, never in it:
   the grade is about the decisions, not how the cards fell.
   =========================================================================== */
(function (global) {
  'use strict';
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const pc = v => Math.round(v * 100) + '%';
  const sgn = v0 => { const d = Math.abs(v0) >= 100 ? 0 : 1, v = +v0.toFixed(d) || 0; return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d); };
  const cls = v => v > 0 ? 'up' : v < 0 ? 'dn' : '';
  const GAME_KEY = 'psreplayer.judgeGame';
  const MIN = 30;          // decisions or hands behind a part of the grade
  const LIST_MAX = 150;    // longest decision list drawn

  /* ---------- the bands ---------- */
  const LETTERS = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'F'];
  const GPA = [4, 3.7, 3.3, 3, 2.7, 2.3, 2, 1.7, 1.3, 1, 0];
  const BANDS = {
    // higher is better: the floor of A, A-, … D
    score: [90, 87, 84, 80, 77, 74, 70, 67, 64, 60],
    // lower is better: the ceiling of A, A-, … D
    blunder: [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8],
    loose: [5, 8, 11, 14, 17, 20, 25, 30, 35, 40],
  };
  const higher = (v, b) => { const i = b.findIndex(c => v >= c); return i < 0 ? 10 : i; };
  const lower = (v, b) => { const i = b.findIndex(c => v <= c); return i < 0 ? 10 : i; };
  const letterOf = gpa => { let best = 0; GPA.forEach((g, i) => { if (Math.abs(g - gpa) < Math.abs(GPA[best] - gpa)) best = i; }); return best; };
  const WORDS = [
    'Excellent. You play close to the solver and almost never give a pot away.',
    'Excellent, with a couple of small habits to tidy up.',
    'Very good. Mostly right, and the mistakes are small ones.',
    'Solid. Most decisions are right; a few repeatable leaks cost you.',
    'Solid, but the leaks below come up often enough to matter.',
    'Above average, held back by the leaks below.',
    'Average. About one decision in four parts from the solver, and the leaks below are where the chips go.',
    'Below average. Too many decisions part from the solver.',
    'Leaky. Fix the first leak below before anything else.',
    'Leaky. A lot of decisions part from the solver, some of them badly.',
    'A long way from the solver. Start with the first leak below.',
  ];

  let gen = 0, stopping = false, busy = false;
  const byTid = new WeakMap();      // library → { tid: hands }

  function groupOf(lib) {
    let m = byTid.get(lib);
    if (m) return m;
    m = {};
    for (const h of lib.hands) if (h.tourney) (m[h.tourney] = m[h.tourney] || []).push(h);
    byTid.set(lib, m);
    return m;
  }
  const heroOf = (hs, want) => {
    const n = {};
    hs.forEach(h => { if (h.hero) n[h.hero] = (n[h.hero] || 0) + 1; });
    return n[want] ? want : Object.keys(n).sort((a, b) => n[b] - n[a])[0] || want;
  };
  const day = ms => { const d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate() + '/' + String(d.getFullYear()).slice(2); };

  /* every tournament in range, read and analysed: [{ t, who, hs, R, res, saved }] */
  async function collect(tourneys, acct, game, onProgress, g0) {
    const lib = await PSHome.library(), by = groupOf(lib), C = PSReview.core;
    const out = [], games = {};
    for (let k = 0; k < tourneys.length; k++) {
      if (g0 !== gen) return null;
      const t = tourneys[k];
      let hs = by[t.id] || [];
      hs.forEach(h => { games[h.game.label] = (games[h.game.label] || 0) + 1; });
      if (game) hs = hs.filter(h => h.game.label === game);
      if (!hs.length) continue;
      if (onProgress) onProgress(k + 1, tourneys.length);
      const who = heroOf(hs, t.hero || acct);
      if (global.PSEV) await Promise.all([...new Set(hs.map(h => h.game.key))].filter(g => PSEV.has(g)).map(g => PSEV.load(g)));
      const res = await PSLuck.forHands(hs, who);
      const R = PSReview.analyze(hs, who, res);
      if (!R.rows.length) continue;
      R.rows.forEach(r => { r.tid = t.id; r.who = who; r.label = day(r.h.dateObj || t.start) + ' #' + r.i; });
      out.push({ t: t, who: who, hs: hs, R: R, res: res, saved: await C.loadScore(t.id) });
      await new Promise(ok => setTimeout(ok, 0));
    }
    out.games = games;
    return out;
  }

  /* the graded decisions of everything in range */
  function decisions(set) {
    const ds = [];
    let hands = 0, left = 0;
    set.forEach(x => PSReview.core.gradable(x.R).forEach(r => {
      hands++;
      const e = x.saved.hands[r.id];
      if (!e || !e.d) { left++; return; }
      if (e.d.some(d => d.why === PSReview.core.SOLVER_GONE)) left++;
      e.d.forEach(d => ds.push(Object.assign({}, d, { id: r.id, tid: x.t.id, game: d.game || r.game, _r: r })));
    }));
    return { ds: ds, hands: hands, left: left };
  }

  /* where the misses go: too passive, too aggressive, folding, calling down */
  const KIND = {
    passive: ['Too passive', 'checked or called where the solver bets or raises'],
    aggressive: ['Too aggressive', 'bet or raised where the solver checks or calls'],
    fold: ['Folding too much', 'folded where the solver plays on'],
    stay: ['Calling too much', 'played on where the solver folds'],
    draw: ['Drawing', 'drew a different number of cards from the solver'],
    other: ['Other', 'other differences'],
  };
  function kindOf(d) {
    const N = PSSolver.norm, a = N(String(d.you || '').split(' ')[0]), b = N(String(d.solver || '').split(' ')[0]);
    const c = x => x === 'check' || x === 'call' ? 'passive' : x;
    if (/draw|stand|pat|throw|keep/i.test(d.you || '')) return 'draw';
    if (a === 'fold' && b !== 'fold') return 'fold';
    if (a !== 'fold' && b === 'fold') return 'stay';
    if (c(a) === 'passive' && b === 'aggressive') return 'passive';
    if (a === 'aggressive' && c(b) === 'passive') return 'aggressive';
    return 'other';
  }

  /* ---------- the page ---------- */
  async function render(box, opts) {
    const g0 = ++gen;
    box.innerHTML = '';
    const acct = opts.acct, tourneys = opts.tourneys;
    let game = '';
    try { game = localStorage.getItem(GAME_KEY) || ''; } catch (e) { }
    if (!tourneys.length) {
      box.appendChild(el('div', 'empty', opts.matched
        ? 'None of the ' + opts.matched + ' tournaments these filters keep has its hand histories imported, so there is nothing to judge yet.'
        : 'No tournaments match these filters.'));
      missingBox(box, opts, true);
      return;
    }
    const wait = el('div', 'dim trNote', 'reading the hands…');
    box.appendChild(wait);
    let set = await collect(tourneys, acct, game, (k, n) => { wait.textContent = 'reading tournament ' + k + ' of ' + n + '…'; }, g0);
    if (!set || g0 !== gen) return;
    // a remembered hand game that is not in this range any more
    if (game && !set.length && !set.games[game]) {
      game = ''; try { localStorage.removeItem(GAME_KEY); } catch (e) { }
      set = await collect(tourneys, acct, '', null, g0);
      if (!set || g0 !== gen) return;
    }
    wait.remove();

    // the hand-level game: one game out of mixed tournaments too
    const bar = el('div', 'fltBar jdBar');
    const w = el('label', 'fld'); w.appendChild(el('span', null, 'Hands of'));
    const sel = document.createElement('select');
    sel.appendChild(new Option('every game', ''));
    Object.keys(set.games).sort((a, b) => set.games[b] - set.games[a]).forEach(g => sel.appendChild(new Option(g + ' (' + set.games[g] + ' hands)', g)));
    sel.value = game;
    sel.onchange = () => { try { localStorage.setItem(GAME_KEY, sel.value); } catch (e) { } render(box, opts); };
    w.appendChild(sel); bar.appendChild(w);
    bar.appendChild(el('span', 'dim', 'counts only the hands of one game, mixed tournaments included'));
    box.appendChild(bar);

    if (!set.length) { box.appendChild(el('div', 'empty', 'No ' + game + ' hands of yours in these tournaments.')); return; }
    draw(box, set, opts, game);
  }

  /* the tournaments the filters keep whose hands were never imported: results only, nothing to grade */
  function missingBox(box, opts, open) {
    const ms = opts.missing || [];
    if (!ms.length) return;
    const d = document.createElement('details');
    d.className = 'jdMissing'; d.open = !!open;
    d.appendChild(el('summary', null, ms.length + ' more tournament' + (ms.length === 1 ? '' : 's') + ' match' + (ms.length === 1 ? 'es' : '') +
      ' these filters, but ' + (ms.length === 1 ? 'its hand histories aren\'t' : 'their hand histories aren\'t') + ' imported, so ' +
      (ms.length === 1 ? 'it is' : 'they are') + ' left out of the judgement'));
    d.appendChild(el('div', 'dim', 'Only the results were imported (place and money). Import their hand history files (Library → Import files, or Import a folder) and they will be judged too.'));
    const ul = el('div', 'jdMissList');
    ms.forEach(t => {
      const r = el('div', 'jdMissRow');
      r.appendChild(el('span', 'dim', t.start ? day(t.start) : ''));
      r.appendChild(el('b', null, t.event || ('#' + t.id)));
      r.appendChild(el('span', 'dim', [t.place, t.entries ? t.entries + ' entries' : ''].filter(Boolean).join(' · ')));
      r.title = 'Open this tournament';
      r.onclick = () => PSTourneys.open(t.id);
      ul.appendChild(r);
    });
    d.appendChild(ul);
    box.appendChild(d);
  }

  function draw(box, set, opts, game) {
    const C = PSReview.core;
    const first = Math.min(...set.map(x => x.t.start)), last = Math.max(...set.map(x => x.t.start));
    const rows = [].concat(...set.map(x => x.R.rows));
    const D = decisions(set), ds = D.ds;
    const s = C.count(ds.map(d => d.grade), ds), xr = C.count(ds.map(d => d.x ? d.x.grade : 'none'));
    const recs = [].concat(...set.map(x => x.res.recs));
    const L = PSLuck.summarize(recs);
    const net = rows.reduce((a, r) => a + r.net, 0);
    const quiet = set.reduce((a, x) => a + x.res.netQuiet, 0), shown = set.reduce((a, x) => a + x.res.netShown, 0);
    const per100 = v => rows.length ? v / rows.length * 100 : 0;

    box.appendChild(el('div', 'dim trNote', set.length + ' tournament' + (set.length === 1 ? '' : 's') + ', ' + rows.length.toLocaleString() + ' hands' +
      (game ? ' of ' + game : '') + ', ' + day(first) + ' – ' + day(last) +
      '.'));
    // tournaments with hands, but none of the chosen hand game
    const noGame = opts.tourneys.length - set.length;
    if (game && noGame > 0) box.appendChild(el('div', 'dim trNote', noGame + ' more tournament' + (noGame === 1 ? '' : 's') + ' in range ' +
      (noGame === 1 ? 'has' : 'have') + ' hand histories but no ' + game + ' hands of yours.'));
    missingBox(box, opts, false);

    // ---- grading still to do
    if (D.left) {
      const g = el('div', 'jdGrade');
      const n = set.filter(x => C.todoOf(x.R, x.saved, false).length).length;
      g.appendChild(el('span', 'warnNote', D.left.toLocaleString() + ' of ' + D.hands.toLocaleString() + ' hands have no solver grade yet (in ' + n + ' tournament' + (n === 1 ? '' : 's') + '). The judgement below counts only the graded ones.'));
      const go = el('button', 'btn primary', 'Grade the rest');
      go.title = 'Ask the solver about every ungraded hand in range, one at a time. Each hand is saved as it finishes, so you can stop and pick up later.';
      go.onclick = () => gradeRest(box, set, opts, go);
      g.appendChild(go);
      box.appendChild(g);
    }

    // ---- the report card
    const parts = [];
    const add = (key, name, w, n, idx, measure, why) => parts.push({ key, name, w, n, idx, measure, why });
    if (s.graded >= MIN) add('dec', 'Decisions', 45, s.graded, higher(100 * s.correct / s.graded, BANDS.score),
      pc(s.correct / s.graded) + ' agree with the solver', s.graded.toLocaleString() + ' graded decisions; correct is its top play or one it makes 25%+ of the time');
    if (s.graded >= MIN) {
      const b = 100 * s.blunder / s.graded;
      add('blu', 'Blunders', 20, s.graded, lower(b, BANDS.blunder), s.blunder + ' · ' + b.toFixed(1) + ' per 100 decisions',
        'plays the solver itself makes under 5% of the time');
    }
    if (xr.graded >= MIN) add('xr', 'X-ray', 20, xr.graded, higher(100 * xr.correct / xr.graded, BANDS.score),
      pc(xr.correct / xr.graded) + ' right against their cards', xr.graded.toLocaleString() + ' decisions where everyone still in showed; equity against their actual hands');
    const rated = rows.filter(r => r.eq != null && r.played), loose = rated.filter(r => r.eq < r.fair - 0.03);
    if (rated.length >= MIN) add('hs', 'Hand selection', 15, rated.length, lower(100 * loose.length / rated.length, BANDS.loose),
      pc(loose.length / rated.length) + ' of hands played were below fair share',
      loose.length + ' of ' + rated.length + ' starting hands you played that the EV table rates (' + sgn(loose.reduce((a, r) => a + r.net, 0)) + ' BB between them)');
    const W = parts.reduce((a, p) => a + p.w, 0);
    const overall = parts.some(p => p.key === 'dec') ? letterOf(parts.reduce((a, p) => a + GPA[p.idx] * p.w, 0) / W) : null;

    // ---- leaks
    const bad = ds.filter(d => d.grade === 'incorrect');
    const kinds = {};
    bad.forEach(d => { const k = kindOf(d); const o = kinds[k] || (kinds[k] = { n: 0, blunders: 0, cells: {} }); o.n++; if (C.isBlunder(d)) o.blunders++; const c = d.game + ' · ' + d.street.replace(/ Street.*/, ''); o.cells[c] = (o.cells[c] || 0) + 1; });
    const kl = Object.keys(kinds).filter(k => k !== 'other').sort((a, b) => kinds[b].n + 2 * kinds[b].blunders - kinds[a].n - 2 * kinds[a].blunders);
    const cells = {}, multi = new Set(ds.map(d => d.game)).size > 1;
    ds.filter(d => d.grade !== 'none').forEach(d => { const k = multi ? d.game + ' · ' + d.street.replace(/ Street.*/, '') : d.street; (cells[k] = cells[k] || []).push(d); });
    const cellScore = Object.keys(cells).filter(k => cells[k].length >= 20).map(k => {
      const c = C.count(cells[k].map(d => d.grade), cells[k]);
      return { k: k, n: c.graded, score: c.correct / c.graded, blunders: c.blunder };
    }).sort((a, b) => a.score - b.score);
    const avg = s.graded ? s.correct / s.graded : 0;

    // ---- the verdict
    const v = el('div', 'jdVerdict');
    const big = el('div', 'jdLetter g' + (overall == null ? 'x' : LETTERS[overall][0]), overall == null ? '?' : LETTERS[overall]);
    v.appendChild(big);
    const vt = el('div', 'jdText');
    vt.appendChild(el('div', 'jdHead', 'Final judgement'));
    if (overall == null) vt.appendChild(el('p', null, 'Not enough graded decisions to judge yet: ' + s.graded + ' of the ' + MIN + ' needed. Grade the hands above first.'));
    else {
      vt.appendChild(el('p', 'jdLine', WORDS[overall]));
      const fix = kl[0] && kinds[kl[0]];
      const facts = [];
      if (fix) {
        const where = Object.keys(fix.cells).sort((a, b) => fix.cells[b] - fix.cells[a])[0];
        facts.push('Fix first: ' + KIND[kl[0]][0].toLowerCase() + '. You ' + KIND[kl[0]][1] + ' ' + fix.n + ' time' + (fix.n === 1 ? '' : 's') +
          (fix.blunders ? ' (' + fix.blunders + ' of them blunders)' : '') + ', most often in ' + where + '.');
      }
      const best = cellScore.length > 1 ? cellScore[cellScore.length - 1] : null;
      if (best && best.score > avg) facts.push('Strongest: ' + best.k + ', ' + pc(best.score) + ' over ' + best.n + ' decisions.');
      if (L.n) {
        const lk = Math.abs(L.luck) <= Math.max(0.5, L.sd / 2) ? 'Luck was about even (' + sgn(L.luck) + ' BB)'
          : L.luck > 0 ? 'The cards ran ' + sgn(L.luck) + ' BB above your equity' : 'The cards ran ' + sgn(L.luck) + ' BB below your equity';
        facts.push(lk + ' over ' + L.n + ' measured showdowns, so with luck taken out you made ' + sgn(per100(net - L.luck)) + ' BB per 100 hands (' + sgn(per100(net)) + ' as dealt). The grade leaves luck out.');
      }
      facts.forEach(f => vt.appendChild(el('p', null, f)));
    }
    v.appendChild(vt);
    box.appendChild(v);

    // ---- training: these hands dealt again, a decision at a time
    if (global.PSTrain) {
      const tb = el('div', 'jdTrain');
      const go = el('button', 'btn primary', '🎯 Start training');
      go.title = 'Play these hands again, decision by decision, graded by the solver';
      tb.appendChild(go);
      tb.appendChild(el('span', 'dim', 'Play these hands again, a decision at a time, or drill your mistakes and blunders spot by spot.'));
      go.onclick = () => PSTrain.setup(tb, { set: set, ds: ds, kindOf: kindOf, KIND: KIND, home: 'judge' });
      box.appendChild(tb);
    }

    if (parts.length) {
      const t = el('table', 'tbl stats jdCard');
      const hr = t.createTHead().insertRow();
      ['', 'Grade', 'Measured', 'Weight', 'Behind it'].forEach(x => { const th = document.createElement('th'); th.textContent = x; hr.appendChild(th); });
      parts.forEach(p => {
        const r = t.insertRow();
        r.insertCell().textContent = p.name;
        const g = r.insertCell(); g.appendChild(el('span', 'jdChip g' + LETTERS[p.idx][0], LETTERS[p.idx]));
        r.insertCell().textContent = p.measure;
        r.insertCell().textContent = Math.round(100 * p.w / W) + '%';
        const why = r.insertCell(); why.className = 'dim'; why.textContent = p.why;
      });
      box.appendChild(t);
      const missing = [['dec', 'Decisions'], ['xr', 'X-ray'], ['hs', 'Hand selection']].filter(m => !parts.some(p => p.key === m[0]));
      if (missing.length) box.appendChild(el('div', 'dim trNote', missing.map(m => m[1]).join(' and ') + ': fewer than ' + MIN + ' behind ' + (missing.length === 1 ? 'it' : 'them') + ', so left out of the grade.'));
    }

    // ---- leaks and strengths, in detail
    if (kl.length || cellScore.length) {
      const lk = el('div', 'shNotes lkIns jdLeaks');
      lk.appendChild(el('h4', 'sec', 'Where the decisions go wrong'));
      kl.forEach(k => {
        const o = kinds[k], where = Object.keys(o.cells).sort((a, b) => o.cells[b] - o.cells[a]).slice(0, 2).map(c => c + ' ×' + o.cells[c]).join(', ');
        lk.appendChild(el('p', null, KIND[k][0] + ', ' + KIND[k][1] + ': ' + o.n + ' (' + pc(o.n / bad.length) + ' of your misses)' + (o.blunders ? ', ' + o.blunders + ' blunder' + (o.blunders === 1 ? '' : 's') : '') + '. Mostly ' + where + '.'));
      });
      // blunders game by game: a solver that seldom mixes makes nearly every miss a blunder
      const bg = {};
      ds.filter(d => d.grade !== 'none').forEach(d => { const o = bg[d.game] || (bg[d.game] = { n: 0, miss: 0, bl: 0 }); o.n++; if (d.grade === 'incorrect') o.miss++; if (C.isBlunder(d)) o.bl++; });
      const gl = Object.keys(bg).filter(g => bg[g].bl).sort((x, y) => bg[y].bl - bg[x].bl);
      if (gl.length) {
        lk.appendChild(el('p', null, 'Blunders by game: ' + gl.map(g => g + ' ' + bg[g].bl + ' in ' + bg[g].n + ' decisions').join(' · ') + '.'));
        const pure = gl.filter(g => bg[g].miss >= 5 && bg[g].bl >= 0.8 * bg[g].miss);
        if (pure.length) lk.appendChild(el('p', 'dim', pure.join(' and ') + ': the solver there nearly always names one play outright (100% / 0%), so almost every miss counts as a blunder (' +
          pure.map(g => bg[g].bl + ' of ' + bg[g].miss).join(', ') + '). Read ' + (pure.length === 1 ? 'that game’s' : 'those games’') + ' blunders as plain mistakes.'));
      }
      const weak = cellScore.filter(c => c.score < avg - 0.03).slice(0, 3), strong = cellScore.filter(c => c.score > avg + 0.03).slice(-2).reverse();
      if (weak.length) lk.appendChild(el('p', null, 'Weakest spots (20+ decisions): ' + weak.map(c => c.k + ' ' + pc(c.score) + ' of ' + c.n).join(' · ') + '.'));
      if (strong.length) lk.appendChild(el('p', null, 'Strongest: ' + strong.map(c => c.k + ' ' + pc(c.score) + ' of ' + c.n).join(' · ') + '.'));
      box.appendChild(lk);
    }

    // ---- how it went: luck, money, starting hands — beside the grade, not in it
    box.appendChild(el('h4', 'sec', 'How it went'));
    const k = el('div', 'trKpis');
    const kpi = (label, val, c, tip) => { const d = el('div', 'kpi ' + (c || '')); d.appendChild(el('b', null, val)); d.appendChild(el('small', null, label)); if (tip) d.title = tip; k.appendChild(d); };
    kpi('result, BB', sgn(net), cls(net));
    kpi('BB per 100 hands', sgn(per100(net)), cls(net));
    if (L.n) {
      kpi('luck, BB', sgn(L.luck), cls(L.luck), 'What you won at showdown minus what your equity was worth, over ' + L.n + ' measured showdowns');
      kpi('luck-adjusted, BB/100', sgn(per100(net - L.luck)), cls(net - L.luck), 'Your result with the luck taken out');
    }
    kpi('without showdown, BB', sgn(quiet), cls(quiet));
    kpi('at showdown, BB', sgn(shown), cls(shown));
    const mc = set.reduce((a, x) => a + x.R.mistakeCost, 0), vg = set.reduce((a, x) => a + x.R.valueGain, 0);
    if (L.n) kpi('money in bad · value bets, BB', sgn(-mc) + ' · ' + sgn(vg), '', 'Hindsight against the hands they held: chips that went in behind with cards to come, and chips earned betting ahead');
    if (L.ai.n) kpi('all-ins · as favourite', L.ai.n + ' · ' + L.ai.fav);
    if (L.n) kpi('bad beats · your suckouts', L.rv.beat + ' · ' + L.rv.lucky);
    const played = rows.filter(r => r.played).length;
    kpi('hands played', pc(played / rows.length), '', 'Hands where you put money in by choice');
    const strong = rows.filter(r => r.eq != null && r.eq >= r.fair + 0.1);
    if (strong.length) kpi('strong starts played', strong.filter(r => r.played).length + ' of ' + strong.length, '', 'Starting hands the EV table rates well above their fair share');
    box.appendChild(k);
    // money, when the Tournament History summaries are there and every game counts
    if (!game && opts.money) {
      const a = opts.money;
      box.appendChild(el('div', 'dim trNote', 'Money, from the tournament histories: ' + a.entries + ' entries, cashed ' + a.cashes + ' (' + (a.itm || 0).toFixed(0) + '%), net ' +
        PSTSum.money(a.net, a.cur) + (a.roi == null ? '' : ', ROI ' + a.roi.toFixed(0) + '%') + '. One stretch of results says little on its own; the grade above is the part you control.'));
    }

    // ---- tournament by tournament
    const det = el('details', 'rvBad jdTours');
    det.appendChild(el('summary', null, 'Tournament by tournament (' + set.length + ')'));
    const tt = el('table', 'tbl stats');
    const th = tt.createTHead().insertRow();
    ['Date', 'Event', 'Hands', 'Result, BB', 'Luck, BB', 'Solver', 'Blunders', 'X-ray', 'Graded'].forEach(x => { const c = document.createElement('th'); c.textContent = x; th.appendChild(c); });
    const tb = tt.createTBody();
    set.slice().sort((a, b) => b.t.start - a.t.start).forEach(x => {
      const d1 = decisions([x]), c1 = C.count(d1.ds.map(d => d.grade), d1.ds), x1 = C.count(d1.ds.map(d => d.x ? d.x.grade : 'none'));
      const n1 = x.R.rows.reduce((a, r) => a + r.net, 0), l1 = PSLuck.summarize(x.res.recs).luck;
      const r = tb.insertRow();
      [day(x.t.start), x.t.event, x.R.rows.length, sgn(n1), sgn(l1), c1.graded ? pc(c1.correct / c1.graded) : '—', c1.blunder || '·',
        x1.graded ? pc(x1.correct / x1.graded) : '—', d1.hands ? pc((d1.hands - d1.left) / d1.hands) : '—']
        .forEach((val, i) => { const c = r.insertCell(); c.textContent = val; if (i === 3) c.className = cls(n1); if (i === 6 && c1.blunder) c.className = 'blunderN'; });
      r.style.cursor = 'pointer'; r.title = 'Open this tournament';
      r.onclick = () => PSTourneys.open(x.t.id);
    });
    det.appendChild(global.PSTourneys && PSTourneys.sortable ? PSTourneys.sortable(tt) : tt);
    box.appendChild(det);

    // ---- the scorecard: the same one a tournament shows, over all of them
    if (D.hands) {
      box.appendChild(el('h4', 'sec', 'Scorecard — solver and X-ray, every tournament in range'));
      const sc = el('div');
      box.appendChild(sc);
      const merged = { fmt: 2, at: 0, hands: {} };
      set.forEach(x => Object.assign(merged.hands, x.saved.hands));
      C.renderScore(sc, merged, { who: opts.acct, rows: rows }, null, { home: 'judge', max: LIST_MAX });
    }

    // ---- how the grade is worked out
    const how = el('details', 'rvBad jdHow');
    how.appendChild(el('summary', null, 'How the grade is worked out'));
    const hw = el('div', 'shNotes');
    [
      'Four parts, weighted 45 / 20 / 20 / 15: Decisions (the solver score), Blunders (plays it makes under 5% of the time, per 100 graded decisions), X-ray (equity against the hands they held, where everyone still in showed) and Hand selection (of the starting hands you played that the HORSE+ EV table rates, the share below their fair share by more than 3 points).',
      'Bands: Decisions and X-ray A 90%+, A− 87, B+ 84, B 80, B− 77, C+ 74, C 70, C− 67, D+ 64, D 60, F below. Blunders per 100: A up to 0.5, A− 1, B+ 1.5, B 2, B− 2.5, C+ 3, C 4, C− 5, D+ 6, D 8, F more. Hand selection below fair share: A up to 5%, A− 8, B+ 11, B 14, B− 17, C+ 20, C 25, C− 30, D+ 35, D 40, F more.',
      'The bands are fixed, so a judgement over one stretch can be held against another. A part with fewer than ' + MIN + ' decisions or hands behind it is left out and the others re-weighted; with no Decisions part there is no grade.',
      'Luck, money won and the results of hands are shown beside the grade and never counted in it. A good decision that lost is still a good decision.',
      'Neither the solver nor X-ray knows stack depth, payouts or bounties, so short-stack and bubble play is graded as if chips were cash.',
    ].forEach(x => hw.appendChild(el('p', null, x)));
    how.appendChild(hw);
    box.appendChild(how);
  }

  /* ---------- grading what is missing, every tournament in range ---------- */
  async function gradeRest(box, set, opts, btn) {
    if (busy) return;
    busy = true; stopping = false;
    const C = PSReview.core;
    const todo = set.filter(x => C.todoOf(x.R, x.saved, false).length);
    const hands = todo.reduce((a, x) => a + C.todoOf(x.R, x.saved, false).length, 0);
    const holder = btn.parentNode;
    btn.remove();
    const msg = el('span', 'dim', 'asking the solver…');
    const stop = el('button', 'btn', 'Stop');
    stop.onclick = () => { stopping = true; stop.disabled = true; stop.textContent = 'stopping after this hand…'; };
    holder.appendChild(msg); holder.appendChild(stop);
    let solverUp = true;
    if (todo.some(x => C.todoOf(x.R, x.saved, false).some(r => C.wantsSolver(r, x.saved, false)))) {
      const p = await PSSolver.ping();
      if (!p.ok) { solverUp = false; holder.appendChild(el('div', 'dim', C.DOWN(p.why))); }
    }
    let done = 0;
    for (const x of todo) {
      if (stopping) break;
      await C.gradeTourney(x.R, x.t.id, x.saved, false, solverUp,
        () => { done++; msg.textContent = 'grading… hand ' + done + ' of ' + hands + ' · each hand is saved as it finishes'; },
        () => stopping);
    }
    busy = false;
    if (box.isConnected) render(box, opts);
  }

  global.PSJudge = { render, BANDS, LETTERS };
})(window);
