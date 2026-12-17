// 比賽模式：排賽程、場地分配、比分（網站和 LINE Bot 共用）
// 比賽資料存在揪團文件的 match 欄位，網站即時同步，不需要另外的權限規則。
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const core = require("./core");

const db = () => getFirestore();
const { AppError } = core;

const TEAM = { singles: 1, doubles: 2 }; // 每隊人數
const FORMAT_LABEL = { singles: "單打", doubles: "雙打" };
const LIMITS = { courts: [1, 10], perPlayer: [1, 30], players: 40, score: 99 };

const shortId = () => Math.random().toString(36).slice(2, 8);
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// k 取 n 的所有組合
function combos(arr, k) {
  const out = [];
  const pick = (start, cur) => {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i < arr.length; i++) { cur.push(arr[i]); pick(i + 1, cur); cur.pop(); }
  };
  pick(0, []);
  return out;
}

// 4 人分成兩隊的 3 種方式；2 人只有 1 種
function splits(four) {
  if (four.length === 2) return [[[four[0]], [four[1]]]];
  const [a, b, c, d] = four;
  return [[[a, b], [c, d]], [[a, c], [b, d]], [[a, d], [b, c]]];
}

/**
 * 排出待打場次。
 *  players   目前出賽名單的 uid
 *  perPlayer 每人最多 N 場
 *  existing  已經開打／打完／作廢的場次（計入每人場數與搭檔、對手紀錄，不會重排）
 *  courts    同時進行場數（排序時避免同一個人連續出現在相鄰場次，方便同時開打）
 * 回傳新的 pending 場次陣列（編號接在 existing 後面）。
 */
function buildSchedule({ players, perPlayer, format, existing = [], courts = 1, rand = Math.random }) {
  const size = TEAM[format];
  const k = size * 2;
  const count = new Map(players.map((u) => [u, 0]));
  const partner = new Map();
  const opponent = new Map();
  const add = (m, key) => m.set(key, (m.get(key) || 0) + 1);
  const recent = []; // 依序排列的場次球員（用來避免連打）
  const record = (a, b) => {
    for (const u of [...a, ...b]) if (count.has(u)) count.set(u, count.get(u) + 1);
    if (a.length === 2) add(partner, pairKey(a[0], a[1]));
    if (b.length === 2) add(partner, pairKey(b[0], b[1]));
    for (const x of a) for (const y of b) add(opponent, pairKey(x, y));
    recent.push(new Set([...a, ...b]));
  };
  const sorted = existing.slice().sort((x, y) => x.no - y.no);
  for (const g of sorted) record(g.a, g.b);

  const capOf = (u) => Math.max(0, perPlayer - count.get(u));
  const total = Math.floor(players.reduce((s, u) => s + capOf(u), 0) / k);
  const noise = new Map(players.map((u) => [u, rand()]));
  let no = sorted.reduce((m, g) => Math.max(m, g.no), 0);
  const games = [];

  for (let n = 0; n < total; n++) {
    const avail = players.filter((u) => capOf(u) > 0);
    if (avail.length < k) break;
    const maxCap = Math.max(...avail.map(capOf));
    // 最近 courts 場出現過的人（越近扣越多），避免同一人同時被排在相鄰場次
    const restPenalty = (u) => {
      let p = 0;
      for (let i = 1; i <= Math.max(1, courts); i++) {
        const s = recent[recent.length - i];
        if (s && s.has(u)) p += 40 / i;
      }
      return p;
    };
    const prio = (u) => (maxCap - capOf(u)) * 100 + restPenalty(u) + noise.get(u);
    const pool = avail.slice().sort((x, y) => prio(x) - prio(y)).slice(0, k + 3);
    let best = null;
    for (const group of combos(pool, k)) {
      const base = group.reduce((s, u) => s + prio(u), 0);
      for (const [a, b] of splits(group)) {
        let rep = 0;
        if (a.length === 2) rep += (partner.get(pairKey(a[0], a[1])) || 0) * 60 + (partner.get(pairKey(b[0], b[1])) || 0) * 60;
        for (const x of a) for (const y of b) rep += (opponent.get(pairKey(x, y)) || 0) * 8;
        const score = base + rep + rand() * 0.5;
        if (!best || score < best.score) best = { score, a, b };
      }
    }
    record(best.a, best.b);
    no += 1;
    games.push({ id: shortId(), no, a: best.a, b: best.b, status: "pending" });
    // 每輪重新抽一次平手時的順序，讓重排結果有變化
    for (const u of players) noise.set(u, rand());
  }
  return games;
}

