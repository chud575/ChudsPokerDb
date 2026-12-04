/* ===========================================================================
   xray.js — the X-ray grade: every decision judged against the cards the
   opponents actually held, as if you could see through them.

   The solver grade reads a spot the way you saw it: your cards, their upcards
   or the board, and a range for what they might hold.  The X-ray grade takes
   the range away.  When every opponent still in the hand at a decision later
   showed their cards, your equity at that moment is worked out against those
   exact hands (the cards still to come are dealt at random, nothing else is
   assumed), and the play is scored on that equity alone:

     fold      worth 0
     check / call      equity × (pot + call) − call
     bet / raise       equity × (pot + call + one bet from everyone still in) − (call + bet)

   The best of those is the X-ray play.  So: call when equity beats the price,
   bet or raise when it beats your fair share (1 ÷ players in), fold otherwise.
   A play counts as correct when it is the best one, or would be with equity
   two points either way — closer than that is a coin toss with hindsight.

   It only looks one bet ahead: no later streets, no bluffs, no folds you could
   have caused.  That is what makes it a different lens, not a better solver.

   What it cannot see it leaves out, never guesses:
     · an opponent still in the hand who never showed
     · draw games before the last draw: a shown hand is what they finished with
     · the draws themselves (X-ray grades bets, not discards)
     · no-limit and pot-limit hands (the bet size is not one fixed unit)
   =========================================================================== */
