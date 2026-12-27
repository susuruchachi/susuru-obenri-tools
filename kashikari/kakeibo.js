// --- 自分の帳簿：家計簿（収入・支出・振替・口座の通帳・予算・固定費・1年の流れ・検索・書き出し）---
// 依存: ledger.js（KL）。画面の部品（シート・トースト・保存）は app.js が ctx で渡す
// データ：kashikari_private/{uid}/tx/{id} = { kind: expense|income|transfer|adjust, date, amount, cat, account, toAccount, dir, title, memo, rec }
//         kashikari_private/{uid}/kakeibo/settings = { expenseCats, incomeCats, accounts, budget: { total, cats }, recurring }
// 固定費・定期収入の「いつまで」：endDate（その日までの回だけ）。「パス」：skip に何の分を入れる（入らない・見通しにも入らない）。消した固定費は recurringTrash（もどせる）
// 固定費・定期収入（毎月・毎年・毎週）は、その日になったら tx/rec_{固定費ID}_{何の分} として自動で入る（2回入れても1つ）。消した分は skip に覚えて入れ直さない
//   何の分（period）：毎月は YYYY-MM、毎年は YYYY、毎週は その日 YYYY-MM-DD
// 前借り（定期収入）・後払い（定期の支払い）：shifts/{id}。その分が自動で入るときに、前借り・後払いした額を差し引く（もう入っていれば、その記録の額を直す）
//   前借り：前借りした日に収入として入れる。後払い：「まだ払っていない」に出し、「払った」でその日の支出として入れる
const Kakeibo = (ctx) => {
  const { esc, yen, today, toast, run } = ctx;
  const pad = (n) => String(n).padStart(2, '0');
  const curYM = () => today().slice(0, 7);
  const addMonth = (m, n) => { let y = +m.slice(0, 4), mo = +m.slice(5, 7) + n; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return `${y}-${pad(mo)}`; };
  const daysIn = (m) => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
  const ymLabel = (m) => `${+m.slice(0, 4)}年${+m.slice(5, 7)}月`;
  const md = (d) => { const x = new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)); return `${+d.slice(5, 7)}/${+d.slice(8, 10)}(${'日月火水木金土'[x.getDay()]})`; };
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // 金額：全角・カンマ・¥ を取り、「1200+300-50」のような足し算・引き算もできる
  const calc = (s) => {
    const t = String(s ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[＋]/g, '+').replace(/[－ー−]/g, '-').replace(/[,，¥￥円\s]/g, '');
    if (!t) return 0;
    if (!/^[\d+-]+$/.test(t)) return parseInt(t.replace(/\D/g, ''), 10) || 0;
    const v = (t.match(/[+-]?\d+/g) || []).reduce((a, x) => a + parseInt(x, 10), 0);
    return Math.max(0, Math.min(v, 1e10));
  };
  const hasOp = (s) => /\d\s*[+＋\-－]\s*\d/.test(String(s || ''));

  const DEF = {
    expenseCats: [
      { id: 'food', name: '食費', icon: '🍙' }, { id: 'snack', name: 'おやつ・飲み物', icon: '🧃' }, { id: 'daily', name: '日用品', icon: '🧻' },
      { id: 'transport', name: '交通', icon: '🚃' }, { id: 'fun', name: '趣味・遊び', icon: '🎮' }, { id: 'clothes', name: '服・美容', icon: '👕' },
      { id: 'study', name: '勉強・本', icon: '📚' }, { id: 'phone', name: '通信・サブスク', icon: '📱' }, { id: 'home', name: '住まい', icon: '🏠' },
      { id: 'utility', name: '水道・光熱', icon: '💡' }, { id: 'health', name: '医療', icon: '🏥' }, { id: 'gift', name: '交際・プレゼント', icon: '🎁' },
      { id: 'other', name: 'その他', icon: '📦' },
    ],
    incomeCats: [
      { id: 'salary', name: '給料', icon: '💴' }, { id: 'parttime', name: 'バイト', icon: '💼' }, { id: 'allowance', name: 'お小遣い', icon: '🪙' },
      { id: 'gifted', name: 'もらった', icon: '🎁' }, { id: 'iother', name: 'その他', icon: '📦' },
    ],
    accounts: [{ id: 'wallet', name: '財布', icon: '👛', initial: 0 }, { id: 'bank', name: '銀行', icon: '🏦', initial: 0 }, { id: 'emoney', name: '電子マネー', icon: '📱', initial: 0 }],
    budget: { total: 0, cats: {} },
    recurring: [],
  };
  const arr = (a, d) => (Array.isArray(a) && a.length ? a : d);
  function settings() {
    const k = ctx.S().kb || {};
    return {
      expenseCats: arr(k.expenseCats, DEF.expenseCats), incomeCats: arr(k.incomeCats, DEF.incomeCats), accounts: arr(k.accounts, DEF.accounts),
      budget: { total: (k.budget && +k.budget.total) || 0, cats: (k.budget && k.budget.cats) || {} },
      recurring: Array.isArray(k.recurring) ? k.recurring : [],
      // 消した固定費（もどせる）：[{ ...固定費, deletedAt }]
      recurringTrash: Array.isArray(k.recurringTrash) ? k.recurringTrash : [],
      // 貸し借りを家計簿に入れる：{ on, account: いつもの口座, since: この日から, cat: 割り勘の自分の分・立て替えてもらった分の分類, links: { key: { account, off, as, cat } } }
      lend: {
        on: !(k.lend && k.lend.on === false), account: (k.lend && k.lend.account) || arr(k.accounts, DEF.accounts)[0].id,
        since: (k.lend && k.lend.since) || '', cat: (k.lend && k.lend.cat) || 'food',
        links: (k.lend && k.lend.links && typeof k.lend.links === 'object') ? k.lend.links : {},
      },
      // 一度きりの予定：[{ id, name, icon, date, end, budget, memo }]
      events: Array.isArray(k.events) ? k.events : [],
      // 航海日誌との連携コード（kashikari_links/{code}）
      link: typeof k.link === 'string' ? k.link : '',
      // 🎁 ほしい物：[{ id, name, icon, price, prio: 1〜3, when: 買う予定の日, cat, url, memo, saved: 貯まっている額, status: want|bought|gaveup, doneDate, paid, txId, createdAt }]
      wishes: Array.isArray(k.wishes) ? k.wishes : [],
      // ほしい物のお金を置いておく、いつもの口座（貯金箱など）
      wishAcct: typeof k.wishAcct === 'string' ? k.wishAcct : '',
      // 口座とは別のポイントカード：[{ id, name, icon, rate: 還元率（%）, initial: はじめのポイント }]
      pointCards: Array.isArray(k.pointCards) ? k.pointCards : [],
    };
  }
  const saveSettings = (next, msg) => run(KStore.saveKb(next), msg);
  const catOf = (kind, id) => {
    const s = settings(), list = kind === 'income' ? s.incomeCats : s.expenseCats;
    return list.find((c) => c.id === id) || { id, name: 'その他', icon: '📦' };
  };
  const acctOf = (id) => settings().accounts.find((a) => a.id === id) || { id, name: '（消した口座）', icon: '❔', initial: 0 };
  const txs = () => ctx.S().tx || [];
  const shifts = () => ctx.S().shifts || [];

  // ---- 貸し借りを家計簿に入れる（記録を2重に書かず、貸し借りの記録から毎回つくる。収入・支出には数えない）----
  //   lendout：出ていく（貸した・返した）、lendin：入る（借りた・返ってきた）、expense：割り勘の自分の分・立て替えてもらった分
  let vCache = { key: null, list: [] };
  function vtx() {
    const S = ctx.S();
    const ck = [S.loans, S.personal, S.kb, S.books, S.user && S.user.uid];
    if (vCache.key && ck.every((x, i) => x === vCache.key[i])) return vCache.list;
    const s = settings(), L = s.lend, out = [];
    if (L.on && S.user) {
      const me = S.user.uid;
      const add = (key, o) => {
        const k = L.links[key] || {};
        if (k.off || o.amount <= 0 || (L.since && o.date < L.since)) return;
        let kind = o.kind;
        if (o.canAs && (k.as || o.defAs) === 'off') return;
        if (o.canAs) kind = (k.as || o.defAs) === 'expense' ? 'expense' : 'lendin';
        // お札・小銭：家計簿の 🤝 の記録を開いて入れたもの（links[key].cashOut・cashIn）
        const cash = kind === 'lendout' || kind === 'lendin' ? { cashOut: k.cashOut || null, cashIn: k.cashIn || null } : {};
        out.push({ ...o, ...cash, id: 'v:' + key, key, virt: true, kind, account: o.noAcct ? '' : k.account || (o.parent && (L.links[o.parent] || {}).account) || L.account, cat: kind === 'expense' ? (k.cat || o.cat || L.cat) : '', memo: '', createdAt: k.at || o.at0 || 0, at: k.at || 0, time: k.time || '' });
      };
      S.books.forEach((b) => (S.loans[b.id] || []).forEach((l) => {
        const nm = (id) => b.names[id] || 'だれか', base = `b:${b.id}:${l.id}`, ttl = l.title || '（内容なし）';
        if (l.lender === me) {
          const lent = l.shares.filter((x) => x.to !== me).reduce((a, x) => a + x.amount, 0);
          if (!l.handoff) add(`${base}:out`, { kind: 'lendout', date: l.date, at0: l.createdAt, amount: lent, title: `${l.shares.map((x) => nm(x.to)).join('・')} に貸した`, sub: `${ttl}・${b.name}` });
          if (l.mode === 'split' && l.includeSelf && l.total) add(`${base}:self`, { kind: 'expense', date: l.date, at0: l.createdAt, amount: Math.max(0, l.total - lent), title: `${ttl}（自分の分）`, sub: `割り勘・${b.name}`, cat: L.cat });
          // 付け替え（rp.handoff）はお金が動いていないので入れない。付け替えでできた貸し（l.handoff）も、貸したときはお金が動いていない
          l.shares.forEach((x) => x.repayments.forEach((rp) => !rp.handoff && add(`${base}:r:${rp.id}`, {
            kind: 'lendin', date: rp.date, at0: idTime(rp.id), amount: rp.amount, title: rp.by && rp.by !== x.to ? `${nm(rp.by)} から返ってきた（${nm(x.to)} の肩代わり）` : `${nm(x.to)} から返ってきた`, sub: `${ttl}・${b.name}`,
          })));
        } else {
          const mine = l.shares.find((x) => x.to === me);
          if (!mine) return;
          // 借りた：肩代わりはお金が動いていないので入れない。割り勘・立て替えは支出（立て替えてもらった）、そのほかは現金で借りた
          // 付け替えで引き受けた借り：自分の出費（奢りなど）として入れるのがはじめ
          const defAs = l.via ? 'off' : l.handoff ? 'expense' : (l.mode === 'split' || l.paidTo || l.paidToName) ? 'expense' : 'cash';
          add(`${base}:in`, { kind: 'lendin', canAs: true, defAs, date: l.date, at0: l.createdAt, amount: mine.amount, title: l.handoff ? `${nm(l.handoff.from)} の分を引き受けた（${nm(l.lender)} に返す）` : defAs === 'expense' ? `${ttl}（${nm(l.lender)} が立て替え）` : `${nm(l.lender)} から借りた`, sub: `${ttl}・${b.name}` });
          mine.repayments.forEach((rp) => { if (rp.handoff) return; if (!rp.by || rp.by === me) add(`${base}:r:${rp.id}`, { kind: 'lendout', date: rp.date, at0: idTime(rp.id), amount: rp.amount, title: `${nm(l.lender)} に返した`, sub: `${ttl}・${b.name}` }); });
        }
      }));
      (S.personal || []).forEach((e) => {
        const who = e.who || '（名前なし）', ttl = e.title || '自分だけの貸し借り', lent = e.dir === 'lent';
        if (lent) add(`p:${e.id}`, { kind: 'lendout', date: e.date, at0: e.createdAt, amount: e.amount, title: `${who} に貸した`, sub: ttl });
        else add(`p:${e.id}`, { kind: 'lendin', canAs: true, defAs: 'cash', date: e.date, at0: e.createdAt, amount: e.amount, title: `${who} から借りた`, sub: ttl });
        e.repayments.forEach((rp) => {
          // 預かり（出してもらう・あずけた）の「使った」：借りた側は、預かったお金から払った（収入・支出には数えない）。貸した側は、あずけた先で使った分（自分の支出）
          if (rp.used) {
            if (lent) add(`p:${e.id}:r:${rp.id}`, { kind: 'expense', date: rp.date, at0: idTime(rp.id), amount: rp.amount, title: `${who} が使った${rp.note ? `（${rp.note}）` : ''}`, sub: ttl, cat: L.cat, noAcct: true });
            else add(`p:${e.id}:r:${rp.id}`, { kind: 'lendout', date: rp.date, at0: idTime(rp.id), amount: rp.amount, title: `${rp.note || ttl}に使った（${who} のお金）`, sub: ttl, parent: `p:${e.id}` });
            return;
          }
          add(`p:${e.id}:r:${rp.id}`, { kind: lent ? 'lendin' : 'lendout', date: rp.date, at0: idTime(rp.id), amount: rp.amount, title: lent ? `${who} から返ってきた` : `${who} に返した`, sub: ttl, parent: `p:${e.id}` });
        });
      });
    }
    vCache = { key: ck, list: out };
    return out;
  }
  const all = () => txs().concat(vtx());

  // ---- 固定費の繰り返し（毎月・毎年・毎週）と「何の分」----
  const WD = '日月火水木金土';
  const freqOf = (r) => (r.freq === 'year' || r.freq === 'week' ? r.freq : 'month');
  const startDateOf = (r) => (/^\d{4}-\d{2}-\d{2}$/.test(r.startDate || '') ? r.startDate : `${/^\d{4}-\d{2}$/.test(r.start || '') ? r.start : curYM()}-01`);
  const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseD = (x) => new Date(+x.slice(0, 4), +x.slice(5, 7) - 1, +x.slice(8, 10));
  const addDays = (x, n) => { const d = parseD(x); d.setDate(d.getDate() + n); return ymdOf(d); };
  // from〜to（日付）の間の回：[{ period, date }]
  const endOf = (r) => (/^\d{4}-\d{2}-\d{2}$/.test(r.endDate || '') ? r.endDate : '');
  const isSkip = (r, p) => (r.skip || []).includes(p);
  function occurrences(r, from, to, max) {
    const out = [], f = freqOf(r), st = startDateOf(r), lim = max || 60, end = endOf(r);
    if (end && to > end) to = end;
    if (to < from) return out;
    if (f === 'month') {
      // 毎月：はじめた月から（はじめた月は、その日をすぎていてもその月の分から）
      let m = (from > st ? from : st).slice(0, 7);
      for (let n = 0; m <= to.slice(0, 7) && n < lim; m = addMonth(m, 1), n++) {
        const date = `${m}-${pad(Math.min(r.day || 1, daysIn(m)))}`;
        if (date >= from && date <= to) out.push({ period: m, date });
      }
    } else if (f === 'year') {
      const mo = Math.min(12, Math.max(1, r.month || 1));
      for (let y = Math.max(+from.slice(0, 4), +st.slice(0, 4)), n = 0; y <= +to.slice(0, 4) && n < lim; y++, n++) {
        const date = `${y}-${pad(mo)}-${pad(Math.min(r.day || 1, daysIn(`${y}-${pad(mo)}`)))}`;
        if (date >= from && date <= to && date >= st) out.push({ period: String(y), date });
      }
    } else {
      let d = parseD(from > st ? from : st);
      while (d.getDay() !== ((r.wday || 0) % 7)) d.setDate(d.getDate() + 1);
      for (let n = 0; ymdOf(d) <= to && n < lim; n++, d.setDate(d.getDate() + 7)) out.push({ period: ymdOf(d), date: ymdOf(d) });
    }
    return out;
  }
  const freqLabel = (r) => { const f = freqOf(r); return f === 'year' ? `毎年${r.month || 1}/${r.day || 1}` : f === 'week' ? `毎週${WD[(r.wday || 0) % 7]}曜` : `毎月${(r.day || 1) >= 31 ? '末' : (r.day || 1) + '日'}`; };
  const periodLabel = (p) => (/^\d{4}$/.test(p) ? `${p}年分` : /^\d{4}-\d{2}$/.test(p) ? `${+p.slice(0, 4)}年${+p.slice(5, 7)}月分` : /^\d{4}-\d{2}-\d{2}$/.test(p) ? `${md(p)}分` : p);
  const recName = (r) => r.title || catOf(r.kind, r.cat).name;
  const ymdLabel = (d) => `${+d.slice(0, 4)}/${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  // 次の回（パスした回はとばす）
  const nextOcc = (r) => { const now = today(), to = freqOf(r) === 'year' ? `${+now.slice(0, 4) + 6}-12-31` : addDays(now, 400); return occurrences(r, addDays(now, 1), to, 400).find((o) => !isSkip(r, o.period)) || null; };
  const recEnded = (r) => { const e = endOf(r); return !!e && e < today(); };
  const recTxId = (r, p) => `rec_${r.id}_${p}`;
  const shiftSum = (rid, p, exceptId) => shifts().filter((x) => x.rec === rid && x.period === p && x.id !== exceptId).reduce((a, x) => a + x.amount, 0);
  const shiftWord = (r) => (r.kind === 'income' ? '前借り' : '後払い');
  // その分がもう自動で入っていたら、前借り・後払いの合計（sum）に合わせて額を直す
  function recTxOps(r, p, sum) {
    const t = txs().find((x) => x.id === recTxId(r, p));
    if (!t) return [];
    const base = t.base || r.amount, body = { ...t, amount: Math.max(0, base - sum), base, shifted: sum };
    delete body.id;
    return [{ op: 'set', col: 'tx', id: t.id, body }];
  }

  // ---- 同じ日の中の順番 ----
  //   ordAt：並べる時刻（ms）。at（並べ替え・何時ごろ）> time > createdAt（入れたとき）。あとの日に入れた記録は、その日のいちばん最後になる
  const atOf = (date, time) => { const [h, m] = String(time).split(':').map(Number); return new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h || 0, m || 0).getTime(); };
  const idTime = (id) => { const n = parseInt(String(id || '').slice(0, 8), 36); return n > 1.4e12 && n < 4e12 ? n : 0; };
  const ordAt = (t) => t.at || (t.time ? atOf(t.date, t.time) : 0) || t.createdAt || 0;
  const byOrder = (x, y) => x.date.localeCompare(y.date) || ordAt(x) - ordAt(y);
  const timeOf = (t) => (t.time && (!t.at || t.at === atOf(t.date, t.time)) ? t.time : '');
  // 残高を合わせた記録の「そのときのほんとうの残高」：target（なければ数えたお札・小銭の合計）。あれば、合わせる額は前の記録から毎回計算する
  const tgtOf = (t) => (t.target != null ? t.target : hasCounts(t.coins) ? countSum(t.coins) : null);
  let adjCache = { key: null, map: {} };
  function adjMap() {
    const S = ctx.S(), key = [S.tx, vtx(), S.kb];
    if (adjCache.key && key.every((x, i) => x === adjCache.key[i])) return adjCache.map;
    const map = {};
    adjCache = { key, map };
    const list = all().slice().sort(byOrder);
    settings().accounts.forEach((a) => {
      let bal = a.initial || 0;
      list.forEach((t) => {
        const g = t.kind === 'adjust' && t.account === a.id ? tgtOf(t) : null;
        if (g != null) { map[t.id] = g - bal; bal = g; } else bal += effect(t, a.id);
      });
    });
    return map;
  }
  // お札・小銭を数えている口座（財布など）
  const cashAcct = (id) => { const a = settings().accounts.find((x) => x.id === id); return !!(a && a.cash && hasCounts(a.cash.counts)); };
  // 口座に効く額（出ていく：マイナス、入る：プラス）
  function effect(t, acct) {
    let v = 0;
    if (t.kind === 'expense' && t.account === acct) v -= t.amount - ptsUse(t);
    if (t.kind === 'income' && t.account === acct) v += t.amount;
    if (t.kind === 'transfer') { if (t.account === acct) v -= t.amount; if (t.toAccount === acct) v += t.amount; }
    if (t.kind === 'adjust' && t.account === acct) { const m = tgtOf(t) != null ? adjMap()[t.id] : undefined; v += m !== undefined ? m : t.dir === 'minus' ? -t.amount : t.amount; }
    if (t.kind === 'lendout' && t.account === acct) v -= t.amount;
    if (t.kind === 'lendin' && t.account === acct) v += t.amount;
    return v;
  }
  const balance = (a) => (a.initial || 0) + all().reduce((s, t) => s + effect(t, a.id), 0);

  // ---- ポイント ----
  //   もと：口座（accounts[].rate：還元率%・pinit：はじめのポイント）と、口座とは別のポイントカード（pointCards）。id は a:口座ID・c:カードID
  //   支出でつく：口座の還元率（tx.pts.a で手で直せる）＋ えらんだカードの還元率（tx.pts.c）。ポイントで払った分（tx.pts.use・src）は口座から出ていかない
  function ptsUse(t) { return t.kind === 'expense' && t.pts ? Math.min(t.amount, t.pts.use || 0) : 0; }
  const cardOf = (id) => settings().pointCards.find((c) => c.id === id);
  const rateCalc = (base, rate) => Math.floor((Math.max(0, base) * (+rate || 0)) / 100);
  function earnA(t) {
    if (t.kind !== 'expense') return 0;
    if (t.pts && t.pts.a != null) return t.pts.a;
    const a = settings().accounts.find((x) => x.id === t.account);
    return a ? rateCalc(t.amount - ptsUse(t), a.rate) : 0;
  }
  function earnC(t) {
    if (t.kind !== 'expense' || !t.pts || !t.pts.card) return 0;
    if (t.pts.c != null) return t.pts.c;
    const c = cardOf(t.pts.card);
    return c ? rateCalc(t.amount - ptsUse(t), c.rate) : 0;
  }
  function ptsSrcs() {
    const s = settings();
    return [...s.accounts.filter((a) => +a.rate > 0 || +a.pinit || txs().some((t) => t.pts && t.pts.src === 'a:' + a.id)).map((a) => ({ id: 'a:' + a.id, name: a.name, icon: a.icon, rate: +a.rate || 0, initial: +a.pinit || 0, acct: a.id })),
      ...s.pointCards.map((c) => ({ id: 'c:' + c.id, name: c.name, icon: c.icon || '🎫', rate: +c.rate || 0, initial: +c.initial || 0, card: c.id }))];
  }
  // そのもとの、つけた・使った（期間をしぼるときは from・to：YYYY-MM-DD）
  function ptsFlow(src, from, to) {
    let earn = 0, use = 0;
    txs().forEach((t) => {
      if (t.kind !== 'expense' || (from && t.date < from) || (to && t.date > to)) return;
      if (src === 'a:' + t.account) earn += earnA(t);
      if (t.pts && src === 'c:' + t.pts.card) earn += earnC(t);
      if (t.pts && t.pts.src === src) use += ptsUse(t);
    });
    return { earn, use };
  }
  const ptsNow = (src) => { const x = ptsSrcs().find((y) => y.id === src), f = ptsFlow(src); return (x ? x.initial : 0) + f.earn - f.use; };
  const ptLine = (t) => { const e = earnA(t) + earnC(t), u = ptsUse(t); return e || u ? `🎯 ${e ? `+${e}pt` : ''}${e && u ? '・' : ''}${u ? `${u}pt で払った` : ''}` : ''; };

  function monthSum(m) {
    let inc = 0, exp = 0, lout = 0, lin = 0; const byCat = {};
    all().forEach((t) => {
      if (!t.date.startsWith(m)) return;
      if (t.kind === 'income') inc += t.amount;
      if (t.kind === 'expense') { exp += t.amount; byCat[t.cat] = (byCat[t.cat] || 0) + t.amount; }
      if (t.kind === 'lendout') lout += t.amount;
      if (t.kind === 'lendin') lin += t.amount;
    });
    return { inc, exp, byCat, lout, lin };
  }

  const KB = { wishDone: '', sub: 'month', month: curYM(), year: curYM().slice(0, 4), sMode: 'year', sMonth: curYM(), sFrom: '', sTo: '', cat: '', search: '', acct: '', evOpen: '', evAll: false, evFor: '', showOff: false, linkErr: '' };

  // ---------- 画面 ----------
  function view(lendView) {
    const S = ctx.S();
    const tab = (v, t) => `<button role="tab" data-act="kb-sub" data-v="${v}" aria-selected="${KB.sub === v}">${t}</button>`;
    let h = `<section class="sec"><div class="kb-tabs" role="tablist">${tab('month', '📅 家計簿')}${tab('accounts', '👛 口座')}${tab('events', '🎟 予定')}${tab('wish', '🎁 ほしい物')}${tab('lend', '🤝 貸し借り')}${tab('stats', '📊 統計')}${tab('settings', '⚙️ 設定')}</div></section>`;
    if (KB.sub === 'lend') return h + lendView();
    if (!S.txReady || !S.kbReady) return h + `<section class="sec"><p class="empty">読み込み中…</p></section>`;
    if (KB.sub === 'accounts') return h + viewAccounts();
    if (KB.sub === 'year' || KB.sub === 'stats') return h + viewStats();
    if (KB.sub === 'events') return h + viewEvents();
    if (KB.sub === 'wish') return h + viewWish();
    if (KB.sub === 'settings') return h + viewSettings();
    return h + (KB.month === curYM() ? warnBlock() : '') + viewMonth();
  }

  function viewMonth() {
    const s = settings(), m = KB.month, sum = monthSum(m), cur = m === curYM();
    let h = `<section class="sec">
      <div class="kb-nav"><button class="btn small" data-act="kb-month" data-v="-1" aria-label="前の月">◀</button>
        <h2 class="display">${ymLabel(m)}</h2>
        <button class="btn small" data-act="kb-month" data-v="1" aria-label="次の月">▶</button>
        ${cur ? '' : '<button class="btn small" data-act="kb-month" data-v="0">今月</button>'}
        <span class="grow"></span><button class="btn primary small" data-act="kb-new" data-v="expense">＋ 入れる</button></div>
      <div class="kb-sum">
        <div class="bal in"><span class="label">収入</span><span class="num">${yen(sum.inc)}</span></div>
        <div class="bal out"><span class="label">支出</span><span class="num">${yen(sum.exp)}</span></div>
        <div class="bal"><span class="label">収支</span><span class="num" style="color:${sum.inc - sum.exp >= 0 ? 'var(--signal)' : 'var(--danger-text)'}">${sum.inc - sum.exp < 0 ? '−' : ''}${yen(Math.abs(sum.inc - sum.exp))}</span></div>
      </div>
      ${sum.lout || sum.lin ? `<p class="hint">🤝 貸し借りで 出た <b class="num out">${yen(sum.lout)}</b>・入った <b class="num in">${yen(sum.lin)}</b>（収入・支出には数えていません）</p>` : ''}
      ${budgetBlock(m, sum)}
    </section>${eventBlock(m)}${shiftBlock()}`;
    // 分類ごと
    const cats = Object.entries(sum.byCat).sort((a, b) => b[1] - a[1]);
    if (cats.length) {
      h += `<section class="sec"><h3 class="sec-title"><span class="mark">◔</span> 何に使った？<span class="grow"></span>${KB.cat ? '<button class="btn link" data-act="kb-cat-filter" data-v="">ぜんぶ見る</button>' : ''}</h3>
        <ul class="kb-cats">${cats.map(([id, v]) => {
          const c = catOf('expense', id), b = +s.budget.cats[id] || 0, w = Math.round((v / sum.exp) * 100);
          const over = b && v > b;
          return `<li><button data-act="kb-cat-filter" data-v="${esc(id)}" aria-pressed="${KB.cat === id}">
            <span class="kb-cat-name">${esc(c.icon)} ${esc(c.name)}</span><span class="num">${yen(v)}</span>
            <span class="meter"><span style="width:${b ? Math.min(100, Math.round((v / b) * 100)) : w}%" class="${over ? 'over' : ''}"></span></span>
            <small>${b ? `予算 ${yen(b)}${over ? `・<b class="over-t">${yen(v - b)} オーバー</b>` : `・あと ${yen(b - v)}`}` : `${w}%`}</small></button></li>`;
        }).join('')}</ul></section>`;
    }
    // 一覧（さがす）
    h += `<section class="sec"><div class="field"><label for="kb-search">🔍 さがす（内容・メモ・分類・金額。ぜんぶの月から）</label>
      <input id="kb-search" class="plain-input" data-bind="kb.search" value="${esc(KB.search)}" placeholder="例：コンビニ"></div>`;
    let list;
    if (KB.search.trim()) {
      const q = KB.search.trim().toLowerCase();
      list = all().filter((t) => {
        const c = t.kind === 'income' || t.kind === 'expense' ? catOf(t.kind, t.cat).name : '';
        return [t.title, t.memo, t.sub || '', c, String(t.amount), acctOf(t.account).name].join(' ').toLowerCase().includes(q);
      });
      const ex = list.filter((t) => t.kind === 'expense').reduce((a, t) => a + t.amount, 0), inc = list.filter((t) => t.kind === 'income').reduce((a, t) => a + t.amount, 0);
      h += `<p class="hint">${list.length}件・支出 ${yen(ex)}・収入 ${yen(inc)}</p>`;
    } else {
      list = all().filter((t) => t.date.startsWith(m) && (!KB.cat || (t.kind === 'expense' && t.cat === KB.cat)));
      if (KB.cat) h += `<p class="hint">${esc(catOf('expense', KB.cat).icon)} ${esc(catOf('expense', KB.cat).name)} だけ出しています</p>`;
    }
    h += dayList(list, !!KB.search.trim()) + '</section>';
    return h;
  }

  // 前借り・後払い：まだ払っていない後払いと、これから入る分の前借り
  function shiftBlock() {
    const s = settings(), now = today();
    const items = shifts().map((x) => ({ x, r: s.recurring.find((r) => r.id === x.rec) })).filter(({ x, r }) => r && (x.kind === 'defer' ? !x.paid : !txs().some((t) => t.id === recTxId(r, x.period))));
    if (!items.length) return '';
    items.sort((a, b) => (a.x.kind === b.x.kind ? (a.x.date || '9').localeCompare(b.x.date || '9') : a.x.kind === 'defer' ? -1 : 1));
    return `<section class="sec"><h3 class="sec-title"><span class="mark">🔁</span> 前借り・後払い</h3><ul class="lines">${items.map(({ x, r }) => {
      const c = catOf(r.kind, r.cat), lbl = periodLabel(x.period);
      if (x.kind === 'defer') {
        const n = x.date ? Math.round((parseD(x.date) - parseD(now)) / 86400000) : null;
        const due = x.date ? `<span class="tag ${n < 0 ? 'due' : n <= 3 ? 'part' : 'soft'}">⏰ ${esc(md(x.date))}・${n < 0 ? `すぎ（${-n}日）` : n === 0 ? '今日' : `あと${n}日`}</span>` : '';
        return `<li><div class="who">${esc(c.icon)} ${esc(recName(r))}（${esc(lbl)}）<small>後払い・まだ払っていない</small>${due}</div>
          <div class="amt out">${yen(x.amount)}<br><button class="btn small" data-act="kb-shift-edit" data-id="${esc(x.id)}">払った</button></div></li>`;
      }
      const left = Math.max(0, r.amount - shiftSum(r.id, x.period));
      return `<li><div class="who">${esc(c.icon)} ${esc(recName(r))}（${esc(lbl)}）から前借り<small>${esc(lbl)}は ${yen(left)} になります${x.date ? '・' + esc(md(x.date)) + 'に前借り' : ''}</small></div>
        <div class="amt in">${yen(x.amount)}<br><button class="btn small" data-act="kb-shift-edit" data-id="${esc(x.id)}">見る</button></div></li>`;
    }).join('')}</ul></section>`;
  }
  const unpaidDefers = () => { const s = settings(); return shifts().filter((x) => x.kind === 'defer' && !x.paid && s.recurring.some((r) => r.id === x.rec)); };

  // ---- 一度きりの予定（遊びに行く など）と、その予算 ----
  const events = () => settings().events;
  const evEnd = (e) => e.end || e.date;
  const evSpent = (e) => txs().filter((t) => t.kind === 'expense' && t.event === e.id).reduce((a, t) => a + t.amount, 0);
  const evWhen = (e) => {
    const n = KL.daysLeft(e.date), ne = KL.daysLeft(evEnd(e));
    return ne < 0 ? 'おわった' : n > 0 ? `あと${n}日` : n === 0 ? '今日' : 'いま';
  };
  const evDate = (e) => `${md(e.date)}${e.end && e.end !== e.date ? '〜' + md(e.end) : ''}`;
  // まだ使っていない予定の予算（その月のこれからの予定の分）
  const evReserve = (m) => events().filter((e) => evEnd(e) >= today() && e.date.slice(0, 7) <= m && evEnd(e).slice(0, 7) >= m).reduce((a, e) => a + Math.max(0, (e.budget || 0) - evSpent(e)), 0);
  function eventCard(e, open) {
    const sp = evSpent(e), b = e.budget || 0, left = b - sp, pct = b ? Math.min(100, Math.round((sp / b) * 100)) : 0, w = evWhen(e);
    const list = open ? txs().filter((t) => t.kind === 'expense' && t.event === e.id).sort((x, y) => y.date.localeCompare(x.date)) : [];
    return `<article class="entry ev"><div class="entry-head"><h3>${esc(e.icon || '🎟')} ${esc(e.name)}</h3><time>${esc(evDate(e))}</time></div>
      <div class="row between"><span class="tag ${w === 'おわった' ? 'soft' : w === '今日' || w === 'いま' ? 'part' : 'soft'}">${esc(w)}</span>
        <span class="num">${b ? `予算 ${yen(b)}・` : ''}使った ${yen(sp)}${b ? (left >= 0 ? `・<b style="color:var(--brass-bright)">あと ${yen(left)}</b>` : `・<b class="over-t">${yen(-left)} オーバー</b>`) : ''}</span></div>
      ${b ? `<span class="meter big"><span style="width:${pct}%" class="${left < 0 ? 'over' : ''}"></span></span>` : ''}
      ${e.memo ? `<p class="memo">${esc(e.memo)}</p>` : ''}
      ${open ? (list.length ? `<ul class="kb-list">${list.map(txLine).join('')}</ul>` : '<p class="hint">まだこの予定で使った記録はありません。</p>') : ''}
      <div class="row end"><button class="btn small" data-act="kb-ev-open" data-id="${esc(e.id)}">${open ? 'とじる' : `くわしく${sp ? `（${txs().filter((t) => t.event === e.id).length}件）` : ''}`}</button>
        <button class="btn small" data-act="kb-ev-edit" data-id="${esc(e.id)}">直す</button>
        ${w !== 'おわった' || open ? `<button class="btn small primary" data-act="kb-ev-add" data-id="${esc(e.id)}">＋ 使ったのを入れる</button>` : ''}</div></article>`;
  }
  function viewEvents() {
    const now = today(), list = events().slice();
    const up = list.filter((e) => evEnd(e) >= now).sort((a, b) => a.date.localeCompare(b.date));
    const past = list.filter((e) => evEnd(e) < now).sort((a, b) => b.date.localeCompare(a.date));
    return `<section class="sec">
      <h2 class="sec-title"><span class="mark">🎟</span> 予定と予算<span class="grow"></span><button class="btn primary small" data-act="kb-ev-edit" data-id="">＋ 予定を足す</button></h2>
      <p class="hint">遊びに行く・旅行・誕生日など、一度きりの予定に予算を決めておけます。家計簿に入れるときに予定をえらぶと、あといくら使えるかが出ます。</p>
      ${up.length ? `<div class="entries">${up.map((e) => eventCard(e, KB.evOpen === e.id)).join('')}</div>` : '<p class="empty">これからの予定はありません。<br>「＋ 予定を足す」から書きましょう。</p>'}
    </section>${koukaiBlock()}${forecastBlock()}
    ${past.length ? `<section class="sec"><h3 class="sec-title"><span class="mark">✦</span> おわった予定</h3><div class="entries">${past.slice(0, KB.evAll ? 999 : 5).map((e) => eventCard(e, KB.evOpen === e.id)).join('')}</div>
      ${past.length > 5 && !KB.evAll ? `<button class="btn link" data-act="kb-ev-all">ぜんぶ見る（${past.length}件）</button>` : ''}</section>` : ''}`;
  }
  // 家計簿の月：その月の予定
  function eventBlock(m) {
    const list = events().filter((e) => e.date.slice(0, 7) <= m && evEnd(e).slice(0, 7) >= m).sort((a, b) => a.date.localeCompare(b.date));
    if (!list.length) return '';
    return `<section class="sec"><h3 class="sec-title"><span class="mark">🎟</span> ${+m.slice(5, 7)}月の予定<span class="grow"></span><button class="btn link" data-act="kb-sub" data-v="events">予定を見る</button></h3>
      <ul class="lines">${list.map((e) => { const sp = evSpent(e), b = e.budget || 0; return `<li><div class="who">${esc(e.icon || '🎟')} ${esc(e.name)}<small>${esc(evDate(e))}・${esc(evWhen(e))}</small></div>
        <div class="amt">${b ? (b - sp >= 0 ? `あと ${yen(b - sp)}` : `<span class="over-t">${yen(sp - b)} オーバー</span>`) : `使った ${yen(sp)}`}<br><small class="faint">${b ? `予算 ${yen(b)}・使った ${yen(sp)}` : ''}</small></div></li>`; }).join('')}</ul></section>`;
  }
  // 家計簿に入れるとき：予定をえらぶ（おわって30日たったものは出さない）
  function eventField(X) {
    const lim = addDays(today(), -30), list = events().filter((e) => evEnd(e) >= lim || e.id === X.event).sort((a, b) => a.date.localeCompare(b.date));
    if (!list.length) return '';
    return `<fieldset><legend>予定（なくてもOK）</legend><div class="filters">${list.map((e) => `<button type="button" class="pillbtn" data-act="kb-pick-event" data-v="${esc(e.id)}" aria-pressed="${X.event === e.id}">${esc(e.icon || '🎟')} ${esc(e.name)}・${esc(md(e.date))}</button>`).join('')}</div></fieldset>`;
  }

  function budgetBlock(m, sum) {
    const total = settings().budget.total;
    if (!total) return `<p class="hint">予算を決めると、あといくら使えるかが出ます（⚙️ 設定 → 予算）</p>`;
    const left = total - sum.exp, pct = Math.min(100, Math.round((sum.exp / total) * 100));
    let pace = '', reserve = '';
    if (m === curYM()) {
      const days = daysIn(m) - +today().slice(8, 10) + 1, rv = evReserve(m), ws = Math.max(0, wishMonthSaved(m)), free = left - rv - ws;
      pace = left > 0 ? `・今日から1日 ${yen(Math.floor(Math.max(0, free) / days))} まで（あと${days}日）` : '';
      const parts = [rv ? `🎟 予定の分 ${yen(rv)} を残しておく` : '', ws ? `🎁 ほしい物に今月貯めた ${yen(ws)} をのぞく` : ''].filter(Boolean);
      if (parts.length) reserve = `<small class="hint">${parts.join('・')}と、使えるのは${free >= 0 ? `あと <b style="color:var(--brass-bright)">${yen(free)}</b>` : `<b class="over-t">${yen(-free)} たりない</b>`}</small>`;
    }
    return `<div class="kb-budget"><div class="row between"><span>予算 ${yen(total)}</span><span class="num" style="color:${left < 0 ? 'var(--danger-text)' : 'var(--brass-bright)'}">${left < 0 ? `${yen(-left)} オーバー` : `あと ${yen(left)}`}</span></div>
      <span class="meter big"><span style="width:${pct}%" class="${left < 0 ? 'over' : ''}"></span></span><small class="hint">${pct}% 使いました${pace}</small>${reserve ? '<br>' + reserve : ''}</div>`;
  }

  function txLine(t) {
    let icon, name, amt, cls, sub;
    if (t.kind === 'transfer') { icon = '🔁'; name = t.title || '振替'; amt = yen(t.amount); cls = ''; sub = `${acctOf(t.account).name} → ${acctOf(t.toAccount).name}`; if (t.wish) { const ww = settings().wishes.find((x) => x.id === t.wish); if (ww) sub += `・🎁 ${ww.name}${t.wdir === 'out' ? 'の貯金から' : 'のため'}`; } if (hasCounts(t.cashOut) || hasCounts(t.cashIn)) sub += `・🪙 ${countsLine(hasCounts(t.cashOut) ? t.cashOut : t.cashIn)}`; }
    else if (t.kind === 'adjust') { const ef = effect(t, t.account); icon = '⚖️'; name = t.title || '残高を合わせた'; amt = (ef < 0 ? '−' : '+') + yen(Math.abs(ef)); cls = ''; sub = acctOf(t.account).name + (tgtOf(t) != null ? `・ほんとうの残高 ${yen(tgtOf(t))}` : ''); }
    else if (t.kind === 'lendout' || t.kind === 'lendin') { icon = '🤝'; name = t.title; amt = (t.kind === 'lendin' ? '+' : '−') + yen(t.amount); cls = 'lend'; sub = `${t.sub}・${acctOf(t.account).name}`; if (hasCounts(t.cashOut) || hasCounts(t.cashIn)) sub += `・🪙 ${[hasCounts(t.cashOut) ? countsLine(t.cashOut) + ' 出して' : '', hasCounts(t.cashIn) ? (hasCounts(t.cashOut) ? 'おつり ' : '') + countsLine(t.cashIn) : ''].filter(Boolean).join('、')}`; }
    else {
      const c = catOf(t.kind, t.cat); icon = c.icon; name = t.title || c.name;
      amt = (t.kind === 'income' ? '+' : '−') + yen(t.amount); cls = t.kind === 'income' ? 'in' : 'out';
      sub = `${t.title ? c.name + '・' : ''}${t.account ? acctOf(t.account).name : 'あずけたお金から'}${t.virt ? '・' + t.sub : ''}`;
      if (t.kind === 'income') { const mv = txs().filter((x) => x.from === t.id); if (mv.length) sub += '・' + mv.map((x) => `→ ${acctOf(x.toAccount).name} ${yen(x.amount)}`).join('、'); }
      if (t.event) { const ev = settings().events.find((e) => e.id === t.event); if (ev) sub += `・🎟 ${ev.name}`; }
      if (ptLine(t)) sub += '・' + ptLine(t);
      if (hasCounts(t.cashOut) || hasCounts(t.cashIn)) sub += t.kind === 'income' ? `・🪙 ${countsLine(t.cashIn)}` : `・🪙 ${countsLine(t.cashOut) || ''}${hasCounts(t.cashOut) ? ' 出して' : ''}${hasCounts(t.cashIn) ? `${hasCounts(t.cashOut) ? '、' : ''}おつり ${countsLine(t.cashIn)}` : ''}`;
    }
    return `<li><button data-act="kb-edit" data-id="${esc(t.id)}"><span class="kb-ic">${esc(icon)}</span>
      <span class="kb-tx"><span class="kb-tx-name">${esc(name)}${t.virt ? ' <small class="tag soft">貸し借り</small>' : ''}${t.rec ? ' <small class="tag part">固定費</small>' : ''}${t.shift ? ` <small class="tag soft">${t.kind === 'income' ? '前借り' : '後払い'}</small>` : ''}</span><small>${timeOf(t) ? esc(timeOf(t)) + '・' : ''}${esc(sub)}${t.rec && t.shifted ? `・${t.kind === 'income' ? '前借り' : '後払い'} ${yen(t.shifted)} を差し引き` : ''}${t.memo ? '・' + esc(t.memo) : ''}</small></span>
      <span class="amt ${cls}">${amt}</span></button></li>`;
  }
  function dayList(list, withYear) {
    if (!list.length) return `<p class="empty">${KB.search.trim() ? '見つかりませんでした' : 'この月の記録はまだありません。<br>「＋ 入れる」から書きましょう。'}</p>`;
    const by = {};
    list.forEach((t) => { (by[t.date] = by[t.date] || []).push(t); });
    return Object.keys(by).sort().reverse().map((d) => {
      const items = by[d].sort((a, b) => ordAt(b) - ordAt(a));
      const net = items.reduce((a, t) => a + (t.kind === 'income' || t.kind === 'lendin' ? t.amount : t.kind === 'expense' || t.kind === 'lendout' ? -t.amount : 0), 0);
      return `<div class="kb-day"><div class="kb-day-head"><span class="mono">${withYear ? d.slice(0, 4) + ' ' : ''}${md(d)}</span><span class="num ${net >= 0 ? 'in' : 'out'}">${net ? (net > 0 ? '+' : '−') + yen(Math.abs(net)) : ''}</span></div>
        <ul class="kb-list">${items.map(txLine).join('')}</ul></div>`;
    }).join('');
  }

  // 口座と通帳
  function ptsBlock() {
    const srcs = ptsSrcs();
    return `<div class="kb-pts"><div class="row between"><b>🎯 ポイント</b><button class="btn small" data-act="kb-pcard-edit" data-id="">＋ ポイントカード</button></div>
      ${srcs.length ? `<ul class="lines">${srcs.map((x) => `<li><div class="who"><button class="btn link" data-act="${x.card ? 'kb-pcard-edit' : 'kb-acct-edit'}" data-id="${esc(x.card || x.acct)}">${esc(x.icon)} ${esc(x.name)}</button><small>${x.card ? 'ポイントカード' : '口座'}・還元 ${x.rate}%</small></div><div class="amt">${ptsNow(x.id).toLocaleString()}pt</div></li>`).join('')}</ul>`
        : '<p class="hint">口座の ⚙ で還元率を入れるか、ポイントカードを足すと、支出を入れたときにポイントを数えます。</p>'}</div>`;
  }
  function viewAccounts() {
    const s = settings(), S = ctx.S();
    if (KB.acct) return viewPassbook(acctOf(KB.acct));
    const total = s.accounts.reduce((a, x) => a + balance(x), 0);
    // 貸し借り（自分だけの帳簿＋みんなの帳簿）
    let lent = 0, borrowed = 0;
    KL.personalNets(S.personal).forEach((x) => { lent += x.lent; borrowed += x.borrowed; });
    S.books.forEach((b) => KL.myNets(b, S.loans[b.id] || [], S.user.uid).forEach((x) => { lent += x.lent; borrowed += x.borrowed; }));
    const unpaid = unpaidDefers().reduce((a, x) => a + x.amount, 0);
    return `<section class="sec">
      <h2 class="sec-title"><span class="mark">👛</span> 口座<span class="grow"></span><button class="btn small" data-act="kb-new" data-v="transfer">🔁 振替</button><button class="btn primary small" data-act="kb-acct-new">＋ 口座</button></h2>
      <ul class="kb-accts">${s.accounts.map((a) => { const v = balance(a); return `<li>
        <button class="kb-acct" data-act="kb-passbook" data-id="${esc(a.id)}"><span class="kb-ic">${esc(a.icon)}</span><span class="grow">${esc(a.name)}<small>通帳を見る${(() => { const n = cashNow(a); const k = n ? coinInfo(posCounts(n.counts)).n : 0; return k ? `・🪙 小銭 ${k}枚` : ''; })()}</small></span><span class="num ${v < 0 ? 'out' : ''}">${v < 0 ? '−' : ''}${yen(Math.abs(v))}</span></button>
        <button class="btn small" data-act="kb-acct-edit" data-id="${esc(a.id)}" aria-label="${esc(a.name)} を直す">⚙</button></li>`; }).join('')}</ul>
      ${ptsBlock()}
      <ul class="lines">
        <li><div class="who">口座の合計</div><div class="amt">${total < 0 ? '−' : ''}${yen(Math.abs(total))}</div></li>
        ${wishReserve() ? `<li><div class="who">うち 🎁 ほしい物に貯めた分<small>使えるお金は ${total - wishReserve() < 0 ? '−' : ''}${yen(Math.abs(total - wishReserve()))}</small></div><div class="amt">${yen(wishReserve())}</div></li>` : ''}
        <li><div class="who">＋ 貸している（返ってくる予定）<small>みんなの帳簿と、自分だけの帳簿の貸し借り</small></div><div class="amt in">${yen(lent)}</div></li>
        <li><div class="who">− 借りている（返す予定）</div><div class="amt out">${yen(borrowed)}</div></li>
        ${unpaid ? `<li><div class="who">− まだ払っていない後払い</div><div class="amt out">${yen(unpaid)}</div></li>` : ''}
        <li><div class="who"><b>ぜんぶ合わせると</b></div><div class="amt" style="color:var(--brass-bright)">${total + lent - borrowed - unpaid < 0 ? '−' : ''}${yen(Math.abs(total + lent - borrowed - unpaid))}</div></li>
      </ul>
      <p class="hint">口座の残高が合わないときは、口座の通帳で「残高を合わせる」を押すと、ほんとうの残高に直せます。</p>
    </section>`;
  }
  function viewPassbook(a) {
    // 通帳：古い順に残高を数えて、新しい順に出す
    const list = all().filter((t) => effect(t, a.id) !== 0 || ((t.account === a.id || t.toAccount === a.id) && t.amount === 0))
      .sort(byOrder);
    let bal = a.initial || 0;
    const rows = list.map((t) => { const e = effect(t, a.id); bal += e; return { t, e, bal }; }).reverse();
    const name = (t) => t.kind === 'transfer' ? (t.title || (t.account === a.id ? `振替 → ${acctOf(t.toAccount).name}` : `振替 ← ${acctOf(t.account).name}`))
      : t.kind === 'adjust' ? (t.title || '残高を合わせた') : t.virt ? `🤝 ${t.title}` : (t.title || catOf(t.kind, t.cat).name);
    return `<section class="sec">
      <div class="kb-nav"><button class="btn small" data-act="kb-passbook" data-id="">◀ 口座</button><h2 class="display">${esc(a.icon)} ${esc(a.name)} の通帳</h2></div>
      <div class="row between"><span class="hint">いまの残高</span><span class="num" style="font-size:1.3rem;color:var(--brass-bright)">${balance(a) < 0 ? '−' : ''}${yen(Math.abs(balance(a)))}</span></div>
      ${cashBlock(a)}
      <div class="row"><button class="btn small" data-act="kb-adjust" data-id="${esc(a.id)}">⚖️ 残高を合わせる</button><button class="btn small" data-act="kb-new" data-v="transfer">🔁 振替</button><button class="btn small" data-act="kb-reorder" aria-pressed="${!!KB.reorder}">${KB.reorder ? '✓ 並べ替えおわり' : '↕ 同じ日の順番を直す'}</button></div>
      ${KB.reorder ? '<p class="hint">↑↓で、同じ日の記録の順番を入れ替えます（上ほどあと）。残高を合わせた記録より前にした分は、合わせたときの残高にふくまれます。何時ごろかは、記録を開いて入れることもできます。</p>' : ''}
      <div class="passbook"><table><thead><tr><th>日付</th><th>内容</th><th class="r">お引出し</th><th class="r">お預入れ</th><th class="r">残高</th></tr></thead><tbody>
      ${rows.map(({ t, e, bal: b }, i) => { const up = i > 0 && rows[i - 1].t.date === t.date, dn = i < rows.length - 1 && rows[i + 1].t.date === t.date;
        return `<tr ${KB.reorder ? '' : `data-act="kb-edit" data-id="${esc(t.id)}"`}><td class="mono">${+t.date.slice(5, 7)}/${+t.date.slice(8, 10)}${timeOf(t) ? `<br><small>${esc(timeOf(t))}</small>` : ''}</td><td>${esc(name(t))}${KB.reorder && (up || dn) ? `<span class="kb-mv">${up ? `<button class="btn small" data-act="kb-mv-up" data-id="${esc(t.id)}" aria-label="あとにする">↑</button>` : ''}${dn ? `<button class="btn small" data-act="kb-mv-down" data-id="${esc(t.id)}" aria-label="前にする">↓</button>` : ''}</span>` : ''}</td>
        <td class="r num out">${e < 0 ? yen(-e) : ''}</td><td class="r num in">${e > 0 ? yen(e) : ''}</td><td class="r num">${b < 0 ? '−' : ''}${yen(Math.abs(b))}</td></tr>`; }).join('')}
      <tr class="start"><td></td><td>はじめの残高</td><td></td><td></td><td class="r num">${yen(a.initial || 0)}</td></tr>
      </tbody></table></div>
    </section>`;
  }

  // 数えたときを、その日のはじめ（その日のほかの記録より前）にする。数えた記録（残高を合わせた）があれば、それも動かす。
  //   はじめて数えたとき（はじめの残高を逆算した）で、合わせた記録がなければ、はじめの残高も逆算し直す
  function moveCountEarly(acctId) {
    const s = settings(), a = acctOf(acctId), c = a.cash;
    if (!c) return;
    const at = atOf(c.date, '00:00');
    const t = txs().filter((x) => x.kind === 'adjust' && x.account === a.id && hasCounts(x.coins) && x.date === c.date).sort((x, y) => ordAt(y) - ordAt(x))[0];
    let next = { ...a, cash: { ...c, at } };
    if (t) { const body = { ...t, at, time: '00:00' }; delete body.id; run(KStore.saveTx(t.id, body)); }
    else if (!txs().some((x) => x.kind === 'adjust' && x.account === a.id && x.date <= c.date)) {
      const r = backCalc(a, { date: c.date, at: at - 1 }, countSum(c.counts));
      next = { ...next, initial: r.initial };
    }
    saveSettings({ ...s, accounts: s.accounts.map((x) => (x.id === a.id ? next : x)) }, `✓ ${md(c.date)}に数えたのを、その日のはじめにしました`);
  }
  // 同じ日の中で、となりの記録と順番を入れ替える（later：あとにする）。通帳の口座の並びでとなりをさがす
  function moveInDay(id, later) {
    const a = acctOf(KB.acct), s = settings();
    const list = all().filter((t) => effect(t, a.id) !== 0 || ((t.account === a.id || t.toAccount === a.id) && t.amount === 0)).sort(byOrder);
    const i = list.findIndex((t) => t.id === id), j = later ? i + 1 : i - 1;
    if (i < 0 || !list[j] || list[j].date !== list[i].date) return;
    const A = list[i], B = list[j];
    let pa = ordAt(A), pb = ordAt(B);
    if (pa === pb) pb = later ? pa + 1 : pa - 1;
    const links = { ...s.lend.links };
    let accounts = s.accounts, linkChanged = false, acctChanged = false;
    const setAt = (t, at) => {
      if (t.virt) { links[t.key] = { ...(links[t.key] || {}), at }; if (links[t.key].time && atOf(t.date, links[t.key].time) !== at) delete links[t.key].time; linkChanged = true; return; }
      const body = { ...t, at }; delete body.id;
      if (body.time && atOf(t.date, body.time) !== at) body.time = '';
      run(KStore.saveTx(t.id, body));
      // 数えた中身の目じるし（その日に数えた記録）も、いっしょに動かす
      if (t.kind === 'adjust' && hasCounts(t.coins)) {
        accounts = accounts.map((x) => (x.id === t.account && x.cash && x.cash.date === t.date && Math.abs((x.cash.at || 0) - ordAt(t)) < 120000 ? { ...x, cash: { ...x.cash, at } } : x));
        acctChanged = acctChanged || accounts !== s.accounts;
      }
    };
    setAt(A, pb); setAt(B, pa);
    if (linkChanged || acctChanged) saveSettings({ ...s, accounts, lend: { ...s.lend, links } });
  }

  // 1年の流れ
  // 統計：月・年・期間（月から月まで）。収入・支出・月ごとの棒・何に使った（割合）・口座ごと・ポイント
  const CAT_COLORS = ['#e07a5f', '#3d8bd9', '#81b29a', '#f2cc8f', '#b56576', '#6d597a', '#43aa8b', '#f4a261', '#90be6d', '#577590', '#e9c46a', '#c08497', '#8d99ae'];
  function statMonths() {
    if (KB.sMode === 'month') return [KB.sMonth];
    if (KB.sMode === 'range') {
      let f = /^\d{4}-\d{2}$/.test(KB.sFrom || '') ? KB.sFrom : addMonth(curYM(), -5), t = /^\d{4}-\d{2}$/.test(KB.sTo || '') ? KB.sTo : curYM();
      if (f > t) [f, t] = [t, f];
      const out = []; for (let m = f; m <= t && out.length < 120; m = addMonth(m, 1)) out.push(m);
      return out;
    }
    return Array.from({ length: 12 }, (_, i) => `${KB.year}-${pad(i + 1)}`);
  }
  function viewStats() {
    const months = statMonths(), from = `${months[0]}-01`, to = `${months[months.length - 1]}-${pad(daysIn(months[months.length - 1]))}`;
    const sums = months.map(monthSum);
    const inc = sums.reduce((a, x) => a + x.inc, 0), exp = sums.reduce((a, x) => a + x.exp, 0);
    const used = sums.filter((x) => x.inc || x.exp).length || 1;
    const label = KB.sMode === 'month' ? ymLabel(KB.sMonth) : KB.sMode === 'year' ? `${KB.year}年` : `${ymLabel(months[0])}〜${ymLabel(months[months.length - 1])}`;
    const seg = (v, t) => `<button type="button" data-act="kb-smode" data-v="${v}" aria-pressed="${(KB.sMode || 'year') === v}">${t}</button>`;
    const nav = KB.sMode === 'month' ? `<div class="kb-nav"><button class="btn small" data-act="kb-smonth" data-v="-1" aria-label="前の月">◀</button><h2 class="display">${ymLabel(KB.sMonth)}</h2><button class="btn small" data-act="kb-smonth" data-v="1" aria-label="次の月">▶</button></div>`
      : KB.sMode === 'range' ? `<div class="row"><input type="month" class="plain-input" data-bind="kb.sFrom" value="${esc(months[0])}" aria-label="はじめの月"><span>〜</span><input type="month" class="plain-input" data-bind="kb.sTo" value="${esc(months[months.length - 1])}" aria-label="おわりの月"></div>`
      : `<div class="kb-nav"><button class="btn small" data-act="kb-year" data-v="-1" aria-label="前の年">◀</button><h2 class="display">${KB.year}年</h2><button class="btn small" data-act="kb-year" data-v="1" aria-label="次の年">▶</button></div>`;
    // 月ごとの棒（2か月より長いとき）
    let chart = '';
    if (months.length > 1) {
      const max = Math.max(1, ...sums.map((x) => Math.max(x.inc, x.exp)));
      const W = 340, H = 150, top = 10, bot = 22, n = months.length, bw = W / n, ph = H - top - bot;
      const bars = sums.map((x, i) => {
        const hi = Math.round((x.inc / max) * ph), he = Math.round((x.exp / max) * ph), x0 = i * bw + bw * 0.16, w = bw * 0.3;
        const lb = n <= 12 ? String(+months[i].slice(5)) : (+months[i].slice(5) === 1 || i === 0 ? `${months[i].slice(2, 4)}/${+months[i].slice(5)}` : '');
        return `<g data-act="kb-goto" data-v="${months[i]}" style="cursor:pointer"><rect x="${(i * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}" fill="transparent"/>
          <rect x="${x0.toFixed(1)}" y="${top + ph - hi}" width="${w.toFixed(1)}" height="${hi}" rx="2" fill="var(--signal)"/>
          <rect x="${(x0 + w + 1).toFixed(1)}" y="${top + ph - he}" width="${w.toFixed(1)}" height="${he}" rx="2" fill="var(--danger-text)"/>
          <text x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--parchment-dim)">${lb}</text></g>`;
      }).join('');
      chart = `<div class="kb-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}の月ごとの収入と支出"><line x1="0" y1="${top + ph}" x2="${W}" y2="${top + ph}" stroke="var(--chart-line)"/>${bars}</svg>
        <div class="legend"><span><i style="background:var(--signal)"></i>収入</span><span><i style="background:var(--danger-text)"></i>支出</span><span class="hint">月を押すとその月へ</span></div></div>
        <p class="hint">1か月の平均：支出 ${yen(Math.round(exp / used))}・収入 ${yen(Math.round(inc / used))}（記録のある${used}か月）</p>`;
    }
    // 何に使った（割合）
    const byCat = {}, byInc = {};
    sums.forEach((x) => Object.entries(x.byCat).forEach(([k, v]) => { byCat[k] = (byCat[k] || 0) + v; }));
    all().forEach((t) => { if (t.kind === 'income' && t.date >= from && t.date <= to) byInc[t.cat] = (byInc[t.cat] || 0) + t.amount; });
    const ratio = (obj, kind, total, none) => {
      const list = Object.entries(obj).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
      if (!list.length) return `<p class="empty">${none}</p>`;
      const col = (i) => CAT_COLORS[i % CAT_COLORS.length];
      return `<div class="kb-ratio" role="img" aria-label="割合">${list.map(([id, v], i) => `<span style="width:${((v / total) * 100).toFixed(2)}%;background:${col(i)}" title="${esc(catOf(kind, id).name)} ${Math.round((v / total) * 100)}%"></span>`).join('')}</div>
        <ul class="lines">${list.map(([id, v], i) => { const c = catOf(kind, id), pc = (v / total) * 100; return `<li><div class="who"><span class="kb-dot" style="background:${col(i)}"></span>${esc(c.icon)} ${esc(c.name)}<small>${pc < 1 ? pc.toFixed(1) : Math.round(pc)}%${months.length > 1 ? `・月に ${yen(Math.round(v / used))}` : ''}</small>
          <span class="kb-pbar"><span style="width:${pc.toFixed(1)}%;background:${col(i)}"></span></span></div><div class="amt">${yen(v)}</div></li>`; }).join('')}</ul>`;
    };
    // 口座ごと：出た・入った（残高を合わせた分は別）
    const accts = settings().accounts.map((a) => {
      let out = 0, inn = 0, adj = 0;
      all().forEach((t) => { if (t.date < from || t.date > to) return; const e = effect(t, a.id); if (!e) return; if (t.kind === 'adjust') adj += e; else if (e < 0) out -= e; else inn += e; });
      return { a, out, inn, adj };
    }).filter((x) => x.out || x.inn || x.adj);
    const srcs = ptsSrcs().map((x) => ({ ...x, f: ptsFlow(x.id, from, to) })).filter((x) => x.f.earn || x.f.use);
    return `<section class="sec">
      <div class="seg">${seg('month', '月')}${seg('year', '年')}${seg('range', '期間')}</div>
      ${nav}
      <div class="kb-sum">
        <div class="bal in"><span class="label">収入</span><span class="num">${yen(inc)}</span></div>
        <div class="bal out"><span class="label">支出</span><span class="num">${yen(exp)}</span></div>
        <div class="bal"><span class="label">収支</span><span class="num" style="color:${inc - exp >= 0 ? 'var(--signal)' : 'var(--danger-text)'}">${inc - exp < 0 ? '−' : ''}${yen(Math.abs(inc - exp))}</span></div>
      </div>
      ${chart}
    </section>
    <section class="sec"><h3 class="sec-title"><span class="mark">◔</span> ${esc(label)}に何に使った？</h3>${ratio(byCat, 'expense', exp, 'この期間の支出はまだありません')}</section>
    <section class="sec"><h3 class="sec-title"><span class="mark">◕</span> 収入の内わけ</h3>${ratio(byInc, 'income', inc, 'この期間の収入はまだありません')}</section>
    <section class="sec"><h3 class="sec-title"><span class="mark">👛</span> 口座ごと</h3>
      ${accts.length ? `<ul class="lines">${accts.map(({ a, out, inn, adj }) => `<li><div class="who"><button class="btn link" data-act="kb-passbook-go" data-id="${esc(a.id)}">${esc(a.icon)} ${esc(a.name)}</button><small>入った ${yen(inn)}・出た ${yen(out)}${adj ? `・残高を合わせた ${adj < 0 ? '−' : '+'}${yen(Math.abs(adj))}` : ''}</small></div><div class="amt ${inn - out + adj < 0 ? 'out' : 'in'}">${inn - out + adj < 0 ? '−' : '+'}${yen(Math.abs(inn - out + adj))}</div></li>`).join('')}</ul>` : '<p class="empty">この期間の出し入れはありません</p>'}
      <p class="hint">振替・貸し借りもふくむ、その口座のお金の動き（支出・収入の数には、振替・貸し借りは入れていません）。</p>
    </section>
    ${srcs.length ? `<section class="sec"><h3 class="sec-title"><span class="mark">🎯</span> ポイント</h3><ul class="lines">${srcs.map((x) => `<li><div class="who">${esc(x.icon)} ${esc(x.name)}<small>ついた ${x.f.earn}pt・使った ${x.f.use}pt</small></div><div class="amt">${x.f.earn - x.f.use < 0 ? '−' : '+'}${Math.abs(x.f.earn - x.f.use)}pt</div></li>`).join('')}</ul></section>` : ''}`;
  }

  // 設定
  function viewSettings() {
    const s = settings();
    const catList = (kind, list) => `<div class="filters">${list.map((c) => `<button class="pillbtn" data-act="kb-cat-edit" data-kind="${kind}" data-id="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}
      <button class="pillbtn" data-act="kb-cat-edit" data-kind="${kind}" data-id="">＋ 足す</button></div>`;
    return `<section class="sec">
      <h2 class="sec-title"><span class="mark">🎯</span> 予算（1か月）<span class="grow"></span><button class="btn small" data-act="kb-budget">直す</button></h2>
      <p class="hint">${s.budget.total ? `ぜんぶで ${yen(s.budget.total)}` : 'まだ決めていません'}${Object.keys(s.budget.cats).filter((k) => +s.budget.cats[k]).length ? `・分類ごと：${Object.entries(s.budget.cats).filter(([, v]) => +v).map(([k, v]) => `${esc(catOf('expense', k).name)} ${yen(+v)}`).join('、')}` : ''}</p>
    </section>
    <section class="sec">
      <h2 class="sec-title"><span class="mark">🔁</span> 固定費・定期の収入<span class="grow"></span><button class="btn small" data-act="kb-rec-edit" data-id="">＋ 足す</button></h2>
      <p class="hint">家賃・スマホ代・サブスク・お小遣い・給料など。毎月・毎年・毎週の、その日になると自動で家計簿に入ります。</p>
      <p class="hint">収入は「前借り」、支払いは「後払い」ができます。何月（何年・何日）の分かをえらぶと、その分が入るときに差し引きます。</p>
      <p class="hint">「いつまで」（日付・回数）や、この回だけ「パス」もできます。パスした回は入らず、見通しにも入りません（もどせます）。</p>
      ${s.recurring.length ? `<ul class="lines">${s.recurring.slice().sort((a, b) => recEnded(a) - recEnded(b)).map((r) => {
        const c = catOf(r.kind, r.cat), ended = recEnded(r), nx = ended || r.active === false ? null : nextOcc(r), end = endOf(r);
        const passN = (r.skip || []).length ? occurrences(r, addDays(today(), 1), freqOf(r) === 'year' ? `${+today().slice(0, 4) + 6}-12-31` : addDays(today(), 800), 400).filter((o) => isSkip(r, o.period)).length : 0;
        return `<li class="${ended ? 'rec-ended' : ''}"><div class="who"><button class="btn link" data-act="kb-rec-edit" data-id="${esc(r.id)}">${esc(c.icon)} ${esc(recName(r))}</button>
        <small>${esc(freqLabel(r))}・${esc(acctOf(r.account).name)}${(r.moves || []).length ? '・' + r.moves.map((mv) => `→ ${esc(acctOf(mv.account).name)} ${yen(mv.amount)}`).join('、') : ''}${r.active === false ? '・お休み中' : ''}</small>
        <small>${ended ? `<span class="tag soft">おわった（${esc(ymdLabel(end))}まで）</span>` : `${nx ? `次は ${esc(md(nx.date))}` : r.active === false ? '' : 'この先の回はありません'}${end ? `・<span class="tag part">${esc(ymdLabel(end))}まで</span>` : ''}${passN ? `・<span class="tag soft">パス ${passN}回</span>` : ''}`}</small>
        ${ended ? '' : `<button class="btn small" data-act="kb-shift-new" data-id="${esc(r.id)}">${r.kind === 'income' ? '💴 前借り' : '🕒 後払い'}</button>`}</div>
        <div class="amt ${ended ? '' : r.kind === 'income' ? 'in' : 'out'}">${r.kind === 'income' ? '+' : '−'}${yen(r.amount)}</div></li>`; }).join('')}</ul>` : ''}
      ${s.recurringTrash.length ? `<button class="btn link" data-act="kb-rtrash">🗑 消した固定費（${s.recurringTrash.length}件・もどせます）</button>
        ${KB.rtrash ? `<ul class="lines">${s.recurringTrash.slice().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)).map((r) => `<li><div class="who">${esc(catOf(r.kind, r.cat).icon)} ${esc(recName(r))}<small>${esc(freqLabel(r))}・${r.deletedAt ? esc(new Date(r.deletedAt).toLocaleDateString('ja-JP')) + 'に消した' : ''}</small>
          <div class="row"><button class="btn small" data-act="kb-rec-restore" data-id="${esc(r.id)}">もどす</button>${KB.rpurge === r.id ? `<span class="confirm"><span>もう、もどせなくなります</span><button class="btn small danger" data-act="kb-rec-purge-yes" data-id="${esc(r.id)}">完全に消す</button><button class="btn small" data-act="kb-rec-purge" data-id="">やめる</button></span>` : `<button class="btn small danger" data-act="kb-rec-purge" data-id="${esc(r.id)}">完全に消す</button>`}</div></div>
          <div class="amt">${r.kind === 'income' ? '+' : '−'}${yen(r.amount)}</div></li>`).join('')}</ul>` : ''}` : ''}
    </section>
    ${linkBlock()}
    <section class="sec">
      <h2 class="sec-title"><span class="mark">🤝</span> 貸し借りを家計簿に入れる<span class="grow"></span><button class="btn small" data-act="kb-lendset">直す</button></h2>
      <p class="hint">${s.lend.on ? `入れる・いつもの口座は ${esc(acctOf(s.lend.account).icon)} ${esc(acctOf(s.lend.account).name)}${s.lend.since ? `・${esc(md(s.lend.since))}から` : ''}` : '入れない'}。1件ずつの口座や「入れない」は、家計簿の 🤝 の記録を押して直せます。</p>
      ${Object.entries(s.lend.links).filter(([, v]) => v && (v.off || v.as === 'off')).length ? `<button class="btn link" data-act="kb-voff-list">入れないにした記録（${Object.entries(s.lend.links).filter(([, v]) => v && (v.off || v.as === 'off')).length}件）</button>
        ${KB.showOff ? `<ul class="lines">${Object.entries(s.lend.links).filter(([, v]) => v && (v.off || v.as === 'off')).map(([key]) => { const v = vtxRaw(key); return v ? `<li><div class="who"><button class="btn link" data-act="kb-edit" data-id="v:${esc(key)}">🤝 ${esc(v.title)}</button><small>${esc(v.sub)}・${esc(md(v.date))}</small></div><div class="amt">${yen(v.amount)}</div></li>` : ''; }).join('')}</ul>` : ''}` : ''}
    </section>
    <section class="sec">
      <h2 class="sec-title"><span class="mark">🏷</span> 分類</h2>
      <p class="hint">支出</p>${catList('expense', s.expenseCats)}
      <p class="hint">収入</p>${catList('income', s.incomeCats)}
    </section>
    <section class="sec">
      <h2 class="sec-title"><span class="mark">💾</span> 書き出し（CSV）</h2>
      <p class="hint">Excel や Google スプレッドシートで開けます。${window.KashikariApp ? (/KashikariIOS/.test(navigator.userAgent) ? 'アプリでは共有の画面が出るので、「"ファイル"に保存」などを選んでください。' : 'アプリでは「ダウンロード」フォルダーに保存します。') : ''}</p>
      <div class="row"><button class="btn small" data-act="kb-csv" data-v="tx">家計簿を書き出す</button><button class="btn small" data-act="kb-csv" data-v="lend">自分の貸し借りを書き出す</button></div>
    </section>`;
  }

  // ---------- 入れる・直す（シート）----------
  const titles = { 'kb-tx': '家計簿に入れる', 'kb-acct': '口座', 'kb-cat': '分類', 'kb-budget': '予算（1か月）', 'kb-rec': '固定費・定期の収入', 'kb-adjust': '残高を合わせる' };
  const title = (k) => {
    const X = ctx.U().sheet;
    if (k === 'kb-shift') { const r = settings().recurring.find((x) => x.id === X.rec); return r ? `${r.kind === 'income' ? '💴 前借り' : '🕒 後払い'}：${recName(r)}` : '前借り・後払い'; }
    if (k === 'kb-vlink') return '🤝 貸し借りの記録';
    if (k === 'kb-pcard') return X.id ? '🎫 ポイントカードを直す' : '🎫 ポイントカードを足す';
    if (k === 'kb-event') return X.id ? '🎟 予定を直す' : '🎟 予定を足す';
    if (k === 'kb-lendset') return '🤝 貸し借りを家計簿に入れる';
    if (k === 'kb-wish') return X.id ? '🎁 ほしい物を直す' : '🎁 ほしい物を足す';
    if (k === 'kb-wsave') return '💰 ほしい物のために貯める';
    return k === 'kb-tx' && X.id ? '記録を直す' : titles[k];
  };

  function openTx(kind, id) {
    const s = settings();
    const t = id ? txs().find((x) => x.id === id) : null;
    if (id && !t) return;
    const k = t ? t.kind : kind;
    if (k === 'adjust') { openAdjust(t.account, t); return; }
    const last = (kk) => (txs().filter((x) => x.kind === kk).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || {});
    const l = last(k);
    ctx.openSheet('kb-tx', {
      id: t ? t.id : null, kind: k, amount: t ? String(t.amount) : '', date: t ? t.date : (KB.month === curYM() ? today() : `${KB.month}-01`),
      cat: t ? t.cat : (k === 'income' ? s.incomeCats[0].id : (KB.cat || s.expenseCats[0].id)),
      account: t ? t.account : (KB.acct || l.account || s.accounts[0].id), toAccount: t ? t.toAccount : (l.toAccount || (s.accounts[1] || s.accounts[0]).id),
      title: t ? t.title : '', memo: t ? t.memo : '', rec: t ? t.rec : '', shift: t ? t.shift : '', moves: [], event: t ? t.event : (KB.evFor || ''), from: t ? t.from : '', base: t ? t.base : 0, shifted: t ? t.shifted : 0, createdAt: t ? t.createdAt : 0, cashOut: strCounts(t && t.cashOut), cashIn: strCounts(t && t.cashIn), cashOpen: !!(t && (hasCounts(t.cashOut) || hasCounts(t.cashIn))), wish: '', forWish: t ? t.wish || '' : '', wdir: t ? t.wdir || '' : '', del: false,
      time: t ? timeOf(t) : '', at: t ? t.at || 0 : 0, origDate: t ? t.date : '',
      pOpen: !!(t && t.pts), pA: t && t.pts && t.pts.a != null ? String(t.pts.a) : '', pCard: t && t.pts ? t.pts.card || '' : '', pC: t && t.pts && t.pts.c != null ? String(t.pts.c) : '', pUse: t && t.pts && t.pts.use ? String(t.pts.use) : '', pSrc: t && t.pts ? t.pts.src || '' : '',
      withEntry: t ? t.withEntry || null : null, wOn: false, wWho: '', wTitle: '', wAmount: '', wKind: 'advance',
    });
  }
  // ---- お札・小銭を数える（残高を合わせるとき）----
  // 数えた枚数は口座に覚える：accounts[].cash = { date, counts: { '500': 3, ... } }。合わせた記録（adjust）にも coins として残す
  const DENOMS = [10000, 5000, 2000, 1000, 500, 100, 50, 10, 5, 1];
  const isBill = (d) => d >= 1000;
  const denomName = (d) => (d === 10000 ? '1万円' : d >= 1000 ? `${d / 1000}千円` : `${d}円`);
  const cleanCounts = (c) => { const o = {}; DENOMS.forEach((d) => { const n = Math.max(0, Math.min(9999, parseInt(String((c || {})[d] ?? '').replace(/\D/g, ''), 10) || 0)); if (n) o[d] = n; }); return o; };
  const countSum = (c) => DENOMS.reduce((a, d) => a + d * (+(c || {})[d] || 0), 0);
  const coinInfo = (c) => { let n = 0, v = 0; DENOMS.filter((d) => !isBill(d)).forEach((d) => { n += +(c || {})[d] || 0; v += d * (+(c || {})[d] || 0); }); return { n, v }; };
  const countsLine = (c) => DENOMS.filter((d) => (c || {})[d]).map((d) => `${denomName(d)}×${c[d]}`).join('・');
  // 口座に覚えた中身（お札・小銭）
  // ---- 支払い・おつりのお札と小銭 ----
  // 記録（tx）の cashOut：t.account から出した枚数、cashIn：入った枚数（支出はおつり・収入はその口座・振替は toAccount に）
  // いまの中身＝最後に数えた枚数（accounts[].cash：date・at）＋ そのあとの記録の出し入れ
  const hasCounts = (c) => !!c && Object.keys(c).some((k) => +c[k]);
  const cashInAcct = (t) => (t.kind === 'transfer' ? t.toAccount : t.account);
  const afterCount = (t, c) => t.date > c.date || (t.date === c.date && ordAt(t) > (c.at || 0));
  function cashNow(a, exceptId) {
    const c = a && a.cash;
    if (!c || !c.counts) return null;
    const out = {}, used = [];
    DENOMS.forEach((d) => { out[d] = +c.counts[d] || 0; });
    all().forEach((t) => {
      if (t.id === exceptId || !(hasCounts(t.cashOut) || hasCounts(t.cashIn)) || !afterCount(t, c)) return;
      let hit = false;
      if (hasCounts(t.cashOut) && t.account === a.id) { DENOMS.forEach((d) => { out[d] -= +t.cashOut[d] || 0; }); hit = true; }
      if (hasCounts(t.cashIn) && cashInAcct(t) === a.id) { DENOMS.forEach((d) => { out[d] += +t.cashIn[d] || 0; }); hit = true; }
      if (hit) used.push(t);
    });
    return { counts: out, used };
  }
  // ある時点（date と、その日の中の順番 at）の中身：最後に数えた枚数から、そのあいだの記録の出し入れを足し引き（数えたときより前なら、もどす）
  function cashAt(a, date, at, exceptId) {
    const c = a && a.cash;
    if (!c || !c.counts) return null;
    const out = {};
    DENOMS.forEach((d) => { out[d] = +c.counts[d] || 0; });
    const afterPoint = (t) => t.date > date || (t.date === date && ordAt(t) > at);
    all().forEach((t) => {
      if (t.id === exceptId || !(hasCounts(t.cashOut) || hasCounts(t.cashIn))) return;
      const ac = afterCount(t, c), ap = afterPoint(t), sign = ac && !ap ? 1 : !ac && ap ? -1 : 0;
      if (!sign) return;
      if (hasCounts(t.cashOut) && t.account === a.id) DENOMS.forEach((d) => { out[d] -= sign * (+t.cashOut[d] || 0); });
      if (hasCounts(t.cashIn) && cashInAcct(t) === a.id) DENOMS.forEach((d) => { out[d] += sign * (+t.cashIn[d] || 0); });
    });
    return out;
  }
  const fmtAt = (at) => { const d = new Date(at); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  // シートの記録が、通帳のどこに並ぶか（新しい記録で時刻がなければ、いま）
  const pointOf = (X) => (X.time ? atOf(X.date, X.time) : X.at || X.vat || (X.id && !X.key ? (() => { const t = txs().find((x) => x.id === X.id); return t && t.date === X.date ? ordAt(t) : 0; })() : 0) || (X.date === today() ? Date.now() : atOf(X.date, '23:59')));
  const posCounts = (c) => { const o = {}; DENOMS.forEach((d) => { if ((+c[d] || 0) > 0) o[d] = +c[d]; }); return o; };
  function cashBlock(a) {
    const c = a.cash && a.cash.counts;
    if (!c || !Object.keys(c).length) return '';
    const now = cashNow(a), cur = now.counts, pos = posCounts(cur), neg = DENOMS.filter((d) => cur[d] < 0);
    const ci = coinInfo(pos), sum = countSum(cur);
    return `<div class="cashbox"><div class="row between"><span>🪙 いまの中身</span><span class="num">${yen(sum)}</span></div>
      <small class="hint">${esc(countsLine(pos)) || '（なし）'}</small>
      <small class="hint">小銭 <b>${ci.n}枚</b>・${yen(ci.v)}${sum !== balance(a) ? `（帳簿の残高は ${balance(a) < 0 ? '−' : ''}${yen(Math.abs(balance(a)))}。お札・小銭を記録していない出し入れがあるかも）` : ''}</small>
      <small class="hint">${a.cash.date ? esc(md(a.cash.date)) + 'に' : ''}数えた枚数${now.used.length ? `に、そのあとの支払い・おつりなど ${now.used.length}件を足し引き` : ''}</small>
      ${neg.length ? `<small class="hint" style="color:var(--danger-text)">⚠️ ${neg.map((d) => `${denomName(d)}が ${-cur[d]}枚 たりない`).join('・')}計算になります。${(() => {
        const pre = all().filter((t) => t.date === a.cash.date && !afterCount(t, a.cash) && ((hasCounts(t.cashIn) && cashInAcct(t) === a.id) || (hasCounts(t.cashOut) && t.account === a.id)));
        return pre.length ? `${esc(md(a.cash.date))}に数えたのが、この日の ${pre.map((t) => `「${esc(t.title || catOf(t.kind, t.cat).name || '')}」`).join('・')} よりあとになっているので、その分は数えた枚数に入っているあつかいです（数えたのを ${esc(fmtAt(a.cash.at || 0))} に入れたため）。数えたのがその前なら、下のボタンで直せます。` : '記録をたしかめるか、数え直してください。';
      })()}</small>
      ${all().some((t) => t.date === a.cash.date && !afterCount(t, a.cash) && ((hasCounts(t.cashIn) && cashInAcct(t) === a.id) || (hasCounts(t.cashOut) && t.account === a.id))) ? `<div class="row"><button class="btn small" data-act="kb-cash-early" data-id="${esc(a.id)}">🕘 数えたのは ${esc(md(a.cash.date))} のはじめ（その日の記録より前）</button></div>` : ''}` : ''}
      <div class="row end"><button class="btn small" data-act="kb-cash-fix" data-id="${esc(a.id)}">✏️ 数えた中身を直す</button><button class="btn small" data-act="kb-adjust" data-id="${esc(a.id)}">🪙 数え直す</button></div></div>`;
  }
  // 支出・収入・振替のシート：どのお札・小銭を出した（入れた）か
  // ポイント（支出）：つく分（口座の還元率・ポイントカード）と、ポイントで払った分
  function ptsAuto(X) {
    const s = settings(), amt = calc(X.amount), use = X.pOpen ? Math.min(amt, calc(X.pUse)) : 0, a = s.accounts.find((x) => x.id === X.account), c = X.pCard && cardOf(X.pCard);
    return { use, a: a && +a.rate ? rateCalc(amt - use, a.rate) : null, aRate: a ? +a.rate || 0 : 0, c: c ? rateCalc(amt - use, c.rate) : null, cRate: c ? +c.rate || 0 : 0 };
  }
  function ptsNote(X) {
    const p = ptsAuto(X), a = acctOf(X.account), c = X.pCard && cardOf(X.pCard), ea = X.pA !== '' ? calc(X.pA) : p.a, ec = c ? (X.pC !== '' ? calc(X.pC) : p.c) : null;
    const parts = [];
    if (ea != null) parts.push(`${esc(a.name)} +${ea}pt`);
    if (ec != null) parts.push(`${esc(c.name)} +${ec}pt`);
    if (p.use) parts.push(`${yen(p.use)} 分をポイントで払って、${esc(a.name)}からは ${yen(calc(X.amount) - p.use)}`);
    return parts.length ? parts.join('・') : 'ポイントはつきません';
  }
  function ptsField(X) {
    const s = settings(), a = s.accounts.find((x) => x.id === X.account), p = ptsAuto(X), srcs = ptsSrcs();
    if (!X.pOpen) return `<div class="row"><button type="button" class="btn small" data-act="kb-pts-open">🎯 ポイント（つける・使う）も記録する</button>${a && +a.rate ? `<span class="hint">${esc(a.name)} の還元 ${+a.rate}%：+${p.a}pt</span>` : ''}</div>`;
    const chip = (act, v, cur, label) => `<button type="button" class="pillbtn" data-act="${act}" data-v="${esc(v)}" aria-pressed="${cur === v}">${label}</button>`;
    return `<fieldset><legend>🎯 ポイント <button type="button" class="btn link" data-act="kb-pts-close">しまう</button></legend>
      ${a && +a.rate ? `<div class="field"><label for="kp-a">${esc(a.name)} でつくポイント（還元 ${+a.rate}%。ちがうときだけ入れる）</label><input id="kp-a" inputmode="numeric" class="plain-input" data-bind="sheet.pA" value="${esc(X.pA)}" placeholder="${p.a}"></div>` : ''}
      <p class="hint">ポイントカード</p><div class="filters">${chip('kb-pts-card', '', X.pCard, 'なし')}${s.pointCards.map((c) => chip('kb-pts-card', c.id, X.pCard, `${esc(c.icon || '🎫')} ${esc(c.name)}`)).join('')}</div>
      ${X.pCard && cardOf(X.pCard) ? `<div class="field"><label for="kp-c">${esc(cardOf(X.pCard).name)} でつくポイント（還元 ${p.cRate}%。ちがうときだけ入れる）</label><input id="kp-c" inputmode="numeric" class="plain-input" data-bind="sheet.pC" value="${esc(X.pC)}" placeholder="${p.c}"></div>` : ''}
      ${srcs.length ? `<div class="field"><label for="kp-use">ポイントで払った（何ポイント使った？）</label><input id="kp-use" inputmode="numeric" class="plain-input" data-bind="sheet.pUse" value="${esc(X.pUse)}" placeholder="0"></div>
        ${calc(X.pUse) ? `<div class="filters">${srcs.map((x) => chip('kb-pts-src', x.id, X.pSrc, `${esc(x.icon)} ${esc(x.name)}（${ptsNow(x.id)}pt）`)).join('')}</div>` : ''}` : ''}
      <p class="hint" id="kb-ptsnote">${ptsNote(X)}</p></fieldset>`;
  }
  // 何時ごろ（なくてもOK）：同じ日の中の順番に使う
  const timeField = (X, label) => `<div class="field kb-time"><label for="kb-time">${label || '何時ごろ？（なくてもOK。同じ日の中の順番に使います）'}</label><div class="row"><input id="kb-time" type="time" class="plain-input" data-bind="sheet.time" value="${esc(X.time || '')}">${X.time ? '<button type="button" class="btn link" data-act="kb-time-clear">消す</button>' : ''}</div></div>`;
  // 収入といっしょに受け取った、借りた・出してもらうお金（例：1万円札で、お小遣い 6000 ＋ 病院代 4000）
  // 新しく入れるとき（wOn）は、金額の欄が「受け取った合計」（借りた分もふくむ）。保存すると、収入は合計から借りた分を引いた額になる
  //   もう入っている記録（withEntry）は、金額の欄が収入の分だけ
  const withAmt = (X) => (X.kind === 'income' && !X.wOn && X.withEntry ? X.withEntry.amount : 0);
  function withSplit(X) {
    const tot = calc(X.amount), wa = calc(X.wAmount);
    if (!tot || !wa) return '';
    return wa >= tot ? '<span style="color:var(--danger-text)">⚠️ 借りた分が、受け取った合計より多いです</span>' : `収入 <b class="num">${yen(tot - wa)}</b> ＋ 借りた分 <b class="num">${yen(wa)}</b> ＝ 受け取った合計 ${yen(tot)}`;
  }
  function withField(X) {
    if (X.withEntry) {
      const e = (ctx.S().personal || []).find((x) => x.id === X.withEntry.entry);
      return `<p class="hint">🤝 上の金額は収入の分だけです。いっしょに受け取った：${e ? `${esc(e.who)} から ${esc(e.title || '')} ` : ''}<span class="num">${yen(X.withEntry.amount)}</span>（自分の帳簿の記録で直せます）。お札・小銭は、この分もふくめて入れます。</p>`;
    }
    if (X.id) return '';
    if (!X.wOn) return '<div class="row"><button type="button" class="btn small" data-act="kb-with" data-v="1">🤝 借りた・出してもらうお金も、いっしょに受け取った</button></div>';
    const seg = (v, t) => `<button type="button" data-act="kb-wkind" data-v="${v}" aria-pressed="${X.wKind === v}">${t}</button>`;
    return `<fieldset><legend>🤝 いっしょに受け取ったお金 <button type="button" class="btn link" data-act="kb-with" data-v="0">やめる</button></legend>
      <p class="hint">例：1万円札で、お小遣い 6,000円 と 病院代 4,000円 をもらった → 上の金額は受け取った合計の 10000、ここに 4000。収入は 6,000円 として入ります。お札・小銭は 1万円×1 を入れます。</p>
      <div class="seg">${seg('advance', '出してもらう（使ったあまりを返す）')}${seg('loan', '借りた（ぜんぶ返す）')}</div>
      <div class="two"><div class="field"><label for="kw-amt">その金額</label><div class="yen"><span>¥</span><input id="kw-amt" inputmode="numeric" data-bind="sheet.wAmount" value="${esc(X.wAmount)}" placeholder="4000"></div></div>
        <div class="field"><label for="kw-who">だれから？</label><input id="kw-who" maxlength="30" data-bind="sheet.wWho" value="${esc(X.wWho)}" placeholder="例：お母さん"></div></div>
      <div class="field"><label for="kw-title">なにの分？</label><input id="kw-title" maxlength="60" data-bind="sheet.wTitle" value="${esc(X.wTitle)}" placeholder="例：病院代"></div>
      <p class="hint" id="kb-wsplit">${withSplit(X)}</p>
      <p class="hint">自分の帳簿に「借りた」記録として入ります。${X.wKind === 'advance' ? 'そこで「使った」と「あまりを返した」を記録できます。' : ''}</p></fieldset>`;
  }
  function cashSides(X) {
    const a = acctOf(X.account), to = acctOf(X.toAccount), has = (x) => !!(x && x.cash && hasCounts(x.cash.counts));
    const s = [], kind = X.ckind || X.kind;
    if (kind === 'expense') { if (has(a) || hasCounts(X.cashOut) || hasCounts(X.cashIn)) s.push(['out', `${a.name}から出した`], ['in', 'おつり']); }
    else if (kind === 'income') { if (has(a) || hasCounts(X.cashIn)) s.push(['in', `${a.name}に入れた`]); }
    else if (kind === 'transfer') {
      if (has(a) || hasCounts(X.cashOut)) s.push(['out', `${a.name}から出した`]);
      if (to.id !== a.id && (has(to) || hasCounts(X.cashIn))) s.push(['in', `${to.name}に入れた`]);
    }
    return s;
  }
  const CHANGE_DENOMS = [10000, 5000, 1000, 500, 100, 50, 10, 5, 1];
  function makeChange(v) { const o = {}; CHANGE_DENOMS.forEach((d) => { const n = Math.floor(v / d); if (n) { o[d] = String(n); v -= n * d; } }); return o; }
  function cashStatus(X) {
    const kind = X.ckind || X.kind, out = countSum(cleanCounts(X.cashOut)), inn = countSum(cleanCounts(X.cashIn)), amt = calc(X.amount) + withAmt(X) - (X.kind === 'expense' && X.pOpen ? Math.min(calc(X.amount), calc(X.pUse)) : 0);
    if (kind === 'expense') {
      if (!out && !inn) return '';
      const net = out - inn;
      return `出した ${yen(out)}${inn ? `・おつり ${yen(inn)}` : ''} → ${yen(net)}　${net === amt ? '<span style="color:var(--signal)">✓ 金額と合っています</span>' : `<span style="color:var(--danger-text)">⚠️ 金額 ${yen(amt)} と ${yen(Math.abs(net - amt))} ちがいます</span>`}`;
    }
    const v = kind === 'income' ? inn : (out || inn);
    if (!v) return '';
    return `${yen(v)}　${v === amt ? '<span style="color:var(--signal)">✓ 金額と合っています</span>' : `<span style="color:var(--danger-text)">⚠️ 金額 ${yen(amt)} と ${yen(Math.abs(v - amt))} ちがいます</span>`}`;
  }
  function cashUseBody(X) {
    const sides = cashSides(X);
    if (!sides.length) return '';
    if (!X.cashOpen) return `<div class="row"><button type="button" class="btn small" data-act="kb-cu-open">🪙 どのお札・小銭を${(X.ckind || X.kind) === 'income' ? '受け取ったか' : (X.ckind || X.kind) === 'expense' ? '出したか（おつりも）' : '動かしたか'}も記録する</button></div>`;
    const pt = pointOf(X), have = cashAt(acctOf(X.account), X.date, pt, X.key ? 'v:' + X.key : X.id);
    const grid = (side) => {
      const c = side === 'out' ? X.cashOut : X.cashIn;
      return `<div class="cu-grid">${DENOMS.map((d) => { const n = +c[d] || 0, short = side === 'out' && have && n > Math.max(0, have[d]);
        return `<div class="cu-cell${n ? ' on' : ''}${short ? ' short' : ''}"><button type="button" class="cu-add" data-act="kb-cu" data-side="${side}" data-k="${d}" data-v="1" aria-label="${denomName(d)}を1枚">${denomName(d)}</button>
          <span class="cu-n">${n ? '×' + n : ''}</span>${have ? `<small class="cu-have${have[d] < 0 ? ' neg' : ''}">${have[d]}枚</small>` : ''}${n ? `<button type="button" class="cu-minus" data-act="kb-cu" data-side="${side}" data-k="${d}" data-v="-1" aria-label="${denomName(d)}を1枚へらす">−</button>` : ''}</div>`; }).join('')}</div>`;
    };
    const outSum = countSum(cleanCounts(X.cashOut)), amt = calc(X.amount);
    const shortList = have ? DENOMS.filter((d) => (+X.cashOut[d] || 0) > Math.max(0, have[d])) : [];
    return `<fieldset class="cashuse"><legend>🪙 お札・小銭（なくてもOK）<button type="button" class="btn link" data-act="kb-cu-close">しまう</button></legend>
      <p class="hint">押すと1枚ずつふえます。${have ? `ボタンの下は、この記録の前（${esc(fmtAt(pt))}ごろ）に${esc(acctOf(X.account).name)}にあった枚数：${esc(countsLine(posCounts(have))) || 'なし'}` : ''}</p>
      ${sides.map(([side, label]) => `<p class="cu-label">${esc(label)}${hasCounts(side === 'out' ? X.cashOut : X.cashIn) ? ` <button type="button" class="btn link" data-act="kb-cu-clear" data-side="${side}">やり直す</button>` : ''}</p>${grid(side)}`).join('')}
      ${(X.ckind || X.kind) === 'expense' && outSum > amt && amt > 0 ? `<div class="row"><button type="button" class="btn small" data-act="kb-cu-change">おつり ${yen(outSum - amt)} を入れる</button></div>` : ''}
      ${shortList.length ? `<p class="hint" style="color:var(--danger-text)">⚠️ ${shortList.map((d) => `${denomName(d)}は そのとき ${have[d]}枚`).join('・')}（数えた枚数と、そのあいだの記録から）</p>` : ''}
      <p class="hint" id="kb-cu-status">${cashStatus(X)}</p></fieldset>`;
  }
  const strCounts = (c) => { const o = {}; if (c) Object.entries(c).forEach(([k, v]) => { if (+v) o[k] = String(v); }); return o; };
  function openAdjust(acctId, t) {
    const a = acctOf(acctId), wallet = /財布|👛|現金|💴/.test(a.name + a.icon) || !!(a.cash && a.cash.counts);
    const ef = t ? effect(t, t.account) : 0;
    ctx.openSheet('kb-adjust', { id: t ? t.id : null, account: acctId, actual: '', date: t ? t.date : today(), edit: !!t, amount: Math.abs(ef), dir: ef < 0 ? 'minus' : 'plus', del: false,
      count: !t && wallet, counts: {}, coins: t ? t.coins || null : null, fix: false });
  }
  // その日のその時刻より前の記録までの残高
  function balanceAt(a, date, at, exceptId) {
    return all().filter((x) => x.id !== exceptId && (x.date < date || (x.date === date && ordAt(x) < at))).reduce((v, x) => v + effect(x, a.id), a.initial || 0);
  }
  // 合わせた記録のあとの残高（＝そのときのほんとうの残高）。通帳と同じ順にたどる
  function balanceAfter(t) {
    const a = acctOf(t.account);
    let bal = a.initial || 0;
    const list = all().filter((x) => effect(x, a.id) !== 0).sort(byOrder);
    for (const x of list) { bal += effect(x, a.id); if (x.id === t.id) break; }
    return bal;
  }
  // はじめの残高を逆算する：ある時点のほんとうの残高（sum）から、それより前の記録をさかのぼって引く
  //   at：{ date, at（その日の中の順：createdAt）}。exceptId の記録（その時点で合わせた記録）は数えない。貸し借りも入れる
  function backCalc(a, at, sum, exceptId) {
    const before = (x) => x.date < at.date || (x.date === at.date && ordAt(x) <= (at.at || Date.now()));
    const list = all().filter((x) => x.id !== exceptId && effect(x, a.id) !== 0 && before(x));
    const moved = list.reduce((v, x) => v + effect(x, a.id), 0);
    const withCash = list.filter((x) => hasCounts(x.cashOut) || hasCounts(x.cashIn)).length;
    return { initial: sum - moved, n: list.length, withCash, amountOnly: list.length - withCash };
  }
  const backLine = (r, a) => `${r.n ? `それより前の記録 ${r.n}件（お札・小銭がわかるもの ${r.withCash}件・金額だけのもの ${r.amountOnly}件）をさかのぼると` : 'それより前の記録はないので'}、はじめの残高は <b class="num">${r.initial < 0 ? '−' : ''}${yen(Math.abs(r.initial))}</b>（いまは ${(a.initial || 0) < 0 ? '−' : ''}${yen(Math.abs(a.initial || 0))}）です。`;
  // 口座の「はじめの残高」を、いちばん先に数えた中身から逆算する（数えたときの「残高を合わせた」記録は、はじめの残高に入るので消す）
  function firstCountBack(a) {
    const t = txs().filter((x) => x.kind === 'adjust' && x.account === a.id && hasCounts(x.coins)).sort(byOrder)[0];
    const c = a.cash && hasCounts(a.cash.counts) ? a.cash : null;
    if (t && (!c || t.date <= c.date)) return { ...backCalc(a, { date: t.date, at: ordAt(t) }, countSum(t.coins), t.id), date: t.date, dropId: t.id };
    if (c) return { ...backCalc(a, { date: c.date, at: c.at || 0 }, countSum(c.counts)), date: c.date, dropId: '' };
    return null;
  }
  // 「直す」：記録が合わせた額を、数え直した（直した）分だけずらす（そのあとの記録はそのまま）
  function startFix(X) {
    const t = X.id ? txs().find((x) => x.id === X.id) : null;
    X.fix = true; X.err = '';
    // そのときのほんとうの残高：数えた記録なら数えた合計、金額で合わせた記録なら、その記録のあとの残高
    X.base0 = t ? (hasCounts(t.coins) ? countSum(t.coins) : balanceAfter(t)) : countSum(X.counts || {});
    X.oldEffect = t ? effect(t, t.account) : 0;
    if (t && t.coins && Object.keys(t.coins).length) { X.count = true; X.counts = {}; Object.entries(t.coins).forEach(([k, v]) => { X.counts[k] = String(v); }); }
    else if (!t) X.count = true;
    else X.count = false;
    X.actual = X.count ? String(countSum(cleanCounts(X.counts))) : String(X.base0);
  }
  // 通帳の「🪙 中身」から直す：その日に数えた記録があればそれを、なければ（合っていたとき）中身だけを
  function openCashFix(acctId) {
    const a = acctOf(acctId), c = a.cash;
    if (!c || !c.counts) return;
    const t = txs().filter((x) => x.kind === 'adjust' && x.account === a.id && x.coins && Object.keys(x.coins).length && x.date === c.date).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0))[0];
    if (t) { openAdjust(a.id, t); } else {
      ctx.openSheet('kb-adjust', { id: null, account: a.id, actual: '', date: c.date || today(), edit: true, amount: 0, dir: 'plus', del: false, count: true, counts: {}, coins: c.counts, fix: false, cashOnly: true });
      const X = ctx.U().sheet; Object.entries(c.counts).forEach(([k, v]) => { X.counts[k] = String(v); });
    }
    const X = ctx.U().sheet;
    if (X && X.sheetKind === 'kb-adjust') { startFix(X); ctx.drawSheet(); }
  }
  // 数える欄
  function countBody(X, a) {
    const row = (d) => `<div class="coin-row"><span class="coin-name">${isBill(d) ? '💴' : '🪙'} ${denomName(d)}</span>
      <button type="button" class="btn small" data-act="kb-coin" data-k="${d}" data-v="-1" aria-label="${denomName(d)}を1枚へらす">−</button>
      <input id="kb-coin-${d}" class="plain-input" inputmode="numeric" data-bind="sheet.coin" data-key="${d}" value="${esc(X.counts[d] || '')}" placeholder="0" aria-label="${denomName(d)}の枚数">
      <button type="button" class="btn small" data-act="kb-coin" data-k="${d}" data-v="1" aria-label="${denomName(d)}を1枚ふやす">＋</button>
      <span class="num coin-sub" id="kb-coinsub-${d}">${X.counts[d] ? yen(d * (+X.counts[d] || 0)) : ''}</span>${book ? `<small class="cu-have${book[d] < 0 ? ' neg' : ''}">帳簿では ${book[d]}枚</small>` : ''}</div>`;
    const prev = a.cash && a.cash.counts && Object.keys(a.cash.counts).length ? a.cash : null, nowC = prev ? posCounts(cashNow(a).counts) : null;
    const pt = X.time ? atOf(X.date, X.time) : X.date === today() ? Date.now() : atOf(X.date, '23:59'), book = prev && !X.edit ? cashAt(a, X.date, pt) : null;
    return `<fieldset><legend>お札・小銭を数える</legend>
      ${prev ? `<p class="hint">いまの中身（${esc(md(prev.date || today()))}に数えて、そのあとの支払いなどを足し引き）：${esc(countsLine(nowC)) || 'なし'} <button type="button" class="btn link" data-act="kb-coin-prev">この枚数から始める</button></p>` : ''}
      <p class="hint">お札</p><div class="coins">${DENOMS.filter(isBill).map(row).join('')}</div>
      <p class="hint">小銭</p><div class="coins">${DENOMS.filter((d) => !isBill(d)).map(row).join('')}</div>
      <p class="coin-total" id="kb-cointotal">${coinTotalText(X)}</p></fieldset>`;
  }
  // 口座の設定：数えた中身から、はじめの残高を逆算して入れる
  function acctBackBlock(X) {
    if (!X.id) return '';
    const a = acctOf(X.id), r = firstCountBack(a);
    if (!r) return '';
    const picked = X.backInitial != null && String(X.initial).trim() === String(X.backInitial);
    return `<div class="cashbox"><p class="hint">🪙 ${esc(md(r.date))}に数えた中身から、${backLine(r, a)}</p>
      ${picked ? `<p class="hint">「保存する」で、はじめの残高に入れます。${X.dropId ? 'そのとき数えて「残高を合わせた」記録は、はじめの残高に入るので消します。' : ''}</p>`
        : r.initial === (a.initial || 0) && !r.dropId ? '<p class="hint">いまのはじめの残高と同じです ✦</p>'
        : '<div class="row"><button type="button" class="btn small" data-act="kb-acct-back">逆算した額を入れる</button></div>'}</div>`;
  }
  function backNote(X) {
    const a = acctOf(X.account);
    if (X.back === false) return '数えた額とこの帳簿の差を、「残高を合わせた」として入れます。';
    const r = backCalc(a, { date: X.date, at: Date.now() }, countSum(cleanCounts(X.counts)));
    return `${esc(md(X.date))}に数えた額から、${backLine(r, a)}「残高を合わせた」の記録はつくりません。`;
  }
  function fixNote(X) {
    const nv = X.count ? countSum(cleanCounts(X.counts)) : calc(X.actual), ne = X.oldEffect + (nv - X.base0), d = nv - X.base0;
    if (!d) return 'まだ変わっていません。';
    return `${yen(X.base0)} → <b class="num">${yen(nv)}</b>（${d > 0 ? '+' : '−'}${yen(Math.abs(d))}）。${ne ? `合わせた額は ${ne < 0 ? '−' : '+'}${yen(Math.abs(ne))} になります。` : '合わせる額は 0 になるので、合わせた記録は消えます（中身は覚えます）。'}そのあとの記録はそのままで、いまの残高も ${d > 0 ? '+' : '−'}${yen(Math.abs(d))} 変わります。`;
  }
  function coinTotalText(X) {
    const c = cleanCounts(X.counts), ci = coinInfo(c);
    return `数えた合計 <b class="num">${yen(countSum(c))}</b>（小銭 ${ci.n}枚・${yen(ci.v)}）`;
  }
  const chips = (list, act, cur) => `<div class="filters">${list.map((c) => `<button type="button" class="pillbtn" data-act="${act}" data-v="${esc(c.id)}" aria-pressed="${cur === c.id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div>`;
  const delRow = (X, label) => X.id ? (X.del
    ? `<div class="confirm"><span>${label}</span><button type="button" class="btn small danger" data-act="kb-del-yes">消す</button><button type="button" class="btn small" data-act="kb-del-no">やめる</button></div>`
    : `<div class="row"><button type="button" class="btn small danger" data-act="kb-del">消す</button></div>`) : '';

  // 収入から、ほかの口座に移す（PayPay など）
  function movesField(X) {
    const s = settings(), others = s.accounts.filter((a) => a.id !== X.account);
    return `<fieldset><legend>そのうち、ほかの口座に移した？（PayPay など・なくてもOK）</legend>
      ${(X.moves || []).map((mv, i) => `<div class="mv-row"><div class="filters">${others.map((a) => `<button type="button" class="pillbtn" data-act="kb-mv-acct" data-i="${i}" data-v="${esc(a.id)}" aria-pressed="${mv.account === a.id}">${esc(a.icon)} ${esc(a.name)}</button>`).join('')}</div>
        <div class="row"><div class="yen"><span>¥</span><input id="kb-mv-${i}" inputmode="numeric" data-bind="sheet.mv" data-key="${i}" value="${esc(mv.amount)}" placeholder="0"></div><button type="button" class="btn small" data-act="kb-mv-del" data-i="${i}" aria-label="この移す先をやめる">×</button></div></div>`).join('')}
      ${others.length ? '<div class="row"><button type="button" class="btn small" data-act="kb-mv-add">＋ 移す先を足す</button></div>' : ''}</fieldset>`;
  }
  // 移す先を確かめて、振替の記録にする（収入の口座から）
  function moveTx(X, amount, incomeId, date, title) {
    const list = (X.moves || []).filter((mv) => mv.account && calc(mv.amount) > 0);
    const sum = list.reduce((a, mv) => a + calc(mv.amount), 0);
    if (sum > amount) return { err: `移す額（${yen(sum)}）が、収入（${yen(amount)}）より多いです` };
    return { ops: list.map((mv) => ({ op: 'set', col: 'tx', id: KStore.newKbId('tx'), body: { kind: 'transfer', date, amount: calc(mv.amount), account: X.account, toAccount: mv.account, title: `${title}から移した`, memo: '', from: incomeId } })) };
  }

  function sheetBody(k) {
    const X = ctx.U().sheet, s = settings();
    if (k === 'kb-tx') {
      const seg = (v, t) => `<button type="button" data-act="kb-kind" data-v="${v}" aria-pressed="${X.kind === v}">${t}</button>`;
      const recentTitles = [...new Set(txs().filter((t) => t.kind === X.kind && t.title).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((t) => t.title))].slice(0, 30);
      const wsh = X.wish && !X.id ? settings().wishes.find((w) => w.id === X.wish) : null;
      if (wsh) return `<p class="hint">🎁 「${esc(wsh.name)}」を買ったことにして、支出として家計簿に入れます。ほしい物リストでは「買った物」に移ります。${savedOf(wsh) ? `貯めた ${yen(savedOf(wsh))} は、取り分けが外れます。` : ''}${(() => { const mv = movedOf(wsh), sa = wishSaveAcct(wsh); if (!mv || !sa) return ''; const an = esc(acctOf(sa).name); return X.account === sa ? `${an} から払います${mv < calc(X.amount) ? `（${an} には ${yen(mv)} しか貯めていないので、たりない分はマイナスになります）` : ''}。` : `${an} に貯めた ${yen(Math.min(mv, calc(X.amount) || mv))} は ${esc(acctOf(X.account).name)} にもどして（振替）、${esc(acctOf(X.account).name)} から払います。`; })()}</p>
        <div class="two">
          <div class="field"><label for="kb-amount">払った額</label><div class="yen"><span>¥</span><input id="kb-amount" inputmode="text" data-bind="sheet.amount" value="${esc(X.amount)}" placeholder="0"></div><span class="hint" id="kb-calc"></span></div>
          <div class="field"><label for="kb-date">買った日</label><input id="kb-date" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div>
        </div>
        ${timeField(X)}
        <fieldset><legend>分類</legend>${chips(s.expenseCats, 'kb-pick-cat', X.cat)}</fieldset>
        <fieldset><legend>どこから払った？</legend>${chips(s.accounts, 'kb-pick-acct', X.account)}</fieldset>
        ${eventField(X)}
        ${cashUseBody(X)}
        <div class="two">
          <div class="field"><label for="kb-title">内容・お店</label><input id="kb-title" maxlength="60" data-bind="sheet.title" value="${esc(X.title)}"></div>
          <div class="field"><label for="kb-memo">メモ（なくてもOK）</label><input id="kb-memo" maxlength="300" data-bind="sheet.memo" value="${esc(X.memo)}"></div>
        </div>
        ${ctx.foot('🛒 買った')}`;
      return `<div><div class="seg">${seg('expense', '支出')}${seg('income', '収入')}${seg('transfer', '振替')}</div></div>
        <div class="two">
          <div class="field"><label for="kb-amount">${X.kind === 'income' && X.wOn ? '受け取った合計（借りた分もふくむ）' : '金額（1200+300 のような足し算もOK）'}</label><div class="yen"><span>¥</span><input id="kb-amount" inputmode="text" data-bind="sheet.amount" value="${esc(X.amount)}" placeholder="0"></div><span class="hint" id="kb-calc"></span></div>
          <div class="field"><label for="kb-date">日付</label><input id="kb-date" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div>
        </div>
        ${timeField(X)}
        ${X.kind === 'transfer'
          ? `<fieldset><legend>どこから</legend>${chips(s.accounts, 'kb-pick-acct', X.account)}</fieldset><fieldset><legend>どこへ</legend>${chips(s.accounts, 'kb-pick-to', X.toAccount)}</fieldset>`
          : `<fieldset><legend>分類</legend>${chips(X.kind === 'income' ? s.incomeCats : s.expenseCats, 'kb-pick-cat', X.cat)}</fieldset>
             <fieldset><legend>${X.kind === 'income' ? 'どこに入った？' : 'どこから払った？'}</legend>${chips(s.accounts, 'kb-pick-acct', X.account)}</fieldset>
             ${X.kind === 'income' ? (X.id ? (() => { const mv = txs().filter((x) => x.from === X.id); return mv.length ? `<p class="hint">この収入から移した：${mv.map((x) => `${esc(acctOf(x.toAccount).name)} ${yen(x.amount)}`).join('、')}（振替の記録で直せます）</p>` : ''; })() : movesField(X)) : ''}
             ${X.kind === 'expense' ? eventField(X) : ''}
             ${X.kind === 'expense' ? ptsField(X) : ''}
             ${X.kind === 'income' ? withField(X) : ''}`}
        ${cashUseBody(X)}
        <div class="two">
          <div class="field"><label for="kb-title">内容・お店（なくてもOK）</label><input id="kb-title" maxlength="60" list="kb-titles" data-bind="sheet.title" value="${esc(X.title)}" placeholder="${X.kind === 'income' ? '例：11月分' : X.kind === 'transfer' ? '例：ATMでおろした' : '例：コンビニ'}"><datalist id="kb-titles">${recentTitles.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></div>
          <div class="field"><label for="kb-memo">メモ（なくてもOK）</label><input id="kb-memo" maxlength="300" data-bind="sheet.memo" value="${esc(X.memo)}"></div>
        </div>
        ${X.rec ? '<p class="hint">固定費で自動で入った記録です。消すと、この分はもう入りません。</p>' : ''}
        ${X.shift ? '<p class="hint">前借り・後払いの記録です。消すと、前借り（後払いを払ったこと）も取り消します。</p>' : ''}
        ${delRow(X, txs().some((x) => x.from === X.id) ? 'この記録を消しますか？（この収入から移した記録も消えます）' : 'この記録を消しますか？')}
        <div class="row end">${X.id ? '' : '<button type="button" class="btn" data-act="kb-save-more">保存して続ける</button>'}<button type="button" class="btn" data-act="sheet-close">やめる</button><button type="submit" class="btn primary">保存する</button></div>`;
    }
    if (k === 'kb-adjust') {
      const a = acctOf(X.account), cur = balance(a) - (X.edit ? (X.dir === 'minus' ? -X.amount : X.amount) : 0);
      if (X.edit && X.fix) {
        const c = cleanCounts(X.counts), nv = X.count ? countSum(c) : calc(X.actual), ne = X.oldEffect + (nv - X.base0);
        return `<p class="hint">${X.cashOnly ? `${esc(md(X.date))}に数えた中身（そのときは帳簿と合っていました）を直します。` : `${esc(md(X.date))}に合わせた記録を直します。`}そのときのほんとうの残高は <b class="num">${yen(X.base0)}</b> でした。</p>
          <div><div class="seg"><button type="button" data-act="kb-count" data-v="0" aria-pressed="${!X.count}">金額で直す</button><button type="button" data-act="kb-count" data-v="1" aria-pressed="${!!X.count}">🪙 お札・小銭を数え直す</button></div></div>
          ${X.count ? countBody(X, { ...a, cash: null }) : ''}
          <div class="two"><div class="field"><label for="kb-actual">そのときのほんとうの残高${X.count ? '（数えた合計）' : ''}</label><div class="yen"><span>¥</span><input id="kb-actual" inputmode="numeric" data-bind="sheet.actual" value="${esc(X.actual)}" ${X.count ? 'readonly' : ''}></div></div>
          <div class="field"><label for="kb-adate">日付</label><input id="kb-adate" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div></div>
          <p class="hint" id="kb-fixnote">${fixNote(X)}</p>
          ${X.id ? delRow(X, 'この記録を消しますか？') : ''}
          <div class="row end"><button type="button" class="btn" data-act="sheet-close">やめる</button><button type="submit" class="btn primary">直す</button></div>`;
      }
      return X.edit
        ? `<p class="hint">${esc(a.name)} の残高を ${X.dir === 'minus' ? '−' : '+'}${yen(X.amount)} 合わせた記録です（${esc(X.date)}）。</p>
          ${X.coins && Object.keys(X.coins).length ? `<p class="hint">🪙 そのとき数えた中身：${esc(countsLine(X.coins))}（${yen(countSum(X.coins))}・小銭 ${coinInfo(X.coins).n}枚）</p>` : ''}
          <div class="row"><button type="button" class="btn small" data-act="kb-adj-fix">✏️ ${X.coins && Object.keys(X.coins).length ? '中身・金額を直す' : '金額を直す・お札と小銭を数え直す'}</button></div>
          ${delRow(X, 'この記録を消しますか？')}<div class="row end"><button type="button" class="btn" data-act="sheet-close">とじる</button></div>`
        : `<p class="hint">${esc(a.icon)} ${esc(a.name)}：この帳簿では <b class="num">${cur < 0 ? '−' : ''}${yen(Math.abs(cur))}</b>。ほんとうの残高を入れると、差の分を「残高を合わせた」として入れます（収入・支出には数えません）。</p>
          <div><div class="seg"><button type="button" data-act="kb-count" data-v="0" aria-pressed="${!X.count}">金額で入れる</button><button type="button" data-act="kb-count" data-v="1" aria-pressed="${!!X.count}">🪙 お札・小銭を数える</button></div></div>
          ${X.count ? countBody(X, a) : ''}
          <div class="two"><div class="field"><label for="kb-actual">ほんとうの残高${X.count ? '（数えた合計）' : ''}</label><div class="yen"><span>¥</span><input id="kb-actual" inputmode="numeric" data-bind="sheet.actual" value="${esc(X.actual)}" ${X.count ? 'readonly' : ''}></div></div>
          <div class="field"><label for="kb-adate">日付</label><input id="kb-adate" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div></div>
          ${timeField(X, '数えた・確かめたのは何時ごろ？（なくてもOK。なければ、いま入れた順）')}
          ${X.date !== today() && !X.time ? `<div class="row"><span class="hint">前の日に数えたとき：</span><button type="button" class="btn small" data-act="kb-time-set" data-v="00:00">その日の記録より前</button><button type="button" class="btn small" data-act="kb-time-set" data-v="23:59">その日の記録よりあと</button></div>` : ''}
          ${X.count && !cashAcct(a.id) ? `<fieldset><legend>はじめて数えるとき</legend><div class="seg"><button type="button" data-act="kb-back" data-v="1" aria-pressed="${X.back !== false}">はじめの残高を逆算して入れる</button><button type="button" data-act="kb-back" data-v="0" aria-pressed="${X.back === false}">差を「残高を合わせた」で入れる</button></div>
            <p class="hint" id="kb-backnote">${backNote(X)}</p></fieldset>` : ''}
          ${X.count ? '<p class="hint">数えた枚数は、この口座に覚えておきます（通帳に「中身」として出ます）。</p>' : ''}
          ${ctx.foot('合わせる')}`;
    }
    if (k === 'kb-acct') return `<div class="two">
        <div class="field"><label for="ka-name">口座の名前</label><input id="ka-name" maxlength="20" data-bind="sheet.name" value="${esc(X.name)}" placeholder="例：ゆうちょ・PayPay"></div>
        <div class="field"><label for="ka-icon">しるし（絵文字1つ）</label><input id="ka-icon" maxlength="4" data-bind="sheet.icon" value="${esc(X.icon)}"></div></div>
        <div class="field"><label for="ka-init">はじめの残高（記録をつけはじめたときの残高）</label><div class="yen"><span>¥</span><input id="ka-init" inputmode="numeric" data-bind="sheet.initial" value="${esc(X.initial)}"></div></div>
        <div class="two"><div class="field"><label for="ka-rate">🎯 ポイント還元（%。PayPay などのとき）</label><input id="ka-rate" inputmode="decimal" class="plain-input" data-bind="sheet.rate" value="${esc(X.rate || '')}" placeholder="なし"></div>
          ${X.id && (+X.rate > 0 || X.hasPts) ? `<div class="field"><label for="ka-pnow">いまのポイント（合わせるときだけ）</label><input id="ka-pnow" inputmode="numeric" class="plain-input" data-bind="sheet.pnow" value="${esc(X.pnow || '')}" placeholder="${ptsNow('a:' + X.id)}"></div>` : ''}</div>
        ${(() => { const a = X.id && acctOf(X.id), n = a && cashNow(a); if (!n) return ''; const neg = DENOMS.filter((d) => n.counts[d] < 0);
          return `<p class="hint">🪙 いまの中身：${esc(countsLine(posCounts(n.counts))) || 'なし'}（${yen(countSum(n.counts))}）${neg.length ? `<br><span style="color:var(--danger-text)">⚠️ ${neg.map((d) => `${denomName(d)} ${n.counts[d]}枚`).join('・')}</span>` : ''}</p>`; })()}
        ${acctBackBlock(X)}
        ${X.id ? (X.used ? '<p class="hint">この口座を使った記録があるので消せません。</p>' : delRow(X, 'この口座を消しますか？')) : ''}${ctx.foot('保存する')}`;
    if (k === 'kb-cat') return `<p class="hint">${X.kind === 'income' ? '収入' : '支出'}の分類</p><div class="two">
        <div class="field"><label for="kc-name">名前</label><input id="kc-name" maxlength="16" data-bind="sheet.name" value="${esc(X.name)}" placeholder="例：推し活"></div>
        <div class="field"><label for="kc-icon">しるし（絵文字1つ）</label><input id="kc-icon" maxlength="4" data-bind="sheet.icon" value="${esc(X.icon)}"></div></div>
        ${X.id ? delRow(X, 'この分類を消しますか？（記録は「その他」として出ます）') : ''}${ctx.foot('保存する')}`;
    if (k === 'kb-budget') return `<div class="field"><label for="kbu-total">1か月の予算（ぜんぶで）</label><div class="yen"><span>¥</span><input id="kbu-total" inputmode="numeric" data-bind="sheet.total" value="${esc(X.total)}" placeholder="0（決めない）"></div></div>
        <fieldset><legend>分類ごと（決めたいものだけ）</legend><div class="amount-rows">${s.expenseCats.map((c) => `<div class="amount-row"><label class="name" for="kbu-${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</label>
          <div class="yen"><span>¥</span><input id="kbu-${esc(c.id)}" inputmode="numeric" data-bind="sheet.cat" data-key="${esc(c.id)}" value="${esc(X.cats[c.id] || '')}"></div></div>`).join('')}</div></fieldset>${ctx.foot('保存する')}`;
    if (k === 'kb-shift') return shiftBody();
    if (k === 'kb-vlink') return vlinkBody();
    if (k === 'kb-pcard') {
      const now = X.id ? ptsNow('c:' + X.id) : 0;
      return `<p class="hint">口座とは別のポイントカード（お店のカードなど）。支出を入れるときに「🎫 ポイントカード」でえらぶと、どの口座から払っても、ここの還元率でポイントがつきます（ちがうときはその記録で直せます）。</p>
        <div class="two"><div class="field"><label for="pc-name">カードの名前</label><input id="pc-name" maxlength="20" data-bind="sheet.name" value="${esc(X.name)}" placeholder="例：〇〇ドラッグのカード"></div>
          <div class="field"><label for="pc-icon">しるし（絵文字1つ）</label><input id="pc-icon" maxlength="4" data-bind="sheet.icon" value="${esc(X.icon)}"></div></div>
        <div class="two"><div class="field"><label for="pc-rate">還元率（%）</label><input id="pc-rate" inputmode="decimal" class="plain-input" data-bind="sheet.rate" value="${esc(X.rate)}" placeholder="例：1"></div>
          <div class="field"><label for="pc-now">いまのポイント（合わせるときだけ）</label><input id="pc-now" inputmode="numeric" class="plain-input" data-bind="sheet.pnow" value="${esc(X.pnow)}" placeholder="${X.id ? now : 0}"></div></div>
        ${X.id ? (X.del ? `<div class="confirm"><span>このカードを消しますか？（記録のポイントは数えなくなります）</span><button type="button" class="btn small danger" data-act="kb-pcard-del-yes">消す</button><button type="button" class="btn small" data-act="kb-pcard-del" data-v="0">やめる</button></div>` : '<div class="row"><button type="button" class="btn small danger" data-act="kb-pcard-del" data-v="1">消す</button></div>') : ''}
        ${ctx.foot('保存する')}`;
    }
    if (k === 'kb-event') return eventBody();
    if (k === 'kb-lendset') return lendsetBody();
    if (k === 'kb-wish') return wishBody();
    if (k === 'kb-wsave') return wsaveBody();
    if (k === 'kb-rec') {
      const seg = (v, t) => `<button type="button" data-act="kb-rkind" data-v="${v}" aria-pressed="${X.kind === v}">${t}</button>`;
      return `<div><div class="seg">${seg('expense', '支出')}${seg('income', '収入')}</div></div>
        <div class="two"><div class="field"><label for="kr-title">名前</label><input id="kr-title" maxlength="40" data-bind="sheet.title" value="${esc(X.title)}" placeholder="${X.kind === 'income' ? '例：お小遣い' : '例：スマホ代'}"></div>
          <div class="field"><label for="kr-amount">金額</label><div class="yen"><span>¥</span><input id="kr-amount" inputmode="numeric" data-bind="sheet.amount" value="${esc(X.amount)}"></div></div></div>
        <fieldset><legend>くり返し</legend><div><div class="seg">${['month', 'year', 'week'].map((f) => `<button type="button" data-act="kb-rfreq" data-v="${f}" aria-pressed="${X.freq === f}">${{ month: '毎月', year: '毎年', week: '毎週' }[f]}</button>`).join('')}</div></div>
          ${X.freq === 'week' ? `<div class="filters">${[...WD].map((w, i) => `<button type="button" class="pillbtn" data-act="kb-rwday" data-v="${i}" aria-pressed="${+X.wday === i}">${w}</button>`).join('')}</div>`
            : `<div class="row">${X.freq === 'year' ? `<div class="field"><label for="kr-month">何月？</label><input id="kr-month" class="plain-input" inputmode="numeric" data-bind="sheet.month" value="${esc(X.month)}" style="max-width:5em"></div>` : ''}
              <div class="field"><label for="kr-day">何日？（31 で月末）</label><input id="kr-day" class="plain-input" inputmode="numeric" data-bind="sheet.day" value="${esc(X.day)}" style="max-width:5em"></div></div>`}
        </fieldset>
        <fieldset><legend>分類</legend>${chips(X.kind === 'income' ? s.incomeCats : s.expenseCats, 'kb-pick-cat', X.cat)}</fieldset>
        <fieldset><legend>${X.kind === 'income' ? 'どこに入る？' : 'どこから払う？'}</legend>${chips(s.accounts, 'kb-pick-acct', X.account)}</fieldset>
        ${X.kind === 'income' ? movesField(X).replace('そのうち、ほかの口座に移した？（PayPay など・なくてもOK）', '入ったら毎回、ほかの口座に移す？（PayPay など・なくてもOK）') : ''}
        <fieldset><legend>いつまで？</legend><div><div class="seg">${[['none', 'ずっと'], ['date', '日付まで'], ['count', '回数で']].map(([v, t]) => `<button type="button" data-act="kb-rend" data-v="${v}" aria-pressed="${X.endMode === v}">${t}</button>`).join('')}</div></div>
          ${X.endMode === 'date' ? `<div class="field"><label for="kr-enddate">この日までの回で終わり</label><input id="kr-enddate" type="date" class="plain-input due-input" data-bind="sheet.endDate" value="${esc(X.endDate)}"></div>` : ''}
          ${X.endMode === 'count' ? `<div class="field"><label for="kr-endcount">これから何回？（今日から。パスした回は数えない）</label><input id="kr-endcount" class="plain-input" inputmode="numeric" data-bind="sheet.endCount" value="${esc(X.endCount)}" style="max-width:5em"></div>` : ''}
          <p class="hint" id="kr-endnote">${recEndNote(X)}</p></fieldset>
        <fieldset><legend>パスする回（押すとパス・もう一度押すともどす）</legend><div id="kr-occ">${recOccHtml(X)}</div>
          <details class="kr-range"><summary>期間でまとめてパス</summary><div class="row"><input id="kr-pfrom" type="date" class="plain-input due-input" data-bind="sheet.passFrom" value="${esc(X.passFrom)}" aria-label="パスするはじめの日"><span>〜</span><input id="kr-pto" type="date" class="plain-input due-input" data-bind="sheet.passTo" value="${esc(X.passTo)}" aria-label="パスする最後の日"><button type="button" class="btn small" data-act="kb-rpass-range">パスする</button></div></details></fieldset>
        <label class="check"><input type="checkbox" id="kr-active" data-bind="sheet.active" ${X.active ? 'checked' : ''}> 自動で入れる（外すとお休み）</label>
        <p class="hint">${X.id ? '' : X.freq === 'month' ? `${ymLabel(curYM())}から入ります（その日をすぎていれば、すぐに入ります）。` : '今日から入ります。'}</p>
        ${X.id ? delRow(X, 'この固定費を消しますか？（もう入った記録は残ります。消した固定費は、あとでもどせます）') : ''}${ctx.foot('保存する')}`;
    }
    return '';
  }
  function afterDraw() {
    const X = ctx.U().sheet, el = document.getElementById('kb-calc');
    const pv = document.getElementById('sf-preview');
    if (X && pv && X.sheetKind === 'kb-shift') { const r = settings().recurring.find((y) => y.id === X.rec); if (r) pv.innerHTML = shiftPreview(X, r); }
    if (X && X.kind && el) el.textContent = hasOp(X.amount) ? `＝ ${yen(calc(X.amount))}` : '';
    if (X && X.sheetKind === 'kb-tx' && X.pOpen) { const n = document.getElementById('kb-ptsnote'); if (n) n.innerHTML = ptsNote(X); }
    if (X && X.sheetKind === 'kb-tx' && X.wOn) { const w = document.getElementById('kb-wsplit'); if (w) w.innerHTML = withSplit(X); }
    if (X && X.sheetKind === 'kb-tx' && X.cashOpen) { const st = document.getElementById('kb-cu-status'); if (st) st.innerHTML = cashStatus(X); }
    if (X && X.sheetKind === 'kb-adjust' && X.count && X.counts) {
      const tot = document.getElementById('kb-cointotal'), act = document.getElementById('kb-actual');
      DENOMS.forEach((d) => { const el = document.getElementById('kb-coinsub-' + d); if (el) el.textContent = +X.counts[d] ? yen(d * (+String(X.counts[d]).replace(/\D/g, '') || 0)) : ''; });
      if (tot) tot.innerHTML = coinTotalText(X);
      const c = cleanCounts(X.counts);
      X.actual = Object.keys(c).length ? String(countSum(c)) : '';
      if (act && act.value !== X.actual) act.value = X.actual;
    }
    if (X && X.sheetKind === 'kb-adjust' && !X.edit && X.count) { const n = document.getElementById('kb-backnote'); if (n) n.innerHTML = backNote(X); }
    if (X && X.sheetKind === 'kb-adjust' && X.fix) { const n = document.getElementById('kb-fixnote'); if (n) n.innerHTML = fixNote(X); }
    if (X && X.sheetKind === 'kb-rec') {
      const occ = document.getElementById('kr-occ'), note = document.getElementById('kr-endnote');
      if (occ) { const h = recOccHtml(X); if (occ.innerHTML !== h) occ.innerHTML = h; }
      if (note) note.innerHTML = recEndNote(X);
    }
    if (X && X.sheetKind === 'kb-event' && el) el.textContent = hasOp(X.budget) ? `＝ ${yen(calc(X.budget))}` : '';
    if (X && (X.sheetKind === 'kb-wish' || X.sheetKind === 'kb-wsave') && el) { const v = X.sheetKind === 'kb-wish' ? X.price : X.amount; el.textContent = hasOp(v) ? `＝ ${yen(calc(v))}` : ''; }
  }

  function submit(k, more) {
    const X = ctx.U().sheet, s = settings();
    if (k === 'kb-shift') return submitShift();
    if (k === 'kb-vlink') return submitVLink();
    if (k === 'kb-pcard') {
      const name = X.name.trim(); if (!name) return ctx.sheetErr('名前を入れてください');
      const rate = Math.max(0, Math.min(100, parseFloat(String(X.rate).replace(/[^\d.]/g, '')) || 0));
      const prev = s.pointCards.find((c) => c.id === X.id) || {};
      const c = { ...prev, id: X.id || 'p' + rid(), name, icon: X.icon.trim() || '🎫', rate, initial: prev.initial || 0 };
      if (String(X.pnow).trim() !== '') { const f = X.id ? ptsFlow('c:' + X.id) : { earn: 0, use: 0 }; c.initial = calc(X.pnow) - f.earn + f.use; }
      saveSettings({ ...s, pointCards: X.id ? s.pointCards.map((x) => (x.id === X.id ? c : x)) : [...s.pointCards, c] }, '✓ ポイントカードを保存しました');
      return ctx.closeSheet();
    }
    if (k === 'kb-event') {
      const name = X.name.trim();
      if (!name) return ctx.sheetErr('予定の名前を入れてください');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(X.date)) return ctx.sheetErr('いつかを入れてください');
      if (X.end && X.end < X.date) return ctx.sheetErr('最後の日が、はじめの日より前です');
      const e = { id: X.id || 'e' + rid(), name, icon: X.icon.trim() || '🎟', date: X.date, end: X.end && X.end !== X.date ? X.end : '', budget: calc(X.budget), memo: X.memo.trim() };
      saveSettings({ ...s, events: X.id ? s.events.map((x) => (x.id === X.id ? e : x)) : [...s.events, e] }, '✓ 予定を保存しました');
      return ctx.closeSheet();
    }
    if (k === 'kb-wish') return submitWish();
    if (k === 'kb-wsave') return submitWsave();
    if (k === 'kb-lendset') { const L = settings().lend; saveSettings({ ...s, lend: { ...L, on: !!X.on, account: X.account, cat: X.cat, since: X.since || '' } }, '✓ 保存しました'); return ctx.closeSheet(); }
    if (k === 'kb-tx') {
      const amount = calc(X.amount);
      if (amount <= 0) return ctx.sheetErr('金額を入れてください');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(X.date)) return ctx.sheetErr('日付を入れてください');
      if (X.kind === 'transfer' && X.account === X.toAccount) return ctx.sheetErr('「どこから」と「どこへ」がおなじです');
      const body = { kind: X.kind, date: X.date, amount, account: X.account, title: X.title.trim(), memo: X.memo.trim(), createdAt: X.createdAt || 0 };
      if (X.kind === 'transfer') body.toAccount = X.toAccount; else body.cat = X.cat;
      if (X.rec) { body.rec = X.rec; if (X.base) { body.base = X.base; body.shifted = X.shifted; } }
      if (X.shift) body.shift = X.shift;
      if (X.from && X.kind === 'transfer') body.from = X.from;
      if (X.forWish && X.kind === 'transfer') { body.wish = X.forWish; if (X.wdir) body.wdir = X.wdir; }
      if (X.kind === 'expense' && X.event) body.event = X.event;
      if (X.kind === 'expense' && X.pOpen) {
        const use = calc(X.pUse);
        if (use > amount) return ctx.sheetErr('使ったポイントが、金額より多いです');
        if (use && !X.pSrc) return ctx.sheetErr('どのポイントを使ったか、えらんでください');
        const pts = { a: X.pA !== '' ? calc(X.pA) : null, card: X.pCard || '', c: X.pCard && X.pC !== '' ? calc(X.pC) : null, use, src: use ? X.pSrc : '' };
        if (pts.a != null || pts.card || pts.use) body.pts = pts;
      }
      if (X.kind === 'income' && X.withEntry) body.withEntry = X.withEntry;
      // 同じ日の中の順番：何時ごろを入れたらその時刻、なければ前に並べ替えた位置（日付を変えたら外す）
      if (X.time) { body.time = X.time; body.at = atOf(X.date, X.time); } else if (X.id && X.at && X.date === X.origDate) body.at = X.at;
      let withNew = null;
      if (X.kind === 'income' && !X.id && X.wOn) {
        const wa = calc(X.wAmount);
        if (wa <= 0) return ctx.sheetErr('いっしょに受け取ったお金の金額を入れてください');
        if (wa >= amount) return ctx.sheetErr('上の金額には、借りた分もふくめた受け取った合計を入れてください');
        if (!X.wWho.trim()) return ctx.sheetErr('いっしょに受け取ったお金を、だれから受け取ったか入れてください');
        withNew = { id: 'w' + rid(), body: { dir: 'borrowed', kind: X.wKind === 'loan' ? 'loan' : 'advance', who: X.wWho.trim(), title: X.wTitle.trim(), date: X.date, amount: wa, memo: '', due: '', repayments: [] } };
        body.withEntry = { entry: withNew.id, amount: wa };
        body.amount = amount - wa;
      }
      // お札・小銭（シートに出ている側だけ）
      { const sides = cashSides(X).map((x) => x[0]), co = cleanCounts(X.cashOut), ci = cleanCounts(X.cashIn);
        if (sides.includes('out') && hasCounts(co)) body.cashOut = co;
        if (sides.includes('in') && hasCounts(ci)) body.cashIn = ci; }
      const label = X.id ? '✓ 直しました' : `✓ ${X.kind === 'income' ? '収入' : X.kind === 'transfer' ? '振替' : '支出'} ${yen(body.amount)} を入れました${withNew ? `（${withNew.body.who} からの ${yen(withNew.body.amount)} も）` : ''}`;
      if (withNew) {
        // 借りた記録を自分の帳簿に書き、家計簿ではこの収入とおなじ口座に入れる（お札・小銭はこの収入の方に）
        run(KStore.savePersonal(withNew.id, withNew.body));
        if (X.account !== s.lend.account) saveSettings({ ...s, lend: { ...s.lend, links: { ...s.lend.links, ['p:' + withNew.id]: { account: X.account } } } });
      }
      if (!X.id && X.wish) {
        const w = s.wishes.find((x) => x.id === X.wish);
        if (!w) return ctx.sheetErr('そのほしい物はもうありません');
        if (X.kind !== 'expense') return ctx.sheetErr('支出として入れてください');
        const id = KStore.newKbId('tx'), ops = [{ op: 'set', col: 'tx', id, body }];
        // 貯金箱に貯めた分は、払う口座にもどしてから払う（貯金箱から払うときはそのまま）
        const mv = movedOf(w), sa = wishSaveAcct(w);
        if (mv && sa && X.account !== sa) ops.push({ op: 'set', col: 'tx', id: KStore.newKbId('tx'), body: { kind: 'transfer', date: X.date, amount: Math.min(mv, amount), account: sa, toAccount: X.account, title: `🎁 ${w.name}の貯金を使う`, memo: '', wish: w.id, wdir: 'out' } });
        run(KStore.kbBatch(ops), `🛒 「${w.name}」を買いました（${yen(amount)}）`);
        saveSettings({ ...s, wishes: s.wishes.map((x) => (x.id === w.id ? { ...x, status: 'bought', doneDate: X.date, paid: amount, txId: id } : x)) });
        KB.month = X.date.slice(0, 7);
        return ctx.closeSheet();
      }
      if (!X.id && X.kind === 'income' && (X.moves || []).length) {
        const id = KStore.newKbId('tx'), mv = moveTx(X, body.amount, id, X.date, X.title.trim() || catOf('income', X.cat).name);
        if (mv.err) return ctx.sheetErr(mv.err);
        run(KStore.kbBatch([{ op: 'set', col: 'tx', id, body }, ...mv.ops]), mv.ops.length ? `${label}（${mv.ops.length}か所に移した）` : label);
      } else run(KStore.saveTx(X.id, body), label);
      KB.month = X.date.slice(0, 7);
      if (more) { X.amount = ''; X.title = ''; X.memo = ''; X.err = ''; X.moves = []; X.cashOut = {}; X.cashIn = {}; X.wOn = false; X.wAmount = ''; X.wWho = ''; X.wTitle = ''; ctx.drawSheet(); setTimeout(() => { const i = document.getElementById('kb-amount'); if (i) i.focus(); }, 30); }
      else ctx.closeSheet();
      return;
    }
    if (k === 'kb-adjust') {
      if (X.edit && X.fix) return submitFix();
      if (X.edit) return ctx.closeSheet();
      const counts = X.count ? cleanCounts(X.counts) : {}, counted = Object.keys(counts).length > 0;
      if (X.count && !counted) return ctx.sheetErr('お札・小銭の枚数を入れてください（ないときは「金額で入れる」で 0）');
      if (String(X.actual).trim() === '') return ctx.sheetErr('ほんとうの残高を入れてください');
      const a = acctOf(X.account), at = X.time ? atOf(X.date, X.time) : Date.now();
      // 合わせる額は、その日のその時刻より前の記録までの残高との差（あとから前に記録を入れても、合わせたあとの残高は変わらない）
      const diff = calc(X.actual) - balanceAt(a, X.date, at);
      // はじめて数えた：はじめの残高を逆算して入れる（「残高を合わせた」はつくらない）
      if (counted && !cashAcct(a.id) && X.back !== false) {
        const r = backCalc(a, { date: X.date, at }, countSum(counts));
        saveSettings({ ...s, accounts: s.accounts.map((x) => (x.id === X.account ? { ...x, initial: r.initial, cash: { date: X.date, at, counts } } : x)) },
          `✓ ${a.name} のはじめの残高を ${r.initial < 0 ? '−' : ''}${yen(Math.abs(r.initial))} にしました（小銭 ${coinInfo(counts).n}枚 を覚えました）`);
        ctx.closeSheet(); return;
      }
      // 数えた枚数を口座に覚える（合っていても）
      if (counted) saveSettings({ ...s, accounts: s.accounts.map((x) => (x.id === X.account ? { ...x, cash: { date: X.date, at, counts } } : x)) });
      // 合っていても、数えたときは「確かめた」記録を残す（あとから前に記録を入れたときの目じるし）
      if (!diff && !counted) { toast('もう合っています ✦'); ctx.closeSheet(); return; }
      const body = { kind: 'adjust', date: X.date, amount: Math.abs(diff), dir: diff < 0 ? 'minus' : 'plus', account: X.account, title: diff ? '残高を合わせた' : '残高を確かめた（合っていた）', target: calc(X.actual), at };
      if (X.time) body.time = X.time;
      if (counted) body.coins = counts;
      run(KStore.saveTx(null, body), diff ? `✓ ${a.name} の残高を合わせました` : `もう合っています ✦（小銭 ${coinInfo(counts).n}枚 を覚えました）`);
      ctx.closeSheet(); return;
    }
    if (k === 'kb-acct') {
      const name = X.name.trim(); if (!name) return ctx.sheetErr('名前を入れてください');
      const prevA = s.accounts.find((x) => x.id === X.id) || {};
      const a = { ...prevA, id: X.id || 'a' + rid(), name, icon: X.icon.trim() || '👛', initial: X.backInitial != null && String(X.initial).trim() === String(X.backInitial) ? X.backInitial : calc(X.initial) };
      a.rate = Math.max(0, Math.min(100, parseFloat(String(X.rate || '').replace(/[^\d.]/g, '')) || 0));
      if (X.id && String(X.pnow || '').trim() !== '') { const f = ptsFlow('a:' + X.id); a.pinit = calc(X.pnow) - f.earn + f.use; }
      const accounts = X.id ? s.accounts.map((x) => (x.id === X.id ? a : x)) : [...s.accounts, a];
      const drop = X.dropId && X.backInitial != null && a.initial === X.backInitial ? txs().find((t) => t.id === X.dropId) : null;
      saveSettings({ ...s, accounts }, drop ? '✓ はじめの残高を逆算して入れました' : '✓ 口座を保存しました');
      if (drop) run(KStore.deleteTx(drop.id));
      ctx.closeSheet(); return;
    }
    if (k === 'kb-cat') {
      const name = X.name.trim(); if (!name) return ctx.sheetErr('名前を入れてください');
      const key = X.kind === 'income' ? 'incomeCats' : 'expenseCats';
      const c = { id: X.id || 'c' + rid(), name, icon: X.icon.trim() || '🏷' };
      saveSettings({ ...s, [key]: X.id ? s[key].map((x) => (x.id === X.id ? c : x)) : [...s[key], c] }, '✓ 分類を保存しました'); ctx.closeSheet(); return;
    }
    if (k === 'kb-budget') {
      const cats = {}; Object.entries(X.cats).forEach(([id, v]) => { const n = calc(v); if (n) cats[id] = n; });
      saveSettings({ ...s, budget: { total: calc(X.total), cats } }, '✓ 予算を保存しました'); ctx.closeSheet(); return;
    }
    if (k === 'kb-rec') {
      const amount = calc(X.amount), day = Math.min(31, Math.max(1, parseInt(String(X.day).replace(/\D/g, ''), 10) || 0));
      const month = Math.min(12, Math.max(1, parseInt(String(X.month).replace(/\D/g, ''), 10) || 0));
      if (amount <= 0) return ctx.sheetErr('金額を入れてください');
      if (X.freq !== 'week' && !day) return ctx.sheetErr('何日かを入れてください（1〜31）');
      if (X.freq === 'year' && !month) return ctx.sheetErr('何月かを入れてください（1〜12）');
      const prev = s.recurring.find((r) => r.id === X.id);
      if (X.endMode === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(X.endDate || '')) return ctx.sheetErr('いつまでかの日付を入れてください');
      if (X.endMode === 'count' && !(parseInt(String(X.endCount).replace(/\D/g, ''), 10) > 0)) return ctx.sheetErr('これから何回かを入れてください');
      const endDate = recEndDate(X);
      if (X.endMode === 'count' && !endDate) return ctx.sheetErr('その回数の日が見つかりませんでした');
      const r = { id: X.id || 'r' + rid(), kind: X.kind, title: X.title.trim(), amount, freq: X.freq, day: day || 1, month: month || 1, wday: +X.wday || 0, cat: X.cat, account: X.account, active: !!X.active,
        start: prev ? prev.start : curYM(), startDate: prev ? prev.startDate || '' : today(), skip: [...new Set(X.skip || [])], endDate,
        moves: X.kind === 'income' ? (X.moves || []).filter((mv) => mv.account && mv.account !== X.account && calc(mv.amount) > 0).map((mv) => ({ account: mv.account, amount: calc(mv.amount) })) : [] };
      if (r.moves.reduce((a, mv) => a + mv.amount, 0) > amount) return ctx.sheetErr('移す額が、収入より多いです');
      // もどした回（パスをやめた回）は、もう一度自動で入れられるように
      (prev ? prev.skip || [] : []).filter((p) => !r.skip.includes(p)).forEach((p) => asked.delete(recTxId(r, p)));
      saveSettings({ ...s, recurring: X.id ? s.recurring.map((x) => (x.id === X.id ? r : x)) : [...s.recurring, r] }, '✓ 固定費を保存しました');
      ctx.closeSheet(); setTimeout(fillRecurring, 300); return;
    }
  }

  function submitFix() {
    const X = ctx.U().sheet, s = settings(), a = acctOf(X.account);
    const counts = X.count ? cleanCounts(X.counts) : {}, counted = Object.keys(counts).length > 0;
    if (X.count && !counted) return ctx.sheetErr('お札・小銭の枚数を入れてください');
    if (!X.count && String(X.actual).trim() === '') return ctx.sheetErr('そのときのほんとうの残高を入れてください');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(X.date || '')) return ctx.sheetErr('日付を入れてください');
    const nv = X.count ? countSum(counts) : calc(X.actual), ne = X.oldEffect + (nv - X.base0);
    const t = X.id ? txs().find((x) => x.id === X.id) : null;
    // 覚えている中身：直した日が、覚えている日と同じか新しければ入れ替える
    if (counted && (!a.cash || !a.cash.date || X.date >= a.cash.date)) saveSettings({ ...s, accounts: s.accounts.map((x) => (x.id === a.id ? { ...x, cash: { date: X.date, at: Date.now(), counts } } : x)) });
    if (t && !ne && tgtOf(t) == null) run(KStore.deleteTx(t.id), '✓ 直しました（合わせる額が 0 になったので、記録は消しました）');
    else if (t || ne) {
      const body = { kind: 'adjust', date: X.date, amount: Math.abs(ne), dir: ne < 0 ? 'minus' : 'plus', account: a.id, title: ne ? '残高を合わせた' : '残高を確かめた（合っていた）', createdAt: t ? t.createdAt : 0, target: nv };
      if (t && t.at && t.date === X.date) body.at = t.at;
      if (t && t.time && t.date === X.date) body.time = t.time;
      if (counted) body.coins = counts;
      run(KStore.saveTx(t ? t.id : null, body), '✓ 直しました');
    } else toast('✓ 中身を直しました');
    ctx.closeSheet();
  }
  function doDelete() {
    const X = ctx.U().sheet, s = settings();
    const sk = X.sheetKind;
    if (sk === 'kb-tx' || sk === 'kb-adjust') {
      const t = txs().find((x) => x.id === X.id);
      if (t && t.shift) { deleteShiftOf(t); ctx.closeSheet(); return; }
      const linked = t ? txs().filter((x) => x.from === t.id) : [];
      if (linked.length) {
        if (t.rec) { const [, rId, m] = /^rec_(.+)_(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/.exec(t.id) || []; if (rId) saveSettings({ ...s, recurring: s.recurring.map((r) => (r.id === rId ? { ...r, skip: [...new Set([...(r.skip || []), m])] } : r)) }); }
        run(KStore.kbBatch([{ op: 'delete', col: 'tx', id: t.id }, ...linked.map((x) => ({ op: 'delete', col: 'tx', id: x.id }))]), `記録を消しました（移した記録 ${linked.length}件も）`);
        ctx.closeSheet(); return;
      }
      if (t && t.rec) {
        const [, rId, m] = /^rec_(.+)_(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/.exec(t.id) || [];
        if (rId) saveSettings({ ...s, recurring: s.recurring.map((r) => (r.id === rId ? { ...r, skip: [...new Set([...(r.skip || []), m])] } : r)) });
      }
      run(KStore.deleteTx(X.id), '記録を消しました');
    } else if (sk === 'kb-acct') saveSettings({ ...s, accounts: s.accounts.filter((a) => a.id !== X.id) }, '口座を消しました');
    else if (sk === 'kb-cat') { const key = X.kind === 'income' ? 'incomeCats' : 'expenseCats'; saveSettings({ ...s, [key]: s[key].filter((c) => c.id !== X.id) }, '分類を消しました'); }
    else if (sk === 'kb-rec') {
      const r = s.recurring.find((x) => x.id === X.id);
      saveSettings({ ...s, recurring: s.recurring.filter((x) => x.id !== X.id), recurringTrash: r ? [{ ...r, deletedAt: Date.now() }, ...s.recurringTrash.filter((x) => x.id !== r.id)].slice(0, 30) : s.recurringTrash },
        '固定費を消しました（⚙️ 設定の「消した固定費」からもどせます）');
    }
    else if (sk === 'kb-shift') { const x = shifts().find((y) => y.id === X.id); if (x) deleteShift(x); }
    else if (sk === 'kb-event') saveSettings({ ...s, events: s.events.filter((e) => e.id !== X.id) }, '予定を消しました');
    else if (sk === 'kb-wish') saveSettings({ ...s, wishes: s.wishes.filter((w) => w.id !== X.id) }, 'ほしい物を消しました（家計簿の記録は残ります）');
    ctx.closeSheet();
  }

  // ---------- 押したとき ----------
  function click(a, d) {
    const X = ctx.U().sheet, s = settings();
    switch (a) {
      case 'kb-sub': KB.sub = d.v; KB.acct = ''; window.scrollTo(0, 0); return 'render';
      case 'kb-month': KB.month = d.v === '0' ? curYM() : addMonth(KB.month, +d.v); KB.cat = ''; return 'render';
      case 'kb-year': KB.year = String(+KB.year + +d.v); return 'render';
      case 'kb-smode': KB.sMode = d.v; return 'render';
      case 'kb-smonth': KB.sMonth = addMonth(KB.sMonth, +d.v); return 'render';
      case 'kb-passbook-go': KB.sub = 'accounts'; KB.acct = d.id; window.scrollTo(0, 0); return 'render';
      case 'kb-goto': KB.month = d.v; KB.sub = 'month'; KB.cat = ''; KB.search = ''; window.scrollTo(0, 0); return 'render';
      case 'kb-cat-filter': KB.cat = KB.cat === d.v ? '' : d.v; return 'render';
      case 'kb-new': openTx(d.v, null); return 'done';
      case 'kb-edit': if (String(d.id).startsWith('v:')) openVLink(d.id.slice(2)); else openTx(null, d.id); return 'done';
      case 'kb-kind': if (X) { X.kind = d.v; X.cat = d.v === 'income' ? s.incomeCats[0].id : s.expenseCats[0].id; ctx.drawSheet(); } return 'done';
      case 'kb-rkind': if (X) { X.kind = d.v; X.cat = d.v === 'income' ? s.incomeCats[0].id : s.expenseCats[0].id; ctx.drawSheet(); } return 'done';
      case 'kb-rfreq': if (X) { X.freq = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-rwday': if (X) { X.wday = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-shift-new': openShift(d.id, null); return 'done';
      case 'kb-vas': if (X) { X.as = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-fc-all': KB.fcAll = true; return 'render';
      case 'kb-copy': { const v = d.v; (async () => { try { await navigator.clipboard.writeText(v); toast('✓ コピーしました'); } catch (e) { toast('コピーできませんでした。長押しで選んでコピーしてください', true); } })(); return 'done'; }
      case 'kb-link-new': (async () => { try { const code = await KStore.linkCreate(); await KStore.saveKb({ ...settings(), link: code }); toast('✓ 連携コードをつくりました'); } catch (e) { toast('つくれませんでした（' + (e.code || e.message) + '）', true); } })(); return 'done';
      case 'kb-link-del': KB.linkDel = true; return 'render';
      case 'kb-link-del-no': KB.linkDel = false; return 'render';
      case 'kb-link-del-yes': { const code = s.link; KB.linkDel = false; KStore.linkDelete(code); saveSettings({ ...s, link: '' }, '連携をやめました'); return 'render'; }
      case 'kb-pick-event': if (X) { X.event = X.event === d.v ? '' : d.v; ctx.drawSheet(); } return 'done';
      case 'kb-ev-open': KB.evOpen = KB.evOpen === d.id ? '' : d.id; return 'render';
      case 'kb-ev-all': KB.evAll = true; return 'render';
      case 'kb-ev-add': { const e = s.events.find((x) => x.id === d.id); KB.evFor = d.id; openTx('expense', null); KB.evFor = ''; const X2 = ctx.U().sheet; if (X2 && e && e.date > today()) { X2.date = today(); } return 'done'; }
      case 'kb-ev-edit': { const e = s.events.find((x) => x.id === d.id); ctx.openSheet('kb-event', e ? { id: e.id, name: e.name, icon: e.icon || '🎟', date: e.date, end: e.end || '', budget: e.budget ? String(e.budget) : '', memo: e.memo || '', del: false }
          : { id: null, name: '', icon: '🎟', date: addDays(today(), 7), end: '', budget: '', memo: '', del: false }); return 'done'; }
      case 'kb-mv-add': if (X) { X.moves = [...(X.moves || []), { account: (s.accounts.find((a) => a.id !== X.account) || {}).id || '', amount: '' }]; ctx.drawSheet(); setTimeout(() => { const i = document.getElementById('kb-mv-' + (X.moves.length - 1)); if (i) i.focus(); }, 30); } return 'done';
      case 'kb-mv-del': if (X) { X.moves = X.moves.filter((_, i) => i !== +d.i); ctx.drawSheet(); } return 'done';
      case 'kb-mv-acct': if (X) { X.moves[+d.i].account = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-vcat': if (X) { X.cat = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-vacct': if (X) { X.account = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-lacct': if (X) { X.account = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-lcat': if (X) { X.cat = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-lendset': { const L = s.lend; ctx.openSheet('kb-lendset', { on: L.on, account: L.account, cat: L.cat, since: L.since }); return 'done'; }
      case 'kb-voff-list': KB.showOff = !KB.showOff; return 'render';
      case 'kb-shift-edit': { const x = shifts().find((y) => y.id === d.id); if (x) openShift(x.rec, x); return 'done'; }
      case 'kb-shift-period': if (X) { X.period = d.v; const r = s.recurring.find((y) => y.id === X.rec); if (r) X.amount = String(Math.max(0, r.amount - shiftSum(r.id, d.v))); ctx.drawSheet(); } return 'done';
      case 'kb-shift-acct': if (X) { X.account = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-pick-cat': if (X) { X.cat = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-pick-acct': if (X) { X.account = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-pick-to': if (X) { X.toAccount = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-save-more': submit('kb-tx', true); return 'done';
      case 'kb-del': if (X) { X.del = true; ctx.drawSheet(); } return 'done';
      case 'kb-del-no': if (X) { X.del = false; ctx.drawSheet(); } return 'done';
      case 'kb-del-yes': doDelete(); return 'done';
      case 'kb-passbook': KB.acct = d.id; window.scrollTo(0, 0); return 'render';
      case 'kb-adjust': openAdjust(d.id, null); return 'done';
      case 'kb-acct-new': ctx.openSheet('kb-acct', { id: null, name: '', icon: '👛', initial: '', used: false, del: false }); return 'done';
      case 'kb-acct-edit': { const x = s.accounts.find((y) => y.id === d.id); if (x) ctx.openSheet('kb-acct', { id: x.id, name: x.name, icon: x.icon, initial: String(x.initial || 0), rate: x.rate ? String(x.rate) : '', pnow: '', hasPts: !!x.pinit || ptsSrcs().some((p) => p.id === 'a:' + x.id), used: txs().some((t) => t.account === x.id || t.toAccount === x.id) || s.recurring.some((r) => r.account === x.id), del: false }); return 'done'; }
      case 'kb-cat-edit': { const list = d.kind === 'income' ? s.incomeCats : s.expenseCats, c = list.find((x) => x.id === d.id); ctx.openSheet('kb-cat', { id: c ? c.id : null, kind: d.kind, name: c ? c.name : '', icon: c ? c.icon : '🏷', del: false }); return 'done'; }
      case 'kb-budget': { const cats = {}; Object.entries(s.budget.cats).forEach(([k, v]) => { cats[k] = String(v); }); ctx.openSheet('kb-budget', { total: s.budget.total ? String(s.budget.total) : '', cats }); return 'done'; }
      case 'kb-rec-edit': {
        const r = s.recurring.find((x) => x.id === d.id);
        const more = { endMode: r && endOf(r) ? 'date' : 'none', endDate: r ? endOf(r) : '', endCount: '', skip: r ? [...(r.skip || [])] : [], skip0: r ? [...(r.skip || [])] : [], passFrom: '', passTo: '', occAll: false };
        ctx.openSheet('kb-rec', r ? { id: r.id, kind: r.kind, title: r.title, amount: String(r.amount), freq: freqOf(r), day: String(r.day || 1), month: String(r.month || 1), wday: String(r.wday || 0), cat: r.cat, account: r.account, active: r.active !== false, del: false,
            moves: (r.moves || []).map((mv) => ({ account: mv.account, amount: String(mv.amount) })), ...more }
          : { id: null, moves: [], kind: 'expense', title: '', amount: '', freq: 'month', day: '1', month: String(new Date().getMonth() + 1), wday: String(new Date().getDay()), cat: s.expenseCats[0].id, account: s.accounts[0].id, active: true, del: false, ...more });
        return 'done';
      }
      case 'kb-csv': exportCsv(d.v); return 'done';
      case 'kb-back': if (X) { X.back = d.v === '1'; ctx.drawSheet(); } return 'done';
      case 'kb-acct-back': if (X) { const r = firstCountBack(acctOf(X.id)); if (r) { X.initial = String(r.initial); X.backInitial = r.initial; X.dropId = r.dropId; ctx.drawSheet(); } } return 'done';
      case 'kb-count': if (X) { X.count = d.v === '1'; if (!X.count) X.actual = X.fix ? String(X.base0) : ''; ctx.drawSheet(); } return 'done';
      case 'kb-adj-fix': if (X) { startFix(X); ctx.drawSheet(); } return 'done';
      case 'kb-cash-fix': openCashFix(d.id); return 'done';
      case 'kb-coin': if (X && X.counts) { const n = Math.max(0, (parseInt(String(X.counts[d.k] || '').replace(/\D/g, ''), 10) || 0) + +d.v); X.counts[d.k] = n ? String(n) : ''; ctx.drawSheet(); } return 'done';
      case 'kb-coin-prev': { const a = acctOf(X && X.account); if (X && a.cash && a.cash.counts) { X.counts = strCounts(posCounts(cashNow(a).counts)); ctx.drawSheet(); } return 'done'; }
      case 'kb-pts-open': if (X) { X.pOpen = true; ctx.drawSheet(); } return 'done';
      case 'kb-pts-close': if (X) { X.pOpen = false; X.pA = ''; X.pCard = ''; X.pC = ''; X.pUse = ''; X.pSrc = ''; ctx.drawSheet(); } return 'done';
      case 'kb-pts-card': if (X) { X.pCard = d.v; X.pC = ''; ctx.drawSheet(); } return 'done';
      case 'kb-pts-src': if (X) { X.pSrc = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-pcard-edit': { const c = settings().pointCards.find((y) => y.id === d.id); ctx.openSheet('kb-pcard', c ? { id: c.id, name: c.name, icon: c.icon || '🎫', rate: String(c.rate || ''), pnow: '', del: false } : { id: null, name: '', icon: '🎫', rate: '', pnow: '', del: false }); return 'done'; }
      case 'kb-pcard-del': if (X) { X.del = d.v === '1'; ctx.drawSheet(); } return 'done';
      case 'kb-pcard-del-yes': if (X && X.id) { const s2 = settings(); saveSettings({ ...s2, pointCards: s2.pointCards.filter((c) => c.id !== X.id) }, 'ポイントカードを消しました'); ctx.closeSheet(); } return 'done';
      case 'kb-cash-early': moveCountEarly(d.id); return 'done';
      case 'kb-time-set': if (X) { X.time = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-time-clear': if (X) { X.time = ''; ctx.drawSheet(); } return 'done';
      case 'kb-reorder': KB.reorder = !KB.reorder; return 'render';
      case 'kb-mv-up': case 'kb-mv-down': moveInDay(d.id, a === 'kb-mv-up'); return 'done';
      case 'kb-with': if (X) { X.wOn = d.v === '1'; ctx.drawSheet(); } return 'done';
      case 'kb-wkind': if (X) { X.wKind = d.v; ctx.drawSheet(); } return 'done';
      // お札・小銭のボタン：シート（X）か、返済を記録する欄（U.repay.cash）に
      case 'kb-cu-open': case 'kb-cu-close': case 'kb-cu': case 'kb-cu-clear': case 'kb-cu-change': {
        const R = ctx.U().repay, C = X || (R && R.cash);
        if (!C) return 'done';
        if (!X && R) C.amount = R.amount;
        if (a === 'kb-cu-open') { C.cashOpen = true; C.cashOut = C.cashOut || {}; C.cashIn = C.cashIn || {}; }
        if (a === 'kb-cu-close') { C.cashOpen = false; C.cashOut = {}; C.cashIn = {}; }
        if (a === 'kb-cu') { const c = d.side === 'out' ? C.cashOut : C.cashIn; const n = Math.max(0, (+c[d.k] || 0) + +d.v); if (n) c[d.k] = String(n); else delete c[d.k]; }
        if (a === 'kb-cu-clear') { if (d.side === 'out') C.cashOut = {}; else C.cashIn = {}; }
        if (a === 'kb-cu-change') C.cashIn = makeChange(countSum(cleanCounts(C.cashOut)) - calc(C.amount));
        if (X) { ctx.drawSheet(); return 'done'; }
        return 'render';
      }
      case 'kb-rend': if (X) { X.endMode = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-rskip': if (X) { X.skip = (X.skip || []).includes(d.v) ? X.skip.filter((p) => p !== d.v) : [...(X.skip || []), d.v]; ctx.drawSheet(); } return 'done';
      case 'kb-rocc-all': if (X) { X.occAll = true; ctx.drawSheet(); } return 'done';
      case 'kb-rpass-range': {
        if (!X) return 'done';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(X.passFrom || '') || !/^\d{4}-\d{2}-\d{2}$/.test(X.passTo || '')) { ctx.sheetErr('パスする期間（はじめと最後の日）を入れてください'); return 'done'; }
        const r = recDraft(X), from = X.passFrom > today() ? X.passFrom : addDays(today(), 1);
        const ps = occurrences(r, from, X.passTo, 400).map((o) => o.period).filter((p) => !shiftSum(r.id, p));
        if (!ps.length) { ctx.sheetErr('その期間に、パスできる回はありません（今日より後の回だけパスできます）'); return 'done'; }
        X.skip = [...new Set([...(X.skip || []), ...ps])]; X.err = ''; X.passFrom = ''; X.passTo = '';
        toast(`${ps.length}回をパスにしました（保存すると決まります）`); ctx.drawSheet(); return 'done';
      }
      case 'kb-rtrash': KB.rtrash = !KB.rtrash; return 'render';
      case 'kb-rec-restore': {
        const r = s.recurringTrash.find((x) => x.id === d.id);
        if (!r) return 'done';
        const back = { ...r }; delete back.deletedAt;
        saveSettings({ ...s, recurring: [...s.recurring.filter((x) => x.id !== r.id), back], recurringTrash: s.recurringTrash.filter((x) => x.id !== r.id) }, `✓ 「${recName(r)}」をもどしました`);
        setTimeout(fillRecurring, 300); return 'render';
      }
      case 'kb-rec-purge': KB.rpurge = d.id; return 'render';
      case 'kb-rec-purge-yes': KB.rpurge = ''; saveSettings({ ...s, recurringTrash: s.recurringTrash.filter((x) => x.id !== d.id) }, '完全に消しました'); return 'render';
      case 'kb-wish-edit': openWish(d.id); return 'done';
      case 'kb-wish-prio': if (X) { X.prio = +d.v; ctx.drawSheet(); } return 'done';
      case 'kb-wish-cat': if (X) { X.cat = X.cat === d.v ? '' : d.v; ctx.drawSheet(); } return 'done';
      case 'kb-wish-save': {
        const w = s.wishes.find((x) => x.id === d.id);
        if (!w) return 'done';
        const to = wishSaveAcct(w), from = (s.accounts.find((a) => a.id !== to) || {}).id || '';
        ctx.openSheet('kb-wsave', { id: w.id, mode: 'move', dir: 'in', to, from, amount: '', date: today() });
        return 'done';
      }
      case 'kb-ws-mode': if (X) { X.mode = d.v; X.dir = 'in'; ctx.drawSheet(); } return 'done';
      case 'kb-ws-dir': if (X) { X.dir = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-ws-to': if (X) { X.to = d.v; if (X.from === d.v) X.from = (s.accounts.find((a) => a.id !== d.v) || {}).id || ''; ctx.drawSheet(); } return 'done';
      case 'kb-ws-from': if (X) { X.from = d.v; ctx.drawSheet(); } return 'done';
      case 'kb-ws-newacct': {
        if (!X) return 'done';
        const a = { id: 'a' + rid(), name: '貯金箱', icon: '🐷', initial: 0 };
        saveSettings({ ...s, accounts: [...s.accounts, a], wishAcct: a.id }, '✓ 🐷 貯金箱の口座をつくりました');
        X.to = a.id; if (!X.from || X.from === a.id) X.from = (s.accounts[0] || {}).id || '';
        setTimeout(() => { if (ctx.U().sheet === X) ctx.drawSheet(); }, 200);
        return 'done';
      }
      case 'kb-ws-markdel': {
        const w = s.wishes.find((x) => x.id === d.id);
        if (!w) return 'done';
        const marks = (w.marks || []).filter((_, i) => i !== +d.i);
        saveSettings({ ...s, wishes: s.wishes.map((x) => (x.id === w.id ? { ...x, marks } : x)) }, '取り分けの記録を消しました');
        setTimeout(() => { if (X && X.sheetKind === 'kb-wsave') ctx.drawSheet(); }, 200);
        return 'done';
      }
      case 'kb-wish-buy': {
        const w = s.wishes.find((x) => x.id === d.id);
        if (!w) return 'done';
        openTx('expense', null);
        const X2 = ctx.U().sheet;
        if (X2) { X2.wish = w.id; X2.amount = w.price ? String(w.price) : ''; X2.title = w.name; X2.date = today(); if (w.cat && s.expenseCats.some((c) => c.id === w.cat)) X2.cat = w.cat; X2.event = ''; if (movedOf(w) && wishSaveAcct(w) && movedOf(w) >= (w.price || 0)) X2.account = wishSaveAcct(w); ctx.drawSheet(); }
        return 'done';
      }
      case 'kb-wish-status': {
        const w = s.wishes.find((x) => x.id === d.id);
        if (!w) return 'done';
        const next = d.v === 'want' ? { ...w, status: 'want', doneDate: '', paid: 0, txId: '' } : { ...w, status: d.v, doneDate: today() };
        saveSettings({ ...s, wishes: s.wishes.map((x) => (x.id === w.id ? next : x)) }, d.v === 'want' ? `「${w.name}」を、ほしい物にもどしました` : `「${w.name}」をあきらめました。${w.price ? yen(w.price) + ' 浮きました ✦' : ''}`);
        if (X && X.sheetKind === 'kb-wish') ctx.closeSheet();
        return 'render';
      }
      case 'kb-wish-done': KB.wishDone = KB.wishDone === d.v ? '' : d.v; return 'render';
      default: return '';
    }
  }

  // ---------- 固定費の「いつまで」「パス」（シートの中）----------
  // 入力中の内容から、固定費の形をつくる（いつまで は入れない）
  function recDraft(X) {
    const prev = settings().recurring.find((r) => r.id === X.id);
    return { id: X.id || '_new', kind: X.kind, freq: X.freq, day: Math.min(31, Math.max(1, parseInt(String(X.day).replace(/\D/g, ''), 10) || 1)), month: Math.min(12, Math.max(1, parseInt(String(X.month).replace(/\D/g, ''), 10) || 1)), wday: +X.wday || 0,
      start: prev ? prev.start : curYM(), startDate: prev ? prev.startDate || '' : today(), skip: X.skip || [], amount: calc(X.amount) };
  }
  // いつまで（日付）を決める。回数のときは、今日から数えて（もう入った回・パスした回は数えない）その回の日
  function recEndDate(X) {
    if (X.endMode === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(X.endDate || '') ? X.endDate : '';
    if (X.endMode !== 'count') return '';
    const n = parseInt(String(X.endCount).replace(/\D/g, ''), 10);
    if (!(n > 0)) return '';
    const r = recDraft(X), now = today(), have = new Set(txs().map((t) => t.id));
    const list = occurrences(r, now, freqOf(r) === 'year' ? `${+now.slice(0, 4) + 60}-12-31` : addDays(now, freqOf(r) === 'week' ? 7 * (n + 60) : 31 * (n + 30)), n + 400)
      .filter((o) => !isSkip(r, o.period) && !have.has(recTxId(r, o.period)));
    return list[n - 1] ? list[n - 1].date : '';
  }
  function recEndNote(X) {
    if (X.endMode === 'none') return 'ずっと続きます。';
    const e = recEndDate(X);
    if (!e) return X.endMode === 'count' ? '何回かを入れると、終わる日が出ます。' : '終わりの日を入れてください。';
    const r = { ...recDraft(X), endDate: e }, now = today();
    const left = occurrences(r, now, e, 400).filter((o) => !isSkip(r, o.period) && !txs().some((t) => t.id === recTxId(r, o.period))).length;
    return e < now ? `${esc(ymdLabel(e))}で終わりました（もう入りません。「ずっと」にするともどります）。` : `${esc(ymdLabel(e))}の回まで（これから ${left}回・${yen(left * (r.amount || 0))}）。`;
  }
  // これからの回（押すとパス）と、パスした回（もどせる）
  function recOccHtml(X) {
    const r = { ...recDraft(X), endDate: recEndDate(X) }, now = today();
    const upto = freqOf(r) === 'year' ? `${+now.slice(0, 4) + 6}-12-31` : addDays(now, freqOf(r) === 'week' ? 7 * 40 : 31 * 30);
    const fut = occurrences(r, addDays(now, 1), upto, 400);
    // ふだんは近い回だけ。パスした回があれば、そこまで出す
    const lastSk = fut.reduce((m, o, i) => ((X.skip || []).includes(o.period) ? i : m), -1);
    const show = fut.slice(0, X.occAll ? 400 : Math.max(freqOf(r) === 'year' ? 4 : 8, lastSk + 2));
    const chip = (o) => {
      const sk = (X.skip || []).includes(o.period), sh = X.id ? shiftSum(X.id, o.period) : 0;
      return sh ? `<button type="button" class="pillbtn" disabled title="前借り・後払いがある回はパスできません">${esc(md(o.date))}・${esc(periodLabel(o.period))}（${r.kind === 'income' ? '前借り' : '後払い'}あり）</button>`
        : `<button type="button" class="pillbtn occ ${sk ? 'skipped' : ''}" data-act="kb-rskip" data-v="${esc(o.period)}" aria-pressed="${sk}">${sk ? 'パス：' : ''}${esc(md(o.date))}・${esc(periodLabel(o.period))}</button>`;
    };
    const futP = new Set(fut.map((o) => o.period));
    // 前の回で消した（パスにした）分・ずっと先の分：もどせるように出す
    const other = [...new Set([...(X.skip0 || []), ...(X.skip || [])])].filter((p) => !futP.has(p));
    return `${show.length ? `<div class="filters">${show.map(chip).join('')}</div>` : `<p class="hint">${r.endDate && r.endDate <= now ? 'もう終わったので、この先の回はありません。' : 'この先の回はありません。'}</p>`}
      ${fut.length > show.length ? `<button type="button" class="btn link" data-act="kb-rocc-all">もっと先も見る（${fut.length}回）</button>` : ''}
      ${other.length ? `<p class="hint">パスしている前の回（家計簿から消した回など）：押すともどして、家計簿に入れ直します</p><div class="filters">${other.sort().map((p) => { const sk = (X.skip || []).includes(p); return `<button type="button" class="pillbtn occ ${sk ? 'skipped' : ''}" data-act="kb-rskip" data-v="${esc(p)}" aria-pressed="${sk}">${sk ? 'パス：' : 'もどす：'}${esc(periodLabel(p))}</button>`; }).join('')}</div>` : ''}
      ${(X.skip || []).length ? `<p class="hint">パス ${(X.skip || []).length}回。パスした回は入らず、見通し・航海日誌にも出ません。</p>` : ''}`;
  }

  // ---------- 固定費を自動で入れる ----------
  const asked = new Set();
  function fillRecurring() {
    const S = ctx.S();
    if (!S.user || !S.txReady || !S.kbReady || !S.shiftsReady) return;
    const s = settings(), have = new Set(txs().map((t) => t.id)), now = today(), list = [];
    s.recurring.forEach((r) => {
      if (r.active === false || !r.amount) return;
      // さかのぼるのは、毎月は3年・毎年は5年・毎週は1年まで
      const back = freqOf(r) === 'week' ? addDays(now, -366) : freqOf(r) === 'year' ? `${+now.slice(0, 4) - 5}-01-01` : `${addMonth(now.slice(0, 7), -36)}-01`;
      occurrences(r, back, now, 400).forEach(({ period, date }) => {
        const id = recTxId(r, period);
        if (have.has(id) || asked.has(id) || (r.skip || []).includes(period)) return;
        asked.add(id);
        const sh = shiftSum(r.id, period);
        const body = { kind: r.kind, date, amount: Math.max(0, r.amount - sh), base: r.amount, shifted: sh, cat: r.cat, account: r.account, title: r.title, memo: '', rec: r.id };
        list.push({ id, body });
        // 入ったら毎回移す（収入より多くは移さない）
        let left = body.amount;
        (r.kind === 'income' ? r.moves || [] : []).forEach((mv, i) => {
          const a = Math.min(mv.amount, left);
          if (a <= 0 || mv.account === r.account) return;
          left -= a;
          list.push({ id: `${id}_mv${i}`, body: { kind: 'transfer', date, amount: a, account: r.account, toAccount: mv.account, title: `${recName(r)}から移した`, memo: '', from: id } });
        });
      });
    });
    if (!list.length) return;
    run(KStore.putTxMany(list), `🔁 固定費を ${list.length}件 入れました`);
  }

  // ---------- 貸し借りを家計簿に（1件ずつの直し・設定）----------
  function openVLink(key) {
    const L = settings().lend, k = L.links[key] || {};
    // 入れないにしたものも直せるように、一度 off を外した形でさがす
    const v = vtx().find((x) => x.key === key) || vtxRaw(key);
    if (!v) return;
    ctx.openSheet('kb-vlink', { key, account: v.account || k.account || L.account, off: !!k.off, as: k.as || v.defAs || '', cat: k.cat || v.cat || L.cat, canAs: !!v.canAs, defAs: v.defAs || '', title: v.title, sub: v.sub, date: v.date, amount: v.amount, kind: v.kind,
      noAcct: !!v.noAcct, at: k.at || 0, time: k.time || '', vat: v.createdAt || 0, ckind: v.kind === 'lendout' ? 'expense' : v.kind === 'lendin' ? 'income' : '',
      cashOut: strCounts(k.cashOut), cashIn: strCounts(k.cashIn), cashOpen: hasCounts(k.cashOut) || hasCounts(k.cashIn) });
  }
  // 入れないにしたものの中身（設定の一覧から開くとき）
  function vtxRaw(key) {
    const S = ctx.S(), s = settings(), L = { ...s.lend, links: { ...s.lend.links, [key]: { ...(s.lend.links[key] || {}), off: false, as: (s.lend.links[key] || {}).as === 'off' ? '' : (s.lend.links[key] || {}).as } } };
    const keep = S.kb; S.kb = { ...(S.kb || {}), lend: L }; vCache = { key: null, list: [] };
    const v = vtx().find((x) => x.key === key);
    S.kb = keep; vCache = { key: null, list: [] };
    return v;
  }
  function eventBody() {
    const X = ctx.U().sheet;
    return `<div class="two">
        <div class="field"><label for="ke-name">予定の名前</label><input id="ke-name" maxlength="30" data-bind="sheet.name" value="${esc(X.name)}" placeholder="例：遊園地・旅行"></div>
        <div class="field"><label for="ke-icon">しるし（絵文字1つ）</label><input id="ke-icon" maxlength="4" data-bind="sheet.icon" value="${esc(X.icon)}"></div></div>
      <div class="two">
        <div class="field"><label for="ke-date">いつ</label><input id="ke-date" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div>
        <div class="field"><label for="ke-end">何日か続くなら、最後の日（なくてもOK）</label><input id="ke-end" type="date" data-bind="sheet.end" value="${esc(X.end)}"></div></div>
      <div class="field"><label for="ke-budget">予算（いくらくらいかかる？）</label><div class="yen"><span>¥</span><input id="ke-budget" inputmode="text" data-bind="sheet.budget" value="${esc(X.budget)}" placeholder="例：入場券4000+ごはん2000"></div><span class="hint" id="kb-calc"></span></div>
      <div class="field"><label for="ke-memo">メモ（なくてもOK）</label><input id="ke-memo" maxlength="200" data-bind="sheet.memo" value="${esc(X.memo)}" placeholder="例：電車代もふくむ"></div>
      ${X.id ? delRow(X, 'この予定を消しますか？（記録は残ります）') : ''}${ctx.foot('保存する')}`;
  }
  function vlinkBody() {
    const X = ctx.U().sheet, s = settings();
    const seg = (v, t) => `<button type="button" data-act="kb-vas" data-v="${v}" aria-pressed="${X.as === v}">${t}</button>`;
    const asExp = X.canAs ? X.as === 'expense' : X.kind === 'expense';
    return `<p class="hint">🤝 ${esc(X.title)}<br>${esc(X.sub)}・${esc(md(X.date))}・<b class="num">${yen(X.amount)}</b></p>
      <p class="hint">貸し借りの記録から、家計簿に自動で入っています。金額や日付は、貸し借りの記録の方で直してください。</p>
      ${X.canAs ? `<fieldset><legend>このお金は？</legend><div><div class="seg">${seg('cash', '現金で借りた')}${seg('expense', '立て替えてもらった')}${seg('off', '入れない')}</div></div>
        <p class="hint">「立て替えてもらった」は、自分の分の買い物（支出）として入れます。肩代わりしてもらった分は、お金が動いていないので「入れない」がはじめです。</p></fieldset>` : ''}
      ${asExp ? `<fieldset><legend>分類</legend><div class="filters">${s.expenseCats.map((c) => `<button type="button" class="pillbtn" data-act="kb-vcat" data-v="${esc(c.id)}" aria-pressed="${X.cat === c.id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div></fieldset>` : ''}
      ${X.as !== 'off' && !X.noAcct ? `<fieldset><legend>${X.kind === 'lendin' && !asExp ? 'どこに入った？' : 'どこから出た？'}</legend><div class="filters">${s.accounts.map((a) => `<button type="button" class="pillbtn" data-act="kb-vacct" data-v="${esc(a.id)}" aria-pressed="${X.account === a.id}">${esc(a.icon)} ${esc(a.name)}</button>`).join('')}</div></fieldset>` : ''}
      ${X.as !== 'off' && !X.noAcct ? timeField(X) : ''}
      ${X.as !== 'off' && !asExp && X.ckind ? cashUseBody(X) : ''}
      <label class="check"><input type="checkbox" id="kv-off" data-bind="sheet.off" ${X.off ? 'checked' : ''}> この記録は家計簿に入れない</label>
      ${ctx.foot('保存する')}`;
  }
  function submitVLink() {
    const X = ctx.U().sheet, s = settings();
    const link = { account: X.account };
    if (X.off) link.off = true;
    if (X.canAs && X.as && X.as !== X.defAs) link.as = X.as;
    if (X.cat) link.cat = X.cat;
    // お札・小銭（シートに出ている側だけ）
    const asExp = X.canAs ? X.as === 'expense' : X.kind === 'expense';
    if (X.as !== 'off' && !asExp && X.ckind && X.cashOpen) {
      const sides = cashSides(X).map((x) => x[0]), co = cleanCounts(X.cashOut), ci = cleanCounts(X.cashIn);
      if (sides.includes('out') && hasCounts(co)) link.cashOut = co;
      if (sides.includes('in') && hasCounts(ci)) link.cashIn = ci;
      if (link.cashOut || link.cashIn) link.at = X.at || Date.now();
    }
    // 何時ごろ・並べ替えた順番
    if (X.time) { link.time = X.time; link.at = atOf(X.date, X.time); } else if (X.at) link.at = X.at;
    saveSettings({ ...s, lend: { ...s.lend, links: { ...s.lend.links, [X.key]: link } } }, X.off ? '家計簿に入れないようにしました' : '✓ 保存しました');
    ctx.closeSheet();
  }
  function lendsetBody() {
    const X = ctx.U().sheet, s = settings();
    return `<label class="check"><input type="checkbox" id="kl-on" data-bind="sheet.on" ${X.on ? 'checked' : ''}> 貸し借り（みんなの帳簿・自分だけの貸し借り）を家計簿に入れる</label>
      <p class="hint">貸した・返したお金は口座から出ていき、借りた・返ってきたお金は口座に入ります。収入・支出には数えません。割り勘で自分の分も払ったときは、自分の分を支出として入れます。</p>
      <fieldset><legend>いつもの口座</legend><div class="filters">${s.accounts.map((a) => `<button type="button" class="pillbtn" data-act="kb-lacct" data-v="${esc(a.id)}" aria-pressed="${X.account === a.id}">${esc(a.icon)} ${esc(a.name)}</button>`).join('')}</div></fieldset>
      <fieldset><legend>割り勘の自分の分・立て替えてもらった分の分類</legend><div class="filters">${s.expenseCats.map((c) => `<button type="button" class="pillbtn" data-act="kb-lcat" data-v="${esc(c.id)}" aria-pressed="${X.cat === c.id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div></fieldset>
      <div class="field"><label for="kl-since">この日からの貸し借りを入れる（空ならぜんぶ）</label><input id="kl-since" type="date" class="plain-input due-input" data-bind="sheet.since" value="${esc(X.since)}"></div>
      <p class="hint">前に自分で家計簿に入れていた分と重ならないように、入れはじめる日を決められます。</p>
      ${ctx.foot('保存する')}`;
  }

  // ---------- 前借り・後払い ----------
  // 選べる「何の分」：前借りはこれから入る分、後払いは近ごろ・もうすぐの分
  function shiftPeriods(r, kind) {
    const now = today(), f = freqOf(r);
    if (kind === 'advance') {
      const to = f === 'week' ? addDays(now, 70) : f === 'year' ? `${+now.slice(0, 4) + 3}-12-31` : `${addMonth(now.slice(0, 7), 12)}-28`;
      return occurrences(r, now, to, 60).filter((o) => !isSkip(r, o.period) && !txs().some((t) => t.id === recTxId(r, o.period))).slice(0, f === 'year' ? 3 : f === 'week' ? 10 : 12);
    }
    const from = f === 'week' ? addDays(now, -42) : f === 'year' ? `${+now.slice(0, 4) - 1}-01-01` : `${addMonth(now.slice(0, 7), -3)}-01`;
    const to = f === 'week' ? addDays(now, 14) : f === 'year' ? `${+now.slice(0, 4)}-12-31` : `${addMonth(now.slice(0, 7), 1)}-28`;
    // もう来た分（新しい順）を先に、そのあとにこれから来る分
    const all = occurrences(r, from, to, 60).filter((o) => !isSkip(r, o.period) || shiftSum(r.id, o.period));
    return all.filter((o) => o.date <= now).reverse().concat(all.filter((o) => o.date > now));
  }
  function openShift(recId, x) {
    const r = settings().recurring.find((y) => y.id === recId);
    if (!r) return;
    if (x) { ctx.openSheet('kb-shift', { id: x.id, rec: r.id, kind: x.kind, period: x.period, amount: String(x.amount), date: x.date, account: x.account || r.account, memo: x.memo, paid: x.paid, payDate: today(), del: false }); return; }
    const kind = r.kind === 'income' ? 'advance' : 'defer', ps = shiftPeriods(r, kind), p = ps[0];
    ctx.openSheet('kb-shift', { id: null, rec: r.id, kind, period: p ? p.period : '', amount: p ? String(Math.max(0, r.amount - shiftSum(r.id, p.period))) : '', date: kind === 'advance' ? today() : '', account: r.account, memo: '', del: false });
  }
  function shiftBody() {
    const X = ctx.U().sheet, s = settings(), r = s.recurring.find((y) => y.id === X.rec);
    if (!r) return '<p class="hint">その固定費はもうありません。</p>';
    const adv = X.kind === 'advance', lbl = periodLabel(X.period);
    if (X.id) {
      const x = shifts().find((y) => y.id === X.id) || {};
      const left = Math.max(0, r.amount - shiftSum(r.id, X.period));
      return `<p class="hint">${esc(recName(r))}（${esc(freqLabel(r))}・${yen(r.amount)}）の <b>${esc(lbl)}</b> を ${yen(+X.amount)} ${adv ? '前借りしました' : '後払いにしました'}。${esc(lbl)}は ${yen(left)} になります。</p>
        ${X.memo ? `<p class="memo">${esc(X.memo)}</p>` : ''}
        ${!adv && !x.paid ? `<div class="notice quiet"><h3>🕒 まだ払っていません${X.date ? `（払う予定 ${esc(md(X.date))}）` : ''}</h3>
          <div class="two"><div class="field"><label for="sf-paydate">払った日</label><input id="sf-paydate" type="date" data-bind="sheet.payDate" value="${esc(X.payDate)}"></div></div>
          <fieldset><legend>どこから払った？</legend>${chips(s.accounts, 'kb-shift-acct', X.account)}</fieldset>
          <div class="row end"><button type="submit" class="btn primary">払ったことにする（支出に入れる）</button></div></div>`
          : !adv ? `<p class="hint">✓ ${esc(md(x.paidDate || ''))}に払いました。</p>` : ''}
        ${delRow(X, adv ? 'この前借りを取り消しますか？（前借りで入った収入も消えます）' : 'この後払いを取り消しますか？（払った記録も消えます）')}
        <div class="row end"><button type="button" class="btn" data-act="sheet-close">とじる</button></div>`;
    }
    const ps = shiftPeriods(r, X.kind);
    const chipsP = ps.length ? `<div class="filters">${ps.map((o) => { const done = shiftSum(r.id, o.period); return `<button type="button" class="pillbtn" data-act="kb-shift-period" data-v="${esc(o.period)}" aria-pressed="${X.period === o.period}">${esc(periodLabel(o.period))}${done ? `（${adv ? '前借り' : '後払い'}済み ${yen(done)}）` : ''}</button>`; }).join('')}</div>`
      : `<p class="hint">${adv ? 'これから入る分がありません。' : '近ごろの分がありません。'}</p>`;
    return `<p class="hint">${esc(recName(r))}：${esc(freqLabel(r))}・${yen(r.amount)}</p>
      <fieldset><legend>${adv ? '何の分を前借りする？' : '何の分を後払いにする？'}</legend>${chipsP}</fieldset>
      ${X.period ? `<div class="two">
        <div class="field"><label for="sf-amount">${adv ? '前借りする金額' : '後払いにする金額'}</label><div class="yen"><span>¥</span><input id="sf-amount" inputmode="numeric" data-bind="sheet.amount" value="${esc(X.amount)}"></div></div>
        <div class="field"><label for="sf-date">${adv ? '前借りした日' : '払う予定の日（なくてもOK）'}</label><input id="sf-date" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div></div>
        ${adv ? `<fieldset><legend>どこに入った？</legend>${chips(s.accounts, 'kb-shift-acct', X.account)}</fieldset>` : ''}
        <div class="field"><label for="sf-memo">メモ（なくてもOK）</label><input id="sf-memo" maxlength="200" data-bind="sheet.memo" value="${esc(X.memo)}"></div>
        <div class="preview" id="sf-preview">${shiftPreview(X, r)}</div>
        ${ctx.foot(adv ? '前借りする' : '後払いにする')}` : `<div class="row end"><button type="button" class="btn" data-act="sheet-close">やめる</button></div>`}`;
  }
  function shiftPreview(X, r) {
    const adv = X.kind === 'advance', lbl = periodLabel(X.period), amt = calc(X.amount), left = Math.max(0, r.amount - shiftSum(r.id, X.period) - amt);
    return `${adv ? `いま ${yen(amt)} を収入に入れて、` : `${esc(lbl)}の支払いから ${yen(amt)} を外して「まだ払っていない」に入れ、`}${esc(lbl)}は <span class="num">${yen(left)}</span> になります。`;
  }
  function submitShift() {
    const X = ctx.U().sheet, s = settings(), r = s.recurring.find((y) => y.id === X.rec);
    if (!r) return ctx.closeSheet();
    const adv = X.kind === 'advance', lbl = periodLabel(X.period), c = catOf(r.kind, r.cat);
    if (X.id) {
      // 後払いを払った
      const x = shifts().find((y) => y.id === X.id);
      if (!x || adv || x.paid) return ctx.closeSheet();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(X.payDate)) return ctx.sheetErr('払った日を入れてください');
      const txId = KStore.newKbId('tx'), body = { ...x }; delete body.id;
      run(KStore.kbBatch([
        { op: 'set', col: 'tx', id: txId, body: { kind: 'expense', date: X.payDate, amount: x.amount, cat: r.cat, account: X.account, title: `${recName(r)} ${lbl} 後払い`, memo: x.memo, shift: x.id } },
        { op: 'set', col: 'shifts', id: x.id, body: { ...body, paid: true, paidDate: X.payDate, txId, account: X.account } },
      ]), `✓ ${recName(r)}（${lbl}）の後払い ${yen(x.amount)} を払いました`);
      KB.month = X.payDate.slice(0, 7);
      return ctx.closeSheet();
    }
    const amount = calc(X.amount);
    if (!X.period) return ctx.sheetErr(adv ? '何の分を前借りするかをえらんでください' : '何の分を後払いにするかをえらんでください');
    if (amount <= 0) return ctx.sheetErr('金額を入れてください');
    const room = r.amount - shiftSum(r.id, X.period);
    if (amount > room) return ctx.sheetErr(`${lbl}は、あと ${yen(Math.max(0, room))} までです`);
    if (adv && !/^\d{4}-\d{2}-\d{2}$/.test(X.date)) return ctx.sheetErr('前借りした日を入れてください');
    if (X.date && !/^\d{4}-\d{2}-\d{2}$/.test(X.date)) return ctx.sheetErr('日付を入れてください');
    const id = KStore.newKbId('shifts'), ops = [];
    const sh = { kind: X.kind, rec: r.id, period: X.period, amount, date: X.date || '', account: X.account, memo: (X.memo || '').trim(), paid: false, txId: '' };
    if (adv) {
      sh.txId = KStore.newKbId('tx');
      ops.push({ op: 'set', col: 'tx', id: sh.txId, body: { kind: 'income', date: X.date, amount, cat: r.cat, account: X.account, title: `${recName(r)} ${lbl} 前借り`, memo: sh.memo, shift: id } });
    }
    ops.push({ op: 'set', col: 'shifts', id, body: sh });
    ops.push(...recTxOps(r, X.period, shiftSum(r.id, X.period) + amount));
    run(KStore.kbBatch(ops), adv ? `✓ ${recName(r)}（${lbl}）から ${yen(amount)} 前借りしました` : `✓ ${recName(r)}（${lbl}）の ${yen(amount)} を後払いにしました`);
    if (adv) KB.month = X.date.slice(0, 7);
    ctx.closeSheet();
  }
  // 取り消す：前借り・後払いと、それで入った記録を消し、その分の額を元にもどす
  function deleteShift(x) {
    const r = settings().recurring.find((y) => y.id === x.rec);
    const ops = [{ op: 'delete', col: 'shifts', id: x.id }];
    if (x.txId && txs().some((t) => t.id === x.txId)) ops.push({ op: 'delete', col: 'tx', id: x.txId });
    if (r) ops.push(...recTxOps(r, x.period, shiftSum(r.id, x.period, x.id)));
    run(KStore.kbBatch(ops), x.kind === 'advance' ? '前借りを取り消しました' : '後払いを取り消しました');
  }
  // 家計簿の記録の方から消したとき：前借りなら前借りごと取り消し、後払いを払った記録なら「まだ払っていない」にもどす
  function deleteShiftOf(t) {
    const x = shifts().find((y) => y.id === t.shift);
    if (!x) { run(KStore.deleteTx(t.id), '記録を消しました'); return; }
    if (x.kind === 'advance') { deleteShift(x); return; }
    const body = { ...x, paid: false, paidDate: '', txId: '' }; delete body.id;
    run(KStore.kbBatch([{ op: 'delete', col: 'tx', id: t.id }, { op: 'set', col: 'shifts', id: x.id, body }]), '払った記録を消しました（まだ払っていない、にもどしました）');
  }
  // ウィジェットの期限：まだ払っていない後払いで、払う予定の日があるもの
  function dueItems() {
    const s = settings();
    return unpaidDefers().filter((x) => x.date).map((x) => {
      const r = s.recurring.find((y) => y.id === x.rec);
      return { d: 'out', who: `${recName(r)}（${periodLabel(x.period)}）`, amt: x.amount, due: x.date, days: KL.daysLeft(x.date), title: '後払い' };
    });
  }

  // ---------- これからのお金の見通し（足りなくなりそうなら警告）----------
  // 今の口座の合計から、これから入るお金（定期の収入・航海日誌の「入るお金」）と出ていくお金（定期の支払い・後払い・返す期限・予定の予算）を
  // 日付の順にたどる。返ってくる予定のお金は、返ってこないこともあるので数えない（足りなくなるのを早めに知らせるため）
  const HORIZON = 60;
  const wishesWant = () => settings().wishes.filter((w) => (w.status || 'want') === 'want');
  // ---- ほしい物のために貯めたお金 ----
  //   口座に移して貯める：tx の振替に wish（どのほしい物か）を付ける（wdir: out は取り崩し）
  //   取り分けだけ：ほしい物の marks（[{ date, amount: ＋取り分け・−減らす }]）。前からある saved（日付なし）も取り分けに数える
  //   貯めた分（値段まで）は「使えるお金」から外して考える：見通し・警告・今月の予算
  const wishMoves = (id) => txs().filter((t) => t.kind === 'transfer' && t.wish === id);
  const movedOf = (w) => Math.max(0, wishMoves(w.id).reduce((a, t) => a + (t.wdir === 'out' ? -t.amount : t.amount), 0));
  const markedOf = (w) => Math.max(0, (+w.saved || 0) + (Array.isArray(w.marks) ? w.marks.reduce((a, x) => a + (+x.amount || 0), 0) : 0));
  const savedOf = (w) => markedOf(w) + movedOf(w);
  const keptOf = (w) => (w.price ? Math.min(savedOf(w), w.price) : savedOf(w));
  const wishReserve = () => wishesWant().reduce((a, w) => a + keptOf(w), 0);
  const wishMonthSaved = (m) => wishesWant().reduce((a, w) => a
    + wishMoves(w.id).filter((t) => t.date.startsWith(m)).reduce((b, t) => b + (t.wdir === 'out' ? -t.amount : t.amount), 0)
    + (Array.isArray(w.marks) ? w.marks : []).filter((x) => String(x.date || '').startsWith(m)).reduce((b, x) => b + (+x.amount || 0), 0), 0);
  const wishSaveAcct = (w) => { const s = settings(), ok = (id) => id && s.accounts.some((a) => a.id === id); return ok(w.saveAcct) ? w.saveAcct : ok(s.wishAcct) ? s.wishAcct : ((s.accounts.find((a) => /貯金|🐷/.test(a.name + a.icon)) || {}).id || ''); };
  const koukaiEvents = () => { const L = ctx.S().link; return L && Array.isArray(L.koukai) ? L.koukai.filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) : []; };
  function forecastItems(days) {
    const s = settings(), S = ctx.S(), now = today(), to = addDays(now, days || HORIZON), out = [];
    const have = new Set(txs().map((t) => t.id));
    s.recurring.forEach((r) => {
      if (r.active === false || !r.amount) return;
      occurrences(r, now, to, 400).forEach(({ period, date }) => {
        if (have.has(recTxId(r, period)) || (r.skip || []).includes(period)) return;
        const a = Math.max(0, r.amount - shiftSum(r.id, period));
        if (a) out.push({ date, amount: r.kind === 'income' ? a : -a, title: `${recName(r)}（${periodLabel(period)}）`, src: r.kind === 'income' ? '定期の収入' : '固定費' });
      });
    });
    unpaidDefers().forEach((x) => {
      const r = s.recurring.find((y) => y.id === x.rec), d = x.date && x.date > now ? x.date : now;
      if (d <= to) out.push({ date: d, amount: -x.amount, title: `${recName(r)}（${periodLabel(x.period)}）`, src: '後払い' });
    });
    if (S.user) KL.dueItems(S.books, S.loans, S.personal, S.user.uid).forEach((x) => {
      if (x.d !== 'out') return;
      const d = x.due > now ? x.due : now;
      if (d <= to) out.push({ date: d, amount: -x.amt, title: `${x.who} に返す`, src: '返す期限' });
    });
    events().forEach((e) => {
      if (evEnd(e) < now) return;
      const left = Math.max(0, (e.budget || 0) - evSpent(e)), d = e.date > now ? e.date : now;
      if (left && d <= to) out.push({ date: d, amount: -left, title: e.name, src: '🎟 予定' });
    });
    koukaiEvents().forEach((e) => {
      if ((e.end || e.date) < now) return;
      const d = e.date > now ? e.date : now;
      if (d > to) return;
      if (e.budget) out.push({ date: d, amount: -e.budget, title: e.title || '（名前なし）', src: '⚓ 航海日誌' });
      if (e.income) out.push({ date: d, amount: +e.income, title: e.title || '（名前なし）', src: '⚓ 航海日誌（入るお金）' });
    });
    wishesWant().forEach((w) => {
      const need = Math.max(0, (w.price || 0) - keptOf(w));
      if (!w.when || !need) return;
      const d = w.when > now ? w.when : now;
      if (d <= to) out.push({ date: d, amount: -need, title: w.name, src: `🎁 ほしい物（買う予定${keptOf(w) ? `・貯めた ${yen(keptOf(w))} のほか` : ''}）`, wid: w.id });
    });
    // 同じ日は、出ていく方を先に（足りなくなるのを見のがさない）
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
  }
  function forecast(days) {
    const s = settings();
    const total = s.accounts.reduce((a, x) => a + balance(x), 0), kept = wishReserve();
    let bal = total - kept;
    const start = bal, items = forecastItems(days).map((x) => { bal += x.amount; return { ...x, bal }; });
    const first = items.find((x) => x.bal < 0);
    return { start, total, kept, end: bal, items, warn: first ? { date: first.date, short: -first.bal, title: first.title } : null };
  }
  function warnBlock() {
    const f = forecast();
    if (!f.warn) return '';
    return `<section class="sec"><div class="notice warnbox"><h3>⚠️ ${esc(md(f.warn.date))}ごろ、お金が足りなくなりそうです</h3>
      <p class="hint">「${esc(f.warn.title)}」のところで <b class="over-t">${yen(f.warn.short)}</b> たりなくなります（${f.kept ? `いま使えるお金 ${yen(f.start)}（口座の合計から 🎁 ほしい物に取り分けた ${yen(f.kept)} をのぞいた）` : `いまの口座の合計 ${yen(f.start)}`} から、これからの収入と支払い・予定の予算をたどったとき）。</p>
      <div class="row end"><button class="btn small" data-act="kb-sub" data-v="events">見通しを見る</button></div></div></section>`;
  }
  function forecastBlock() {
    const f = forecast();
    const rows = f.items.slice(0, KB.fcAll ? 200 : 12);
    return `<section class="sec"><h3 class="sec-title"><span class="mark">📈</span> これからのお金（${HORIZON}日）</h3>
      ${f.warn ? `<div class="notice warnbox"><h3>⚠️ ${esc(md(f.warn.date))}ごろ、${yen(f.warn.short)} たりなくなりそう</h3><p class="hint">予定の予算を見直すか、入るお金・後払いを考えてみてください。</p></div>`
        : `<p class="hint">✦ ${HORIZON}日のあいだ、お金は足りそうです（${HORIZON}日後のめやす ${f.end < 0 ? '−' : ''}${yen(Math.abs(f.end))}）。</p>`}
      <ul class="lines"><li><div class="who">${f.kept ? `いま使えるお金<small>口座の合計 ${yen(f.total)} − 🎁 ほしい物に取り分け ${yen(f.kept)}</small>` : 'いまの口座の合計'}</div><div class="amt">${f.start < 0 ? '−' : ''}${yen(Math.abs(f.start))}</div></li>
      ${rows.map((x) => `<li class="${x.bal < 0 ? 'neg' : ''}"><div class="who">${esc(md(x.date))} ${esc(x.title)}<small>${esc(x.src)}・${x.amount < 0 ? '−' : '+'}${yen(Math.abs(x.amount))}</small></div><div class="amt ${x.bal < 0 ? 'out' : ''}">${x.bal < 0 ? '−' : ''}${yen(Math.abs(x.bal))}</div></li>`).join('')}</ul>
      ${f.items.length > 12 && !KB.fcAll ? `<button class="btn link" data-act="kb-fc-all">ぜんぶ見る（${f.items.length}件）</button>` : ''}
      <p class="hint">返ってくる予定のお金は数えていません。航海日誌の予定に付けた予算・入るお金も入ります（連携しているとき）。</p></section>`;
  }

  // ---------- 航海日誌との連携 ----------
  const KOUKAI_URL = 'https://susuruchachi.github.io/koukai-nisshi-calendar/';
  // 航海日誌のカレンダーに出すもの（14日前〜120日先）：定期の収入・支払い、後払い、返す期限、🎟 予定
  function linkFeed() {
    const s = settings(), S = ctx.S(), now = today(), from = addDays(now, -14), to = addDays(now, 120), out = [];
    s.recurring.forEach((r) => {
      if (r.active === false || !r.amount) return;
      occurrences(r, from, to, 400).forEach(({ period, date }) => {
        if (isSkip(r, period)) return;
        const a = Math.max(0, r.amount - shiftSum(r.id, period));
        out.push({ id: `r_${r.id}_${period}`, date, kind: r.kind, amount: a, title: `${r.kind === 'income' ? '💴' : '💸'} ${recName(r)} ${r.kind === 'income' ? '+' : '−'}${yen(a)}`,
          note: `${freqLabel(r)}・${periodLabel(period)}${a !== r.amount ? `（前借り・後払い ${yen(r.amount - a)} を差し引き）` : ''}` });
      });
    });
    unpaidDefers().forEach((x) => {
      const r = s.recurring.find((y) => y.id === x.rec);
      if (x.date) out.push({ id: `d_${x.id}`, date: x.date, kind: 'expense', amount: x.amount, title: `🕒 ${recName(r)} 後払い −${yen(x.amount)}`, note: `${periodLabel(x.period)}・まだ払っていない` });
    });
    if (S.user) KL.dueItems(S.books, S.loans, S.personal, S.user.uid).forEach((x, i) => {
      if (x.due < from) return;
      out.push({ id: `l_${x.due}_${i}`, date: x.due, kind: 'due', amount: x.amt, title: `⏰ ${x.d === 'in' ? `${x.who} から返ってくる` : `${x.who} に返す`} ${yen(x.amt)}`, note: `${x.title || ''}${x.book ? '・' + x.book : ''}（返す期限）` });
    });
    events().forEach((e) => {
      if (evEnd(e) < from) return;
      out.push({ id: `e_${e.id}`, date: e.date, end: e.end || '', kind: 'event', amount: e.budget || 0, title: `🎟 ${e.name}${e.budget ? `（予算 ${yen(e.budget)}）` : ''}`, note: `使った ${yen(evSpent(e))}${e.memo ? '・' + e.memo : ''}` });
    });
    wishesWant().forEach((w) => {
      if (w.when) out.push({ id: `w_${w.id}`, date: w.when, kind: 'wish', amount: w.price || 0, title: `🎁 ${w.name}を買う${w.price ? `（${yen(w.price)}）` : ''}`, note: `ほしい物${w.saved ? `・貯めた ${yen(w.saved)}` : ''}${w.memo ? '・' + w.memo : ''}` });
    });
    return out.filter((x) => x.date >= from && x.date <= to).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 400);
  }
  let pubTimer = null, pubLast = '';
  // 送るのを断られたとき：少し待って送り直す（3回まで。それでもだめなら、中身が変わるか、開き直す・ログインし直すまで送らない）
  // （断られると、元の中身にもどった文書が届いて publishLink がまた呼ばれる。すぐ送り直すと、止まらなくなる）
  const PUB_WAITS = [5000, 30000, 120000];
  let pubFailKey = '', pubFails = 0, pubRetry = null, pubDue = false; // pubDue：待ちおわって、送り直してよい
  function clearPubFail() { clearTimeout(pubRetry); pubRetry = null; pubDue = false; pubFailKey = ''; pubFails = 0; }
  // データが変わったら：連携の文書を見て、航海日誌に出すものを送る（変わったときだけ）
  function publishLink() {
    const S = ctx.S(), code = settings().link;
    if (!S.user) { clearPubFail(); KB.linkErr = ''; }
    if (!S.user || !S.kbReady) return;
    KStore.linkWatch(code);
    if (!code || !S.link || S.link.missing || !S.txReady || !S.shiftsReady || !S.booksReady) return;
    clearTimeout(pubTimer);
    pubTimer = setTimeout(() => {
      const feed = linkFeed(), f = forecast(), warn = f.warn ? { ...f.warn, label: `⚠️ ${md(f.warn.date)}ごろ、お金が ${yen(f.warn.short)} たりなくなりそう（${f.warn.title}）` } : null;
      const key = JSON.stringify({ code, feed, warn });
      if (key === pubLast) return;
      if (key !== pubFailKey) clearPubFail(); // 中身が変わったら、はじめから数え直す
      else if (!pubDue) return; // 断られたのと同じ中身：送り直しを待っているか、もうあきらめた
      pubLast = key; pubDue = false;
      KStore.linkPublish(code, feed, warn).then(() => {
        if (pubLast === key) { clearPubFail(); KB.linkErr = ''; }
      }, (e) => {
        if (pubLast !== key) return; // もう新しい中身を送っている
        pubLast = '';
        pubFailKey = key; pubFails += 1;
        const wait = PUB_WAITS[pubFails - 1];
        KB.linkErr = `航海日誌へ送れませんでした（${e.code || e.message}）。${wait ? '少し待って、もう一度送ります' : 'ページを開き直すか、内容を変えると、また送ります'}`;
        clearTimeout(pubRetry);
        pubRetry = wait ? setTimeout(() => { pubDue = true; publishLink(); }, wait) : null;
      });
    }, 1500);
  }
  function linkBlock() {
    const s = settings(), L = ctx.S().link, code = s.link;
    if (!code) return `<section class="sec"><h2 class="sec-title"><span class="mark">⚓</span> 航海日誌と連携</h2>
      <p class="hint">定期の収入・支払い、返す期限、🎟 予定を、航海日誌のカレンダーに出します。航海日誌の予定に付けた「予算」「入るお金」は、こちらの見通し（足りなくなりそうかの警告）に入ります。</p>
      <div class="row"><button class="btn small primary" data-act="kb-link-new">連携コードをつくる</button></div></section>`;
    const url = `${KOUKAI_URL}?kashikari=${code}`, got = L && Array.isArray(L.koukai) ? L.koukai.length : 0;
    return `<section class="sec"><h2 class="sec-title"><span class="mark">⚓</span> 航海日誌と連携</h2>
      <p class="hint">航海日誌で、このリンクを開くか、「☁️」→「すする帳簿と連携」に連携コードを入れてください（航海日誌のほかの端末にも届きます）。</p>
      <div class="field"><label for="kl-code">連携コード</label><div class="codebox"><input id="kl-code" class="plain-input" readonly value="${esc(code)}"><button type="button" class="btn small" data-act="kb-copy" data-v="${esc(code)}">コピー</button></div></div>
      <div class="field"><label for="kl-url">航海日誌で開くリンク</label><div class="codebox"><input id="kl-url" class="plain-input" readonly value="${esc(url)}"><button type="button" class="btn small" data-act="kb-copy" data-v="${esc(url)}">コピー</button></div></div>
      <p class="hint">${L && L.missing ? '⚠️ 連携の文書が見つかりません（Firestore のルールが古いかも）。' : `航海日誌から届いた予定：${got}件${L && L.koukaiAt ? `（${esc(new Date(L.koukaiAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}）` : '（まだ）'}`}</p>
      ${KB.linkErr ? `<p class="hint">⚠️ ${esc(KB.linkErr)}</p>` : ''}
      <p class="hint">連携コードを知っている人は、航海日誌に出す内容（名前・金額）を見られます。家族にだけ教えてください。</p>
      <div class="row end">${KB.linkDel ? `<span class="confirm"><span>連携をやめますか？</span><button class="btn small danger" data-act="kb-link-del-yes">やめる</button><button class="btn small" data-act="kb-link-del-no">もどる</button></span>`
        : '<button class="btn small danger" data-act="kb-link-del">連携をやめる</button>'}</div></section>`;
  }
  // 🎟 予定：航海日誌から届いた、予算・入るお金のついた予定（見るだけ）
  function koukaiBlock() {
    const now = today(), list = koukaiEvents().filter((e) => (e.end || e.date) >= addDays(now, -30)).sort((a, b) => a.date.localeCompare(b.date));
    if (!list.length) return '';
    return `<section class="sec"><h3 class="sec-title"><span class="mark">⚓</span> 航海日誌の予定（見るだけ）</h3>
      <ul class="lines">${list.map((e) => `<li><div class="who">${esc(e.title || '（名前なし）')}<small>${esc(md(e.date))}${e.end && e.end !== e.date ? '〜' + esc(md(e.end)) : ''}${(e.end || e.date) < now ? '・おわった' : ''}</small></div>
        <div class="amt">${e.budget ? `<span class="out">予算 ${yen(e.budget)}</span>` : ''}${e.budget && e.income ? '<br>' : ''}${e.income ? `<span class="in">入る ${yen(e.income)}</span>` : ''}</div></li>`).join('')}</ul>
      <p class="hint">直すときは航海日誌で。</p></section>`;
  }

  // ---------- 🎁 ほしい物リスト ----------
  // 値段・ほしさ（★1〜3）・買う予定の日・貯まっている額・お店のページ。これからのお金の見通しから「いつなら買っても足りるか」を出す
  // 買う予定の日を入れたものは、見通し（足りなくなりそうなら警告）と航海日誌のカレンダーにも入る
  const PRIO = { 3: 'とてもほしい', 2: 'ほしい', 1: 'いつか' };
  const stars = (p) => '★'.repeat(p) + '☆'.repeat(3 - p);
  const prioOf = (w) => Math.min(3, Math.max(1, +w.prio || 2));
  const safeUrl = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || '').trim()) ? String(u).trim() : '');
  // その物を買うとしたら：いつから買っても見通しの間お金が足りるか、今買うといつ足りなくなるか、予定の日に買うとどうか
  function wishPlan(w, f) {
    const now = today(), need = Math.max(0, (w.price || 0) - keptOf(w)), pts = [];
    let bal = f.start;
    f.items.forEach((x) => { if (x.wid === w.id) return; bal += x.amount; pts.push({ date: x.date, bal, title: x.title }); });
    // 買わなくても足りなくなるとき（ほかの支払いや予定のせい）は、そちらを先に知らせる
    const neg = f.start < 0 ? { date: now, title: f.kept ? 'いま使えるお金' : 'いまの口座の合計' } : pts.find((p) => p.bal < 0);
    if (neg) return { base: { date: neg.date, title: neg.title } };
    const n = pts.length, suf = new Array(n + 1);
    suf[n] = Infinity;
    for (let i = n - 1; i >= 0; i--) suf[i] = Math.min(pts[i].bal, suf[i + 1]);
    // その日に買ったときの、その日からあとのいちばん少ない残高（買う前）。お金の動く日は、その日の動きのあとに買うとして数える
    // （今日は、いまの残高からも引く。お金の動かない日は、前の日までの残高からも引く）
    const low = (d) => {
      let i = 0, prev = f.start;
      while (i < n && pts[i].date < d) { prev = pts[i].bal; i++; }
      return d === now || !(i < n && pts[i].date === d) ? Math.min(prev, suf[i]) : suf[i];
    };
    const days = [now, ...new Set(pts.map((p) => p.date).filter((d) => d > now))];
    const okDate = days.find((d) => low(d) >= need) || '';
    let short = null;
    if (okDate !== now) {
      if (f.start < need) short = { date: now, short: need - f.start };
      else { const j = pts.findIndex((p) => p.bal < need); if (j >= 0) short = { date: pts[j].date, short: need - pts[j].bal }; }
    }
    const atWhen = w.when ? low(w.when > now ? w.when : now) - need : null;
    return { okDate, short, atWhen };
  }
  function wishCard(w, f) {
    const p = prioOf(w), price = w.price || 0, saved = keptOf(w), rest = Math.max(0, price - saved), url = safeUrl(w.url);
    const mv = movedOf(w), mk = markedOf(w), sa = acctOf(wishSaveAcct(w));
    const how = mv && mk ? `（${esc(sa.icon)} ${esc(sa.name)} ${yen(mv)}・取り分け ${yen(mk)}）` : mv ? `（${esc(sa.icon)} ${esc(sa.name)}）` : mk ? '（取り分け）' : '';
    const n = w.when ? KL.daysLeft(w.when) : null;
    const when = w.when ? `<span class="tag ${n < 0 ? 'due' : n <= 7 ? 'part' : 'soft'}">🛒 ${esc(md(w.when))}に買う予定・${n < 0 ? `${-n}日すぎ` : n === 0 ? '今日' : `あと${n}日`}</span>` : '';
    let afford = '';
    if (price) {
      const pl = wishPlan(w, f);
      afford = keptOf(w) >= price ? `<p class="afford ok">✓ 貯めたお金で買えます</p>`
        : pl.base ? `<p class="afford ng">⚠️ 買わなくても、${esc(md(pl.base.date))}ごろお金が足りなくなりそうです<small>「${esc(pl.base.title)}」のところで。先にそちらを見直すと、いつ買えるかが出ます</small></p>`
        : pl.okDate === today() ? `<p class="afford ok">✓ いま買っても、${HORIZON}日のあいだお金は足りそう</p>`
        : pl.okDate ? `<p class="afford wait">⏳ ${esc(md(pl.okDate))}ごろからなら、買っても足りそう${pl.short ? `<small>いま買うと、${esc(md(pl.short.date))}ごろ ${yen(pl.short.short)} たりなくなります</small>` : ''}</p>`
        : `<p class="afford ng">✗ ${HORIZON}日のうちに買うと、お金が足りなくなりそう${pl.short ? `<small>いま買うと、${esc(md(pl.short.date))}ごろ ${yen(pl.short.short)} たりなくなります</small>` : ''}</p>`;
      if (keptOf(w) < price && !pl.base && pl.atWhen !== null && pl.okDate !== today()) afford += `<p class="afford ${pl.atWhen >= 0 ? 'ok' : 'ng'}">${pl.atWhen >= 0 ? '✓' : '⚠️'} 予定の日（${esc(md(w.when > today() ? w.when : today()))}）に買うと、${pl.atWhen >= 0 ? '足りそう' : `${yen(-pl.atWhen)} たりなくなりそう`}</p>`;
    }
    let pace = '';
    if (w.when && rest && w.when > today()) {
      const months = Math.max(1, (+w.when.slice(0, 4) * 12 + +w.when.slice(5, 7)) - (+today().slice(0, 4) * 12 + +today().slice(5, 7)));
      pace = `<br>1か月 ${yen(Math.ceil(rest / months))} ずつ貯めれば間に合います`;
    }
    return `<article class="entry wish p${p}"><div class="entry-head"><h3>${esc(w.icon || '🎁')} ${esc(w.name)}</h3><span class="num wish-price">${price ? yen(price) : '値段まだ'}</span></div>
      <div class="row between"><span class="stars" title="${esc(PRIO[p])}" aria-label="ほしさ：${esc(PRIO[p])}">${stars(p)} <small>${esc(PRIO[p])}</small></span>${when}</div>
      ${saved || w.when ? `<div><span class="meter big"><span style="width:${price ? Math.min(100, Math.round((saved / price) * 100)) : 0}%"></span></span>
        <small class="hint">貯めた ${yen(saved)}${how}${price ? (rest ? `・あと ${yen(rest)}` : '・<b style="color:var(--signal)">貯まった ✦</b>') : ''}${pace}</small></div>` : ''}
      ${afford}
      ${w.memo ? `<p class="memo">${esc(w.memo)}</p>` : ''}
      ${url ? `<p class="hint"><a class="wish-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">🔗 お店のページ</a></p>` : ''}
      <div class="row end"><button class="btn small" data-act="kb-wish-edit" data-id="${esc(w.id)}">直す</button>
        <button class="btn small" data-act="kb-wish-save" data-id="${esc(w.id)}">💰 貯める</button>
        <button class="btn small primary" data-act="kb-wish-buy" data-id="${esc(w.id)}">🛒 買った</button></div></article>`;
  }
  function viewWish() {
    const list = settings().wishes, want = list.filter((w) => (w.status || 'want') === 'want');
    want.sort((a, b) => prioOf(b) - prioOf(a) || (a.when || '9').localeCompare(b.when || '9') || (a.createdAt || 0) - (b.createdAt || 0));
    const bought = list.filter((w) => w.status === 'bought').sort((a, b) => (b.doneDate || '').localeCompare(a.doneDate || ''));
    const gave = list.filter((w) => w.status === 'gaveup').sort((a, b) => (b.doneDate || '').localeCompare(a.doneDate || ''));
    const total = want.reduce((a, w) => a + (w.price || 0), 0), saved = want.reduce((a, w) => a + keptOf(w), 0);
    const f = forecast();
    const doneList = (arr, kind) => `<ul class="lines">${arr.map((w) => `<li><div class="who">${esc(w.icon || '🎁')} ${esc(w.name)}<small>${w.doneDate ? esc(md(w.doneDate)) + '・' : ''}${kind === 'bought' ? `${yen(w.paid || w.price || 0)} で買った` : 'あきらめた'}</small>
        <button class="btn link" data-act="kb-wish-status" data-id="${esc(w.id)}" data-v="want">ほしい物にもどす</button></div>
      <div class="amt ${kind === 'bought' ? 'out' : ''}">${yen(kind === 'bought' ? w.paid || w.price || 0 : w.price || 0)}</div></li>
      ${kind === 'gaveup' && movedOf(w) ? `<li><div class="who"><small>${esc(acctOf(wishSaveAcct(w)).icon)} ${esc(acctOf(wishSaveAcct(w)).name)} に移した ${yen(movedOf(w))} は、そのまま残っています（ほかに使うときは 🔁 振替で）</small></div></li>` : ''}`).join('')}</ul>`;
    return `<section class="sec">
      <h2 class="sec-title"><span class="mark">🎁</span> ほしい物リスト<span class="grow"></span><button class="btn primary small" data-act="kb-wish-edit" data-id="">＋ 足す</button></h2>
      ${want.length ? `<div class="kb-sum">
        <div class="bal"><span class="label">ほしい物</span><span class="num">${want.length}件</span></div>
        <div class="bal out"><span class="label">ぜんぶで</span><span class="num">${yen(total)}</span></div>
        <div class="bal in"><span class="label">貯めた</span><span class="num">${yen(saved)}</span></div></div>
        <p class="hint">「買っても足りそうか」は、${f.kept ? `いま使えるお金（口座の合計 ${yen(f.total)} から、ほしい物に貯めた ${yen(f.kept)} をのぞいた） ` : 'いまの口座の合計 '}${f.start < 0 ? '−' : ''}${yen(Math.abs(f.start))} から、これから${HORIZON}日の収入・支払い・予定の予算をたどって出しています（返ってくる予定のお金は数えません）。</p>
        <div class="entries">${want.map((w) => wishCard(w, f)).join('')}</div>`
      : '<p class="empty">ほしい物はまだありません。<br>「＋ 足す」から書きましょう。値段を入れると、いつなら買っても大丈夫かが出ます。</p>'}
    </section>
    ${bought.length || gave.length ? `<section class="sec"><div class="row">
      ${bought.length ? `<button class="btn small" data-act="kb-wish-done" data-v="bought" aria-pressed="${KB.wishDone === 'bought'}">✓ 買った物（${bought.length}件）</button>` : ''}
      ${gave.length ? `<button class="btn small" data-act="kb-wish-done" data-v="gaveup" aria-pressed="${KB.wishDone === 'gaveup'}">あきらめた物（${gave.length}件）</button>` : ''}</div>
      ${gave.length ? `<p class="hint">あきらめて浮いたお金：<b style="color:var(--brass-bright)">${yen(gave.reduce((a, w) => a + (w.price || 0), 0))}</b> ✦</p>` : ''}
      ${KB.wishDone === 'bought' && bought.length ? doneList(bought, 'bought') : ''}${KB.wishDone === 'gaveup' && gave.length ? doneList(gave, 'gaveup') : ''}</section>` : ''}`;
  }
  function openWish(id) {
    const w = settings().wishes.find((x) => x.id === id);
    ctx.openSheet('kb-wish', w ? { id: w.id, name: w.name, icon: w.icon || '🎁', price: w.price ? String(w.price) : '', prio: prioOf(w), when: w.when || '', cat: w.cat || '', url: w.url || '', memo: w.memo || '', status: w.status || 'want', del: false }
      : { id: null, name: '', icon: '🎁', price: '', prio: 2, when: '', cat: '', url: '', memo: '', status: 'want', del: false });
  }
  function wishBody() {
    const X = ctx.U().sheet, s = settings();
    const seg = (v) => `<button type="button" data-act="kb-wish-prio" data-v="${v}" aria-pressed="${+X.prio === v}">${stars(v)}<br><small>${PRIO[v]}</small></button>`;
    return `<div class="two">
        <div class="field"><label for="kw-name">ほしい物</label><input id="kw-name" maxlength="40" data-bind="sheet.name" value="${esc(X.name)}" placeholder="例：ワイヤレスイヤホン"></div>
        <div class="field"><label for="kw-icon">しるし（絵文字1つ）</label><input id="kw-icon" maxlength="4" data-bind="sheet.icon" value="${esc(X.icon)}"></div></div>
      <div class="two">
        <div class="field"><label for="kw-price">値段（だいたいでOK・足し算もOK）</label><div class="yen"><span>¥</span><input id="kw-price" inputmode="text" data-bind="sheet.price" value="${esc(X.price)}" placeholder="例：12800+送料500"></div><span class="hint" id="kb-calc"></span></div>
        <div class="field"><label for="kw-when">買う予定の日（なくてもOK）</label><input id="kw-when" type="date" data-bind="sheet.when" value="${esc(X.when)}"></div></div>
      <p class="hint">買う予定の日を入れると、これからのお金の見通し（足りなくなりそうなら警告）と、航海日誌のカレンダーにも入ります。</p>
      <fieldset><legend>どれくらいほしい？</legend><div><div class="seg">${seg(1)}${seg(2)}${seg(3)}</div></div></fieldset>
      <fieldset><legend>買ったときの分類（なくてもOK）</legend><div class="filters">${s.expenseCats.map((c) => `<button type="button" class="pillbtn" data-act="kb-wish-cat" data-v="${esc(c.id)}" aria-pressed="${X.cat === c.id}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div></fieldset>
      <div class="field"><label for="kw-url">お店のページ（なくてもOK）</label><input id="kw-url" type="url" inputmode="url" maxlength="500" data-bind="sheet.url" value="${esc(X.url)}" placeholder="https://…"></div>
      <div class="field"><label for="kw-memo">メモ（なくてもOK）</label><input id="kw-memo" maxlength="200" data-bind="sheet.memo" value="${esc(X.memo)}" placeholder="例：セールを待つ・色は黒"></div>
      ${X.id && X.status === 'want' ? `<div class="row"><button type="button" class="btn small" data-act="kb-wish-status" data-id="${esc(X.id)}" data-v="gaveup">あきらめる</button></div>` : ''}
      ${X.id && X.status !== 'want' ? `<div class="row"><button type="button" class="btn small" data-act="kb-wish-status" data-id="${esc(X.id)}" data-v="want">ほしい物にもどす</button></div>` : ''}
      ${X.id ? delRow(X, 'このほしい物を消しますか？') : ''}${ctx.foot('保存する')}`;
  }
  function submitWish() {
    const X = ctx.U().sheet, s = settings();
    const name = X.name.trim();
    if (!name) return ctx.sheetErr('ほしい物の名前を入れてください');
    if (X.when && !/^\d{4}-\d{2}-\d{2}$/.test(X.when)) return ctx.sheetErr('買う予定の日を入れ直してください');
    const url = String(X.url || '').trim();
    if (url && !safeUrl(url)) return ctx.sheetErr('お店のページは https:// ではじまるアドレスを入れてください');
    const prev = s.wishes.find((w) => w.id === X.id) || {};
    const w = { ...prev, id: X.id || 'w' + rid(), name, icon: X.icon.trim() || '🎁', price: calc(X.price), prio: Math.min(3, Math.max(1, +X.prio || 2)), when: X.when || '', cat: X.cat || '', url, memo: X.memo.trim(),
      saved: prev.saved || 0, status: prev.status || 'want', createdAt: prev.createdAt || Date.now() };
    saveSettings({ ...s, wishes: X.id ? s.wishes.map((x) => (x.id === X.id ? w : x)) : [...s.wishes, w] }, X.id ? '✓ 直しました' : `✓ 「${name}」をほしい物に入れました`);
    ctx.closeSheet();
  }
  function wsaveBody() {
    const X = ctx.U().sheet, s = settings(), w = s.wishes.find((x) => x.id === X.id);
    if (!w) return '<p class="hint">そのほしい物はもうありません。</p>';
    const mv = movedOf(w), mk = markedOf(w), sv = savedOf(w), move = X.mode === 'move', out = X.dir === 'out';
    const seg = (act, v, t, cur) => `<button type="button" data-act="${act}" data-v="${v}" aria-pressed="${cur === v}">${t}</button>`;
    const acctChips = (act, cur, skip) => `<div class="filters">${s.accounts.filter((a) => a.id !== skip).map((a) => `<button type="button" class="pillbtn" data-act="${act}" data-v="${esc(a.id)}" aria-pressed="${cur === a.id}">${esc(a.icon)} ${esc(a.name)}</button>`).join('')}</div>`;
    const hasPig = s.accounts.some((a) => /貯金|🐷/.test(a.name + a.icon));
    const hist = [
      ...wishMoves(w.id).map((t) => ({ date: t.date, amt: t.wdir === 'out' ? -t.amount : t.amount, html: `<button class="btn link" data-act="kb-edit" data-id="${esc(t.id)}">🔁 ${t.wdir === 'out' ? `${esc(acctOf(t.account).name)} から取り崩した` : `${esc(acctOf(t.toAccount).name)} に移した`}</button>` })),
      ...(Array.isArray(w.marks) ? w.marks : []).map((x, i) => ({ date: x.date || '', amt: +x.amount || 0, html: `✋ ${(+x.amount || 0) < 0 ? '取り分けを減らした' : '取り分けた'} <button type="button" class="btn link" data-act="kb-ws-markdel" data-id="${esc(w.id)}" data-i="${i}" aria-label="この取り分けの記録を消す">×</button>` })),
      ...(+w.saved ? [{ date: '', amt: +w.saved, html: '✋ 取り分け（前に入れた分）' }] : []),
    ].sort((a, b) => b.date.localeCompare(a.date));
    return `<div class="notice quiet"><h3>${esc(w.icon || '🎁')} ${esc(w.name)}${w.price ? `（${yen(w.price)}）` : ''}</h3>
        <p class="hint">貯めた <b class="num">${yen(sv)}</b>${mv && mk ? `（口座に移した ${yen(mv)}・取り分け ${yen(mk)}）` : ''}${w.price ? (sv >= w.price ? '・<b style="color:var(--signal)">貯まった ✦</b>' : `・あと ${yen(w.price - sv)}`) : ''}</p></div>
      <div><div class="seg">${seg('kb-ws-mode', 'move', '🐷 口座に移して貯める', X.mode)}${seg('kb-ws-mode', 'mark', '✋ 取り分けだけ', X.mode)}</div></div>
      ${move ? `<div><div class="seg">${seg('kb-ws-dir', 'in', '貯める', X.dir)}${seg('kb-ws-dir', 'out', '取り崩す', X.dir)}</div></div>
        <fieldset><legend>貯金先（このほしい物のお金を置いておく口座）</legend>${acctChips('kb-ws-to', X.to)}
          ${hasPig ? '' : '<div class="row"><button type="button" class="btn small" data-act="kb-ws-newacct">＋ 🐷 貯金箱の口座をつくる</button></div>'}</fieldset>
        <fieldset><legend>${out ? 'どこへもどす？' : 'どこから移す？'}</legend>${acctChips('kb-ws-from', X.from, X.to)}</fieldset>`
      : `<div><div class="seg">${seg('kb-ws-dir', 'in', '取り分ける', X.dir)}${seg('kb-ws-dir', 'out', '減らす', X.dir)}</div></div>`}
      <div class="two"><div class="field"><label for="kw-amount">${move ? (out ? '取り崩す額' : '移す額') : (out ? '減らす額' : '取り分ける額')}（足し算もOK）</label><div class="yen"><span>¥</span><input id="kw-amount" inputmode="text" data-bind="sheet.amount" value="${esc(X.amount)}" placeholder="0"></div><span class="hint" id="kb-calc"></span></div>
        <div class="field"><label for="kw-date">日付</label><input id="kw-date" type="date" data-bind="sheet.date" value="${esc(X.date)}"></div></div>
      <p class="hint">${move ? '口座から口座への振替として家計簿に入ります（収入・支出には数えません）。' : '口座のお金は動きません。'}貯めた分は「使えるお金」から外して考えます（見通し・警告・今月の予算）。</p>
      ${hist.length ? `<fieldset><legend>これまで</legend><ul class="lines">${hist.map((h) => `<li><div class="who">${h.html}<small>${h.date ? esc(md(h.date)) : ''}</small></div><div class="amt ${h.amt < 0 ? 'out' : 'in'}">${h.amt < 0 ? '−' : '+'}${yen(Math.abs(h.amt))}</div></li>`).join('')}</ul></fieldset>` : ''}
      ${ctx.foot(move ? (out ? '取り崩す' : '貯める') : (out ? '減らす' : '取り分ける'))}`;
  }
  function submitWsave() {
    const X = ctx.U().sheet, s = settings(), w = s.wishes.find((x) => x.id === X.id);
    if (!w) return ctx.closeSheet();
    const amount = calc(X.amount), out = X.dir === 'out';
    if (amount <= 0) return ctx.sheetErr('金額を入れてください');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(X.date || '')) return ctx.sheetErr('日付を入れてください');
    if (X.mode === 'move') {
      if (!X.to) return ctx.sheetErr('貯金先の口座をえらんでください（なければ「＋ 🐷 貯金箱の口座をつくる」）');
      if (!X.from || X.from === X.to) return ctx.sheetErr(out ? 'どこへもどすかをえらんでください' : 'どこから移すかをえらんでください');
      if (out && amount > movedOf(w)) return ctx.sheetErr(`取り崩せるのは、口座に移した ${yen(movedOf(w))} までです`);
      run(KStore.saveTx(null, { kind: 'transfer', date: X.date, amount, account: out ? X.to : X.from, toAccount: out ? X.from : X.to,
        title: out ? `🎁 ${w.name}の貯金を取り崩した` : `🎁 ${w.name}のために貯めた`, memo: '', wish: w.id, wdir: out ? 'out' : '' }),
        out ? `${yen(amount)} 取り崩しました` : (w.price && savedOf(w) + amount >= w.price ? `✓ 「${w.name}」の分が貯まりました ✦` : `✓ ${acctOf(X.to).name} に ${yen(amount)} 貯めました`));
      if (w.saveAcct !== X.to || s.wishAcct !== X.to) saveSettings({ ...s, wishAcct: X.to, wishes: s.wishes.map((x) => (x.id === w.id ? { ...x, saveAcct: X.to } : x)) });
      return ctx.closeSheet();
    }
    if (out && amount > markedOf(w)) return ctx.sheetErr(`減らせるのは、取り分けた ${yen(markedOf(w))} までです`);
    const marks = [...(Array.isArray(w.marks) ? w.marks : []), { date: X.date, amount: out ? -amount : amount }];
    saveSettings({ ...s, wishes: s.wishes.map((x) => (x.id === w.id ? { ...x, marks } : x)) },
      out ? `取り分けを ${yen(amount)} 減らしました` : (w.price && savedOf(w) + amount >= w.price ? `✓ 「${w.name}」の分が貯まりました ✦` : `✓ ${yen(amount)} 取り分けました`));
    return ctx.closeSheet();
  }

  // ---------- 書き出し ----------
  function exportCsv(which) {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    let rows, name;
    if (which === 'lend') {
      rows = [['日付', '貸した・借りた', '相手', '内容', '金額', '返済済み', '残り', 'メモ']];
      ctx.S().personal.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach((e) => { const st = KL.entryStat(e); rows.push([e.date, e.dir === 'lent' ? '貸した' : '借りた', e.who, e.title, e.amount, st.paid, st.rest, e.memo]); });
      name = `kashikari_${today()}.csv`;
    } else {
      const kinds = { expense: '支出', income: '収入', transfer: '振替', adjust: '残高合わせ', lendout: '貸し借り（出た）', lendin: '貸し借り（入った）' };
      rows = [['日付', '種類', '分類', '口座', '移し先', '金額', '内容', 'メモ']];
      all().slice().sort((a, b) => a.date.localeCompare(b.date)).forEach((t) => rows.push([
        t.date, kinds[t.kind], t.kind === 'income' || t.kind === 'expense' ? catOf(t.kind, t.cat).name : '', acctOf(t.account).name,
        t.kind === 'transfer' ? acctOf(t.toAccount).name : '', (t.kind === 'adjust' && t.dir === 'minus') || t.kind === 'lendout' ? -t.amount : t.amount, t.title, t.virt ? t.sub : t.memo]));
      name = `kakeibo_${today()}.csv`;
    }
    const text = '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
    if (window.KashikariApp && window.KashikariApp.saveFile) {
      try {
        const bytes = new TextEncoder().encode(text); let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        if (window.KashikariApp.saveFile(name, 'text/csv', btoa(bin))) return;
      } catch (e) {}
      toast('保存できませんでした', true); return;
    }
    if (window.KashikariApp) { toast('アプリを新しくすると書き出せます（ブラウザで開いても書き出せます）', true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast(`✓ ${name} を書き出しました`);
  }

  // ウィジェット用：今月の支出・収入・予算
  function widget() {
    const S = ctx.S();
    if (!S.txReady) return null;
    const m = curYM(), x = monthSum(m), b = settings().budget.total;
    if (!x.exp && !x.inc && !b) return null;
    return { m: +m.slice(5, 7), exp: x.exp, inc: x.inc, budget: b };
  }

  // 返済を記録する欄のお札・小銭（app.js から）：C = { kind: lendout|lendin, ckind, account, amount, cashOut, cashIn, cashOpen }
  const lendAcct = (parentKey) => { const L = settings().lend; return (L.links[parentKey] || {}).account || L.account; };
  function saveVCash(key, C) {
    if (!C || !C.cashOpen) return;
    const sides = cashSides(C).map((x) => x[0]), co = cleanCounts(C.cashOut), ci = cleanCounts(C.cashIn);
    const link = { ...(settings().lend.links[key] || {}) };
    if (sides.includes('out') && hasCounts(co)) link.cashOut = co;
    if (sides.includes('in') && hasCounts(ci)) link.cashIn = ci;
    if (!link.cashOut && !link.cashIn) return;
    const s = settings();
    saveSettings({ ...s, lend: { ...s.lend, links: { ...s.lend.links, [key]: link } } });
  }
  return { cashForm: (C) => cashUseBody(C), lendAcct, saveVCash, view, sheetBody, title, submit, click, afterDraw, fillRecurring, widget, dueItems, publishLink, forecast, state: KB, has: (k) => k.startsWith('kb-') };
};