/** 依序把待打場次排上空場地：參賽者都沒有在比賽中的第一場優先 */
function assignCourts(match, now = Date.now()) {
  if (match.status !== "running") return match;
  const games = match.games;
  const playing = games.filter((g) => g.status === "playing");
  const busy = new Set(playing.flatMap((g) => [...g.a, ...g.b]));
  const used = new Set(playing.map((g) => g.court));
  const free = [];
  for (let c = 1; c <= match.courts; c++) if (!used.has(c)) free.push(c);
  for (const g of games.slice().sort((x, y) => x.no - y.no)) {
    if (!free.length) break;
    if (g.status !== "pending") continue;
    const ps = [...g.a, ...g.b];
    if (ps.some((u) => busy.has(u))) continue;
    g.status = "playing";
    g.court = free.shift();
    g.startedAt = now;
    ps.forEach((u) => busy.add(u));
  }
  return match;
}

// 賽程品質：搭檔重複最重要，其次是對手重複
function scheduleCost(games) {
  const partner = new Map();
  const opp = new Map();
  let cost = 0;
  const bump = (m, key, w) => { const n = (m.get(key) || 0) + 1; m.set(key, n); if (n > 1) cost += w * (n - 1); };
  for (const g of games) {
    for (const t of [g.a, g.b]) if (t.length === 2) bump(partner, pairKey(t[0], t[1]), 10);
    for (const x of g.a) for (const y of g.b) bump(opp, pairKey(x, y), 1);
  }
  return cost;
}

// 多排幾次取最好的一組（每次都有隨機性）
function bestSchedule(args, tries = 40) {
  let best = null;
  for (let i = 0; i < tries; i++) {
    const games = buildSchedule(args);
    let cost = scheduleCost([...args.existing, ...games]);
    // 安全檢查：每人場數差超過 1 的結果幾乎不採用
    const cnt = new Map(args.players.map((u) => [u, 0]));
    for (const g of [...args.existing, ...games]) for (const u of [...g.a, ...g.b]) if (cnt.has(u)) cnt.set(u, cnt.get(u) + 1);
    const vals = [...cnt.values()].map((v) => Math.min(v, args.perPlayer));
    if (Math.max(...vals) - Math.min(...vals) > 1) cost += 1e6;
    if (!best || cost < best.cost) best = { games, cost };
    if (cost === 0) break;
  }
  return best.games;
}

// 換人或改設定：保留已開打／打完／作廢的場次，只重排待打的
function regenerate(match, rand) {
  const kept = match.games.filter((g) => g.status !== "pending");
  const active = match.players.filter((p) => !p.out).map((p) => p.uid);
  const fresh = bestSchedule({ players: active, perPlayer: match.perPlayer, format: match.format, existing: kept, courts: match.courts, rand: rand || Math.random });
  match.games = [...kept, ...fresh];
  return match;
}

// ---------- 輸入檢查 ----------
function intIn(v, [lo, hi], label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new AppError("invalid", `${label}需為 ${lo}–${hi} 的整數`);
  return n;
}

