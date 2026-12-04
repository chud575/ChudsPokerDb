/* ===========================================================================
   review.js — one tournament, reviewed: how the stack moved, the hands that
   mattered, and what was luck, what was a mistake and what was well played.

   It reuses what the rest of the app already measures:
     luck.js       equity at showdown, luck, the cost of each bet and call
     starthands.js what kind of starting hand it was
     evtables.js   what the HORSE+ EV table says that hand is worth
     solver.js     (on request) every decision graded by the HORSE+ solver

   Every hand gets at most one tag, in this order of precedence:
     mistake   money that went in bad with cards still to come
     unlucky   ahead and outdrawn, or an all-in lost as the favourite
     lucky     the reverse
     cooler    a strong hand that ran into a stronger one
     value     bet ahead and got paid
     catch     called the last bet and was right
     steal     won a pot of some size without a showdown
     look      nothing provably wrong, but worth replaying: chips put in and
               then given up, a last-round call that lost, a weak start played
               at a loss, a strong start folded

   "Mistake" here is hindsight against the hands the opponents held, and only
   exists for showdowns with every hand shown.  The solver check is the one
   part that judges a decision on what you could see.
   =========================================================================== */
(function (global) {
  'use strict';
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
  const sgn = v0 => { const d = Math.abs(v0) >= 100 ? 0 : 1, v = +v0.toFixed(d) || 0; return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d); };
  const pc = v => Math.round(v * 100) + '%';
  const STAGE = ['on the first round', 'in the middle rounds', 'with one card to come', 'on the last round'];
  const STREET = { preflop: 'before the flop', flop: 'on the flop', turn: 'on the turn', river: 'on the river',
    '3rd': 'on 3rd street', '4th': 'on 4th street', '5th': 'on 5th street', '6th': 'on 6th street', '7th': 'on 7th street',
    predraw: 'before the draw', draw1: 'after the first draw', draw2: 'after the second draw', draw3: 'after the last draw' };

  /* hands: one tournament's hands for `who`, any order; res: PSLuck.forHands() for them */
  function analyze(hands, who, res) {
    const mine = hands.filter(h => h.seats.some(z => z.name === who && z.inHand)).sort((a, b) => (a.dateObj || 0) - (b.dateObj || 0));
    const recOf = {};
    res.recs.forEach(r => { recOf[r.id] = r; });
    const str = PSLuck.strengths(res.recs);
    const rows = [];
    let peak = null, low = null;
    mine.forEach((h, i) => {
      const unit = h.bb || h.sb || 1;
      const seat = h.seats.find(z => z.name === who) || {};
      const money = PSEngine.moneyFor(h);
      const net = (money.got[who] - money.put[who]) / unit;
      const st = PSStats.rowsFor(h)[who] || {};
      const rec = recOf[h.id] || null;
      const cls = h.hero === who && global.PSStart ? PSStart.classify(h) : null;
      const n = h.seats.filter(z => z.inHand).length;
      const tk = cls && global.PSEV ? PSEV.tableKey(h.game.key, cls.cards) : null;
      const eq = tk && PSEV.table(h.game.key) ? PSEV.eq(h.game.key, tk, n) : null;
      const fair = eq != null ? 1 / PSEV.clampN(h.game.key, n) : null;
      // where the hero folded, if they did
      let street = 'setup', foldAt = null;
      for (const e of h.events) {
        if (e.t === 'street') street = e.id;
        else if (e.t === 'act' && e.player === who && e.verb === 'fold') { foldAt = street; break; }
      }
      const row = {
        h: h, i: i + 1, id: h.id, unit: unit, net: net, stack: (seat.startStack || 0), stackBB: (seat.startStack || 0) / unit,
        put: money.put[who] / unit, level: h.levelRoman || '', game: h.game.label, rec: rec, played: !!st.vpip, foldAt: foldAt,
        cards: rec ? rec.cards : (cls ? cls.cards : null), kind: cls ? cls.group : '', exact: cls ? cls.exact : '',
        eq: eq, fair: fair, tag: '', why: '', weight: 0,
      };
      row.swing = seat.startStack ? (money.got[who] - money.put[who]) / seat.startStack : 0;
      if (!peak || row.stack > peak.stack) peak = row;
      if (!low || row.stack < low.stack) low = row;

      // ---- one tag per hand
      const tagIt = (tag, why, weight) => { if (!row.tag) { row.tag = tag; row.why = why; row.weight = weight; } };
      if (rec) {
        let cost = 0, gain = 0, worst = null, caught = null, paid = null;
        (rec.dec || []).forEach(d => {
          const c = PSLuck.costOf(d, rec.np || 2);
          if (d.g < 3) { cost += c.cost; if (c.cost > 0 && (!worst || c.cost > worst.c)) worst = { d: d, c: c.cost }; }
          gain += c.gain;
          if (d.g === 3 && d.v === 'c') { if (d.e >= 0.5) caught = d; else paid = d; }
        });
        row.cost = cost; row.gain = gain;
        if (cost >= 0.5 && worst) {
          const d = worst.d, need = d.v === 'c' ? d.a / (d.p + d.a) : 1 / (rec.np || 2);
          tagIt('mistake', (d.v === 'c' ? 'Called ' : d.v === 'b' ? 'Bet ' : 'Raised ') + d.a.toFixed(1) + ' BB ' + STAGE[d.g] + ' with ' + pc(d.e) +
            ' equity' + (d.v === 'c' ? ' — the price needed ' + pc(need) : ' — behind, against a fair share of ' + pc(need)) +
            '. Money in bad this hand: ' + sgn(-cost) + ' BB.', cost + Math.abs(row.swing) * 4);
        }
        const beat = rec.kind === 'allin' ? rec.cat === 'fav' && rec.share < 0.5 : rec.cat === 'beat';
        const lucky = rec.kind === 'allin' ? rec.cat === 'dog' && rec.share > 0.5 : rec.cat === 'lucky';
        if (beat && rec.luck <= -1) tagIt('unlucky', (rec.kind === 'allin' ? 'All-in ' + rec.where + ' with ' : 'Went to the last card with ') + pc(rec.eq) +
          ' equity and lost — ' + sgn(rec.luck) + ' BB against what the hand was worth.', Math.abs(rec.luck) + Math.abs(row.swing) * 4);
        if (lucky && rec.luck >= 1) tagIt('lucky', (rec.kind === 'allin' ? 'All-in ' + rec.where + ' with only ' : 'Went to the last card with only ') + pc(rec.eq) +
          ' equity and won — ' + sgn(rec.luck) + ' BB more than the hand was worth.', Math.abs(rec.luck) + Math.abs(row.swing) * 4);
        const s2 = str[rec.id];
        if (s2 && s2.cool === 'against') tagIt('cooler', 'A strong hand (better than ' + pc(s2.mine) + ' of the field) that was behind all the way. Nothing to fix.', Math.abs(net) + Math.abs(row.swing) * 4);
        if (rec.share >= 0.75 && gain >= 1.5) tagIt('value', 'Bet and raised with the best of it and got paid — ' + sgn(gain) + ' BB of value from betting ahead.', gain + Math.abs(row.swing) * 4);
        if (caught && net > 0) tagIt('catch', 'Called ' + caught.a.toFixed(1) + ' BB on the last round and was right.', net + Math.abs(row.swing) * 4);
        if (paid && net <= -3) tagIt('look', 'Called the last bet and lost — ' + sgn(net) + ' BB in the hand. Was the call worth its price (' + pc(paid.a / (paid.p + paid.a)) + ')?', Math.abs(net));
      } else {
        if (net >= 2.5) tagIt('steal', 'Won ' + sgn(net) + ' BB without a showdown.', net + Math.abs(row.swing) * 4);
        if (foldAt && row.put >= 3) tagIt('look', 'Put in ' + row.put.toFixed(1) + ' BB and folded ' + (STREET[foldAt] || '') + '. Either the fold or the money before it deserves a second look.', row.put);
      }
      if (eq != null) {
        if (row.played && eq < fair - 0.03 && net <= -1.5) tagIt('look', 'Played ' + row.exact + ' — the EV table gives it ' + pc(eq) + ' against a fair share of ' + pc(fair) + ' at ' + n + ' players — and lost ' + sgn(net) + ' BB.', Math.abs(net));
        if (!row.played && foldAt && eq >= fair + 0.1) tagIt('look', 'Folded ' + row.exact + ' on the first round — the EV table gives it ' + pc(eq) + ' against a fair share of ' + pc(fair) + ' at ' + n + ' players.', (eq - fair) * 10);
      }
      rows.push(row);
    });

    const by = tag => rows.filter(r => r.tag === tag).sort((a, b) => b.weight - a.weight);
    const out = {
      who: who, rows: rows, peak: peak, low: low,
      mistakes: by('mistake'), unlucky: by('unlucky'), lucky: by('lucky'), coolers: by('cooler'),
      good: rows.filter(r => r.tag === 'value' || r.tag === 'catch' || r.tag === 'steal').sort((a, b) => b.weight - a.weight),
      look: by('look'),
    };
    // starting hands against the EV tables
    const rated = rows.filter(r => r.eq != null);
    const weak = rated.filter(r => r.played && r.eq < r.fair - 0.03), strong = rated.filter(r => r.eq >= r.fair + 0.1);
    out.starts = {
      rated: rated.length, played: rows.filter(r => r.played).length,
      weakPlayed: weak.length, weakNet: weak.reduce((a, r) => a + r.net, 0),
      strong: strong.length, strongPlayed: strong.filter(r => r.played).length, strongNet: strong.reduce((a, r) => a + r.net, 0),
    };
    out.mistakeCost = rows.reduce((a, r) => a + (r.cost || 0), 0);
    out.valueGain = rows.reduce((a, r) => a + (r.gain || 0), 0);
    return out;
  }

  /* the review in sentences */
  function summary(R, res, s) {
    const out = [], n = R.rows.length;
    if (!n) return out;
    const first = R.rows[0], last = R.rows[n - 1];
    out.push(n + ' hands. You started with ' + Math.round(first.stackBB) + ' BB, peaked at ' + Math.round(R.peak.stack).toLocaleString() + ' chips on hand ' + R.peak.i +
      (R.low.i > 1 ? ', and were lowest at ' + Math.round(R.low.stack).toLocaleString() + ' on hand ' + R.low.i : '') + '.');
    if (s.n) {
      const part = Math.abs(s.luck) <= Math.max(0.5, s.sd / 2) ? 'Luck was roughly neutral (' + sgn(s.luck) + ' BB)'
        : s.luck > 0 ? 'The cards helped: ' + sgn(s.luck) + ' BB above your equity' : 'The cards hurt: ' + sgn(s.luck) + ' BB below your equity';
      out.push(part + ' over ' + s.n + ' measured showdowns' + (R.unlucky.length || R.lucky.length ? ' — ' + R.unlucky.length + ' real bad beats, ' + R.lucky.length + ' real suckouts of your own' : '') + '.');
    }
    if (R.mistakeCost >= 0.5) out.push('Money that went in bad with cards to come cost ' + sgn(-R.mistakeCost) + ' BB' +
      (R.mistakes[0] ? '; the worst was hand ' + R.mistakes[0].i + '.' : '.') + ' Bets and raises made ahead earned ' + sgn(R.valueGain) + ' BB.');
    else if (s.n) out.push('No measurable money went in bad with cards to come. Bets and raises made ahead earned ' + sgn(R.valueGain) + ' BB.');
    out.push('Without a showdown your result was ' + sgn(res.netQuiet) + ' BB; at showdown ' + sgn(res.netShown) + ' BB.');
    const S = R.starts;
    if (S.rated) out.push('Starting hands, against the HORSE+ EV table: you played ' + S.played + ' of ' + n + ' hands (' + pc(S.played / n) + '). ' +
      (S.weakPlayed ? S.weakPlayed + ' of those were below their fair share on the cards (' + sgn(S.weakNet) + ' BB between them). ' : 'None of the hands you played was below its fair share on the cards. ') +
      (S.strong ? 'You were dealt ' + S.strong + ' clearly strong starts and played ' + S.strongPlayed + ' of them (' + sgn(S.strongNet) + ' BB).' : ''));
    return out;
  }

  /* ---------- on the page ---------- */
  const TAGS = { mistake: 'Mistake', unlucky: 'Unlucky', lucky: 'Lucky', cooler: 'Cooler', value: 'Value', catch: 'Good call', steal: 'No showdown', look: 'Look again' };
  function cardsEl(cards) {
    const w = el('span', 'lkCards');
    (cards || []).forEach(c => w.appendChild(el('span', 'cd su-' + c[1], c[0] + SUIT[c[1]])));
    return w;
  }

  /* into the replayer at one hand of this tournament; ◂ Review brings you back to where you clicked */
  async function openIn(tid, id, from) {
    back = { tid: tid, id: id, list: from ? from.list : null, ei: from ? from.ei : null, home: (from && from.home) || tid, scroll: false };
    const now = PSApp.loaded();
    if (!(now.tourneys.length === 1 && now.tourneys[0] === tid)) { if (!(await PSHome.openTourney(tid))) return; }
    else PSHome.show('replayer');
    PSApp.openById(id);
    syncBack();
  }

  function list(box, title, rows, tid, max) {
    if (!rows.length) return;
    box.appendChild(el('h4', 'sec', title + ' (' + rows.length + ')'));
    const t = el('table', 'tbl stats rvTbl');
    rows.slice(0, max || 8).forEach(r => {
      const tr = t.insertRow();
      tr.insertCell().textContent = r.label || '#' + r.i;
      const tg = tr.insertCell(); tg.appendChild(el('span', 'rvTag ' + r.tag, TAGS[r.tag]));
      tr.insertCell().textContent = r.game + (r.level ? ' · L' + r.level : '');
      tr.insertCell().appendChild(cardsEl(r.cards));
      const w = tr.insertCell(); w.className = 'why'; w.textContent = r.why;
      const nc = tr.insertCell(); nc.textContent = sgn(r.net) + ' BB'; nc.className = r.net > 0 ? 'up' : r.net < 0 ? 'dn' : '';
      tr.style.cursor = 'pointer'; tr.title = 'Replay hand ' + r.i + ' of this tournament';
      tr.onclick = () => openIn(tid, r.id);
    });
    box.appendChild(t);
    if (rows.length > (max || 8)) box.appendChild(el('div', 'dim trNote', 'and ' + (rows.length - (max || 8)) + ' more'));
  }

  /* the stack, hand by hand — one line, so the title names it and there is no legend */
  function stackChart(box, R, tid) {
    const rows = R.rows;
    if (rows.length < 4) return;
    const W = 920, H = 210, L = 58, RM = 16, T = 12, B = 24, COL = '#3987e5';
    const mark = { mistake: '#ff6b6b', unlucky: '#e6d38a', lucky: '#e6d38a', cooler: '#e6d38a', value: '#4fd08a', catch: '#4fd08a', steal: '#4fd08a' };
    const hiV = Math.max(...rows.map(r => r.stack)), span = hiV || 1;
    const x = i => L + (W - L - RM) * i / (rows.length - 1), y = v => T + (H - T - B) * (1 - v / span);
    const wrap = el('div', 'lkChart');
    wrap.appendChild(el('h4', 'sec', 'Your stack at the start of each hand (chips)'));
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'lkSvg'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Stack by hand: started ' + rows[0].stack + ', peak ' + hiV);
    const mk = (tag, a, text) => { const n = document.createElementNS(NS, tag); for (const k in a) n.setAttribute(k, a[k]); if (text != null) n.textContent = text; svg.appendChild(n); return n; };
    const step = [500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000].find(s => span / s <= 5) || 1000000;
    for (let v = 0; v <= hiV; v += step) {
      mk('line', { x1: L, x2: W - RM, y1: y(v), y2: y(v), class: v === 0 ? 'zero' : 'grid' });
      mk('text', { x: L - 6, y: y(v) + 3.5, class: 'tick', 'text-anchor': 'end' }, v.toLocaleString());
    }
    mk('text', { x: L, y: H - 6, class: 'tick' }, 'hand 1');
    mk('text', { x: W - RM, y: H - 6, class: 'tick', 'text-anchor': 'end' }, 'hand ' + rows.length);
    mk('path', { d: rows.map((r, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(r.stack).toFixed(1)).join(' '), fill: 'none', stroke: COL, 'stroke-width': 2, 'stroke-linejoin': 'round' });
    rows.forEach((r, i) => { if (mark[r.tag]) mk('circle', { cx: x(i), cy: y(r.stack), r: 4, fill: mark[r.tag], class: 'ring' }); });
    const cross = mk('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' });
    const dot = mk('circle', { r: 4, fill: COL, class: 'ring', visibility: 'hidden' });
    const tip = el('div', 'lkTip');
    const hit = mk('rect', { x: L, y: T, width: W - L - RM, height: H - T - B, fill: 'transparent' });
    const at = ev => { const b = svg.getBoundingClientRect(); return Math.max(0, Math.min(rows.length - 1, Math.round(((ev.clientX - b.left) * W / b.width - L) / (W - L - RM) * (rows.length - 1)))); };
    hit.addEventListener('mousemove', ev => {
      const i = at(ev), r = rows[i], b = svg.getBoundingClientRect();
      [cross, dot].forEach(n => n.setAttribute('visibility', 'visible'));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(r.stack));
      tip.innerHTML = '';
      tip.appendChild(el('b', null, 'Hand ' + r.i + ' · ' + r.game + (r.level ? ' · level ' + r.level : '')));
      tip.appendChild(el('div', null, Math.round(r.stack).toLocaleString() + ' chips (' + Math.round(r.stackBB) + ' BB) · this hand ' + sgn(r.net) + ' BB'));
      if (r.tag) tip.appendChild(el('div', 'dim', TAGS[r.tag] + ' — ' + r.why));
      tip.style.display = 'block';
      tip.style.left = Math.min(b.width - 250, Math.max(0, x(i) / W * b.width + 12)) + 'px'; tip.style.top = '30px';
    });
    hit.addEventListener('mouseleave', () => { [cross, dot].forEach(n => n.setAttribute('visibility', 'hidden')); tip.style.display = 'none'; });
    hit.addEventListener('click', ev => openIn(tid, rows[at(ev)].id));
    const holder = el('div', 'lkSvgWrap'); holder.appendChild(svg); holder.appendChild(tip);
    wrap.appendChild(holder);
    const lg = el('div', 'lkLegend');
    [['#ff6b6b', 'mistake'], ['#e6d38a', 'luck or a cooler'], ['#4fd08a', 'well played']].forEach(([c, t]) => { const i = el('span', 'lg'); const sw = el('i'); sw.style.cssText = 'background:' + c + ';width:8px;height:8px;border-radius:50%'; i.appendChild(sw); i.appendChild(document.createTextNode(t)); lg.appendChild(i); });
    wrap.appendChild(lg);
    box.appendChild(wrap);
  }

  /* ---------- solver scorecard: every decision in the tournament, graded ----------
     Two grades for each decision, side by side:
       solver   the HORSE+ solver's read of what you could see (solver.js)
       X-ray    your equity against the cards they turned out to hold (xray.js)
     Saved hand by hand as the run goes, so a run that stops — the solver drops an
     answer, the page is left — keeps everything it finished, and the next run asks
     only for the hands still missing. */
  const SCORE_V = 7, scoreKey = tid => 'solverScore.' + tid;
  // v1 graded under the old draw brains; they differ only after the last draw.  Before v3, Hold'em came from
  // time-limited solves.  Before v4, the draw brains had not re-solved the betting with one draw left onwards
  const DRAWN = ['2-7 Triple Draw', 'A-5 Triple Draw', 'Badugi'], STUDS = ['Razz', 'Stud Hi', 'Stud Hi/Lo'];
  const oldRow = (v, d) => v === 1 && /^After 3rd/.test(d.street) || d.grade !== 'none'
    && (v < 3 && d.game === "Hold'em" || v < 4 && DRAWN.includes(d.game)
      || v < 5 && d.game === 'A-5 Triple Draw'
      || v < 6 && (d.game === '2-7 Triple Draw' || d.game === 'Badugi')
      // before v7 multiway stud came from the old Deduction Engine; old cards don't say which were multiway
      || v < 7 && STUDS.includes(d.game));
  const SOLVER_GONE = 'solver error';

  /* saved: { fmt: 2, at, hands: { handId: { v, xv, d: [row] } } }; a row's x is its X-ray grade.
     The first format kept one list for the whole tournament and was only saved when complete. */
  function upgrade(saved) {
    if (!saved) return { fmt: 2, at: 0, hands: {} };
    if (saved.fmt === 2) return saved;
    const hands = {};
    (saved.d || []).forEach(d => { (hands[d.id] = hands[d.id] || { v: saved.v, xv: 0, d: [] }).d.push(d); });
    return { fmt: 2, at: saved.at || 0, hands: hands };
  }
  /* what a hand still needs: 'solver' (grade it), 'xray' (only the X-ray grade is missing) or '' */
  function needs(e) {
    if (!e || !e.d) return 'solver';
    if (e.d.some(d => d.why === SOLVER_GONE)) return 'solver';
    if (e.v !== SCORE_V && e.d.some(d => oldRow(e.v, d))) return 'solver';
    if (e.xv !== PSXray.VER || e.d.some(d => !d.x)) return 'xray';
    return '';
  }
  const gradable = R => R.rows.filter(r => r.h.hero === (r.who || R.who) && PSSolver.support(r.h.game.key));
  const xrayOf = x => x ? { grade: x.grade, why: x.why, eq: x.eq, best: x.best, label: x.bestLabel, price: x.price, fair: x.fair } : null;

  /* one hand, both grades.  solverUp false: the solver part is left for later, the X-ray part done now */
  async function gradeHand(r, who, solverUp) {
    const h = r.h, steps = PSEngine.build(h);
    const list = solverUp ? await PSSolver.assess(h, steps, who) : PSSolver.spots(h, steps, who);
    const xs = global.PSXray ? PSXray.grade(h, steps, who, list) : [];
    return {
      v: SCORE_V, xv: global.PSXray ? PSXray.VER : 0,
      d: list.map((d, k) => ({
        ei: d.ei, game: r.game, cards: d.heroCards, street: d.streetLabel || d.street, you: d.actualLabel,
        solver: solverUp ? d.advice.action || '' : '', strategy: solverUp ? d.advice.strategy || '' : '',
        grade: solverUp ? d.grade : 'none', why: solverUp ? d.why : SOLVER_GONE,
        p: solverUp ? share(d) : null,
        mw: !!(solverUp && d.advice.perVillain && d.advice.perVillain.length > 1),
        x: xrayOf(xs[k]),
      })),
    };
  }
  /* how often the solver makes the play you made, kept so a blunder can be told from a mistake */
  const share = d => { const p = PSSolver.shareOf(d); return p == null ? null : +p.toFixed(3); };
  /* the saved grade rows for one hand, or null */
  async function stored(h) {
    if (!h || !h.tourney) return null;
    const e = (await loadScore(h.tourney)).hands[h.id];
    return e && e.d ? e.d : null;
  }
  /* a hand graded before the X-ray grade existed: add it, the solver part untouched */
  function addXray(e, r, who) {
    const h = r.h, steps = PSEngine.build(h), list = PSSolver.spots(h, steps, who);
    if (list.length !== e.d.length) return false;
    const xs = PSXray.grade(h, steps, who, list);
    e.d.forEach((d, k) => { d.ei = list[k].ei; d.x = xrayOf(xs[k]); });
    e.xv = PSXray.VER;
    return true;
  }

  async function loadScore(tid) { return upgrade(await PSDB.getMeta(scoreKey(tid)).catch(() => null)); }
  async function saveScore(tid, saved) {
    saved.at = Date.now();
    try { await PSDB.setMeta(scoreKey(tid), saved); } catch (e) { console.warn('solver score', e); }
  }

  /* the hands of one tournament still to grade (all: every hand) */
  const todoOf = (R, saved, all) => gradable(R).filter(r => all || needs(saved.hands[r.id]));
  const wantsSolver = (r, saved, all) => (all || needs(saved.hands[r.id]) === 'solver') && !PSSolver.limitOnly(r.h.game.betting);
  /* grade one tournament's hands into saved, saving after each; onHand(k, n) reports, stopped() ends it early */
  async function gradeTourney(R, tid, saved, all, solverUp, onHand, stopped) {
    const todo = todoOf(R, saved, all);
    for (let k = 0; k < todo.length; k++) {
      if (stopped && stopped()) return false;
      const r = todo[k], had = saved.hands[r.id], who = r.who || R.who;
      if (onHand) onHand(k, todo.length);
      try {
        if (!all && needs(had) === 'xray' && addXray(had, r, who)) { await saveScore(tid, saved); continue; }
        const e = await gradeHand(r, who, solverUp);
        // never trade a complete old grade for a new one the solver dropped out of
        const gone = e.d.some(d => d.why === SOLVER_GONE);
        if (gone && had && !had.d.some(d => d.why === SOLVER_GONE)) { if (needs(had) === 'xray') addXray(had, r, who); }
        else saved.hands[r.id] = e;
        await saveScore(tid, saved);
      } catch (e) { console.warn('grade', r.id, e); }
    }
    return true;
  }
  const DOWN = why => 'The HORSE+ solver is not answering at ' + PSSolver.url() + ' (' + why + '), so only the X-ray grade was added. Start it, or set its address on the replayer’s Solver tab, then press Finish grading.';

  /* all: regrade every hand (each old grade stands until its new one is in); otherwise only what is missing */
  async function solverPass(box, R, tid, all) {
    const saved = await loadScore(tid);
    const todo = todoOf(R, saved, all);
    box.innerHTML = '';
    const out = el('div');
    box.appendChild(out);
    out.textContent = 'asking the solver…';
    // the solver is only needed for limit hands that still want its grade
    let solverUp = true, down = '';
    if (todo.some(r => wantsSolver(r, saved, all))) {
      const ping = await PSSolver.ping();
      if (!ping.ok) { solverUp = false; down = DOWN(ping.why); }
    }
    await gradeTourney(R, tid, saved, all, solverUp, (k, n) => {
      out.textContent = 'grading… hand ' + (k + 1) + ' of ' + n + ' · each hand is saved as it finishes';
    });
    renderScore(box, saved, R, tid);
    if (down) box.insertBefore(el('div', 'dim trNote', down), box.firstChild);
  }
  /* a blunder: a miss the solver itself makes under 5% of the time (the Mistake rate page's "big" mistake) */
  const BLUNDER = 0.05;
  const CLASS = { fold: 'fold', check: 'passive', call: 'passive', aggressive: 'aggressive' };
  /* how often the solver makes the play you made: the share saved with the grade, or for a grade saved
     before that, read back from its strategy text ("BET:94% | CHECK:6%").  null: it named one play only;
     undefined: a multiway grade from before the share was kept, which cannot be told */
  function pOf(d) {
    if (d.p !== undefined) return d.p;
    const mine = CLASS[PSSolver.norm(String(d.you || '').split(' ')[0])];
    const mix = { fold: 0, passive: 0, aggressive: 0 };
    let found = false;
    for (const m of String(d.strategy || '').matchAll(/\b(fold|check|call|bet|raise|complete|bring-?in)[:\s]+(\d+(?:\.\d+)?)%/gi)) {
      mix[CLASS[PSSolver.norm(m[1])] || 'passive'] += +m[2] / 100; found = true;
    }
    // the text rounds to whole percents, so a share right at 5% may read either side: it is taken as printed
    if (found && mine) return mix[mine];
    return d.mw ? undefined : null;
  }
  const isBlunder = d => d.grade === 'incorrect' && (p => p != null && p < BLUNDER)(pOf(d));
  const count = (list, rows) => {
    const c = { correct: 0, incorrect: 0, split: 0, none: 0, blunder: 0 };
    list.forEach(g => c[g]++);
    if (rows) c.blunder = rows.filter(isBlunder).length;
    c.graded = c.correct + c.incorrect + c.split;
    return c;
  };
  const sG = d => d.grade, xG = d => d.x ? d.x.grade : 'none';

  function scoreRow(t, label, list, cls, showSplit) {
    const s = count(list.map(sG), list), x = count(list.map(xG)), tr = t.insertRow();
    if (cls) tr.className = cls;
    [label.replace(/ Street.*/, ''), s.correct, s.incorrect, s.blunder || '·', s.split, s.graded ? pc(s.correct / s.graded) : '—', s.none,
      x.correct, x.incorrect, x.graded ? pc(x.correct / x.graded) : '—', x.none]
      .filter((v, i) => i !== 4 || showSplit).forEach((v, i) => {
        const c = tr.insertCell(); c.textContent = v;
        if (i === (showSplit ? 7 : 6)) c.className = 'xcol';
        if (i === 3) c.className = s.blunder ? 'blunderN' : 'dim';
      });
  }

  function xText(x) {
    if (!x) return '—';
    if (x.grade === 'none') return '— ' + x.why;
    return (x.grade === 'correct' ? '✓ ' : '✗ ') + pc(x.eq) + ' against their cards · X-ray says ' + x.label;
  }

  /* a list of decisions, each opening its hand */
  function decTable(det, rows, tid, key, cells, home) {
    const t = el('table', 'tbl stats rvTbl');
    const hr = t.createTHead().insertRow();
    ['Hand', 'Game', 'Cards', '', 'Hand result'].forEach(x => { const th = document.createElement('th'); th.textContent = x; hr.appendChild(th); });
    rows.forEach(({ d, r }) => {
      const tr = t.insertRow();
      tr.dataset.back = key + '|' + d.id + '|' + d.ei;
      tr.insertCell().textContent = r.label || '#' + r.i;
      tr.insertCell().textContent = d.game;
      tr.insertCell().appendChild(cardsEl(d.cards));
      const w = tr.insertCell(); w.className = 'why';
      cells(d).forEach((s, i) => { if (i) w.appendChild(el('br')); w.appendChild(el(i ? 'small' : 'span', i ? 'dim' : null, s)); });
      const nc = tr.insertCell(); nc.textContent = sgn(r.net) + ' BB'; nc.className = r.net > 0 ? 'up' : r.net < 0 ? 'dn' : '';
      tr.style.cursor = 'pointer'; tr.onclick = () => openIn(d.tid || tid, d.id, { list: key, ei: d.ei, home: home || tid });
    });
    det.appendChild(t);
  }

  /* opt (the Final judgement): home — where ◂ goes back to; max — longest list shown */
  function renderScore(box, saved, R, tid, opt) {
    opt = opt || {};
    const home = opt.home || tid;
    const can = gradable(R);
    const ds = [], left = [];
    can.forEach(r => {
      const e = saved.hands[r.id];
      if (!e || !e.d) { left.push(r); return; }
      if (e.d.some(d => d.why === SOLVER_GONE)) left.push(r);
      e.d.forEach(d => ds.push(Object.assign({}, d, { id: r.id, tid: r.tid || tid, game: d.game || r.game, _r: r })));
    });
    if (!ds.length && !left.length) { box.appendChild(el('div', 'dim trNote', 'No decisions of yours in the games the solver plays.')); return; }
    const s = count(ds.map(sG), ds), x = count(ds.map(xG));
    const untold = ds.filter(d => d.grade === 'incorrect' && pOf(d) === undefined).length;
    const both = ds.filter(d => d.grade !== 'none' && d.x && d.x.grade !== 'none');
    const sOnBoth = count(both.map(sG));

    const k = el('div', 'trKpis rvTwin');
    const group = (title, cl) => { const g = el('div', 'rvGrp ' + (cl || '')); g.appendChild(el('div', 'rvGrpT', title)); const row = el('div', 'trKpis'); g.appendChild(row); k.appendChild(g); return row; };
    const kpi = (row, v, label, cl, tip) => { const d = el('div', 'kpi ' + (cl || '')); d.appendChild(el('b', null, String(v))); d.appendChild(el('small', null, label)); if (tip) d.title = tip; row.appendChild(d); };
    const g1 = group('Solver — what you could see');
    kpi(g1, s.graded ? pc(s.correct / s.graded) : '—', 'score');
    kpi(g1, s.correct, 'correct', 'up');
    kpi(g1, s.incorrect, 'incorrect', 'dn');
    kpi(g1, s.blunder, 'blunders', s.blunder ? 'blunder' : '', 'Of the incorrect decisions, the plays the solver itself makes under 5% of the time');
    if (s.split) kpi(g1, s.split, 'depends on the villain');
    kpi(g1, s.none, 'not graded');
    const g2 = group('X-ray — against the cards they held', 'xray');
    kpi(g2, x.graded ? pc(x.correct / x.graded) : '—', 'score');
    kpi(g2, x.correct, 'correct', 'up');
    kpi(g2, x.incorrect, 'incorrect', 'dn');
    kpi(g2, x.none, 'not graded');
    if (both.length) kpi(g2, sOnBoth.graded ? pc(sOnBoth.correct / sOnBoth.graded) : '—', 'solver score, same ' + both.length, '',
      'The solver’s score on just the decisions X-ray could grade, for a like-for-like comparison');
    box.appendChild(k);
    if (left.length) box.appendChild(el('div', 'trNote warnNote', left.length + ' hand' + (left.length === 1 ? '' : 's') + ' still to grade' +
      (ds.some(d => d.why === SOLVER_GONE) ? ' — the solver dropped some answers' : '') + '. Everything else is saved; Finish grading asks only for these.'));
    box.appendChild(el('div', 'dim trNote', ds.length + ' decisions. Solver: correct means its top play, or a play it makes at least 25% of the time; it judges what you could see, not how the cards fell. ' +
      'X-ray: your equity against the hands they actually held, wherever every opponent still in showed down — call when it beats the price, bet or raise when it beats your fair share, fold otherwise (two points of leeway). ' +
      'Neither knows stack depth, payouts or bounties.' +
      (s.split ? ' “Depends on the villain” is a multiway stud spot where your play fit the heads-up read against some opponents but not others.' : '')));

    if (s.graded || x.graded) {
      const t = el('table', 'tbl stats rvScore');
      const h0 = t.createTHead().insertRow(), hr = t.tHead.insertRow();
      const th = (row, txt, span, cl) => { const c = document.createElement('th'); c.textContent = txt; if (span) c.colSpan = span; if (cl) c.className = cl; row.appendChild(c); };
      th(h0, ''); th(h0, 'Solver', s.split ? 6 : 5); th(h0, 'X-ray', 4, 'xcol');
      ['', 'Correct', 'Incorrect', 'Blunders', 'Depends', 'Score', 'Not graded', 'Correct', 'Incorrect', 'Score', 'Not graded']
        .filter((v, i) => i !== 4 || s.split).forEach((v, i) => th(hr, v, 0, i === (s.split ? 7 : 6) ? 'xcol' : ''));
      const games = [...new Set(ds.map(d => d.game))];
      games.forEach(g => {
        const mine = ds.filter(d => d.game === g);
        if (games.length > 1) scoreRow(t, g, mine, 'game', s.split);
        [...new Set(mine.map(d => d.street))].forEach(st => scoreRow(t, st, mine.filter(d => d.street === st), 'street', s.split));
      });
      box.appendChild(t);
    }

    const why = (list, f) => {
      const w = {};
      list.forEach(d => { const y = f(d); if (y) w[y] = (w[y] || 0) + 1; });
      return Object.keys(w).sort((a, b) => w[b] - w[a]).map(y => w[y] + ' — ' + y).join('; ');
    };
    const sw = why(ds.filter(d => d.grade === 'none'), d => d.why), xw = why(ds.filter(d => !d.x || d.x.grade === 'none'), d => d.x ? d.x.why : 'X-ray not run');
    if (sw) box.appendChild(el('div', 'dim trNote', 'Solver not graded: ' + sw + '.'));
    if (xw) box.appendChild(el('div', 'dim trNote', 'X-ray not graded: ' + xw + '.'));
    if (untold) box.appendChild(el('div', 'dim trNote', untold + ' incorrect multiway decision' + (untold === 1 ? ' was' : 's were') +
      ' graded before blunders were tracked, so ' + (untold === 1 ? 'it is' : 'they are') + ' not counted as blunders either way. Regrade everything to sort them.'));

    const section = (key, title, rows, cells) => {
      if (!rows.length) return;
      const det = el('details', 'rvBad');
      det.dataset.key = key;
      const cut = opt.max && rows.length > opt.max;
      det.appendChild(el('summary', null, title + ' (' + rows.length + (cut ? ' — the first ' + opt.max + ' shown' : '') + ')'));
      decTable(det, (cut ? rows.slice(0, opt.max) : rows).map(d => ({ d: d, r: d._r })), tid, key, cells, home);
      box.appendChild(det);
    };
    const solverLine = d => (isBlunder(d) ? '‼ ' : '') + d.street + ': you ' + d.you + ', the solver says ' + d.solver + (d.strategy ? ' (' + d.strategy + ')' : '') +
      (isBlunder(d) ? ' — a blunder: it makes your play ' + pc(pOf(d)) + ' of the time' : '');
    section('blunder', 'Blunders — plays the solver almost never makes', ds.filter(isBlunder).sort((a, b) => pOf(a) - pOf(b)),
      d => [solverLine(d), 'X-ray: ' + xText(d.x)]);
    section('bad', 'Decisions to review — the solver disagreed', ds.filter(d => d.grade === 'incorrect' || d.grade === 'split'),
      d => [solverLine(d), 'X-ray: ' + xText(d.x)]);
    section('xbad', 'X-ray mistakes — against the cards they held', ds.filter(d => d.x && d.x.grade === 'incorrect'),
      d => [d.street + ': you ' + d.you + ' with ' + pc(d.x.eq) + ' against their cards — ' +
        (d.x.price ? 'the price was ' + pc(d.x.price) + ', ' : '') + 'fair share ' + pc(d.x.fair) + '. X-ray says ' + d.x.label + '.',
        'Solver: ' + (d.grade === 'none' ? 'not graded — ' + d.why : (d.grade === 'correct' ? '✓ ' : '✗ ') + (d.solver || '') + (d.strategy ? ' (' + d.strategy + ')' : ''))]);
    section('none', 'Not graded by the solver', ds.filter(d => d.grade === 'none'),
      d => [d.street + ': you ' + d.you, 'Why: ' + d.why + ' · X-ray: ' + xText(d.x)]);
    returnTo(box, home);
  }

  /* ---------- from a hand back to the review ---------- */
  let back = null;     // { tid, list, ei, id }: where a click into the replayer came from
  function syncBack() {
    const b = document.getElementById('reviewBack');
    if (!b) return;
    const now = global.PSApp && PSApp.loaded();
    b.hidden = !(back && now && now.tourneys.length === 1 && now.tourneys[0] === back.tid);
    const judge = back && back.home === 'judge';
    b.textContent = judge ? '◂ Final judgement' : '◂ Review';
    b.title = judge ? 'Back to the Final judgement' : 'Back to this tournament’s review and scorecard';
  }
  function goBack() {
    if (!back) return;
    back.scroll = true;
    PSHome.show('tourneys');
    if (back.home === 'judge') PSTourneys.judge(); else PSTourneys.open(back.tid);
  }
  /* the scorecard has just been drawn: if we came back from one of its hands, put that row in view */
  function returnTo(box, home) {
    if (!back || !back.scroll || back.home !== home) return;
    const det = back.list && box.querySelector('details[data-key="' + back.list + '"]');
    if (det) det.open = true;
    const tr = det && [...det.querySelectorAll('tr')].find(r => r.dataset.back === back.list + '|' + back.id + '|' + back.ei);
    const target = tr || box;
    setTimeout(() => {
      if (!box.isConnected || !back.scroll) return;     // the tournament was drawn again meanwhile: that one scrolls
      back.scroll = false;
      target.scrollIntoView({ block: 'center' });
      if (tr) { tr.classList.add('rvFlash'); setTimeout(() => tr.classList.remove('rvFlash'), 1600); }
    }, 60);
  }

  async function render(box, tid, who, hands, res) {
    // the EV tables for the games in this tournament, so starting hands can be rated
    if (global.PSEV) await Promise.all([...new Set(hands.map(h => h.game.key))].filter(g => PSEV.has(g)).map(g => PSEV.load(g)));
    const R = analyze(hands, who, res), s = PSLuck.summarize(res.recs);
    box.appendChild(el('h4', 'sec', 'Review'));
    const sum = el('div', 'shNotes lkIns');
    summary(R, res, s).forEach(x => sum.appendChild(el('p', null, x)));
    box.appendChild(sum);
    if (global.PSSolver && gradable(R).length) {
      const hd = el('h4', 'sec', 'Scorecard — solver and X-ray');
      hd.id = 'rvScoreHead';
      box.appendChild(hd);
      const holder = el('div');
      const bar = el('div', 'rvBtns');
      const go = el('button', 'btn'), redo = el('button', 'btn', 'Regrade everything');
      redo.title = 'Ask the solver again about every hand — each old grade stands until its new one is in';
      const label = saved => {
        const can = gradable(R), left = can.filter(r => needs(saved.hands[r.id]) === 'solver').length;
        const any = can.some(r => saved.hands[r.id]);
        go.textContent = !any ? 'Grade every decision' : left ? 'Finish grading (' + left + ' hand' + (left === 1 ? '' : 's') + ' left)' : 'Up to date';
        go.disabled = !!any && !left;
        go.className = 'btn' + (left ? ' primary' : '');
        redo.hidden = !any;
      };
      const run = all => {
        go.disabled = redo.disabled = true;
        solverPass(holder, R, tid, all).then(async () => { redo.disabled = false; label(await loadScore(tid)); });
      };
      go.onclick = () => run(false);
      redo.onclick = () => { if (confirm('Regrade every decision in this tournament with the solver? Each hand keeps its old grade until the new one is in.')) run(true); };
      bar.appendChild(go); bar.appendChild(redo);
      const saved = await loadScore(tid);
      const can = gradable(R);
      if (can.some(r => saved.hands[r.id])) {
        // grades from before the X-ray grade: add it now — no solver needed
        const add = can.filter(r => needs(saved.hands[r.id]) === 'xray');
        if (add.length && global.PSXray) {
          const note = el('div', 'dim trNote');
          holder.appendChild(note);
          for (let k = 0; k < add.length; k++) {
            note.textContent = 'adding the X-ray grade… hand ' + (k + 1) + ' of ' + add.length;
            await new Promise(ok => setTimeout(ok, 0));          // let the page breathe between hands
            try { addXray(saved.hands[add[k].id], add[k], who); } catch (e) { console.warn('xray', add[k].id, e); }
          }
          note.remove();
          await saveScore(tid, saved);
        }
        renderScore(holder, saved, R, tid);
      }
      label(saved);
      box.appendChild(holder);
      box.appendChild(bar);
    }
    stackChart(box, R, tid);
    list(box, 'Key mistakes — money in bad with cards to come', R.mistakes, tid);
    list(box, 'Well played', R.good, tid);
    list(box, 'Luck, not play — bad beats, suckouts, coolers', R.unlucky.concat(R.lucky, R.coolers).sort((a, b) => b.weight - a.weight), tid);
    list(box, 'Worth a second look', R.look, tid);
    box.appendChild(el('div', 'dim trNote', 'Mistakes and good plays at showdown are judged against the hands your opponents turned out to hold, so they are hindsight — a flag to replay the hand, not a verdict. ' +
      'Hands that never reached a showdown can only be rated by the money that went in and the starting hand. Click any hand to replay it inside the tournament.'));
    return R;
  }

  global.PSReview = {
    analyze, summary, render, openIn, syncBack, goBack, stored, pOf,
    // for the Final judgement: the same scorecard over many tournaments
    core: { loadScore, gradeTourney, todoOf, wantsSolver, gradable, needs, renderScore, count, isBlunder, pOf, DOWN, SOLVER_GONE },
  };
})(typeof window !== 'undefined' ? window : globalThis);