(function (global) {
  'use strict';

  const VER = 1, EDGE = 0.02, SIMS = 2000, CAP = 4;
  const BIG = { turn: 1, river: 1, '5th': 1, '6th': 1, '7th': 1, draw2: 1, draw3: 1 };

  const cls = v => { v = String(v || '').toLowerCase(); return v === 'fold' ? 'fold' : v === 'bet' || v === 'raise' ? 'aggressive' : 'passive'; };

  /* the best play at a given equity; acts: the plays on offer */
  function bestAt(e, P, C, B, np, acts) {
    const ev = {
      fold: acts.fold ? 0 : -Infinity,
      passive: e * (P + C) - C,
      aggressive: acts.raise ? e * (P + C + B * np) - (C + B) : -Infinity,
    };
    return Object.keys(ev).sort((a, b) => ev[b] - ev[a])[0];
  }

  /* one hand, every decision the hero made in it, in the order PSSolver.spots lists them.
     -> [{ ei, grade: 'correct'|'incorrect'|'none', why, eq, best, bestLabel, price, fair }] */
  function grade(h, steps, who, spots) {
    const E = global.PSEquity, L = global.PSLuck;
    const fam = h.game.fam, key = E.evalKey(h.game.key);
    const none = (s, why) => ({ ei: s.ei, grade: 'none', why: why });
    const byEi = new Map();
    steps.forEach(s => { if (s.ei != null) byEi.set(s.ei, s); });
    const sb = +h.sb || 0, bb = +h.bb || sb * 2;
    const want = fam === 'stud' ? 7 : h.game.cards;
    const revealed = h.revealed || {};
    // draw rounds still ahead of an event, for the draw games
    const drawAfter = i => h.events.some((e, j) => j > i && (e.t === 'discard' || e.t === 'pat'));

    return spots.map(s => {
      if (s.kind === 'draw') return none(s, 'a draw — X-ray grades bets, not discards');
      if (h.game.betting === 'NL' || h.game.betting === 'PL') return none(s, 'no-limit or pot-limit — X-ray grades limit betting');
      if (h.game.noEval || h.board2) return none(s, 'no hand evaluator for this game');
      if (h.noUpcards) return none(s, 'this site leaves the upcards out of its histories');
      const ev = h.events[s.ei], st = byEi.get(s.ei);
      if (!ev || !st || !sb) return none(s, 'not readable');
      const pre = steps[st.i - 1] || steps[0];
      const me = pre.players.find(p => p.name === who);
      if (!me) return none(s, 'not readable');
      const opp = pre.players.filter(p => p.inHand && !p.folded && p.name !== who);
      if (!opp.length) return none(s, 'nobody left to play');
      if (opp.some(p => !revealed[p.name] || revealed[p.name].length < want)) return none(s, opp.length > 1 ? 'an opponent still in never showed' : 'their cards were never shown');
      if (fam === 'draw' && drawAfter(s.ei)) return none(s, 'before the last draw — only their final hand was shown');

      // the cards as they stood
      const mine = me.cards.filter(c => c.c).map(c => E.cid(c.c));
      const hands = [mine], need = [fam === 'stud' ? 7 - mine.length : 0];
      for (const p of opp) {
        let c = revealed[p.name].map(E.cid);
        if (fam === 'stud') {
          const n = p.cards.length;
          c = c.slice(0, n);
          // the upcards on the table must be the ones in the shown hand
          const ups = p.cards.map((x, k) => x.c && x.up ? [k, E.cid(x.c)] : null).filter(Boolean);
          if (ups.some(([k, x]) => c[k] !== x)) return none(s, 'the shown cards do not fit the table');
          need.push(7 - n);
        } else need.push(0);
        hands.push(c);
      }
      const board = fam === 'flop' ? (pre.board || []).map(E.cid) : [];
      const used = new Set();
      const all = [].concat(...hands, board);
      if (all.some(x => x < 0)) return none(s, 'not readable');
      for (const x of all) { if (used.has(x)) return none(s, 'the shown cards do not fit the table'); used.add(x); }
      // folded players' upcards are out of the deck
      pre.players.filter(p => p.inHand && p.folded && p.name !== who).forEach(p => p.cards.forEach(x => { if (x.c && x.up) used.add(E.cid(x.c)); }));
      const deck = [];
      for (let c = 0; c < 52; c++) if (!used.has(c)) deck.push(c);
      const boardNeed = fam === 'flop' ? 5 - board.length : 0;
      if (need.reduce((a, b) => a + b, boardNeed) > deck.length) return none(s, 'the deck runs out');
      const sp = { key: key, hands: hands, need: need, board: board, boardNeed: boardNeed, deck: deck,
        subsets: [hands.map((_, i) => i)], seed: h.id + '|x|' + s.ei, sims: SIMS };
      const eq = L.equity(sp).shares[0][0];

      // the price, and what was on offer
      const maxBet = pre.players.reduce((m, p) => Math.max(m, p.bet), 0);
      const C = Math.max(0, maxBet - me.bet);
      const P = pre.pot + pre.players.reduce((t, p) => t + p.bet, 0);
      const np = opp.length + 1;
      let bets = 0;
      for (let j = s.ei - 1; j >= 0; j--) {
        const e = h.events[j];
        if (e.t === 'street') break;
        if (e.t === 'act' && (e.verb === 'bet' || e.verb === 'raise')) bets++;
      }
      const B = BIG[pre.street] ? bb : sb;
      const acts = { fold: C > 0, raise: bets < CAP && me.stack > C };
      const best = bestAt(eq, P, C, B, np, acts);
      const ok = new Set([best, bestAt(Math.max(0, eq - EDGE), P, C, B, np, acts), bestAt(Math.min(1, eq + EDGE), P, C, B, np, acts)]);
      const played = ev.verb === 'bringin' ? 'passive' : cls(ev.verb);

      const belowBet = fam === 'stud' && pre.street === '3rd' && maxBet > 0 && maxBet < sb;
      const bringer = fam === 'stud' && pre.street === '3rd' && maxBet === 0;
      const label = best === 'fold' ? 'fold'
        : best === 'passive' ? (bringer ? 'bring in' : C > 0 ? 'call' : 'check')
        : bringer || belowBet ? 'complete' : C > 0 ? 'raise' : 'bet';
      return {
        ei: s.ei, grade: ok.has(played) ? 'correct' : 'incorrect', eq: eq, best: best, bestLabel: label,
        price: C > 0 ? C / (P + C) : 0, fair: 1 / np, np: np,
        ok: [...ok],   // the plays that count as right at this equity (the trainer grades any play against them)
      };
    });
  }

  global.PSXray = { grade, VER };
})(typeof window !== 'undefined' ? window : globalThis);