// 出賽名單：報名名單裡的人、從群組成員挑的人用 uid，另外加的人只給名字
// members：這次從群組成員挑選、已在 applyMatchOp 驗證過的 uid → 名字
function resolvePlayers(ev, list, prev = [], members = new Map()) {
  if (!Array.isArray(list)) throw new AppError("invalid", "請選擇參加人員");
  const byUid = new Map((ev.entries || []).map((e) => [e.uid, e.name]));
  for (const p of prev) if (!byUid.has(p.uid)) byUid.set(p.uid, p.name);
  for (const [u, n] of members) if (!byUid.has(u)) byUid.set(u, n);
  const out = [];
  const seen = new Set();
  for (const item of list.slice(0, LIMITS.players + 5)) {
    let uid = item && item.uid ? String(item.uid) : "";
    let name = "";
    if (uid) {
      if (!byUid.has(uid)) throw new AppError("invalid", "名單裡有不在這場揪團的人，請重新整理");
      name = byUid.get(uid);
    } else {
      name = String((item && item.name) || "").trim().slice(0, 30);
      if (!name) continue;
      uid = `manual_${shortId()}${shortId()}`;
    }
    if (seen.has(uid)) continue;
    seen.add(uid);
    out.push({ uid, name, ...(uid.startsWith("manual_") ? { manual: true } : {}) });
  }
  if (out.length > LIMITS.players) throw new AppError("invalid", `參加人數最多 ${LIMITS.players} 人`);
  return out;
}

function checkPlayable(match) {
  const need = TEAM[match.format] * 2;
  const active = match.players.filter((p) => !p.out).length;
  if (active < need) throw new AppError("invalid", `${FORMAT_LABEL[match.format]}至少需要 ${need} 位參加者`);
}

function parseScore(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > LIMITS.score) throw new AppError("invalid", `比分需為 0–${LIMITS.score} 的整數`);
  return n;
}

const findGame = (match, gameId) => {
  const g = match.games.find((x) => x.id === String(gameId));
  if (!g) throw new AppError("not_found", "找不到這場比賽，請重新整理");
  return g;
};

/**
 * 對比賽做一個操作（純函式，回傳新的 match 或 null = 刪除）。
 * ctx: { ev, uid, canManage, now, rand }
 */
