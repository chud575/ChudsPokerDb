/* ===========================================================================
   trainer.js — Training: your own hands dealt again, one decision at a time.

   Started from the Final judgement page, over the hands its filters keep.
   The replayer deals each hand again and stops every time it was your turn
   (whole hands), or goes straight to one decision (the spot drills).  What
   is still to come is hidden: later actions, the cards nobody has shown yet,
   the equity, the grades.  You pick a play, the solver grades it the way the
   scorecard does (its top play, or one it makes 25%+ of the time, counts as
   right; one it makes under 5% is a blunder), and the hand plays on as it
   really went.  The X-ray grade judges the same play against the cards they
   actually held, where they were shown.

   Where the grade comes from, per decision:
     · the saved scorecard grade's solver answer, when the hand was graded
       heads-up (fast, and the same answer the scorecard used);
     · otherwise the solver, asked live — one spot at a time, the next hand
       asked for while you play this one;
     · if the solver is out of reach, the X-ray grade alone, or no grade.

   At the end: a score with the judgement's own bands, set against how you
   played the same decisions at the table, and the misses to drill again.
   Every session is kept (meta 'psTrain.history') so the next one can be set
   against it.
   =========================================================================== */
(function (global) {
  'use strict';
  const $ = s => document.querySelector(s);
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const pc = v => Math.round(v * 100) + '%';
  const HIST = 'psTrain.history';
  const SPEED = 650;              // ms per action while the hand plays to your next decision
  const CAP = 4;                  // bets a limit round allows

  let S = null;                   // the session running now

  /* ---------- small things ---------- */
  const N = v => PSSolver.norm(v);
  const klass = v => { const k = N(v); return k === 'fold' ? 'fold' : k === 'aggressive' ? 'aggressive' : 'passive'; };
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const num = v => (+v || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const streetOf = d => String(d.street || '').replace(/ Street.*/, '');
  const BLUNDER = 0.05;
  const play = a => String(a || '').replace(/^bring(-?in)?$/i, 'bring in');
  const isBlunder = g => g && g.grade === 'incorrect' && g.p != null && g.p < BLUNDER;
  function cardEl(code, extra) {
    const s = code[1], r = code[0] === 'T' ? '10' : code[0];
    const d = el('span', 'trCard ' + (s === 's' ? 's2' : s) + (extra ? ' ' + extra : ''));
    d.appendChild(el('b', null, r));
    d.appendChild(el('i', null, { s: '♠', h: '♥', d: '♦', c: '♣' }[s] || ''));
    return d;
  }
  async function history() {
    try { const h = await PSDB.getMeta(HIST); return Array.isArray(h) ? h : []; } catch (e) { return []; }
  }

  /* =====================================================================
     the setup panel, on the Final judgement page
     ===================================================================== */
  const MODES = [
    ['hands', 'Whole hands — every hand in range', 'Each hand dealt again from the start; you make every decision you made at the table.'],
    ['handsBad', 'Whole hands — the ones where you went wrong', 'Only the hands with at least one decision the solver graded wrong.'],
    ['blunders', 'Your blunders, spot by spot', 'Straight to each decision where you made a play the solver almost never makes.'],
    ['mistakes', 'Your mistakes, spot by spot', 'Straight to each decision the solver graded wrong.'],
    ['leak', 'Your biggest leak', ''],
  ];

  /* opts: { set, ds, kindOf, KIND, home }  — the judgement's tournaments and graded decisions */
  async function setup(box, opts) {
    const C = PSReview.core;
    box.innerHTML = '';
    const hands = [];
    opts.set.forEach(x => C.gradable(x.R).forEach(r => {
      if (!PSSolver.limitOnly(r.h.game.betting)) hands.push({ r: r, tid: x.t.id, who: r.who || x.who, saved: x.saved.hands[r.id] });
    }));
    const ds = opts.ds.filter(d => d.ei != null && d._r && !PSSolver.limitOnly(d._r.h.game.betting));
    const bad = ds.filter(d => d.grade === 'incorrect');
    const badIds = new Set(bad.map(d => d.id));
    // the biggest leak, the way the verdict names it
    const kinds = {};
    bad.forEach(d => { const k = opts.kindOf(d); if (k === 'other') return; (kinds[k] = kinds[k] || []).push(d); });
    const top = Object.keys(kinds).sort((a, b) => score(kinds[b]) - score(kinds[a]))[0];
    function score(l) { return l.length + 2 * l.filter(d => C.isBlunder(d)).length; }

    const pools = {
      hands: hands,
      handsBad: hands.filter(x => badIds.has(x.r.id)),
      blunders: bad.filter(d => C.isBlunder(d)),
      mistakes: bad,
      leak: top ? kinds[top] : [],
    };
    const unit = m => m === 'hands' || m === 'handsBad' ? 'hand' : 'spot';

    const wrap = el('div', 'trSetup');
    wrap.appendChild(el('h4', 'sec', '🎯 Train on these hands'));
    wrap.appendChild(el('p', 'dim', 'The replayer deals your hands again and stops at your decisions. Later actions and unshown cards stay hidden. ' +
      'You pick a play, the solver grades it, and the hand plays on as it really went. At the end you get a score, set against how you played the same decisions at the table.'));
    const list = el('div', 'trModes');
    let pick = null;
    MODES.forEach(([k, name, why]) => {
      const n = pools[k].length;
      const lab = el('label', 'trMode' + (n ? '' : ' off'));
      const rb = document.createElement('input'); rb.type = 'radio'; rb.name = 'trMode'; rb.value = k; rb.disabled = !n;
      if (n && !pick) { rb.checked = true; pick = k; }
      rb.onchange = () => { pick = k; sync(); };
      lab.appendChild(rb);
      const t = el('span');
      const title = k === 'leak' ? (top ? 'Your biggest leak: ' + opts.KIND[top][0].toLowerCase() : 'Your biggest leak') : name;
      t.appendChild(el('b', null, title));
      t.appendChild(el('span', 'dim', ' · ' + n + ' ' + unit(k) + (n === 1 ? '' : 's')));
      const w = k === 'leak' ? (top ? 'Each spot where you ' + opts.KIND[top][1] + '.' : 'No repeated leak among your graded mistakes.') : why;
      t.appendChild(el('div', 'dim', w));
      lab.appendChild(t);
      list.appendChild(lab);
    });
    wrap.appendChild(list);
    // the spot drills need grades; say how much is not graded yet
    const ungraded = hands.filter(x => C.needs(x.saved) === 'solver').length;
    if (ungraded) wrap.appendChild(el('div', 'dim trNote', ungraded + ' of ' + hands.length + ' hands have no solver grade yet, so they can only come up as whole hands. Grade the rest above to drill their mistakes too.'));

    const row = el('div', 'trOpts');
    const howMany = document.createElement('select');
    [['10', '10'], ['25', '25'], ['50', '50'], ['0', 'all']].forEach(([v, t]) => howMany.appendChild(new Option(t, v)));
    howMany.value = '25';
    const order = document.createElement('select');
    order.appendChild(new Option('random order', 'random'));
    order.appendChild(new Option('oldest first', 'date'));
    const fl = (lab, c) => { const w = el('label', 'fld'); w.appendChild(el('span', null, lab)); w.appendChild(c); return w; };
    const nLab = fl('How many', howMany);
    row.appendChild(nLab);
    row.appendChild(fl('Order', order));
    const mixW = el('label', 'chk trMix');
    const mix = document.createElement('input'); mix.type = 'checkbox'; mix.checked = true;
    mixW.appendChild(mix);
    mixW.appendChild(document.createTextNode(' mix in as many spots you got right'));
    mixW.title = 'Adds as many decisions you got right, from the same game and street, so the answer is not always "the other play".';
    row.appendChild(mixW);
    const go = el('button', 'btn primary', '▶ Start training');
    row.appendChild(go);
    wrap.appendChild(row);
    const sync = () => {
      mixW.style.display = pick && unit(pick) === 'spot' ? '' : 'none';
      nLab.firstChild.textContent = 'How many ' + (pick ? unit(pick) : 'hand') + 's';
      go.disabled = !pick;
    };
    sync();
    go.onclick = () => {
      if (!pick) return;
      const items = build(pick, pools, ds, { n: +howMany.value, order: order.value, mix: mix.checked });
      start(items, { mode: pick, title: pick === 'leak' && top ? 'Leak: ' + opts.KIND[top][0].toLowerCase() : MODES.find(m => m[0] === pick)[1], home: opts.home });
    };

    // the last sessions
    const past = (await history()).slice(-5).reverse();
    if (past.length) {
      const h = el('div', 'trPast');
      h.appendChild(el('div', 'dim', 'Last sessions'));
      past.forEach(p => h.appendChild(el('div', null, new Date(p.at).toLocaleDateString() + ' · ' + p.title + ' · ' +
        (p.graded ? p.correct + ' of ' + p.graded + ' right (' + pc(p.correct / p.graded) + ')' : 'nothing graded') +
        (p.table != null ? ' · at the table ' + pc(p.table) : '') + (p.blunders ? ' · ' + p.blunders + ' blunder' + (p.blunders === 1 ? '' : 's') : ''))));
      wrap.appendChild(h);
    }
    box.appendChild(wrap);
  }

  /* the session's items: { r, tid, who, quiz: Set of event indexes or null for every decision, spot, table } */
  function build(mode, pools, ds, o) {
    let items;
    const byDate = (a, b) => (a.r.h.dateObj || 0) - (b.r.h.dateObj || 0);
    if (mode === 'hands' || mode === 'handsBad') {
      items = pools[mode].map(x => ({ r: x.r, tid: x.tid, who: x.who, quiz: null, spot: false }));
    } else {
      const want = pools[mode].slice();
      if (o.order === 'random') shuffle(want);
      if (o.n) want.length = Math.min(want.length, o.n);
      let all = want.slice();
      if (o.mix) {
        // as many right answers from the same game and street
        const key = d => d.game + '|' + streetOf(d);
        const need = {};
        want.forEach(d => { need[key(d)] = (need[key(d)] || 0) + 1; });
        const taken = new Set(want.map(d => d.id + ':' + d.ei));
        const good = shuffle(ds.filter(d => d.grade === 'correct' && !taken.has(d.id + ':' + d.ei)));
        for (const d of good) if (need[key(d)] > 0) { need[key(d)]--; all.push(d); }
      }
      items = all.map(d => ({ r: d._r, tid: d.tid, who: d._r.who || d._r.h.hero, quiz: new Set([d.ei]), spot: true }));
      return o.order === 'random' ? shuffle(items) : items.sort(byDate);
    }
    if (o.order === 'random') shuffle(items); else items.sort(byDate);
    if (o.n) items.length = Math.min(items.length, o.n);
    return items;
  }

  /* =====================================================================
     the grading: saved answer, live answer, or none
     ===================================================================== */
  function prepare(it) {
    if (it.ready) return it.ready;
    const h = it.r.h;
    it.steps = PSEngine.build(h);
    it.spots = PSSolver.spots(h, it.steps, it.who);
    it.ask = it.spots.map((s, j) => j).filter(j => !it.spots[j].skip && (!it.quiz || it.quiz.has(it.spots[j].ei)));
    try { it.xs = global.PSXray ? PSXray.grade(h, it.steps, it.who, it.spots) : []; } catch (e) { it.xs = []; }
    it.ready = PSReview.stored(h).catch(() => null).then(saved => {
      it.saved = saved;
      it.adv = [];
      it.ask.forEach(j => {
        const s = it.spots[j];
        const d = saved && (saved.find(x => x.ei === s.ei) || (saved.length === it.spots.length ? saved[j] : null));
        const st = fromSaved(d, s);
        it.adv[j] = st ? Promise.resolve(st) : live(it, s);
      });
    });
    return it.ready;
  }
  /* a heads-up graded row of the scorecard -> a solver answer the trainer can grade any play against */
  function fromSaved(d, s) {
    if (!d || d.mw || !d.solver || (d.grade !== 'correct' && d.grade !== 'incorrect')) return null;
    const a = { action: d.solver, strategy: d.strategy || '' };
    if (s.kind === 'draw') {
      const m = /draw (\d)/.exec(d.solver);
      a.drawCount = m ? +m[1] : 0;
      const t = /throw ([0-9TJQKA][shdc](?: [0-9TJQKA][shdc])*)/.exec(d.strategy || '');
      a.toss = t ? t[1].split(' ') : [];
    } else {
      a.classProbs = PSSolver.classesOf(String(d.strategy || '').split(' · equity')[0]);
    }
    return Object.assign({}, s, { advice: a, from: 'saved' });
  }
  /* the solver, one spot at a time, in the order asked */
  function live(it, s) {
    const fam = it.r.h.game.fam;
    const p = S.queue.then(async () => {
      if (!S || S.down[fam === 'draw' ? 'draw' : 'bet']) return null;
      const row = await PSSolver.assessOne(it.r.h, s);
      const a = row.advice || {};
      if (a.error && /fetch|network|load failed/i.test(a.error)) { S.down[fam === 'draw' ? 'draw' : 'bet'] = a.error; return null; }
      row.from = 'live';
      return row;
    }).catch(() => null);
    S.queue = p.then(() => null);
    return p;
  }

  /* =====================================================================
     the session
     ===================================================================== */
  function start(items, meta) {
    if (!items.length) return;
    stopTimer();
    S = { items: items, k: -1, meta: meta, res: [], queue: Promise.resolve(), down: {}, timer: null, onKey: null };
    const xr = $('#xray');
    S.xrayWas = xr ? xr.checked : false;
    if (xr) { xr.checked = false; xr.disabled = true; }
    document.body.classList.add('training');
    document.body.classList.remove('handsOpen');
    PSHome.show('replayer');
    bar();
    prepare(items[0]);
    if (items[1]) prepare(items[1]);
    next();
  }

  /* the bar under the table */
  function bar() {
    let b = $('#trainBar');
    if (!b) {
      b = el('div', null); b.id = 'trainBar';
      const anchor = $('#actionBanner');
      anchor.parentNode.insertBefore(b, anchor.nextSibling);
    }
    b.innerHTML = '';
    const top = el('div', 'trTop');
    top.appendChild(el('b', null, '🎯 ' + S.meta.title));
    S.where = el('span', 'dim');
    top.appendChild(S.where);
    S.tally = el('span', 'trTally');
    top.appendChild(S.tally);
    const q = el('button', 'btn', 'End session');
    q.onclick = () => finish(true);
    top.appendChild(q);
    b.appendChild(top);
    S.body = el('div', 'trBody');
    b.appendChild(S.body);
    tally();
  }
  function tally() {
    const g = S.res.filter(x => x.g && x.g.grade !== 'none');
    const ok = g.filter(x => x.g.grade === 'correct').length;
    S.tally.textContent = g.length ? ok + ' of ' + g.length + ' right' + (S.res.some(x => isBlunder(x.g)) ? ' · ' + S.res.filter(x => isBlunder(x.g)).length + ' ‼' : '') : '';
  }

  async function next() {
    stopTimer();
    S.k++;
    if (S.k >= S.items.length) return finish(false);
    const it = S.items[S.k];
    if (S.items[S.k + 1]) prepare(S.items[S.k + 1]);
    S.body.innerHTML = '';
    S.body.appendChild(el('div', 'dim', 'dealing…'));
    await prepare(it);
    if (!S || S.items[S.k] !== it) return;
    // into the replayer, this hand alone
    PSApp.replaceHands(it.r.h.raw, 'training', true);
    PSApp.openById(it.r.h.id);
    it.steps = PSApp.stepsOf();
    const h = it.r.h;
    S.where.textContent = (it.spot ? 'Spot ' : 'Hand ') + (S.k + 1) + ' of ' + S.items.length + ' · ' + (it.r.label || '') + ' · ' + h.game.label;
    it.at = 0;            // the next decision to ask, as an index into it.ask
    if (!it.ask.length) { S.body.innerHTML = ''; S.body.appendChild(el('div', 'dim', 'No decision here the trainer can grade.')); return runTo(it.steps.length - 1, () => handOver(it)); }
    const first = it.spots[it.ask[0]];
    if (it.spot) { PSApp.goto(first.step - 1); ask(it); }
    else { PSApp.goto(0); runTo(first.step - 1, () => ask(it)); }
  }

  /* play the hand forward to step `to`, an action at a time; Skip goes straight there */
  function runTo(to, then) {
    stopTimer();
    if (PSApp.step() >= to) { PSApp.goto(to); return then(); }
    const skip = el('button', 'btn', 'Skip ▸▸');
    S.body.innerHTML = '';
    S.body.appendChild(el('span', 'dim', 'playing to your next decision… '));
    S.body.appendChild(skip);
    const done = () => { stopTimer(); PSApp.goto(to); then(); };
    skip.onclick = done;
    S.timer = setInterval(() => { if (PSApp.step() + 1 >= to) done(); else PSApp.goto(PSApp.step() + 1); }, SPEED);
    keys({ Enter: done, ' ': done });
  }
  function stopTimer() { if (S && S.timer) { clearInterval(S.timer); S.timer = null; } }
  function keys(map) {
    if (S.onKey) document.removeEventListener('keydown', S.onKey, true);
    S.onKey = e => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const f = map[e.key];
      if (f) { e.preventDefault(); e.stopPropagation(); f(); }
    };
    document.addEventListener('keydown', S.onKey, true);
  }

  /* the plays on offer at a betting decision: [verb, label] */
  function offers(it, s) {
    const pre = it.steps[s.step - 1] || it.steps[0];
    const me = pre.players.find(p => p.name === it.who) || { bet: 0, stack: Infinity };
    const maxBet = pre.players.reduce((m, p) => Math.max(m, p.bet), 0);
    const C = Math.max(0, maxBet - me.bet), sb = +it.r.h.sb || 0;
    let bets = 0;
    for (let j = s.ei - 1; j >= 0; j--) {
      const e = it.r.h.events[j];
      if (e.t === 'street') break;
      if (e.t === 'act' && (e.verb === 'bet' || e.verb === 'raise')) bets++;
    }
    const third = it.r.h.game.fam === 'stud' && pre.street === '3rd';
    if (third && maxBet === 0) return [['bringin', 'Bring in'], ['raise', 'Complete']];
    const out = [];
    if (C > 0) out.push(['fold', 'Fold']);
    out.push(C > 0 ? ['call', 'Call ' + num(Math.min(C, me.stack))] : ['check', 'Check']);
    const canUp = me.stack > C && (bets < CAP || N(s.actual) === 'aggressive');
    if (canUp) out.push(third && maxBet < sb ? ['raise', 'Complete'] : maxBet > 0 ? ['raise', 'Raise'] : ['bet', 'Bet']);
    return out;
  }

  function ask(it) {
    stopTimer();
    const j = it.ask[it.at], s = it.spots[j];
    S.body.innerHTML = '';
    const q = el('div', 'trAsk');
    q.appendChild(el('div', 'trQ', s.streetLabel + ' — your move.' + (s.opponents > 1 ? ' ' + s.opponents + ' opponents still in.' : '')));
    const row = el('div', 'trChoices');
    if (s.kind === 'draw') {
      const cards = (s.heroCards || []).filter(c => c && c !== '?');
      const pickd = new Set();
      const btn = el('button', 'btn primary trPick', 'Stand pat');
      const cw = el('div', 'trCards');
      cards.forEach(c => {
        const d = cardEl(c);
        d.title = 'Click to throw this card';
        d.onclick = () => { pickd.has(c) ? pickd.delete(c) : pickd.add(c); d.classList.toggle('toss', pickd.has(c)); btn.textContent = pickd.size ? 'Draw ' + pickd.size : 'Stand pat'; };
        cw.appendChild(d);
      });
      q.appendChild(el('div', 'dim', 'Click the cards to throw, then confirm.'));
      q.appendChild(cw);
      btn.onclick = () => answer(it, j, pickd.size ? 'draw ' + pickd.size : 'pat', pickd.size ? 'Draw ' + pickd.size + ' (' + [...pickd].join(' ') + ')' : 'Stand pat', pickd.size, [...pickd]);
      row.appendChild(btn);
      keys({ Enter: () => btn.click() });
    } else {
      const map = {};
      offers(it, s).forEach(([verb, label], k) => {
        const b = el('button', 'btn trBtn ' + klass(verb), label);
        b.title = 'Key ' + (k + 1);
        b.onclick = () => answer(it, j, verb, label);
        row.appendChild(b);
        map[String(k + 1)] = () => b.click();
      });
      keys(map);
    }
    q.appendChild(row);
    S.body.appendChild(q);
  }

  async function answer(it, j, verb, label, drawn, toss) {
    const s = it.spots[j];
    S.body.innerHTML = '';
    const wait = el('div', 'dim', 'asking the solver…');
    S.body.appendChild(wait);
    keys({});
    const row = await it.adv[j];
    if (!S || S.items[S.k] !== it) return;
    const g = row && !row.skip ? PSSolver.regrade(row, verb, drawn) : null;
    const t = row && !row.skip ? PSSolver.regrade(row, s.actual, s.drawn) : null;
    const x = it.xs[j];
    const xOk = x && x.grade !== 'none' && x.ok && s.kind !== 'draw' ? x.ok.includes(klass(verb)) : null;
    const res = { verb: verb, drawn: drawn, tid: it.tid, id: it.r.h.id, label: it.r.label, game: it.r.h.game.label, street: s.streetLabel, ei: s.ei,
      you: label, table: s.actualLabel, g: g ? { grade: g.grade, p: g.p, why: g.why } : null, t: t ? { grade: t.grade, p: t.p } : null,
      xOk: xOk, tx: x && x.grade !== 'none' ? x.grade === 'correct' : null,
      solver: row && row.advice ? play(row.advice.action) : '', strategy: row && row.advice ? mixText(row.advice) : '' };
    S.res.push(res);
    tally();
    feedback(it, j, res, row, x, toss);
  }

  /* the solver's answer in words */
  function mixText(a) {
    if (a.drawCount != null) return a.toss && a.toss.length ? 'throw ' + a.toss.join(' ') : a.drawCount ? 'draw ' + a.drawCount : 'stand pat';
    if (a.strategy) return a.strategy.replace(/ · equity.*$/, '');
    const c = a.classProbs;
    if (c) return [['fold', c.fold], ['check/call', c.passive], ['bet/raise', c.aggressive]].filter(v => v[1] > 0.005).map(v => v[0] + ' ' + pc(v[1])).join(' · ');
    if (a.rde && a.rde.overridden) return 'one play: ' + a.action;
    return '';
  }

  function feedback(it, j, res, row, x, toss) {
    const s = it.spots[j];
    S.body.innerHTML = '';
    const f = el('div', 'trFeed');
    const g = res.g;
    const tag = !g || g.grade === 'none' ? ['none', '–', 'Not graded'] : isBlunder(g) ? ['blunder', '‼', 'Blunder'] : g.grade === 'correct' ? ['good', '✓', 'Correct'] : g.grade === 'split' ? ['split', '≈', 'Split'] : ['bad', '✗', 'Mistake'];
    const head = el('div', 'trVerdict ' + tag[0]);
    head.appendChild(el('b', null, tag[1] + ' ' + tag[2]));
    head.appendChild(el('span', null, ' — you: ' + res.you));
    f.appendChild(head);
    if (g && g.grade !== 'none') {
      f.appendChild(el('div', null, 'Solver: ' + res.solver + (res.strategy ? ' (' + res.strategy + ')' : '') +
        (g.p != null && g.grade !== 'correct' ? '. It makes your play ' + pc(g.p) + ' of the time.' : '.')));
    } else {
      f.appendChild(el('div', 'dim', 'No solver grade here: ' + (S.down[it.r.h.game.fam === 'draw' ? 'draw' : 'bet'] ? 'the solver is out of reach' : (g && g.why) || (row && row.advice && (row.advice.skipped || row.advice.error)) || 'no answer for this spot') + '.'));
    }
    if (s.kind === 'draw' && row && row.advice && row.advice.toss && toss && toss.length && res.g && res.g.grade === 'correct') {
      const same = row.advice.toss.length === toss.length && row.advice.toss.every(c => toss.includes(c));
      if (!same && row.advice.toss.length) f.appendChild(el('div', 'dim', 'Same number of cards, though the solver throws ' + row.advice.toss.join(' ') + '.'));
    }
    // how it went at the table
    const tg = res.t;
    const same = s.kind === 'draw' ? (res.drawn || 0) === (s.drawn || 0) : klass(s.actual) === klass(res.verb);
    f.appendChild(el('div', null, 'At the table: ' + s.actualLabel + (tg && tg.grade !== 'none' ? ' — ' + (isBlunder(tg) ? 'a blunder' : tg.grade === 'correct' ? 'correct' : tg.grade === 'split' ? 'a split' : 'a mistake') : '') + '.'));
    // X-ray
    if (x && x.grade !== 'none' && s.kind !== 'draw') {
      f.appendChild(el('div', 'trX', 'X-ray: against the cards they held you had ' + pc(x.eq) + (x.price ? ', the price was ' + pc(x.price) : '') +
        ', fair share ' + pc(x.fair) + ' — ' + x.bestLabel + '. ' + (res.xOk ? '✓ your play fits.' : '✗ your play does not.')));
    }
    const more = it.at + 1 < it.ask.length;
    if (!same && (more || !it.spot)) f.appendChild(el('div', 'dim', 'The hand plays on as it really went.'));
    const row2 = el('div', 'trChoices');
    const go = el('button', 'btn primary', more ? 'Continue ▸' : it.spot ? 'Next spot ▸' : 'Finish the hand ▸');
    go.onclick = () => {
      if (more) { it.at++; runTo(it.spots[it.ask[it.at]].step - 1, () => ask(it)); }
      else if (it.spot) next();
      else runTo(it.steps.length - 1, () => handOver(it));
    };
    row2.appendChild(go);
    if (!more && it.spot) {
      const w = el('button', 'btn', 'Watch the rest of the hand');
      w.onclick = () => runTo(it.steps.length - 1, () => handOver(it));
      row2.appendChild(w);
    }
    f.appendChild(row2);
    S.body.appendChild(f);
    keys({ Enter: () => go.click(), ' ': () => go.click() });
  }

  function handOver(it) {
    stopTimer();
    S.body.innerHTML = '';
    const h = it.r.h, bb = +h.bb || (+h.sb || 1) * 2;
    const net = (PSEngine.netFor(h)[it.who] || 0) / bb;
    const mine = S.res.filter(r => r.id === h.id && r.g && r.g.grade !== 'none');
    const d = el('div', 'trFeed');
    d.appendChild(el('div', null, 'Hand over — at the table you ' + (net > 0 ? 'won ' : net < 0 ? 'lost ' : 'broke even') + (net ? Math.abs(net).toFixed(1) + ' big bets' : '') + '.' +
      (mine.length ? ' This time: ' + mine.filter(r => r.g.grade === 'correct').length + ' of ' + mine.length + ' right.' : '')));
    const row = el('div', 'trChoices');
    const go = el('button', 'btn primary', S.k + 1 < S.items.length ? (S.items[S.k + 1].spot ? 'Next spot ▸' : 'Next hand ▸') : 'See the results ▸');
    go.onclick = () => next();
    row.appendChild(go);
    d.appendChild(row);
    S.body.appendChild(d);
    keys({ Enter: () => go.click(), ' ': () => go.click() });
  }

  /* =====================================================================
     the end: the score, against the table, and the misses
     ===================================================================== */
  async function finish(early) {
    if (!S) return;
    stopTimer();
    const s = S;
    const graded = s.res.filter(r => r.g && r.g.grade !== 'none');
    const correct = graded.filter(r => r.g.grade === 'correct').length;
    const blunders = graded.filter(r => isBlunder(r.g)).length;
    const tGraded = graded.filter(r => r.t && r.t.grade !== 'none');
    const tCorrect = tGraded.filter(r => r.t.grade === 'correct').length;
    const xs = s.res.filter(r => r.xOk != null), xOk = xs.filter(r => r.xOk).length;
    if (s.res.length) {
      const h = await history();
      h.push({ at: Date.now(), mode: s.meta.mode, title: s.meta.title, n: s.res.length, graded: graded.length, correct: correct, blunders: blunders,
        table: tGraded.length ? tCorrect / tGraded.length : null, xray: xs.length ? xOk / xs.length : null });
      try { await PSDB.setMeta(HIST, h.slice(-100)); } catch (e) { console.warn('training history', e); }
    }
    leave();
    // the card
    const m = el('div', 'trModal');
    const card = el('div', 'trSum');
    const close = () => m.remove();
    m.onclick = e => { if (e.target === m) close(); };
    const B = global.PSJudge && PSJudge.BANDS, L = global.PSJudge && PSJudge.LETTERS;
    const score = graded.length ? 100 * correct / graded.length : null;
    const li = score == null || !B || graded.length < 10 ? null :   // a letter on fewer than 10 decisions says nothing
      (i => i < 0 ? 10 : i)(B.score.findIndex(c => score >= c));
    const top = el('div', 'trSumTop');
    top.appendChild(el('div', 'jdLetter g' + (li == null ? 'x' : L[li][0]), li == null ? '–' : L[li]));
    const tt = el('div');
    tt.appendChild(el('div', 'jdHead', early ? 'Training — ended early' : 'Training done'));
    tt.appendChild(el('p', 'jdLine', s.meta.title + ': ' + s.res.length + ' decision' + (s.res.length === 1 ? '' : 's') +
      (graded.length ? ', ' + correct + ' of ' + graded.length + ' graded ones right (' + pc(correct / graded.length) + ').' : ', none of them graded.')));
    if (tGraded.length) {
      const fixed = tGraded.filter(r => r.t.grade !== 'correct' && r.g.grade === 'correct').length;
      const broke = tGraded.filter(r => r.t.grade === 'correct' && r.g.grade !== 'correct').length;
      tt.appendChild(el('p', null, 'At the table you got ' + pc(tCorrect / tGraded.length) + ' of these same decisions right. ' +
        'This time you fixed ' + fixed + ' and got ' + broke + ' wrong that you had played right.'));
    }
    if (graded.length) tt.appendChild(el('p', null, blunders ? blunders + ' blunder' + (blunders === 1 ? '' : 's') + ' (plays the solver makes under 5% of the time).' : 'No blunders.'));
    if (xs.length) tt.appendChild(el('p', null, 'X-ray: ' + xOk + ' of ' + xs.length + ' right against the cards they actually held (' + pc(xOk / xs.length) + ').'));
    top.appendChild(tt);
    card.appendChild(top);
    // the misses
    const miss = graded.filter(r => r.g.grade !== 'correct');
    if (miss.length) {
      card.appendChild(el('h4', 'sec', 'Missed (' + miss.length + ')'));
      const t = el('table', 'tbl stats trMiss');
      miss.slice(0, 60).forEach(r => {
        const tr = t.insertRow();
        tr.insertCell().textContent = (isBlunder(r.g) ? '‼ ' : '') + (r.label || '');
        tr.insertCell().textContent = r.game + ' · ' + r.street;
        tr.insertCell().textContent = 'you ' + r.you + ' · solver ' + r.solver + (r.strategy ? ' (' + r.strategy + ')' : '');
        tr.style.cursor = 'pointer'; tr.title = 'Open this hand in the replayer';
        tr.onclick = () => { close(); PSReview.openIn(r.tid, r.id, { ei: r.ei, home: s.meta.home }); };
      });
      card.appendChild(t);
    }
    const row = el('div', 'trChoices');
    if (miss.length) {
      const again = el('button', 'btn primary', '↻ Drill these ' + miss.length + ' again');
      again.onclick = () => {
        close();
        const byKey = new Map(s.items.map(it => [it.r.h.id, it]));
        const items = shuffle(miss.map(r => { const it = byKey.get(r.id); return { r: it.r, tid: it.tid, who: it.who, quiz: new Set([r.ei]), spot: true }; }));
        start(items, { mode: 'again', title: 'Drill the misses', home: s.meta.home });
      };
      row.appendChild(again);
    }
    const back = el('button', 'btn', '◂ Final judgement');
    back.onclick = () => { close(); PSHome.show('tourneys'); PSTourneys.judge(); };
    row.appendChild(back);
    const x = el('button', 'btn', 'Close');
    x.onclick = close;
    row.appendChild(x);
    card.appendChild(row);
    m.appendChild(card);
    document.body.appendChild(m);
  }

  /* out of training mode: the replayer is itself again */
  function leave() {
    if (!S) return;
    stopTimer();
    if (S.onKey) document.removeEventListener('keydown', S.onKey, true);
    const xr = $('#xray');
    if (xr) { xr.disabled = false; xr.checked = S.xrayWas; }
    S = null;
    document.body.classList.remove('training');
    const b = $('#trainBar');
    if (b) b.remove();
    PSApp.redraw();
  }

  global.PSTrain = { setup, start, leave, active: () => !!S };
})(window);