function reduce(match, op, data, ctx) {
  const { ev, uid, canManage, now = Date.now(), rand, members } = ctx;
  const needManage = () => { if (!canManage) throw new AppError("forbidden", "只有能管理這場揪團的人可以操作"); };
  const needMatch = () => { if (!match) throw new AppError("not_found", "這場揪團還沒有開啟比賽"); };

  switch (op) {
    case "setup": {
      needManage();
      if (match && match.status !== "setup") throw new AppError("invalid", "比賽已經開始，要重新設定請先刪除比賽");
      const format = data.format === "singles" ? "singles" : "doubles";
      const m = {
        format,
        courts: intIn(data.courts, LIMITS.courts, "同時進行場數"),
        perPlayer: intIn(data.perPlayer, LIMITS.perPlayer, "每人場數"),
        players: resolvePlayers(ev, data.players, match ? match.players : [], members),
        games: [],
        status: "setup",
        createdBy: match ? match.createdBy : uid,
        createdAt: match ? match.createdAt : now,
        updatedAt: now,
      };
      checkPlayable(m);
      regenerate(m, rand);
      if (!m.games.length) throw new AppError("invalid", "排不出任何場次，請增加每人場數");
      return m;
    }
    case "shuffle": {
      needManage(); needMatch();
      if (match.status !== "setup") throw new AppError("invalid", "比賽已經開始，不能重新排");
      regenerate(match, rand);
      match.updatedAt = now;
      return match;
    }
    case "start": {
      needManage(); needMatch();
      if (match.status !== "setup") throw new AppError("invalid", "比賽已經開始了");
      match.status = "running";
      match.startedAt = now;
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "update": {
      // 比賽中換人、改同時場數或每人場數：只重排待打場次
      needManage(); needMatch();
      if (match.status === "ended") throw new AppError("invalid", "比賽已結束");
      const list = resolvePlayers(ev, data.players, match.players, members);
      const keep = new Set(list.map((p) => p.uid));
      const merged = list.slice();
      for (const p of match.players) if (!keep.has(p.uid)) merged.push({ ...p, out: true });
      for (const p of merged) if (keep.has(p.uid)) delete p.out;
      match.players = merged;
      if (data.courts != null) match.courts = intIn(data.courts, LIMITS.courts, "同時進行場數");
      if (data.perPlayer != null) match.perPlayer = intIn(data.perPlayer, LIMITS.perPlayer, "每人場數");
      if (data.format && match.status === "setup") match.format = data.format === "singles" ? "singles" : "doubles";
      checkPlayable(match);
      regenerate(match, rand);
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "score": {
      needMatch();
      const g = findGame(match, data.gameId);
      const inGame = [...g.a, ...g.b].includes(uid);
      if (g.status === "playing") {
        if (!inGame && !canManage) throw new AppError("forbidden", "只有這場的參賽者或管理者可以輸入比分");
        if (match.status !== "running") throw new AppError("invalid", "比賽沒有在進行中");
      } else if (g.status === "done" || g.status === "void") {
        if (!canManage) throw new AppError("forbidden", "比分已確認，要修改請找管理者");
      } else {
        throw new AppError("invalid", "這場還沒開打");
      }
      const sa = parseScore(data.scoreA);
      const sb = parseScore(data.scoreB);
      if (sa === sb) throw new AppError("invalid", "比分不能平手");
      const wasPlaying = g.status === "playing";
      Object.assign(g, { status: "done", sa, sb, by: uid, finishedAt: g.finishedAt || now });
      if (wasPlaying) g.finishedAt = now;
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "lineup": {
      // 單場換人：從勾選參賽（沒有被換下）的人裡指定上場的人；不重排其他場次
      needManage(); needMatch();
      const g = findGame(match, data.gameId);
      const size = TEAM[match.format];
      const active = new Set(match.players.filter((p) => !p.out).map((p) => p.uid));
      const clean = (t) => (Array.isArray(t) ? t.map(String) : []);
      const a = clean(data.a);
      const b = clean(data.b);
      if (a.length !== size || b.length !== size) throw new AppError("invalid", `${FORMAT_LABEL[match.format]}每隊需要 ${size} 人`);
      const all = [...a, ...b];
      if (new Set(all).size !== all.length) throw new AppError("invalid", "同一個人不能在同一場出現兩次");
      const keepOld = new Set([...g.a, ...g.b]); // 已經在這場的人（即使後來被換下）可以保留
      for (const u of all) if (!active.has(u) && !keepOld.has(u)) throw new AppError("invalid", "只能指定有勾選參賽的人");
      // 不檢查是否正在其他場地比賽（2026-12-16 依需求拿掉），調整過程中允許同一人暫時出現在兩個場地
      g.a = a;
      g.b = b;
      g.lineupBy = uid;
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "void": {
      needManage(); needMatch();
      const g = findGame(match, data.gameId);
      if (g.status !== "playing" && g.status !== "done") throw new AppError("invalid", "只有進行中或已完成的場次可以作廢");
      g.status = "void";
      g.voidedBy = uid;
      g.finishedAt = g.finishedAt || now;
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "end": {
      needManage(); needMatch();
      if (match.status !== "running") throw new AppError("invalid", "比賽沒有在進行中");
      for (const g of match.games) if (g.status === "playing") { g.status = "pending"; delete g.court; delete g.startedAt; }
      match.status = "ended";
      match.endedAt = now;
      match.updatedAt = now;
      return match;
    }
    case "resume": {
      needManage(); needMatch();
      if (match.status !== "ended") throw new AppError("invalid", "比賽沒有結束");
      match.status = "running";
      delete match.endedAt;
      match.updatedAt = now;
      return assignCourts(match, now);
    }
    case "delete": {
      needManage(); needMatch();
      return null;
    }
    default:
      throw new AppError("invalid", "未知的操作");
  }
}

// 群組成員（沒被封鎖）才能被挑進名單；回傳 uid → 名字
async function memberNames(tx, group, uids) {
  const ok = uids.filter((u) => core.isPickableMember(group, u));
  if (ok.length !== uids.length) throw new AppError("invalid", "只能挑選這個群組的成員（被封鎖的人不能加入）");
  if (!ok.length) return new Map();
  const snaps = await tx.getAll(...ok.map((u) => db().doc(`users/${u}`)));
  return new Map(snaps.map((s, i) => [ok[i], (s.exists && s.data().displayName) || "LINE 用戶"]));
}

/** 讀取揪團、檢查權限並套用操作（transaction） */
async function applyMatchOp({ eventId, uid, op, data = {} }) {
  const ref = db().doc(`events/${String(eventId)}`);
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AppError("not_found", "找不到這場揪團");
    const ev = snap.data();
    const [user, group] = await Promise.all([core.getUser(uid), core.getGroup(ev.groupId)]);
    if (!core.isGroupMember(group, uid, user)) throw new AppError("forbidden", "你不在這個群組");
    const canManage = !!group && core.canManageEvent(group, ev, uid, user);
    // 出賽名單裡不在報名名單、也不在比賽裡的 uid：必須是群組成員（管理者從群組成員挑的人）
    let members = new Map();
    if ((op === "setup" || op === "update") && Array.isArray(data.players) && canManage) {
      const known = new Set([...(ev.entries || []).map((e) => e.uid), ...((ev.match && ev.match.players) || []).map((p) => p.uid)]);
      const picked = [...new Set(data.players.map((p) => (p && p.uid ? String(p.uid) : "")).filter((u) => u && !known.has(u)))];
      members = await memberNames(tx, group, picked);
    }
    const before = ev.match ? JSON.parse(JSON.stringify(ev.match)) : null;
    const after = reduce(before, op, data, { ev, uid, canManage, members });
    tx.update(ref, { match: after === null ? FieldValue.delete() : after });
    return { ev: { id: snap.id, ...ev }, match: after, canManage };
  });
}


// ---------- 報名名單替換 ----------
/**
 * 比賽裡把 oldUid 換成 newPlayer：進行中與未開始的場次改由新的人打，已完成／作廢的留給原本的人。
 * 原本的人有打過（已完成或作廢）就標記換下，沒打過就從名單移除。不重排其他場次。
 * 回傳改了幾場；比賽裡沒有這個人時回傳 0 且不改動。
 */
function replaceInMatch(match, oldUid, newPlayer, now = Date.now()) {
  if (!match || !(match.players || []).some((p) => p.uid === oldUid)) return 0;
  const existing = match.players.find((p) => p.uid === newPlayer.uid);
  if (existing && !existing.out) throw new AppError("invalid", `${existing.name} 已經在比賽名單裡，請改用比賽頁的「換人」`);
  let changed = 0;
  for (const g of match.games || []) {
    if (g.status !== "pending" && g.status !== "playing") continue;
    const sw = (t) => t.map((u) => (u === oldUid ? newPlayer.uid : u));
    if ([...g.a, ...g.b].includes(oldUid)) { g.a = sw(g.a); g.b = sw(g.b); changed++; }
  }
  const played = (match.games || []).some((g) => [...g.a, ...g.b].includes(oldUid));
  match.players = match.players.flatMap((p) => {
    if (p.uid === oldUid) return played ? [{ ...p, out: true }] : [];
    if (p.uid === newPlayer.uid) { const q = { ...p }; delete q.out; return [q]; }
    return [p];
  });
  if (!existing) match.players.push(newPlayer);
  match.updatedAt = now;
  return changed;
}

/**
 * 管理者把報名名單上的某人換成另一個人（群組成員 newUid，或手動輸入的 newName），位置不變。
 * 這場有比賽時一併換掉比賽裡進行中與未開始的場次。
 */
async function replaceEntry({ eventId, oldUid, newUid, newName, by, byName }) {
  const ref = db().doc(`events/${String(eventId)}`);
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new AppError("not-found", "找不到這場揪團");
    const ev = snap.data();
    const entries = [...(ev.entries || [])];
    const idx = entries.findIndex((e) => e.uid === oldUid);
    if (idx < 0) throw new AppError("not-registered", "這個人已經不在名單上，請重新整理");
    const old = entries[idx];
    let entry;
    if (newUid) {
      if (newUid === oldUid) throw new AppError("invalid", "換成的人和原本的人相同");
      if (entries.some((e) => e.uid === newUid)) throw new AppError("invalid", "這個人已經在報名名單上");
      const group = ev.groupId ? await core.getGroup(ev.groupId) : null;
      const names = await memberNames(tx, group, [newUid]);
      entry = { uid: newUid, name: names.get(newUid), at: Date.now(), addedBy: by };
    } else {
      const name = String(newName || "").trim().slice(0, 30);
      if (!name) throw new AppError("invalid", "請輸入名字或選擇群組成員");
      entry = { uid: `manual_${Date.now().toString(36)}${shortId().slice(0, 5)}`, name, at: Date.now(), manual: true, addedBy: by };
    }
    entries[idx] = entry;
    const patch = { entries, updatedAt: FieldValue.serverTimestamp() };
    // memberIds 只放真的 LINE 帳號
    const memberIds = new Set(ev.memberIds || []);
    memberIds.delete(oldUid);
    if (!entry.manual) memberIds.add(entry.uid);
    patch.memberIds = [...memberIds];
    let games = 0;
    if (ev.match) {
      const m = JSON.parse(JSON.stringify(ev.match));
      games = replaceInMatch(m, oldUid, { uid: entry.uid, name: entry.name, ...(entry.manual ? { manual: true } : {}) });
      if (games || m.players.length !== ev.match.players.length || m.players.some((p, i) => p.uid !== ev.match.players[i].uid)) patch.match = m;
    }
    tx.update(ref, patch);
    const log = {
      action: "replace",
      from: core.who(old.uid, old.name),
      target: core.who(entry.uid, entry.name),
      by: core.who(by, byName),
      position: core.positionOf(idx, ev.capacity),
      source: "web",
    };
    if (entry.manual) log.manual = true;
    if (games) log.games = games;
    core.logEntryChange(tx, ref, log);
    return { entry, games, position: log.position };
  });
}

// ---------- 排名 ----------
// 排名規則（2026-12-17 改版）：
//  1. 只算已完成（done）的場次；作廢、未打的不算
//  2. 至少要打到「當天打最多場的人」的一半場數（無條件進位）才列入排名；不足的人顯示戰績但沒有名次
//  3. 排序：勝率 → 平均分差（分差 ÷ 場數）→ 總得分；三項都一樣就同名次（2026-12-17 由「平均分差優先」改回「勝率優先」）
function standings(match) {
  const rows = new Map((match.players || []).map((p) => [p.uid, { uid: p.uid, name: p.name, manual: !!p.manual, out: !!p.out, played: 0, w: 0, l: 0, pf: 0, pa: 0 }]));
  for (const g of match.games || []) {
    if (g.status !== "done") continue;
    for (const [team, mine, theirs] of [[g.a, g.sa, g.sb], [g.b, g.sb, g.sa]]) {
      for (const u of team) {
        const r = rows.get(u);
        if (!r) continue;
        r.played += 1;
        r.pf += mine;
        r.pa += theirs;
        if (mine > theirs) r.w += 1; else r.l += 1;
      }
    }
  }
  const list = [...rows.values()].filter((r) => r.played > 0);
  const maxPlayed = list.reduce((m, r) => Math.max(m, r.played), 0);
  const minGames = Math.ceil(maxPlayed / 2);
  for (const r of list) {
    r.diff = r.pf - r.pa;
    r.rate = r.w / r.played;
    r.avg = r.diff / r.played;
    r.ranked = r.played >= minGames;
  }
  list.sort((x, y) => (y.ranked - x.ranked) || y.rate - x.rate || y.avg - x.avg || y.pf - x.pf || y.played - x.played);
  let prev = null;
  list.forEach((r, i) => {
    if (!r.ranked) { r.rank = null; return; }
    r.rank = prev && prev.avg === r.avg && prev.rate === r.rate && prev.pf === r.pf ? prev.rank : i + 1;
    prev = r;
  });
  list.minGames = minGames;
  return list;
}

// ---------- 顯示用 ----------
function nameMap(match) {
  return new Map((match.players || []).map((p) => [p.uid, p.name]));
}
function teamName(match, team, names = nameMap(match)) {
  return team.map((u) => names.get(u) || "?").join("/");
}

module.exports = { standings, TEAM, FORMAT_LABEL, LIMITS, buildSchedule, bestSchedule, scheduleCost, assignCourts, regenerate, reduce, applyMatchOp, teamName, nameMap, replaceInMatch, replaceEntry };
