import { firebaseConfig, LIFF_ID, REGION } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithCustomToken, signOut } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";
import {
  getFirestore, collection, doc, query, where, orderBy, limit, onSnapshot, getDocs, getDoc, Timestamp,
} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-functions.js";

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);
const fns = getFunctions(fbApp, REGION);
const call = (name, data) => httpsCallable(fns, name)(data).then((r) => {
  // 過去的揪團（14 天以前）不即時同步，修改後重新讀一次
  const id = data && (data.eventId || data.id);
  if (id && typeof refreshPastEvent === "function") refreshPastEvent(String(id));
  return r.data;
});

const DAY = 24 * 60 * 60 * 1000;
const WD = ["日", "一", "二", "三", "四", "五", "六"];
const VIEWS = ["home", "my", "help", "admin", "match"]; // 行事曆已併入「揪團」頁的分頁；match = 比賽頁（不在底部選單）

const S = {
  loggedIn: false,
  uid: null,
  me: null,
  events: [],
  users: [],
  view: "home",
  shellKey: "",
  calMonth: startOfMonth(new Date()),
  calSel: dayKey(Date.now()),
  adminTab: "members",
  manageSub: "up",
  oldEvents: {},         // 我的戰績：120 天以前的揪團（依群組，打開戰績頁時才讀一次）
  matchId: new URLSearchParams(location.search).get("e") || "", // 比賽頁：揪團 ID
  mFormOpen: false,      // 比賽頁：是否顯示設定表單
  mForm: null,           // 比賽頁：設定表單內容
  scoreOpen: "",         // 比賽頁：正在輸入比分的場次
  lineupOpen: "",        // 比賽頁：正在換人的場次
  lineupDraft: null,     // 比賽頁：換人編輯中的 { a: [], b: [] }       // 我管理的揪團：up 即將到來 / past 已結束
  homeTab: "list",       // 揪團頁分頁：list 近期揪團 / calendar 行事曆
  myTab: "joined",       // 我的頁分頁：joined 我的報名 / stats 我的戰績 / manage 我管理的揪團
  openEntries: new Set(),
  entryLogs: {},
  cands: {},             // 揪團 ID -> { loading, list, err }：可以挑選的群組成員
  pick: null,            // 我管理的揪團：挑人面板 { eventId, mode: "add" | "replace", oldUid, oldName }
  mPickOpen: false,      // 比賽設定：是否打開「從群組挑人」         // 我管理的揪團：揪團 ID -> { loading, logs, err }（報名異動紀錄）
  userQ: "",
  usersUnsub: null,
  groups: [],            // 看得到的群組
  selGroup: (() => { try { return localStorage.getItem("selGroup") || ""; } catch { return ""; } })(), // 目前選擇的群組
  dataMode: "",          // super = 讀全部；member = 只讀自己的群組
  unsubs: [],            // 資料監聽（切換模式時取消）
  eventsByGroup: {},     // 一般成員：每個群組各自的揪團（即時同步，只有近期）
  liveAll: [],           // 總管理員：近期揪團（即時同步）
  pastEvents: {},        // 14～120 天前的揪團：群組 ID（總管理員用 "__all"）→ 陣列或 "loading"，需要時才讀一次
  extraEvents: {},       // 單獨讀進來的揪團（例如從戰績點開很久以前的比賽）
  usersSub: false,
  showMyPast: false,     // 我的報名：是否已展開 14 天以前的「過去的揪團」       // 總管理員：是否已開始讀取全部用戶（只在管理頁需要時）
  eventUnsubs: {},
  memberGroup: "",       // 群組成員管理：目前選的群組
  showInactive: false,   // 群組成員管理：是否顯示 Bot 已離開的群組
  groupMembers: {},      // gid -> 成員清單
};

const $app = document.getElementById("app");
const $nav = document.getElementById("nav");
const $me = document.getElementById("me");

// 吉祥物（帽子小人）與匹克球拍圖示
const MASCOT = `<img class="mascot" src="player.png" alt="">`;
const PADDLE = `<img class="pb-ico" src="paddle.png" alt="">`;

// 深藍線條圖示（顏色跟著文字顏色）
const ICON_PATHS = {
  pin: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 1 1 13 0C18.5 15.4 12 21 12 21z"/><circle fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" cx="12" cy="10.5" r="2.3"/>`,
  calendar: `<rect fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 10h17M8 3v4M16 3v4"/>`,
  court: `<rect fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" x="3.5" y="5.5" width="17" height="13" rx="2"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 5.5v13M3.5 12h3M17.5 12h3"/>`,
  people: `<circle fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" cx="9" cy="8.5" r="3"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 19.5c0-3.2 2.5-5.5 5.5-5.5s5.5 2.3 5.5 5.5"/><circle fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" cx="16.5" cy="9" r="2.4"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M16 14.2c2.7.2 4.5 2.3 4.5 5.3"/>`,
  note: `<rect fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" x="5" y="3.5" width="14" height="17" rx="2.5"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M8.5 9h7M8.5 13h7M8.5 17h4"/>`,
  clock: `<circle fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" cx="12" cy="12.5" r="8"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 8.5v4.5l3 2"/>`,
  user: `<circle fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" cx="12" cy="8.5" r="3.8"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4.5 20.5c0-4 3.4-6.8 7.5-6.8s7.5 2.8 7.5 6.8"/>`,
  book: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 6.5C10 5 7 4.5 3.5 5v13.5c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5V20"/>`,
  tools: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.5-7.5zM4 4l5 5M3.5 7.5l2-2"/>`,
};
const ic = (name, size = 18) =>
  `<svg class="ic" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${ICON_PATHS[name]}</svg>`;

document.querySelector(".brand").innerHTML = `${MASCOT}<span>打球啦</span>`;

// ---------- 小工具 ----------
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function pad(n) { return String(n).padStart(2, "0"); }
function dayKey(ms) { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function fmtDate(ms) { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`; }
function fmtTime(ms) { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtRange(s, e) {
  return dayKey(s) === dayKey(e) ? `${fmtDate(s)} ${fmtTime(s)}–${fmtTime(e)}` : `${fmtDate(s)} ${fmtTime(s)}–${fmtDate(e)} ${fmtTime(e)}`;
}
function split(ev) { const en = ev.entries || []; return { main: en.slice(0, ev.capacity), wait: en.slice(ev.capacity) }; }
function myPos(ev) {
  const i = (ev.entries || []).findIndex((e) => e.uid === S.uid);
  if (i < 0) return null;
  return i < ev.capacity ? { type: "main", n: i + 1 } : { type: "wait", n: i - ev.capacity + 1 };
}
function statusText(m, w, cap) {
  if (m < cap) return `還缺 ${cap - m} 人，快來揪！`;
  if (w > 0) return `額滿囉，候補 ${w} 人排隊中`;
  return "額滿囉！剛剛好一場";
}
const isSuper = () => S.me?.role === "admin";
// 我在某群組的權限（群組管理員 = 全部權限）
function permsIn(g) {
  if (!g) return { admin: isSuper(), create: isSuper(), manage: isSuper(), block: isSuper() };
  const admin = isSuper() || (g.admins || []).includes(S.uid);
  const has = (f) => admin || (g[f] || []).includes(S.uid);
  return { admin, create: has("canCreate"), manage: has("canManage"), block: has("canBlock") };
}
const anyPerm = (p) => p.admin || p.create || p.manage || p.block;
const active = (list) => list.filter((g) => g.active !== false); // Bot 還在的群組
const groupsWith = (fn) => S.groups.filter((g) => fn(permsIn(g)));
const adminGroupsAll = () => groupsWith(anyPerm);                           // 有任何管理權限的群組
const adminGroups = () => active(adminGroupsAll());
const eventGroupsAll = () => groupsWith((p) => p.create || p.manage);      // 可以處理揪團的群組
const memberGroupsAll = () => groupsWith((p) => p.admin || p.block);       // 可以管成員的群組
// 能不能管理某場揪團：揪團管理權限，或自己開的團
function canManageEv(ev) {
  if (!ev.groupId) return isSuper();
  const p = permsIn(findGroup(ev.groupId));
  return p.manage || (p.create && ev.createdBy === S.uid);
}
const activeGroups = () => S.groups.filter((g) => g.active !== false);
const isAdmin = () => isSuper() || memberGroupsAll().length > 0; // 可以進入管理頁（人員／群組管理）
const findGroup = (gid) => S.groups.find((g) => g.id === gid);
const groupName = (gid) => findGroup(gid)?.name || "（未分組）";
const isBlockedIn = (gid) => (findGroup(gid)?.blocked || []).includes(S.uid);
// 只有一個群組時顯示全部；多個群組時依 Header 選單篩選
const visibleEvents = () => (S.selGroup === "all" || activeGroups().length < 2 ? S.events : S.events.filter((e) => e.groupId === S.selGroup));
const sortGroups = (list) => list.sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-Hant"));

let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2800);
}

// ---------- 導覽 ----------
function getView() {
  const p = new URLSearchParams(location.search);
  const v = p.get("view");
  if (v === "calendar" || p.get("tab") === "calendar") S.homeTab = "calendar"; // 相容舊字卡
  if (v === "calendar") return "home";
  if (v === "match" && !p.get("e")) return "home";
  return VIEWS.includes(v) ? v : "home";
}
// 切換頁內分頁時同步網址（重新整理後停在同一個分頁）
function setTabParam(tab) {
  const url = new URL(location.href);
  if (tab) url.searchParams.set("tab", tab); else url.searchParams.delete("tab");
  history.replaceState(null, "", url);
}
function go(v) {
  const url = new URL(location.href);
  url.searchParams.set("view", v);
  url.searchParams.delete("tab");
  if (v !== "match") url.searchParams.delete("e");
  if (v === "home" && S.homeTab === "calendar") url.searchParams.set("tab", "calendar");
  if (!S.loggedIn && v !== "help") {
    liff.login({ redirectUri: url.toString() });
    return;
  }
  S.view = v;
  history.replaceState(null, "", url);
  render();
  window.scrollTo(0, 0);
}
// 點 Header 頭像：顯示身分
$me.addEventListener("click", (e) => {
  if (!e.target.closest("[data-act=showRole]")) return;
  const r = ROLE_INFO[myRole()];
  toast(`${S.me?.displayName || ""}｜${r.label}${r.desc ? `：${r.desc}` : ""}`);
});

$nav.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-view]");
  if (a) go(a.dataset.view);
});

// ---------- 登入 ----------
// 從網址取得群組 ID：一般情況是 ?g=，保險起見也看 liff.state（LIFF 轉址還沒還原時）
function groupFromUrl() {
  const p = new URLSearchParams(location.search);
  if (p.get("g")) return p.get("g");
  const st = p.get("liff.state");
  if (st) {
    const q = st.includes("?") ? st.slice(st.indexOf("?") + 1) : st;
    return new URLSearchParams(q).get("g");
  }
  return null;
}
const PENDING_KEY = "pendingGroup";

async function main() {
  try {
    await liff.init({ liffId: LIFF_ID });
  } catch (e) {
    $app.innerHTML = `<div class="empty">LIFF 初始化失敗：${esc(e.message)}<br>請確認 config.js 的 LIFF_ID 是否正確</div>`;
    return;
  }
  S.view = getView();
  $nav.classList.remove("hidden");

  // 沒登入（通常是用一般瀏覽器開啟）：顯示歡迎頁，由使用者自己按登入
  // 先把群組 ID 記起來，登入轉址回來後就算網址參數不見了也能綁定
  const gBefore = groupFromUrl();
  if (gBefore) { try { localStorage.setItem(PENDING_KEY, gBefore); } catch {} }
  if (!liff.isLoggedIn()) {
    render();
    return;
  }

  try {
    await firebaseLogin();
  } catch (e) {
    if (e?.message === "redirecting") return;
    $app.innerHTML = `<div class="empty">登入失敗：${esc(e.message)}</div>`;
    return;
  }
  S.loggedIn = true;
  S.uid = auth.currentUser.uid;
  // 背景同步 LINE 名稱與頭像（不影響畫面載入）
  call("refreshProfile", { accessToken: liff.getAccessToken() }).catch((e) => console.warn("refreshProfile", e.message));

  // 從群組字卡點進來（網址帶 g=群組ID）：加入該群組並預設選它
  let linkG = groupFromUrl();
  if (!linkG) { try { linkG = localStorage.getItem(PENDING_KEY); } catch {} }
  if (linkG) {
    try {
      const r = await call("linkGroup", { groupId: linkG });
      S.selGroup = linkG;
      try { localStorage.setItem("selGroup", linkG); } catch {}
      if (r && r.joined) toast(`已加入「${r.name}」，可以看到這個群組的揪團了`);
    } catch (e) {
      console.warn("linkGroup failed", e);
      toast(`⚠️ 無法連結群組：${e.message}`);
    }
    try { localStorage.removeItem(PENDING_KEY); } catch {}
    const url = new URL(location.href);
    if (url.searchParams.has("g")) { url.searchParams.delete("g"); history.replaceState(null, "", url); }
  }

  onSnapshot(doc(db, "users", S.uid), (snap) => {
    S.me = snap.data() || null;
    renderWatermark();
    setupData();
    renderMe();
    render();
  });

  render();
}

const toEvent = (d) => {
  const x = d.data();
  return { id: d.id, ...x, start: x.startAt.toMillis(), end: x.endAt.toMillis() };
};
// 讀取量優化（2026-12-17）：開站只即時同步「還沒開打」和「最近 14 天」的揪團；
// 14～120 天前的揪團在看「過去的揪團」、行事曆、已結束、戰績、比賽頁時才讀一次（不即時同步）
const LIVE_DAYS = 14;
const liveTs = () => Timestamp.fromMillis(Date.now() - LIVE_DAYS * DAY);
const sinceTs = () => Timestamp.fromMillis(Date.now() - 120 * DAY);

// 依身分載入資料：總管理員讀全部；一般成員只讀自己所在群組
function setupData() {
  const mode = isSuper() ? "super" : "member";
  if (S.dataMode === mode) return;
  S.dataMode = mode;
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
  S.usersSub = false;
  Object.values(S.eventUnsubs).forEach((u) => u());
  S.eventUnsubs = {};
  S.eventsByGroup = {};
  S.liveAll = [];
  S.pastEvents = {};
  S.events = [];
  const onErr = (err) => toast(`讀取資料失敗：${err.message}`);

  if (mode === "super") {
    S.unsubs.push(onSnapshot(collection(db, "groups"), (snap) => {
      S.groups = sortGroups(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      S.groupsLoaded = true;
      renderMe();
      render();
    }, onErr));
    S.unsubs.push(onSnapshot(
      query(collection(db, "events"), where("startAt", ">=", liveTs()), orderBy("startAt"), limit(1000)),
      (snap) => { S.liveAll = snap.docs.map(toEvent); mergeEvents(); }, onErr));
    // 全部用戶名單只有「管理 → 總管理員／截圖查詢」用得到，打開那兩頁時才讀（ensureUsers）
    return;
  }

  // 一般成員 / 群組管理員
  S.unsubs.push(onSnapshot(
    query(collection(db, "groups"), where("members", "array-contains", S.uid)),
    (snap) => {
      S.groups = sortGroups(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      S.groupsLoaded = true;
      const ids = new Set(S.groups.map((g) => g.id));
      // 新群組 → 開始監聽它的揪團；離開的群組 → 停止
      for (const gid of ids) {
        if (S.eventUnsubs[gid]) continue;
        S.eventUnsubs[gid] = onSnapshot(
          query(collection(db, "events"), where("groupId", "==", gid), where("startAt", ">=", liveTs()), orderBy("startAt"), limit(300)),
          (s) => { S.eventsByGroup[gid] = s.docs.map(toEvent); mergeEvents(); },
          onErr);
      }
      for (const gid of Object.keys(S.eventUnsubs)) {
        if (!ids.has(gid)) { S.eventUnsubs[gid](); delete S.eventUnsubs[gid]; delete S.eventsByGroup[gid]; delete S.pastEvents[gid]; }
      }
      if (needsPast()) ensurePast(); // 新加入的群組也補讀過去的揪團
      if (S.selGroup && S.selGroup !== "all" && !ids.has(S.selGroup)) S.selGroup = "";
      mergeEvents();
      renderMe();
    }, onErr));
}

// 合併：即時同步的近期揪團優先，再加上需要時才讀的過去揪團
function mergeEvents() {
  const byId = new Map();
  const add = (list) => { for (const e of list) if (!byId.has(e.id)) byId.set(e.id, e); };
  add(S.dataMode === "super" ? S.liveAll : Object.values(S.eventsByGroup).flat());
  for (const v of Object.values(S.pastEvents)) if (Array.isArray(v)) add(v);
  add(Object.values(S.extraEvents));
  S.events = [...byId.values()].sort((a, b) => a.start - b.start);
  render();
}

// ---------- 需要時才讀的資料 ----------
// 哪些畫面需要 14 天以前的揪團
function needsPast() {
  if (!S.loggedIn || !S.me) return false;
  if (S.view === "my") {
    if (S.myTab === "stats") return true;                                   // 戰績
    if (S.myTab === "manage") return S.manageSub === "past";                // 已結束
    return S.showMyPast;                                                    // 按了「顯示更早的揪團」
  }
  if (S.view === "home" && S.homeTab === "calendar") return true;   // 行事曆往前翻
  if (S.view === "match") return true;                              // 很久以前的比賽
  return false;
}
const pastLoading = () => Object.values(S.pastEvents).some((v) => v === "loading");
const pastLoaded = () => Object.keys(S.pastEvents).length > 0 && !pastLoading();

// 讀 14～120 天前的揪團（每個群組讀一次，之後這次開站都記得）
function ensurePast() {
  const keys = S.dataMode === "super" ? ["__all"] : S.groups.map((g) => g.id);
  for (const k of keys) {
    if (S.pastEvents[k]) continue;
    S.pastEvents[k] = "loading";
    const cond = k === "__all" ? [] : [where("groupId", "==", k)];
    getDocs(query(collection(db, "events"), ...cond, where("startAt", ">=", sinceTs()), where("startAt", "<", liveTs()), orderBy("startAt"), limit(1000)))
      .then((snap) => { S.pastEvents[k] = snap.docs.map(toEvent); })
      .catch((err) => { console.warn("load past events", k, err); S.pastEvents[k] = []; })
      .finally(mergeEvents);
  }
}

// 單獨讀一場揪團（比賽頁找不到時，例如很久以前的比賽）
async function ensureEvent(id) {
  if (!id || S.extraEvents[id] !== undefined || S.events.some((e) => e.id === id)) return;
  S.extraEvents[id] = null;
  try {
    const snap = await getDoc(doc(db, "events", id));
    if (snap.exists()) S.extraEvents[id] = toEvent(snap); else delete S.extraEvents[id];
  } catch (err) {
    console.warn("load event", id, err);
    delete S.extraEvents[id];
  }
  mergeEvents();
}

// 過去的揪團不即時同步：管理者修改它之後，重新讀那一場
function isLiveEvent(id) {
  const live = S.dataMode === "super" ? S.liveAll : Object.values(S.eventsByGroup).flat();
  return live.some((e) => e.id === id);
}
async function refreshPastEvent(id) {
  if (!id || isLiveEvent(id)) return;
  const inCache = Object.values(S.pastEvents).some((v) => Array.isArray(v) && v.some((e) => e.id === id))
    || Object.values(S.oldEvents).some((v) => Array.isArray(v) && v.some((e) => e.id === id))
    || S.extraEvents[id];
  if (!inCache) return;
  let fresh = null;
  try {
    const snap = await getDoc(doc(db, "events", id));
    fresh = snap.exists() ? toEvent(snap) : null;
  } catch (err) { console.warn("refresh event", id, err); return; }
  const swap = (list) => {
    if (!Array.isArray(list)) return list;
    const i = list.findIndex((e) => e.id === id);
    if (i < 0) return list;
    const out = list.slice();
    if (fresh) out[i] = fresh; else out.splice(i, 1);
    return out;
  };
  for (const k of Object.keys(S.pastEvents)) S.pastEvents[k] = swap(S.pastEvents[k]);
  for (const k of Object.keys(S.oldEvents)) S.oldEvents[k] = swap(S.oldEvents[k]);
  if (S.extraEvents[id]) { if (fresh) S.extraEvents[id] = fresh; else delete S.extraEvents[id]; }
  mergeEvents();
}

// 總管理員的全部用戶名單：打開「管理 → 總管理員／截圖查詢」時才開始讀
function ensureUsers() {
  if (S.usersSub || !isSuper()) return;
  S.usersSub = true;
  S.unsubs.push(onSnapshot(collection(db, "users"), (snap) => {
    S.users = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    S.usersLoaded = true;
    render();
  }, (err) => toast(`讀取用戶失敗：${err.message}`)));
}

async function firebaseLogin() {
  const sub = liff.getDecodedIDToken()?.sub;
  const current = await new Promise((res) => {
    const un = onAuthStateChanged(auth, (u) => { un(); res(u); });
  });
  if (current && current.uid === sub) return;
  if (current) await signOut(auth);

  try {
    const { token } = await call("lineLogin", { idToken: liff.getIDToken(), accessToken: liff.getAccessToken() });
    await signInWithCustomToken(auth, token);
    try { sessionStorage.removeItem("relogin"); } catch {}
  } catch (e) {
    // LIFF 的 ID Token 過期時，重新登入一次
    let tried = false;
    try { tried = sessionStorage.getItem("relogin") === "1"; sessionStorage.setItem("relogin", "1"); } catch {}
    if (e.code === "functions/unauthenticated" && !tried) {
      liff.logout();
      liff.login({ redirectUri: location.href });
      throw new Error("redirecting");
    }
    throw e;
  }
}

// 身分用頭像外框表示（Header 空間小，不再顯示文字標籤）
const ROLE_INFO = {
  super: { label: "總管理員", desc: "可以管理所有群組" },
  admin: { label: "群組管理員", desc: "可以管理群組成員與權限" },
  perm: { label: "有管理權限", desc: "可以開團、管理揪團或封鎖成員" },
  member: { label: "一般成員", desc: "" },
};
function myRole() {
  if (isSuper()) return "super";
  if (groupsWith((p) => p.admin).length) return "admin";
  if (isAdmin() || eventGroupsAll().length) return "perm";
  return "member";
}
// ---------- 截圖浮水印 ----------
// 整頁鋪一層很淡、但字很大很粗的帳號代碼：肉眼幾乎看不到，壓縮後仍讀得到。
// 不放名字；不擋點擊（pointer-events: none）。
const WM_ALPHA = 0.015; // 濃度：1.5%（實測：縮到 540px、JPEG 品質 40 仍可還原）
function renderWatermark() {
  const code = S.me && S.me.wm;
  let el = document.getElementById("wm");
  if (!code) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "wm";
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
  }
  if (el.dataset.code === code) return;
  el.dataset.code = code;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="190" viewBox="0 0 300 190">
    <g fill="#293A4C" fill-opacity="${WM_ALPHA}" font-family="Arial Black, Arial, Helvetica, sans-serif" font-weight="900" font-size="58" letter-spacing="4">
      <text x="18" y="78" transform="rotate(-16 150 95)">${code}</text>
      <text x="168" y="172" transform="rotate(-16 150 95)">${code}</text>
    </g></svg>`;
  el.style.backgroundImage = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

function renderMe() {
  if (!S.me) { $me.innerHTML = ""; return; }
  const role = myRole();
  const name = S.me.displayName || "";
  const face = S.me.pictureUrl ? `<img src="${esc(S.me.pictureUrl)}" alt="">` : `<span class="face">${esc(name.slice(0, 1) || "?")}</span>`;
  $me.innerHTML = `<span class="me-name-top">${esc(name)}</span>
    <button class="avatar role-${role}" data-act="showRole" title="${ROLE_INFO[role].label}" aria-label="身分：${ROLE_INFO[role].label}">${face}${role === "super" ? `<i class="crown">★</i>` : ""}</button>`;
  document.querySelector(".admin-only").classList.toggle("hidden", !isAdmin());
}

// ---------- 畫面 ----------
function render() {
  if (S.view === "admin" && S.loggedIn && S.me && S.groupsLoaded && !isAdmin()) S.view = "home";
  // 需要時才讀的資料
  if (S.groupsLoaded && needsPast()) ensurePast();
  if (S.view === "match" && S.groupsLoaded && !pastLoading()) ensureEvent(S.matchId);
  if (S.view === "admin" && (S.adminTab === "users" || S.adminTab === "trace")) ensureUsers();
  const navView = S.view === "match" ? S.matchFrom || "my" : S.view; // 比賽頁沿用來源頁的底部選單
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === navView));
  renderGroupSel();

  // 沒登入時，除了教學頁以外都顯示歡迎頁
  const view = !S.loggedIn && S.view !== "help" ? "landing" : S.view;
  const canManage = eventGroupsAll().length > 0;
  const myTab = S.myTab === "manage" && !canManage ? "joined" : S.myTab; // 權限還沒載入時先顯示我的報名，但保留選擇
  const key = view === "admin" ? `admin:${S.adminTab}:${isSuper() ? 1 : 0}`
    : view === "home" ? `home:${S.homeTab}`
    : view === "my" ? `my:${myTab}:${canManage ? 1 : 0}`
    : view === "match" ? `match:${S.matchId}`
    : view;
  if (S.shellKey !== key) {
    S.shellKey = key;
    SHELL[view]();
  }
  UPDATE[view]?.();
}

// Google 日曆新增活動連結（時間用 UTC，Google 會依使用者時區顯示）
function gcalUrl(ev) {
  const t = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const details = [
    ev.courts ? `場地：${ev.courts}` : "",
    ev.note ? `備註：${ev.note}` : "",
    ev.groupId ? `群組：${groupName(ev.groupId)}` : "",
    `報名狀態與名單：https://liff.line.me/${LIFF_ID}`,
  ].filter(Boolean).join("\n");
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: `🏓 ${ev.title || "匹克球揪團"}`,
    dates: `${t(ev.start)}/${t(ev.end)}`,
    location: ev.location || "",
    details,
  });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}

// 群組切換列（只有一個群組時不顯示）
function groupBar(list = activeGroups()) {
  if (list.length < 2) return "";
  const chip = (gid, label) => `<button class="small chip ${S.selGroup === gid ? "active" : ""}" data-act="selGroup" data-gid="${esc(gid)}">${esc(label)}</button>`;
  return `<div class="chips">${chip("all", "全部群組")}${list.map((g) => chip(g.id, g.name)).join("")}</div>`;
}
// （舊的群組切換列已改成 Header 的下拉選單）
function fillGroupBar() {}

// Header 的群組選單：在兩個以上群組時顯示（教學頁隱藏），預設「全部群組」
const $groupSel = document.getElementById("groupSel");
function renderGroupSel() {
  const groups = activeGroups();
  // 預設「全部群組」（網址帶的群組、上次選的群組優先）
  if (S.selGroup !== "all" && !groups.some((g) => g.id === S.selGroup)) S.selGroup = "all";
  const show = S.loggedIn && groups.length >= 2 && S.view !== "help";
  $groupSel.classList.toggle("hidden", !show);
  if (!show) return;
  const opts = `<option value="all">全部群組</option>`
    + groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("");
  if ($groupSel.dataset.opts !== opts) { $groupSel.innerHTML = opts; $groupSel.dataset.opts = opts; }
  $groupSel.value = S.selGroup;
}
$groupSel.addEventListener("change", () => {
  S.selGroup = $groupSel.value;
  try { localStorage.setItem("selGroup", S.selGroup); } catch {}
  render();
});

function eventCard(ev) {
  const { main, wait } = split(ev);
  const pos = myPos(ev);
  const now = Date.now();
  const canJoin = !pos && ev.status === "open" && ev.start > now && !isBlockedIn(ev.groupId);
  const canCancel = !!pos && ev.start > now;
  const maxDots = 24;
  const dots = Array.from({ length: Math.min(ev.capacity, maxDots) }, (_, i) => `<span class="dot ${i < main.length ? "on" : ""}"></span>`).join("")
    + (ev.capacity > maxDots ? `<span class="muted">+${ev.capacity - maxDots}</span>` : "");
  const mine = pos
    ? `<span class="mine ${pos.type === "wait" ? "wait" : ""}">${pos.type === "main" ? `你是正取第 ${pos.n} 位` : `你在候補第 ${pos.n} 位`}</span>`
    : "";
  const tag = ev.status !== "open" ? `<span class="badge">已截止報名</span>` : ev.start <= now ? `<span class="badge">已開始</span>` : "";

  return `
  <div class="card">
    <div class="card-head">
      <div class="head-row"><span class="ttl">${PADDLE}${esc(ev.title || "匹克球揪團")}</span>${tag}</div>
      <div class="card-group">${ic("people", 15)}${esc(groupName(ev.groupId))}</div>
    </div>
    <div class="card-body">
      <div class="row loc">${ic("pin", 20)}<b>${esc(ev.location)}</b></div>
      <div class="row">${ic("calendar")}<span>${fmtRange(ev.start, ev.end)}</span></div>
      ${ev.courts ? `<div class="row">${ic("court")}<span>場地：${esc(ev.courts)}</span></div>` : ""}
      <div class="dots">${dots}</div>
      <div class="row count">${ic("people", 20)}<b>${main.length}/${ev.capacity}</b><small>候補 ${wait.length}</small></div>
      <div class="status">${statusText(main.length, wait.length, ev.capacity)}</div>
      ${main.length ? `<div class="names">正取：${main.map((e) => esc(e.name)).join("、")}</div>` : ""}
      ${wait.length ? `<div class="names wait">候補：${wait.map((e) => esc(e.name)).join("、")}</div>` : ""}
      ${ev.note ? `<div class="row">${ic("note")}<span>${esc(ev.note)}</span></div>` : ""}
      ${ev.cancelLock24h ? `<div class="row lock">${ic("clock", 16)}<span>開打前 12 小時內不可取消正取</span></div>` : ""}
      ${mine ? `<div>${mine}</div>` : ""}
    </div>
    <div class="card-foot">
      <button data-act="cancel" data-id="${ev.id}" ${canCancel ? "" : "disabled"}>取消 -1</button>
      <button class="join" data-act="join" data-id="${ev.id}" ${canJoin ? "" : "disabled"}>報名 +1</button>
      ${pos && ev.end > now ? `<button class="gcal" data-act="gcal" data-id="${ev.id}">${ic("calendar", 16)}加入 Google 日曆</button>` : ""}
      ${ev.match && ev.match.status !== "setup" ? `<button class="gcal match-btn ${ev.match.status === "running" ? "live" : ""}" data-act="openMatch" data-id="${ev.id}">${ic("court", 16)}${ev.match.status === "running" ? "比賽進行中，看賽程／輸入比分" : "比賽結果"}</button>` : ""}
    </div>
  </div>`;
}

const SHELL = {
  landing() {
    $app.innerHTML = `
    <div class="landing">
      <div class="landing-hero">
        ${MASCOT}
        <h1>匹克球揪團</h1>
        <p class="muted">一起打球吧！看看最近有哪些場次可以報名</p>
      </div>
      <div class="panel">
        <b class="row">${ic("user")}這是社團內部頁面</b>
        <p class="muted">場次、場地與名單需要用 LINE 登入後才會顯示。</p>
        <button class="primary" style="width:100%" data-act="login">用 LINE 登入</button>
      </div>
      <div class="panel">
        <b class="row">${ic("people")}怎麼報名？</b>
        <p>點場次卡片的「報名 +1」就完成！<br>一人一位，朋友想來請他自己按。<br>額滿會自動排候補，有人取消就遞補你。</p>
        <button class="small" data-act="goHelp">看完整教學 →</button>
      </div>
      <p class="muted" style="text-align:center">尚未登入</p>
    </div>`;
  },
  home() {
    const tab = S.homeTab;
    const tabs = `<div class="tabs">
        <button data-act="homeTab" data-tab="list" class="${tab === "list" ? "active" : ""}">近期揪團</button>
        <button data-act="homeTab" data-tab="calendar" class="${tab === "calendar" ? "active" : ""}">行事曆</button>
      </div>`;
    $app.innerHTML = tabs + `<div id="blockedNote"></div>` + (tab === "list"
      ? `<div id="list" class="cards"></div>`
      : `
      <div class="cal-head">
        <button class="small" data-act="calPrev">‹ 上個月</button>
        <h2 id="calTitle" style="margin:0"></h2>
        <button class="small" data-act="calNext">下個月 ›</button>
      </div>
      <p class="muted cal-legend"><span id="calScope"></span>　<i class="lg reg"></i> 你已報名　<i class="lg"></i> 其他場次</p>
      <div id="calGrid" class="cal-grid"></div>
      <h3 id="calDayTitle"></h3>
      <div id="calList" class="cards"></div>`);
  },
  my() {
    const canManage = eventGroupsAll().length > 0;
    const tab = S.myTab === "manage" && !canManage ? "joined" : S.myTab;
    const tabs = `<div class="tabs">
        <button data-act="myTab" data-tab="joined" class="${tab === "joined" ? "active" : ""}">我的報名</button>
        <button data-act="myTab" data-tab="stats" class="${tab === "stats" ? "active" : ""}">我的戰績</button>
        ${canManage ? `<button data-act="myTab" data-tab="manage" class="${tab === "manage" ? "active" : ""}">我管理的揪團</button>` : ""}
      </div>`;
    $app.innerHTML = tabs + (tab === "joined"
      ? `<div id="myUp" class="cards"></div><h3>過去的揪團</h3><div id="myPast" class="list"></div>`
      : tab === "stats" ? `<div id="statsBox"></div>`
      : `${groupsWith((p) => p.create).length ? `<button class="primary" style="width:100%;margin-bottom:12px" data-act="newEvent">＋ 新增揪團</button>` : ""}
         <div id="formBox"></div>
         <div class="seg">
           <button data-act="manageSub" data-sub="up" class="${S.manageSub === "up" ? "active" : ""}">即將到來 <span id="upCount"></span></button>
           <button data-act="manageSub" data-sub="past" class="${S.manageSub === "past" ? "active" : ""}">已結束 <span id="pastCount"></span></button>
         </div>
         <div id="upList" class="list ${S.manageSub === "up" ? "" : "hidden"}"></div>
         <div id="pastList" class="list ${S.manageSub === "past" ? "" : "hidden"}"></div>
         <p id="pastHint" class="muted ${S.manageSub === "past" ? "" : "hidden"}" style="text-align:center">只顯示近 120 天內結束的揪團</p>`);
  },
  match() {
    $app.innerHTML = `<button class="small back" data-act="mBack">← 返回</button><div id="matchBox"></div>`;
  },
  help() {
    $app.innerHTML = `
    <div class="help">
      <h2 class="row">${ic("book", 22)}使用教學</h2>
      <div class="panel">
        <b>在 LINE 群組報名</b>
        <ol>
          <li>在群組輸入「<b>揪團</b>」，會出現近期的揪團字卡（顯示幾場由群組管理員設定，預設 5 場）</li>
          <li>左右滑動找到想打的那一場</li>
          <li>按「<b>報名 +1</b>」或「<b>取消 -1</b>」，Bot 會跳出確認視窗</li>
          <li>由<b>你本人</b>按「確定報名／確定取消」才會生效，別人按無效（一人一位，幫朋友報名請他自己按）</li>
          <li>完成後 Bot 會回覆結果和這場最新的字卡</li>
        </ol>
      </div>
      <div class="panel">
        <b class="row">${ic("people")}群組</b>
        <p>每個 LINE 群組的揪團分開管理，你只會看到自己所在群組的場次。</p>
        <p>在群組裡發言、按字卡，或從群組字卡點進網站，就會自動加入該群組。</p>
      </div>
      <div class="panel">
        <b class="row">${ic("clock")}已截止報名</b>
        <p>管理員關閉報名的場次，一般用戶無法自行報名，需要請管理員幫忙加入名單。</p>
      </div>
      <div class="panel">
        <b>正取與候補</b>
        <p>每場有人數上限，依報名先後排序。額滿後報名的人會列入<b>候補</b>。</p>
        <p>正取有人取消時，<b>候補第一位會自動遞補為正取</b>，不需要再操作。</p>
      </div>
      <div class="panel">
        <b>取消規則</b>
        <p>有標示「開打前 12 小時內不可取消正取」的場次，開打前 12 小時內無法自行取消正取，請聯繫管理員。</p>
        <p>候補的人隨時都可以取消。</p>
      </div>
      <div class="panel">
        <b class="row">${ic("note")}用指令開團（有開團權限的人）</b>
        <p>私訊「打球啦」傳送下面格式，Bot 會先回覆預覽，確認後才會開團；有多個群組時可以選要開在哪一群。在群組裡傳送則直接開在該群組。</p>
        <pre class="cmd">開團 週五夜打
-11/26（四）19:00-22:00
-140/人
-提供球跟球拍
-鼓山運動中心
-8人滿團</pre>
        <p class="muted">時間與人數會自動辨識；最後一行當作地點，其他行當作備註。也可以寫「地點：」「備註：」指定。</p>
      </div>
      <div class="panel">
        <b>網站功能</b>
        <p class="row">${PADDLE}<span><b>揪團</b>：上方可切換「近期揪團」和「行事曆」。</span></p>
        <p>・近期揪團：列出即將到來的場次，可以直接報名或取消。</p>
        <p>・行事曆：用月曆查看場次，橘點是你已報名的場次；同一天報名的場次時間重疊時會提醒你。</p>
        <p class="row">${ic("user")}<span><b>我的</b>：「我的報名」看自己報名的場次與正取／候補狀態；「我的戰績」看比賽紀錄。</span></p>
        <p class="row">${ic("tools")}<span><b>管理</b>：群組管理員管理群組成員與權限（有權限的人才看得到）。</span></p>
        <p><b>頭像外框代表身分</b>（點頭像可以查看）：</p>
        <div class="role-legend">
          <span><i class="avatar role-super"><span class="face">總</span><i class="crown">★</i></i>總管理員</span>
          <span><i class="avatar role-admin"><span class="face">群</span></i>群組管理員</span>
          <span><i class="avatar role-perm"><span class="face">權</span></i>有管理權限</span>
          <span><i class="avatar role-member"><span class="face">員</span></i>一般成員</span>
        </div>
      </div>
      <div class="panel">
        <b class="row">${ic("people")}切換群組</b>
        <p>你在兩個以上的群組時，畫面最上方「打球啦」右邊會出現群組選單。預設顯示「全部群組」，也可以只看某一個群組；「近期揪團」、「行事曆」和「我的」都會跟著選單顯示。</p>
      </div>
      <div class="panel">
        <b class="row">${ic("note")}我管理的揪團（有開團或揪團管理權限的人）</b>
        <p>到「<b>我的</b>」頁，上方切換到「<b>我管理的揪團</b>」，就可以：</p>
        <p>・新增揪團、編輯、複製到下週、刪除</p>
        <p>・查看名單：新增人員（輸入名字，或從群組成員挑人代替他報名）、「編輯」把某人換成別人（有比賽時，進行中與還沒打的場次一起換）、刪除人員，以及查看「異動紀錄」</p>
        <p>・關閉／開放報名</p>
        <p>・開啟「比賽模式」（見下方說明）</p>
        <p>列表分成「即將到來」和「已結束」兩個分頁，已結束的揪團保留近 120 天。</p>
        <p class="muted">有「開啟揪團」權限的人可以管理自己開的團；有「揪團管理」權限的人可以管理群組內所有揪團。</p>
      </div>
      <div class="panel">
        <b class="row">${ic("court")}比賽模式</b>
        <p><b>開比賽（主揪）</b></p>
        <ol>
          <li>「我的」→「我管理的揪團」→ 該場的「比賽模式」</li>
          <li>選擇單打／雙打、同時進行幾面場地、每人最多打幾場，勾選參加的人（預設是正取名單，也可以加入沒報名的人）</li>
          <li>按「排出對戰表」看預覽，不滿意可以「重新排」，確認後按「開始比賽」</li>
        </ol>
        <p class="muted">雙打會輪轉搭檔，盡量不和同一個人重複搭檔或對戰。人數除不盡時，部分人會少打 1 場。</p>
        <p><b>比賽中</b></p>
        <p>・場地不固定：任一場打完，就自動排上「參賽者都沒有在比賽中」的下一場</p>
        <p>・揪團卡片上會出現「比賽進行中」按鈕，大家都可以看賽程、自己的下一場</p>
        <p><b>在 LINE 查看</b>（群組或私訊都可以）</p>
        <p>・輸入「<b>參賽名單</b>」：賽制、參加的人，以及每個人已打／排定幾場</p>
        <p>・輸入「<b>賽程</b>」或「<b>對戰表</b>」：各場地正在打誰，以及接下來的 5 場</p>
        <p class="muted">會顯示比賽中和準備中的比賽；在群組只看這個群組，私訊會看你所有群組。</p>
        <p><b>輸入比分</b>（該場參賽者或主揪）</p>
        <p>・網站：比賽頁按「輸入比分」→ 填雙方分數 →「確認比分無誤」</p>
        <p>・LINE：在群組或私訊打球啦輸入「<b>比分</b>」→ 選場次 → 輸入「11-7」→ 按「確認比分無誤」</p>
        <p class="muted">在群組裡只會列出這個群組的場次；確認按鈕只有輸入的人本人按才有效。</p>
        <p class="muted">比分確認後就定案，不需要對手確認。有爭議請主揪修改比分，或把那一場「作廢」（作廢的場次不計入戰績，也不會自動重打）。</p>
        <p><b>主揪可以隨時</b></p>
        <p>・換人／修改設定：增減參賽的人，只重排還沒開打的場次，已打完的不變</p>
        <p>・單場「換人」：在某一場按「換人」，從勾選參賽的人裡指定誰上場（例如有人臨時休息），只改那一場，其他場次不變；正在其他場地比賽的人也可以換上（名字後面會標「比賽中」）；記錯人時已完成的場次也能修正</p>
        <p>・比賽名單可以「從群組成員挑人」，戰績會記在本人帳號；手動輸入名字的人戰績不會累積</p>
        <p>・結束比賽：還沒打的場次不列入計算（之後也能按「繼續比賽」）</p>
        <p>・刪除比賽：所有場次和比分一起刪除（戰績也會一起扣除），揪團本身不會刪除</p>
      </div>
      <div class="panel">
        <b class="row">${ic("people")}排名與戰績</b>
        <p><b>排名</b>：比賽頁會即時顯示目前排名，依序比較 <b>勝率 → 平均分差（每場平均贏幾分）→ 總得分</b>，三項都一樣就同名次。只計算已確認比分的場次，作廢和沒打的不算。</p>
        <p><b>最低場數</b>：至少要打到當天打最多的人的一半場數（例如最多的人打 6 場，就要打滿 3 場），才列入排名。場數不足的人（例如中途加入、臨時替補）一樣會顯示戰績，但沒有名次。</p>
        <p><b>我的戰績</b>：「我的」→「我的戰績」，依群組分開統計勝率、勝負、平均分差，以及每次比賽的名次（會跟著上方群組選單）。點一次比賽可以看當天完整結果。</p>
        <p class="muted">手動加入的名字（沒有 LINE 帳號）可以參加比賽、出現在當天排名，但不會有個人戰績。</p>
      </div>
      <div class="panel">
        <b class="row">${ic("note")}發布結果到群組</b>
        <p>主揪按「結束比賽」後，在 LINE 群組輸入「<b>發布結果</b>」，Bot 會貼出當天的「球敘總結」（排名）和「完成賽程」（每場比分，一張 8 場，往左滑看下一張）卡片。</p>
        <p>・預設發布最近一個有比賽的開打日，同一天有好幾場比賽會一起發布</p>
        <p>・以揪團的開打日期為準，打到過午夜也算開打那天</p>
        <p>・同一天還有比賽沒結束時，只發布已結束的；等它結束後可以再發布一次</p>
        <p>・要補發某一天：輸入「<b>發布結果 11/18</b>」</p>
      </div>
      ${S.loggedIn ? "" : `<button class="primary" style="width:100%" data-act="login">用 LINE 登入</button>`}
    </div>`;
  },
  admin() {
    // 管理頁只負責人員與群組；揪團管理已移到「我的」頁
    const tab = (S.adminTab === "users" || S.adminTab === "trace") && isSuper() ? S.adminTab : "members";
    $app.innerHTML = `
      <div class="tabs">
        <button data-act="tab" data-tab="members" class="${tab === "members" ? "active" : ""}">群組成員</button>
        ${isSuper() ? `<button data-act="tab" data-tab="users" class="${tab === "users" ? "active" : ""}">總管理員</button>
          <button data-act="tab" data-tab="trace" class="${tab === "trace" ? "active" : ""}">截圖查詢</button>` : ""}
      </div>
      ${tab === "trace" ? TRACE_SHELL : tab === "members"
        ? `<div class="panel form">
             <label>選擇群組<select id="memberGroup"></select></label>
             <label class="check" id="inactiveToggle"><input type="checkbox" id="showInactive" ${S.showInactive ? "checked" : ""}> 顯示 Bot 已離開的群組</label>
             <div id="groupInfo"></div>
           </div>
           <input id="memberQ" placeholder="搜尋成員名稱…" value="${esc(S.userQ)}" style="margin-bottom:12px">
           <div id="memberList" class="list"></div>`
        : `<p class="muted">總管理員可以管理所有群組、指定群組管理員。</p>
           <input id="userQ" placeholder="搜尋名稱…" value="${esc(S.userQ)}" style="margin-bottom:12px">
           <div id="userList" class="list"></div>`}`;
    for (const id of ["userQ", "memberQ"]) {
      const q = document.getElementById(id);
      if (q) q.addEventListener("input", () => { S.userQ = q.value; UPDATE.admin(); });
    }
    const sel = document.getElementById("memberGroup");
    if (sel) sel.addEventListener("change", () => { S.memberGroup = sel.value; loadMembers(true); });
    const chk = document.getElementById("showInactive");
    if (chk) chk.addEventListener("change", () => { S.showInactive = chk.checked; S.memberGroup = ""; UPDATE.admin(); });
  },
};

const UPDATE = {
  home() {
    if (S.homeTab === "calendar") { updateCalendar(); updateBlockedNote(); return; }
    const now = Date.now();
    const list = visibleEvents().filter((e) => e.start > now);
    updateBlockedNote();
    let empty = `${MASCOT}目前沒有即將到來的揪團<br><span class="muted">敲敲主揪，或等下一場開團吧！</span>`;
    if (S.me && !S.groups.length) {
      empty = `${MASCOT}你還沒有加入任何群組<br><span class="muted">在有「打球啦」的 LINE 群組裡輸入「揪團」，<br>或從群組的揪團字卡點進來，就會出現該群組的場次。</span>`;
    }
    document.getElementById("list").innerHTML = list.length ? list.map(eventCard).join("") : `<div class="empty">${empty}</div>`;
  },
  calendar() { updateCalendar(); }, // 舊名稱保留
  my() {
    if (S.myTab === "manage" && eventGroupsAll().length) { updateAdminEvents(); return; }
    if (S.myTab === "stats") { updateStats(); return; }
    const now = Date.now();
    const mine = visibleEvents().filter((e) => (e.entries || []).some((x) => x.uid === S.uid));
    const up = mine.filter((e) => e.end > now);
    const past = mine.filter((e) => e.end <= now).reverse();
    document.getElementById("myUp").innerHTML = up.length ? up.map(eventCard).join("") : `<div class="empty">${MASCOT}還沒有報名任何揪團</div>`;
    document.getElementById("myPast").innerHTML = past.length
      ? past.map((e) => {
          const p = myPos(e);
          return `<div class="item"><div class="top"><b>${esc(e.title || "匹克球揪團")}</b><span class="muted">${p?.type === "main" ? "正取" : "候補"}</span></div><div class="muted">${fmtRange(e.start, e.end)}｜${esc(e.location)}</div></div>`;
        }).join("")
      : `<div class="empty">${pastLoading() ? "讀取中…" : pastLoaded() ? "沒有紀錄" : "最近 14 天沒有紀錄"}</div>`;
    // 14 天以前的紀錄：按了才讀，省讀取量
    if (!pastLoaded() && !pastLoading()) {
      document.getElementById("myPast").insertAdjacentHTML("beforeend", `<button class="small" data-act="showMyPast" style="width:100%;margin-top:8px">顯示更早的揪團（近 120 天）</button>`);
    }
  },
  help() {},
  match() { updateMatch(); },
  admin() {
    if (!isAdmin()) return;
    if (S.adminTab === "trace" && isSuper()) { updateTrace(); return; }
    if (S.adminTab === "users" && isSuper()) updateAdminUsers();
    else updateAdminMembers();
  },
};

function updateBlockedNote() {
  const el = document.getElementById("blockedNote");
  if (!el) return;
  const blockedIn = S.groups.filter((g) => (g.blocked || []).includes(S.uid)).map((g) => g.name);
  el.innerHTML = blockedIn.length
    ? `<div class="panel" style="color:var(--red)">你已被「${esc(blockedIn.join("、"))}」的管理員停權，暫時無法在該群組報名。</div>` : "";
}

// 行事曆：跟著 Header 的群組選單顯示（預設「全部群組」）
function updateCalendar() {
    const m = S.calMonth;
    document.getElementById("calTitle").textContent = `${m.getFullYear()} 年 ${m.getMonth() + 1} 月`;
    const showAll = S.selGroup === "all" || activeGroups().length < 2;
    document.getElementById("calScope").textContent = showAll ? "顯示你所有群組的揪團" : `顯示「${groupName(S.selGroup)}」的揪團`;
    const byDay = {};
    for (const e of visibleEvents()) (byDay[dayKey(e.start)] ||= []).push(e);
    const isMine = (e) => (e.entries || []).some((x) => x.uid === S.uid);

    const first = new Date(m.getFullYear(), m.getMonth(), 1);
    const startDate = new Date(first);
    startDate.setDate(1 - first.getDay());
    const today = dayKey(Date.now());
    let html = WD.map((w) => `<div class="cal-wd">${w}</div>`).join("");
    for (let i = 0; i < 42; i++) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + i);
      const k = dayKey(d.getTime());
      const dayEvents = byDay[k] || [];
      const marks = dayEvents.slice(0, 3).map((e) => `<i class="${isMine(e) ? "reg" : ""}"></i>`).join("");
      const cls = ["cal-day", d.getMonth() !== m.getMonth() ? "other" : "", k === today ? "today" : "", k === S.calSel ? "sel" : "",
        dayEvents.some(isMine) ? "has-mine" : ""].join(" ");
      html += `<div class="${cls}" data-act="calDay" data-day="${k}">${d.getDate()}<div class="marks">${marks}</div></div>`;
    }
    document.getElementById("calGrid").innerHTML = html;

    const [y, mo, da] = S.calSel.split("-").map(Number);
    const sel = new Date(y, mo - 1, da);
    document.getElementById("calDayTitle").textContent = `${mo}/${da}（${WD[sel.getDay()]}）的揪團`;
    const list = byDay[S.calSel] || [];
    // 同一天你報名的揪團時間重疊時提醒
    const mine = list.filter(isMine);
    const clash = mine.some((a, i) => mine.some((b, j) => i < j && a.start < b.end && b.start < a.end));
    const warn = clash ? `<div class="panel" style="color:var(--red)">⚠️ 這天你報名的揪團時間有重疊，請確認是否都能參加。</div>` : "";
    document.getElementById("calList").innerHTML = warn + (list.length ? list.map(eventCard).join("") : `<div class="empty">這天沒有揪團</div>`);
}

// ---------- 管理後台：揪團 ----------
function updateAdminEvents() {
  const now = Date.now();
  const mine = active(eventGroupsAll());
  fillGroupBar(mine);
  const manageable = visibleEvents().filter(canManageEv);
  const up = manageable.filter((e) => e.end > now);
  const past = manageable.filter((e) => e.end <= now).reverse();
  const item = (e) => {
    const { main, wait } = split(e);
    const open = S.openEntries.has(e.id);
    const entries = (e.entries || []).map((x, i) => `
      <div class="entry"><span>${i < e.capacity ? `正取 ${i + 1}` : `候補 ${i - e.capacity + 1}`}｜${esc(x.name)}${x.manual ? ` <span class="muted">（管理員新增）</span>` : x.addedBy ? ` <span class="muted">（管理員代報）</span>` : ""}</span>
      <span class="entry-acts"><button class="small" data-act="pickReplace" data-id="${e.id}" data-uid="${esc(x.uid)}" data-name="${esc(x.name)}">編輯</button>
      <button class="small danger" data-act="removeEntry" data-id="${e.id}" data-uid="${esc(x.uid)}" data-name="${esc(x.name)}">刪除</button></span></div>`).join("");
    const isOpen = e.status === "open";
    const ended = e.end <= now;
    const badge = ended ? `<span class="badge closed">已結束</span>`
      : isOpen ? `<span class="badge open">報名中</span>` : `<span class="badge closed">已截止</span>`;
    return `
    <div class="item">
      ${mine.length > 1 || !e.groupId ? `<div class="muted row">${ic("people", 15)}${esc(groupName(e.groupId))}</div>` : ""}
      <div class="top"><b>${esc(e.title || "匹克球揪團")}</b>${badge}</div>
      <div class="muted">${fmtRange(e.start, e.end)}｜${esc(e.location)}${e.createdBy === S.uid ? "｜你開的團" : ""}</div>
      <div class="row">${ic("people", 16)}<span>正取 ${main.length}/${e.capacity}，候補 ${wait.length}${e.cancelLock24h ? "｜12 小時內不可取消" : ""}</span></div>
      <div class="acts">
        <button class="small" data-act="editEvent" data-id="${e.id}">編輯</button>
        ${permsIn(findGroup(e.groupId)).create ? `<button class="small" data-act="copyEvent" data-id="${e.id}">複製</button>` : ""}
        <button class="small" data-act="toggleEntries" data-id="${e.id}">${open ? "收起名單" : `名單 (${(e.entries || []).length})`}</button>
        <button class="small ${e.match?.status === "running" ? "primary" : ""}" data-act="openMatch" data-id="${e.id}">${e.match ? `比賽（${{ setup: "準備中", running: "進行中", ended: "已結束" }[e.match.status]}）` : "比賽模式"}</button>
        ${ended ? "" : `<button class="small ${isOpen ? "" : "primary"}" data-act="toggleStatus" data-id="${e.id}">${isOpen ? "關閉報名" : "開放報名"}</button>`}
        <button class="small danger" data-act="deleteEvent" data-id="${e.id}">刪除揪團</button>
      </div>
      ${open ? `<div>
        ${entries || `<div class="muted">還沒有人報名</div>`}
        <div style="display:flex;gap:6px;margin-top:8px">
          <input id="add-${e.id}" maxlength="30" placeholder="輸入名字新增報名者">
          <button class="small primary" data-act="addEntry" data-id="${e.id}" style="white-space:nowrap">＋ 新增</button>
        </div>
        <button class="small" data-act="pickAdd" data-id="${e.id}" style="margin-top:6px">${ic("people", 14)} 從群組成員挑人報名</button>
        ${S.pick?.eventId === e.id ? pickerHtml(e) : ""}
        <div class="acts" style="margin-top:8px">
          <button class="small" data-act="toggleLogs" data-id="${e.id}">${S.entryLogs[e.id] ? "收起異動紀錄" : "異動紀錄"}</button>
          ${S.entryLogs[e.id] ? `<button class="small" data-act="reloadLogs" data-id="${e.id}">重新整理</button>` : ""}
        </div>
        ${S.entryLogs[e.id] ? logsHtml(e) : ""}
      </div>` : ""}
    </div>`;
  };
  // 重新整理列表時，保留正在輸入的名字與游標
  const typed = {};
  document.querySelectorAll("input[id^='add-'], input[id^='pickq-']").forEach((i) => { if (i.value) typed[i.id] = i.value; });
  const focusId = document.activeElement?.id;

  document.getElementById("upList").innerHTML = up.length ? up.map(item).join("") : `<div class="empty">沒有即將到來的揪團</div>`;
  document.getElementById("pastList").innerHTML = past.length ? past.map(item).join("") + (pastLoading() ? `<p class="muted" style="text-align:center">讀取較早的揪團中…</p>` : "")
    : `<div class="empty">${pastLoading() ? "讀取中…" : "沒有紀錄"}</div>`;
  document.getElementById("upCount").textContent = up.length ? `(${up.length})` : "";
  document.getElementById("pastCount").textContent = past.length && pastLoaded() ? `(${past.length})` : "";

  for (const [k, v] of Object.entries(typed)) { const i = document.getElementById(k); if (i) i.value = v; }
  if (focusId?.startsWith("add-") || focusId?.startsWith("pickq-")) document.getElementById(focusId)?.focus();
  if (S.pick) refreshPickList();
}

// ---------- 從群組成員挑人 ----------
async function loadCands(eventId, force = false) {
  const c = S.cands[eventId];
  if (c && (c.loading || (c.list && !force))) return;
  S.cands[eventId] = { loading: true };
  try {
    const r = await call("adminListEventCandidates", { eventId });
    S.cands[eventId] = { list: r.members || [] };
  } catch (err) {
    S.cands[eventId] = { list: [], err: err.message };
  }
  if (S.pick) refreshPickList();
  if (S.mPickOpen) refreshMatchPickList();
}

// 依搜尋字串過濾成員；exclude：已在名單上的 uid
function filterCands(eventId, q, exclude) {
  const c = S.cands[eventId];
  if (!c || c.loading) return { html: `<div class="muted">讀取群組成員中…</div>`, n: 0 };
  if (c.err) return { html: `<div class="muted">⚠️ ${esc(c.err)}</div>`, n: 0 };
  const k = q.trim().toLowerCase();
  const list = c.list.filter((m) => !exclude.has(m.uid) && (!k || m.name.toLowerCase().includes(k)));
  return { list: list.slice(0, 40), n: list.length };
}

const memberBtn = (m, act, id) => `<button class="member" data-act="${act}" data-id="${id}" data-uid="${esc(m.uid)}" data-name="${esc(m.name)}">${m.pictureUrl ? `<img src="${esc(m.pictureUrl)}" alt="">` : ic("user", 18)}<span>${esc(m.name)}</span></button>`;

function pickListHtml(e) {
  const q = document.getElementById(`pickq-${e.id}`)?.value || "";
  const exclude = new Set((e.entries || []).map((x) => x.uid));
  const r = filterCands(e.id, q, exclude);
  if (!r.list) return r.html;
  const more = r.n > r.list.length ? `<div class="muted">還有 ${r.n - r.list.length} 位，請輸入名字搜尋</div>` : "";
  return (r.list.length ? r.list.map((m) => memberBtn(m, "pickMember", e.id)).join("") : `<div class="muted">${q ? "找不到符合的群組成員" : "沒有可以挑選的群組成員"}</div>`) + more;
}

function refreshPickList() {
  const e = S.events.find((x) => x.id === S.pick?.eventId);
  const box = e && document.getElementById(`picklist-${e.id}`);
  if (box) box.innerHTML = pickListHtml(e);
}

function pickerHtml(e) {
  const p = S.pick;
  const replace = p.mode === "replace";
  const matchNote = replace && e.match && e.match.players?.some((x) => x.uid === p.oldUid && !x.out)
    ? `<p class="muted" style="margin:0">這場有比賽：「${esc(p.oldName)}」進行中與還沒打的場次會改由新的人打，已打完的場次保留在原本的人名下。</p>` : "";
  return `
  <div class="picker">
    <b>${replace ? `把「${esc(p.oldName)}」換成…` : "從群組成員挑人報名"}</b>
    ${replace ? "" : `<p class="muted" style="margin:0">等於代替本人報名，他會在自己的「我的報名」看到這場，也可以自己取消。</p>`}
    ${matchNote}
    <input id="pickq-${e.id}" maxlength="30" placeholder="${replace ? "搜尋群組成員，或輸入名字" : "搜尋群組成員"}">
    <div class="members" id="picklist-${e.id}"></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      ${replace ? `<button class="small" data-act="pickManual" data-id="${e.id}">用輸入的名字取代（不綁帳號）</button>` : ""}
      <button class="small" data-act="pickClose">取消</button>
    </div>
  </div>`;
}

$app.addEventListener("input", (e) => {
  if (e.target.id?.startsWith("pickq-")) refreshPickList();
  if (e.target.id === "mPickQ") refreshMatchPickList();
});

async function doReplace(eventId, member, name, btn) {
  const p = S.pick;
  const ev = S.events.find((x) => x.id === eventId);
  const inMatch = ev?.match?.players?.some((x) => x.uid === p.oldUid && !x.out);
  const label = member ? member.name : name;
  if (!confirm(`把「${p.oldName}」換成「${label}」？${member ? "" : "\n（手動輸入的名字不會綁定 LINE 帳號）"}${inMatch ? "\n比賽中進行中與還沒打的場次也會一起換人。" : ""}`)) return;
  if (btn) btn.disabled = true;
  try {
    const r = await call("adminReplaceEntry", { eventId, uid: p.oldUid, ...(member ? { memberUid: member.uid } : { name }) });
    S.pick = null;
    toast(`已換成「${r.name}」${r.games ? `，比賽 ${r.games} 場一起換人` : ""}`);
    if (S.entryLogs[eventId]) loadLogs(eventId);
    updateAdminEvents();
  } catch (err) {
    toast(`⚠️ ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function doAddMember(eventId, member, btn) {
  if (!confirm(`幫「${member.name}」報名這場？\n他會在自己的「我的報名」看到，也可以自己取消。`)) return;
  if (btn) btn.disabled = true;
  try {
    const r = await call("adminAddEntry", { eventId, memberUid: member.uid });
    S.pick = null;
    toast(r.position.type === "main" ? `已幫「${r.name}」報名，正取第 ${r.position.n} 位` : `已幫「${r.name}」報名，候補第 ${r.position.n} 位`);
    if (S.entryLogs[eventId]) loadLogs(eventId);
    updateAdminEvents();
  } catch (err) {
    toast(`⚠️ ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------- 報名異動紀錄 ----------
async function loadLogs(eventId) {
  S.entryLogs[eventId] = { ...(S.entryLogs[eventId] || {}), loading: true, err: "" };
  updateAdminEvents();
  try {
    const r = await call("adminListEventLogs", { eventId });
    S.entryLogs[eventId] = { logs: r.logs || [] };
  } catch (err) {
    S.entryLogs[eventId] = { logs: [], err: err.message };
  }
  updateAdminEvents();
}

const posText = (p) => (p ? (p.type === "main" ? `正取第 ${p.n} 位` : `候補第 ${p.n} 位`) : "");

function logText(x) {
  const t = `「${esc(x.target?.name || "")}」`;
  const by = esc(x.by?.name || "管理員");
  const promoted = x.promoted ? `<br><span class="log-sub">→ ${esc(x.promoted.name)} 由候補遞補為正取</span>` : "";
  switch (x.action) {
    case "join": return `${t}報名，${posText(x.position)}`;
    case "cancel": return `${t}取消報名（原${posText(x.position)}）${promoted}`;
    case "add": return `${by} 新增${t}，${posText(x.position)}`;
    case "remove": return `${by} 刪除${t}（原${posText(x.position)}）${promoted}`;
    case "replace": return `${by} 把「${esc(x.from?.name || "")}」換成${t}（${posText(x.position)}）${x.games ? `<br><span class="log-sub">→ 比賽 ${x.games} 場一起換人</span>` : ""}`;
    case "capacity": return `${by} 把人數上限從 ${x.from} 改為 ${x.to}`;
    case "status": return `${by} ${x.to === "closed" ? "關閉報名" : "開放報名"}`;
    default: return esc(x.action);
  }
}

function logsHtml(e) {
  const st = S.entryLogs[e.id];
  if (st.loading && !st.logs) return `<div class="muted" style="padding:6px 0">讀取異動紀錄中…</div>`;
  if (st.err) return `<div class="muted" style="padding:6px 0">⚠️ ${esc(st.err)}</div>`;
  const logs = st.logs || [];
  const src = { line: "LINE", web: "網站" };
  const rows = logs.map((x) => ({ ts: x.ts, html: logText(x), tag: src[x.source] || "" }));
  // 紀錄功能上線前就在名單裡的人：用名單上的報名時間補上
  const logged = new Set(logs.filter((x) => x.action === "join" || x.action === "add" || x.action === "replace").map((x) => x.target?.uid));
  (e.entries || []).forEach((x, i) => {
    if (logged.has(x.uid) || !x.at) return;
    const who = x.manual ? `管理員新增「${esc(x.name)}」` : `「${esc(x.name)}」報名`;
    rows.push({ ts: x.at, html: `${who}（目前${posText({ type: i < e.capacity ? "main" : "wait", n: i < e.capacity ? i + 1 : i - e.capacity + 1 })}）`, tag: "上線前", old: true });
  });
  rows.sort((a, b) => b.ts - a.ts);
  const list = rows.map((r) => `
    <div class="log${r.old ? " old" : ""}">
      <span class="log-time">${fmtDate(r.ts)} ${fmtTime(r.ts)}</span>
      <span class="log-text">${r.html}</span>
      ${r.tag ? `<span class="log-tag">${r.tag}</span>` : ""}
    </div>`).join("");
  return `<div class="logs">
    ${list || `<div class="muted" style="padding:6px 0">還沒有異動紀錄</div>`}
    <div class="muted" style="margin-top:6px">紀錄功能上線前的取消、刪除無法查到；標示「上線前」的是依目前名單推算的報名時間。</div>
  </div>`;
}

async function addEntry(eventId, btn) {
  const input = document.getElementById(`add-${eventId}`);
  const name = input.value.trim();
  if (!name) { toast("請輸入名字"); return; }
  if (btn) btn.disabled = true;
  try {
    const r = await call("adminAddEntry", { eventId, name });
    input.value = "";
    if (S.entryLogs[eventId]) loadLogs(eventId);
    toast(r.position.type === "main" ? `已新增「${name}」，正取第 ${r.position.n} 位` : `已新增「${name}」，候補第 ${r.position.n} 位`);
  } catch (err) {
    toast(`⚠️ ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

$app.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.id?.startsWith("add-")) {
    e.preventDefault();
    addEntry(e.target.id.slice(4));
  }
});

function openForm(ev, { copy = false } = {}) {
  const box = document.getElementById("formBox");
  const base = ev || {};
  let start = base.start ?? (() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(19, 0, 0, 0); return d.getTime(); })();
  let end = base.end ?? start + 2 * 60 * 60 * 1000;
  if (copy) { start += 7 * DAY; end += 7 * DAY; }
  const id = copy ? "" : base.id || "";
  // 新增 / 複製：需要開團權限的群組；編輯：可開團或可管理的群組
  const groups = active(id ? eventGroupsAll() : groupsWith((p) => p.create));
  if (!groups.length) { toast("你沒有可以開團的群組"); return; }
  const defGroup = base.groupId || (S.selGroup !== "all" ? S.selGroup : groups[0].id);
  box.innerHTML = `
  <form id="evForm" class="panel form">
    <b>${id ? "編輯揪團" : copy ? "複製揪團（預設下週同一時間）" : "新增揪團"}</b>
    <input type="hidden" name="id" value="${esc(id)}">
    <label>群組 *<select name="groupId" required>
      ${groups.map((g) => `<option value="${esc(g.id)}" ${g.id === defGroup ? "selected" : ""}>${esc(g.name)}</option>`).join("")}
    </select></label>
    <label>標題（不填則為「匹克球揪團」）<input name="title" maxlength="40" value="${esc(base.title || "")}" placeholder="匹克球揪團"></label>
    <label>地點 *<input name="location" maxlength="60" required value="${esc(base.location || "")}" placeholder="鼓山運動中心"></label>
    <label>場地<input name="courts" maxlength="120" value="${esc(base.courts || "")}" placeholder="場02 18-19、場03 19-20"></label>
    <div class="row">
      <label>日期 *<input type="date" name="date" required value="${dayKey(start)}"></label>
      <label>開始 *<input type="time" name="st" required value="${fmtTime(start)}"></label>
      <label>結束 *<input type="time" name="et" required value="${fmtTime(end)}"></label>
    </div>
    <label>人數上限 *<input type="number" name="capacity" min="1" max="200" required value="${base.capacity || 8}"></label>
    <label>備註<input name="note" maxlength="200" value="${esc(base.note || "")}" placeholder="新手友善"></label>
    <label class="check"><input type="checkbox" name="cancelLock24h" ${base.cancelLock24h === false ? "" : "checked"}> 開打前 12 小時內不可取消正取</label>
    <label>狀態<select name="status">
      <option value="open" ${base.status !== "closed" ? "selected" : ""}>開放報名</option>
      <option value="closed" ${base.status === "closed" ? "selected" : ""}>關閉報名</option>
    </select></label>
    <div class="card-foot" style="padding:0">
      <button type="button" data-act="closeForm">取消</button>
      <button type="submit" class="primary">儲存</button>
    </div>
  </form>`;
  box.scrollIntoView({ behavior: "smooth" });
  document.getElementById("evForm").addEventListener("submit", saveForm);
}

async function saveForm(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const startAt = new Date(`${f.get("date")}T${f.get("st")}`).getTime();
  let endAt = new Date(`${f.get("date")}T${f.get("et")}`).getTime();
  if (endAt <= startAt) endAt += DAY; // 結束時間早於開始 → 視為隔天
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await call("adminSaveEvent", {
      id: f.get("id") || null,
      groupId: f.get("groupId"),
      title: f.get("title"),
      location: f.get("location"),
      courts: f.get("courts"),
      note: f.get("note"),
      capacity: Number(f.get("capacity")),
      cancelLock24h: f.get("cancelLock24h") === "on",
      status: f.get("status"),
      startAt,
      endAt,
    });
    toast("已儲存 ✅");
    document.getElementById("formBox").innerHTML = "";
  } catch (err) {
    toast(`儲存失敗：${err.message}`);
    btn.disabled = false;
  }
}

// ---------- 管理後台：用戶 ----------
function updateAdminUsers() {
  const q = S.userQ.trim().toLowerCase();
  const list = S.users
    .filter((u) => !q || (u.displayName || "").toLowerCase().includes(q))
    .sort((a, b) => (b.role === "admin") - (a.role === "admin") || (a.displayName || "").localeCompare(b.displayName || "", "zh-Hant"));
  if (!S.usersLoaded) { document.getElementById("userList").innerHTML = `<div class="empty">讀取中…</div>`; return; }
  document.getElementById("userList").innerHTML = list.length ? list.map((u) => {
    const self = u.id === S.uid;
    const seen = u.lastSeenAt?.toMillis ? `最近使用 ${fmtDate(u.lastSeenAt.toMillis())}` : "";
    return `
    <div class="item">
      <div class="user">
        ${u.pictureUrl ? `<img src="${esc(u.pictureUrl)}" alt="">` : `<div class="ph"></div>`}
        <div class="info"><b>${esc(u.displayName)}${self ? "（你）" : ""}</b><span class="muted">${seen}</span></div>
        ${u.role === "admin" ? `<span class="badge">總管理員</span>` : ""}
      </div>
      ${self ? "" : `<div class="acts">
        <select data-act="setRole" data-uid="${esc(u.id)}" style="width:auto">
          <option value="user" ${u.role !== "admin" ? "selected" : ""}>一般用戶</option>
          <option value="admin" ${u.role === "admin" ? "selected" : ""}>總管理員</option>
        </select>
      </div>`}
    </div>`;
  }).join("") : `<div class="empty">沒有符合的用戶</div>`;
}

// ---------- 管理後台：群組成員 ----------
async function loadMembers(force = false) {
  const gid = S.memberGroup;
  if (!gid || (S.groupMembers[gid] && !force)) { UPDATE.admin(); return; }
  if (!S.groupMembers[gid]) S.groupMembers[gid] = null; // 讀取中
  UPDATE.admin();
  try {
    const r = await call("adminListGroupMembers", { groupId: gid });
    S.groupMembers[gid] = r?.members || [];
  } catch (err) {
    toast(`⚠️ ${err.message}`);
    S.groupMembers[gid] = [];
  }
  UPDATE.admin();
}

function updateAdminMembers() {
  const all = memberGroupsAll();
  const inactiveCount = all.filter((g) => g.active === false).length;
  const groups = S.showInactive ? all : active(all);
  const sel = document.getElementById("memberGroup");
  const toggle = document.getElementById("inactiveToggle");
  toggle.classList.toggle("hidden", !inactiveCount);
  toggle.lastChild.textContent = ` 顯示 Bot 已離開的群組（${inactiveCount}）`;
  if (!groups.length) {
    sel.innerHTML = "";
    document.getElementById("groupInfo").innerHTML = "";
    document.getElementById("groupInfo").dataset.gid = "";
    document.getElementById("memberList").innerHTML = `<div class="empty">還沒有可以管理的群組<br><span class="muted">把「打球啦」邀請進 LINE 群組後就會出現在這裡</span></div>`;
    return;
  }
  if (!S.memberGroup || !groups.some((g) => g.id === S.memberGroup)) S.memberGroup = groups[0].id;
  const opts = groups.map((g) => `<option value="${esc(g.id)}" ${g.id === S.memberGroup ? "selected" : ""}>${esc(g.name)}${g.active === false ? "（Bot 已離開）" : ""}</option>`).join("");
  if (sel.innerHTML !== opts) sel.innerHTML = opts;

  const g = findGroup(S.memberGroup);
  const my = permsIn(g);
  const info = document.getElementById("groupInfo");
  const infoHtml = my.admin
    ? `<div style="display:flex;gap:6px"><input id="groupNameInput" maxlength="30" value="${esc(g?.name || "")}" placeholder="群組顯示名稱"><button type="button" class="small primary" data-act="renameGroup" style="white-space:nowrap">改名</button></div>
       <p class="muted">LINE 群組名稱：${esc(g?.lineName || "（無）")}｜成員 ${(g?.members || []).length} 人</p>
       <div style="display:flex;gap:6px;align-items:center">
         <label class="muted" style="white-space:nowrap" for="listLimitSel">群組輸入「揪團」顯示</label>
         <select id="listLimitSel" style="width:auto">${Array.from({ length: 10 }, (_, i) => i + 1).map((n) =>
           `<option value="${n}" ${n === (g?.listLimit || 5) ? "selected" : ""}>${n} 場</option>`).join("")}</select>
         <button type="button" class="small primary" data-act="saveListLimit" style="white-space:nowrap">儲存</button>
       </div>
       ${g?.active === false && isSuper() ? `<p class="muted">Bot 已離開這個群組。重新把 Bot 加回同一個群組會自動恢復；不需要的話可以刪除。</p>
       <button type="button" class="small danger" data-act="deleteGroup">刪除這個群組（含所有揪團）</button>` : ""}`
    : `<p class="muted">成員 ${(g?.members || []).length} 人</p>`;
  if (info.dataset.gid !== S.memberGroup || !document.getElementById("groupNameInput") && my.admin) {
    info.innerHTML = infoHtml;
    info.dataset.gid = S.memberGroup;
  }

  const list = S.groupMembers[S.memberGroup];
  const box = document.getElementById("memberList");
  if (list === undefined) { loadMembers(); return; }
  if (list === null) { box.innerHTML = `<div class="loading">讀取成員中…</div>`; return; }
  const q = S.userQ.trim().toLowerCase();
  const rows = list
    .filter((m) => !q || m.name.toLowerCase().includes(q))
    .sort((a, b) => (b.isSuper - a.isSuper) || (b.isGroupAdmin - a.isGroupAdmin)
      || ((b.canCreate || b.canManage || b.canBlock) - (a.canCreate || a.canManage || a.canBlock))
      || (a.blocked - b.blocked) || a.name.localeCompare(b.name, "zh-Hant"));
  box.innerHTML = rows.length ? rows.map((m) => {
    const self = m.uid === S.uid;
    return `
    <div class="item">
      <div class="user">
        ${m.pictureUrl ? `<img src="${esc(m.pictureUrl)}" alt="">` : `<div class="ph"></div>`}
        <div class="info"><b>${esc(m.name)}${self ? "（你）" : ""}</b>${m.inGroup ? "" : `<span class="muted">已不在群組</span>`}</div>
        ${m.isSuper ? `<span class="badge">總管理員</span>` : m.isGroupAdmin ? `<span class="badge">群組管理員</span>` : ""}
        ${m.blocked ? `<span class="badge red">已封鎖</span>` : ""}
      </div>
      ${!m.isSuper && !m.isGroupAdmin && (m.canCreate || m.canManage || m.canBlock)
        ? `<div class="perm-tags">${m.canCreate ? "<span>開啟揪團</span>" : ""}${m.canManage ? "<span>揪團管理</span>" : ""}${m.canBlock ? "<span>人員封鎖</span>" : ""}</div>` : ""}
      ${self || m.isSuper ? "" : `<div class="acts">
        ${my.admin ? `
          <button class="small ${m.isGroupAdmin ? "" : "primary"}" data-act="setPerm" data-perm="isGroupAdmin" data-uid="${esc(m.uid)}" data-on="${m.isGroupAdmin ? 1 : 0}" data-name="${esc(m.name)}">${m.isGroupAdmin ? "取消群組管理員" : "設為群組管理員"}</button>
          ${m.isGroupAdmin ? "" : [["canCreate", "開啟揪團"], ["canManage", "揪團管理"], ["canBlock", "人員封鎖"]].map(([k, label]) =>
            `<button class="small perm ${m[k] ? "on" : ""}" data-act="setPerm" data-perm="${k}" data-uid="${esc(m.uid)}" data-on="${m[k] ? 1 : 0}" data-name="${esc(m.name)}">${m[k] ? "✓ " : "＋ "}${label}</button>`).join("")}` : ""}
        ${my.block && !m.isGroupAdmin ? `<button class="small ${m.blocked ? "" : "danger"}" data-act="toggleGroupBlock" data-uid="${esc(m.uid)}" data-on="${m.blocked ? 1 : 0}" data-name="${esc(m.name)}">${m.blocked ? "解除封鎖" : "封鎖"}</button>` : ""}
      </div>`}
    </div>`;
  }).join("") : `<div class="empty">還沒有成員<br><span class="muted">成員在群組裡發言或按字卡後就會出現</span></div>`;
}



// ---------- 截圖查詢（總管理員） ----------
// 截圖只在這台裝置上處理，不會上傳。原理：把大範圍的背景亮度扣掉，再放大很小的明暗差，浮水印代碼就會浮出來。
const TRACE_SHELL = `
  <div class="panel form trace">
    <p class="muted" style="margin:0">上傳外流的截圖，畫面上會浮出斜排的 4 碼代碼，輸入代碼就能查到是誰的帳號。圖片只在這台裝置上處理，不會上傳。</p>
    <label class="upload"><input type="file" id="traceFile" accept="image/*"> ${"＋"} 選擇截圖</label>
    <div id="traceOut" class="hidden">
      <label>對比強度<input type="range" id="traceGain" min="4" max="30" value="10"></label>
      <canvas id="traceCanvas"></canvas>
      <p class="muted" style="margin:0">看不清楚時調整對比強度；可以兩指放大圖片。代碼斜排、會重複出現，可以多看幾處拼起來。</p>
    </div>
    <label>輸入看到的代碼<input id="traceCode" maxlength="4" placeholder="例如 K7R4" autocomplete="off" style="text-transform:uppercase;letter-spacing:4px;font-weight:800"></label>
    <div id="traceResult"></div>
  </div>`;

let traceImg = null; // 原始截圖（縮到最寬 1200px 的灰階資料）

function traceDecode(gain) {
  const cv = document.getElementById("traceCanvas");
  if (!cv || !traceImg) return;
  const { w, h, g } = traceImg;
  // 用積分影像做大範圍平均（背景）
  const r = Math.max(6, Math.round(w / 60));
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d");
  const out = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      const bg = sum / ((x1 - x0) * (y1 - y0));
      let d = g[y * w + x] - bg;
      d = d > 12 ? 12 : d < -12 ? -12 : d; // 文字、邊框這些強烈變化先壓住
      const v = Math.max(0, Math.min(255, 128 + d * gain));
      const i = (y * w + x) * 4;
      out.data[i] = out.data[i + 1] = out.data[i + 2] = v;
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

function traceLoad(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1200 / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const g = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    traceImg = { w, h, g };
    URL.revokeObjectURL(url);
    document.getElementById("traceOut").classList.remove("hidden");
    traceDecode(Number(document.getElementById("traceGain").value));
  };
  img.onerror = () => toast("讀不到這張圖片");
  img.src = url;
}

// 代碼比對：完全相同，或只差 1 個字（看錯一個字也找得到）
function traceLookup(code) {
  const box = document.getElementById("traceResult");
  if (!box) return;
  code = code.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (code.length < 3) { box.innerHTML = ""; return; }
  if (!S.usersLoaded) { box.innerHTML = `<div class="empty">讀取用戶中…</div>`; return; }
  const diff = (a, b) => { let n = Math.abs(a.length - b.length); for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) n++; return n; };
  const hits = S.users.filter((u) => u.wm).map((u) => ({ u, d: code.length === 4 ? diff(code, u.wm) : (u.wm.includes(code) ? 0 : 9) }))
    .filter((x) => x.d <= 1).sort((a, b) => a.d - b.d);
  if (!hits.length) { box.innerHTML = `<div class="empty">找不到符合的帳號</div>`; return; }
  box.innerHTML = hits.slice(0, 8).map(({ u, d }) => {
    const groups = S.groups.filter((g) => (g.members || []).includes(u.id)).map((g) => g.name).join("、");
    const seen = u.lastSeenAt?.toMillis ? `最近使用 ${fmtDate(u.lastSeenAt.toMillis())}` : "";
    return `<div class="item"><div class="user">
      ${u.pictureUrl ? `<img src="${esc(u.pictureUrl)}" alt="">` : `<div class="ph"></div>`}
      <div class="info"><b>${esc(u.displayName)}</b><span class="muted">代碼 ${esc(u.wm)}${d ? "（差 1 個字，可能是看錯）" : "（完全符合）"}｜${seen}</span>
      ${groups ? `<span class="muted">群組：${esc(groups)}</span>` : ""}</div></div></div>`;
  }).join("");
}

function updateTrace() {
  const f = document.getElementById("traceFile");
  if (f && !f.dataset.bound) {
    f.dataset.bound = "1";
    f.addEventListener("change", () => f.files[0] && traceLoad(f.files[0]));
    document.getElementById("traceGain").addEventListener("input", (e) => traceDecode(Number(e.target.value)));
    document.getElementById("traceCode").addEventListener("input", (e) => traceLookup(e.target.value));
    if (traceImg) { document.getElementById("traceOut").classList.remove("hidden"); traceDecode(10); }
  }
  const c = document.getElementById("traceCode");
  if (c && c.value) traceLookup(c.value);
}

// ---------- 我的戰績 ----------
// 個人戰績依群組分開；手動加入的名字沒有 LINE 帳號，所以不會有個人戰績
function loadOldEvents(gids) {
  for (const gid of gids) {
    if (S.oldEvents[gid]) continue;
    S.oldEvents[gid] = "loading";
    getDocs(query(collection(db, "events"), where("groupId", "==", gid), where("startAt", "<", sinceTs()), orderBy("startAt"), limit(1000)))
      .then((snap) => { S.oldEvents[gid] = snap.docs.map(toEvent); })
      .catch((err) => { console.warn("load old events", gid, err); S.oldEvents[gid] = []; })
      .finally(() => { if (S.view === "my" && S.myTab === "stats") updateStats(); });
  }
}

function statsForGroup(gid) {
  const old = Array.isArray(S.oldEvents[gid]) ? S.oldEvents[gid] : [];
  const seen = new Set();
  const evs = [...S.events, ...old].filter((e) => {
    if (e.groupId !== gid) return false;
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return e.match && e.match.status !== "setup" && (e.match.players || []).some((p) => p.uid === S.uid);
  });
  const t = { played: 0, w: 0, l: 0, pf: 0, pa: 0 };
  const list = [];
  for (const e of evs) {
    const rows = standings(e.match);
    const me = rows.find((r) => r.uid === S.uid);
    if (!me) continue;
    for (const k of Object.keys(t)) t[k] += me[k];
    list.push({ e, me, total: rows.filter((r) => r.ranked).length });
  }
  list.sort((a, b) => b.e.start - a.e.start);
  return { t, list };
}

function updateStats() {
  const box = document.getElementById("statsBox");
  if (!box) return;
  const groups = S.selGroup && S.selGroup !== "all"
    ? S.groups.filter((g) => g.id === S.selGroup)
    : S.groups.filter((g) => (g.members || []).includes(S.uid) && g.active !== false);
  loadOldEvents(groups.map((g) => g.id));
  const loading = groups.some((g) => S.oldEvents[g.id] === "loading") || pastLoading();
  const panels = groups.map((g) => ({ g, ...statsForGroup(g.id) })).filter((x) => x.list.length);
  if (!panels.length) {
    box.innerHTML = `<div class="empty">${MASCOT}${loading ? "讀取戰績中…" : "還沒有比賽紀錄<br><span class=\"muted\">參加「比賽模式」的場次後，戰績會出現在這裡</span>"}</div>`;
    return;
  }
  box.innerHTML = panels.map(({ g, t, list }) => {
    const rate = t.played ? Math.round((t.w / t.played) * 100) : 0;
    return `<div class="panel mystats">
      <div class="muted row">${ic("people", 15)}${esc(g.name)}</div>
      <div class="tiles">
        <div class="tile big"><b>${rate}%</b><span>勝率</span></div>
        <div class="tile"><b>${t.w}-${t.l}</b><span>勝-負</span></div>
        <div class="tile"><b>${t.played}</b><span>場數</span></div>
        <div class="tile"><b class="${t.pf - t.pa > 0 ? "pos" : ""}">${t.played ? signedAvg((t.pf - t.pa) / t.played) : "0"}</b><span>平均分差</span></div>
      </div>
      <p class="muted" style="margin:0">總得分 ${t.pf}｜總失分 ${t.pa}｜總分差 ${signed(t.pf - t.pa)}｜共 ${list.length} 次比賽</p>
      <div class="hist">
        ${list.map(({ e, me, total }) => `
          <button class="hrow" data-act="openMatch" data-id="${e.id}">
            <span class="hdate">${fmtDate(e.start)}</span>
            <span class="htitle">${esc(e.title || "匹克球揪團")}${e.match.status === "running" ? ` <span class="badge open">進行中</span>` : ""}</span>
            <span class="hrank">${me.ranked ? `${MEDAL[me.rank] || `第 ${me.rank} 名`}<small>／${total} 人</small>` : `<small>場數不足</small>`}</span>
            <span class="hrec">${me.w}勝${me.l}負 <span class="${me.diff > 0 ? "pos" : "neg"}">${signed(me.diff)}</span></span>
          </button>`).join("")}
      </div>
    </div>`;
  }).join("") + (loading ? `<p class="muted" style="text-align:center">讀取較早的紀錄中…</p>` : "")
    + `<p class="muted" style="text-align:center">只計算已確認比分的場次，作廢的場次不算</p>`;
}

// ---------- 比賽模式 ----------
const FMT = { singles: "單打", doubles: "雙打" };
const TEAM_SIZE = { singles: 1, doubles: 2 };
const M_STATUS = { setup: "準備中", running: "進行中", ended: "已結束" };
const matchEvent = () => S.events.find((e) => e.id === S.matchId)
  || Object.values(S.oldEvents).flatMap((x) => (Array.isArray(x) ? x : [])).find((e) => e.id === S.matchId);
const mNames = (m) => new Map((m.players || []).map((p) => [p.uid, p.name]));
const teamHtml = (m, team, names = mNames(m)) => team.map((u) => `<span class="${u === S.uid ? "me-name" : ""}">${esc(names.get(u) || "?")}</span>`).join(" / ");
const inGame = (g) => [...g.a, ...g.b].includes(S.uid);

function openMatch(id) {
  S.matchId = id;
  S.mFormOpen = false;
  S.mForm = null;
  S.scoreOpen = "";
  const url = new URL(location.href);
  url.searchParams.set("e", id);
  history.replaceState(null, "", url);
  go("match");
}

// 設定表單的初始值：沒有比賽時帶入正取名單；比賽中帶入目前出賽名單
function initMatchForm(ev) {
  const m = ev.match;
  if (m) {
    return { format: m.format, courts: m.courts, perPlayer: m.perPlayer,
      checked: new Set(m.players.filter((p) => !p.out).map((p) => p.uid)), extras: [], members: [] };
  }
  const { main } = split(ev);
  const k = 4;
  return { format: "doubles", courts: main.length >= 2 * k ? 2 : 1, perPlayer: 4, checked: new Set(main.map((e) => e.uid)), extras: [], members: [] };
}

// 表單的候選名單：報名名單＋比賽裡已有的人（含手動加入、已換下的人）
function matchCandidates(ev) {
  const list = [];
  const seen = new Set();
  (ev.entries || []).forEach((e, i) => { seen.add(e.uid); list.push({ uid: e.uid, name: e.name, wait: i >= ev.capacity }); });
  for (const p of ev.match?.players || []) if (!seen.has(p.uid)) { seen.add(p.uid); list.push({ uid: p.uid, name: p.name, manual: true }); }
  return list;
}

function matchPickListHtml() {
  const ev = matchEvent();
  if (!ev || !S.mForm) return "";
  const q = document.getElementById("mPickQ")?.value || "";
  const exclude = new Set([...matchCandidates(ev).map((c) => c.uid), ...S.mForm.members.map((m) => m.uid)]);
  const r = filterCands(ev.id, q, exclude);
  if (!r.list) return r.html;
  const more = r.n > r.list.length ? `<div class="muted">還有 ${r.n - r.list.length} 位，請輸入名字搜尋</div>` : "";
  return (r.list.length ? r.list.map((m) => memberBtn(m, "mPickMember", ev.id)).join("") : `<div class="muted">${q ? "找不到符合的群組成員" : "沒有其他可以挑選的群組成員"}</div>`) + more;
}

function refreshMatchPickList() {
  const box = document.getElementById("mPickList");
  if (box) box.innerHTML = matchPickListHtml();
}

function matchFormHtml(ev) {
  const f = S.mForm;
  const m = ev.match;
  const running = m && m.status !== "setup";
  const cands = matchCandidates(ev);
  const n = f.checked.size + f.extras.length + f.members.length;
  const k = TEAM_SIZE[f.format] * 2;
  const est = Math.floor((n * f.perPlayer) / k);
  const uneven = (n * f.perPlayer) % k !== 0;
  const opt = (lo, hi, v, unit) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((x) => `<option value="${x}" ${x === v ? "selected" : ""}>${x} ${unit}</option>`).join("");
  return `
  <div class="panel form mform">
    <b class="mtitle">${ic("tools")}${running ? "換人／修改設定" : "比賽設定"}</b>
    ${running ? `<p class="muted">只會重排還沒開打的場次，已打完和進行中的不變。</p>` : ""}
    <label>賽制
      <div class="seg" style="margin:4px 0 0">
        <button type="button" data-act="mFormat" data-v="doubles" class="${f.format === "doubles" ? "active" : ""}" ${running ? "disabled" : ""}>雙打</button>
        <button type="button" data-act="mFormat" data-v="singles" class="${f.format === "singles" ? "active" : ""}" ${running ? "disabled" : ""}>單打</button>
      </div>
    </label>
    <div style="display:flex;gap:8px">
      <label style="flex:1">同時進行<select data-mf="courts">${opt(1, 10, f.courts, "面場地")}</select></label>
      <label style="flex:1">每人最多<select data-mf="perPlayer">${opt(1, 30, f.perPlayer, "場")}</select></label>
    </div>
    <label>參加人員（${n} 人）</label>
    <div class="pick">
      ${cands.map((c) => `<label class="check"><input type="checkbox" data-mf="player" value="${esc(c.uid)}" ${f.checked.has(c.uid) ? "checked" : ""}> ${esc(c.name)}${c.wait ? ` <span class="muted">候補</span>` : ""}${c.manual ? ` <span class="muted">手動加入</span>` : ""}</label>`).join("")}
      ${f.members.map((x, i) => `<label class="check"><input type="checkbox" checked data-act="mDropMember" data-i="${i}"> ${esc(x.name)} <span class="muted">群組成員</span></label>`).join("")}
      ${f.extras.map((x, i) => `<label class="check"><input type="checkbox" checked data-act="mDropExtra" data-i="${i}"> ${esc(x)} <span class="muted">新加入</span></label>`).join("")}
    </div>
    <div style="display:flex;gap:6px">
      <input id="mExtra" maxlength="30" placeholder="加入沒報名的人（輸入名字）">
      <button type="button" class="small" data-act="mAddExtra" style="white-space:nowrap">＋ 加入</button>
    </div>
    <button type="button" class="small" data-act="mPickToggle">${ic("people", 14)} ${S.mPickOpen ? "收起群組成員" : "從群組成員挑人（戰績會記在本人帳號）"}</button>
    ${S.mPickOpen ? `<div class="picker">
      <input id="mPickQ" maxlength="30" placeholder="搜尋群組成員">
      <div class="members" id="mPickList"></div>
    </div>` : ""}
    <p class="hint">${n < k ? `${FMT[f.format]}至少需要 ${k} 人` : `預計共 <b>${est}</b> 場${uneven ? `（人數除不盡，部分人少打 1 場）` : ""}`}</p>
    <div style="display:flex;gap:8px">
      ${m ? `<button type="button" data-act="mFormClose" style="flex:1">取消</button>` : ""}
      <button type="button" class="primary" data-act="mSubmit" style="flex:2" ${n < k ? "disabled" : ""}>${running ? "更新賽程" : "排出對戰表"}</button>
    </div>
  </div>`;
}

function gameRow(m, g, { manage, names }) {
  const done = g.status === "done";
  const winA = done && g.sa > g.sb;
  const winB = done && g.sb > g.sa;
  const right = g.status === "done" ? `<span class="score">${g.sa} : ${g.sb}</span>`
    : g.status === "void" ? `<span class="badge closed">已作廢</span>`
    : g.status === "playing" ? `<span class="badge open">場地 ${g.court}</span>`
    : m.status === "ended" ? `<span class="muted">未進行</span>` : "";
  const acts = !manage || m.status === "ended" && g.status === "pending" ? ""
    : g.status === "done" || g.status === "void"
      ? `<div class="acts"><button class="small" data-act="mScoreOpen" data-g="${g.id}">${g.status === "void" ? "恢復並填比分" : "修改比分"}</button>${g.status === "done" ? `<button class="small" data-act="mVoid" data-g="${g.id}">作廢</button>` : ""}<button class="small" data-act="mLineupOpen" data-g="${g.id}">換人</button></div>`
      : g.status === "pending" ? `<div class="acts"><button class="small" data-act="mLineupOpen" data-g="${g.id}">換人</button></div>` : "";
  return `
  <div class="game ${inGame(g) ? "my-game" : ""} ${g.status === "void" ? "void" : ""}">
    <div class="gno">#${g.no}</div>
    <div class="gteams"><div class="${winA ? "win" : ""}">${teamHtml(m, g.a, names)}</div><div class="${winB ? "win" : ""}">${teamHtml(m, g.b, names)}</div></div>
    <div class="gright">${right}</div>
    ${S.lineupOpen === g.id ? lineupBox(m, g, names) : S.scoreOpen === g.id ? scoreBox(m, g, names) : acts}
  </div>`;
}

// 單場換人：從勾選參賽的人裡指定上場的人（不會重排其他場次）
function lineupBox(m, g, names) {
  const d = S.lineupDraft || (S.lineupDraft = { a: g.a.slice(), b: g.b.slice() });
  const active = m.players.filter((p) => !p.out || [...g.a, ...g.b].includes(p.uid));
  const busy = new Set(m.games.filter((x) => x.status === "playing" && x.id !== g.id).flatMap((x) => [...x.a, ...x.b]));
  const cnt = new Map();
  for (const x of m.games) if (x.status !== "void") for (const u of [...x.a, ...x.b]) cnt.set(u, (cnt.get(u) || 0) + 1);
  const chosen = [...d.a, ...d.b];
  const sel = (side, i) => {
    const cur = d[side][i];
    return `<select data-lu="${side}${i}">${active.map((p) => {
      const taken = p.uid !== cur && chosen.includes(p.uid);
      const flag = busy.has(p.uid) && g.status === "playing" ? "（比賽中）" : "";
      return `<option value="${esc(p.uid)}" ${p.uid === cur ? "selected" : ""} ${taken ? "disabled" : ""}>${esc(p.name)}｜${cnt.get(p.uid) || 0}場${flag}</option>`;
    }).join("")}</select>`;
  };
  const size = TEAM_SIZE[m.format];
  const side = (k, label) => `<div class="lu-side"><b>${label}</b>${Array.from({ length: size }, (_, i) => sel(k, i)).join("")}</div>`;
  return `
  <div class="scorebox lineup">
    <b>第 ${g.no} 場換人</b>
    <div class="lu-teams">${side("a", "A 隊")}<div class="vs">VS</div>${side("b", "B 隊")}</div>
    <p class="muted" style="margin:0">名字後面是目前排定的場數。只會改這一場，其他場次不變。</p>
    <div style="display:flex;gap:8px"><button class="small" data-act="mLineupClose" style="flex:1">取消</button><button class="small primary" data-act="mLineupSave" data-g="${g.id}" style="flex:2">確定換人</button></div>
  </div>`;
}

function scoreBox(m, g, names) {
  return `
  <div class="scorebox">
    <div class="srow"><span>${teamHtml(m, g.a, names)}</span><input type="number" inputmode="numeric" min="0" max="99" id="sa-${g.id}" value="${g.sa ?? ""}"></div>
    <div class="srow"><span>${teamHtml(m, g.b, names)}</span><input type="number" inputmode="numeric" min="0" max="99" id="sb-${g.id}" value="${g.sb ?? ""}"></div>
    <div style="display:flex;gap:8px"><button class="small" data-act="mScoreClose" style="flex:1">取消</button><button class="small primary" data-act="mScoreSend" data-g="${g.id}" style="flex:2">確認比分無誤</button></div>
  </div>`;
}

function courtCard(m, g, { manage, names }) {
  const can = manage || inGame(g);
  return `
  <div class="court ${inGame(g) ? "my-game" : ""}">
    <div class="court-head"><span>${ic("court", 16)}場地 ${g.court}</span><span class="muted">第 ${g.no} 場</span></div>
    <div class="court-teams"><div>${teamHtml(m, g.a, names)}</div><div class="vs">VS</div><div>${teamHtml(m, g.b, names)}</div></div>
    ${S.lineupOpen === g.id ? lineupBox(m, g, names) : S.scoreOpen === g.id ? scoreBox(m, g, names)
      : `<div class="acts">${can ? `<button class="small primary" data-act="mScoreOpen" data-g="${g.id}" style="flex:1">輸入比分</button>` : ""}${manage ? `<button class="small" data-act="mLineupOpen" data-g="${g.id}">換人</button><button class="small" data-act="mVoid" data-g="${g.id}">作廢</button>` : ""}</div>`}
  </div>`;
}

function updateMatch() {
  const box = document.getElementById("matchBox");
  if (!box) return;
  const ev = matchEvent();
  if (!ev) { box.innerHTML = `<div class="empty">${!S.groupsLoaded || !S.events.length ? "讀取中…" : "找不到這場揪團（可能已刪除，或你不在這個群組）"}</div>`; return; }
  const m = ev.match;
  const manage = canManageEv(ev);
  const names = m ? mNames(m) : new Map();

  // 保留正在輸入的比分與名字
  const typed = {};
  box.querySelectorAll("input[type=number], #mExtra, #mPickQ").forEach((i) => { typed[i.id] = i.value; });
  const focusId = document.activeElement?.id;

  const head = `
  <div class="panel mhead">
    <div class="top"><b>${esc(ev.title || "匹克球揪團")}</b>${m ? `<span class="badge ${m.status === "running" ? "open" : "closed"}">${M_STATUS[m.status]}</span>` : ""}</div>
    <div class="muted">${esc(groupName(ev.groupId))}｜${fmtRange(ev.start, ev.end)}｜${esc(ev.location)}</div>
    ${m ? `<div class="row">${ic("people", 16)}<span>${FMT[m.format]}｜${m.players.filter((p) => !p.out).length} 人｜每人最多 ${m.perPlayer} 場｜同時 ${m.courts} 面</span></div>` : ""}
  </div>`;

  let body = "";
  if (!m) {
    if (!manage) body = `<div class="empty">${MASCOT}這場還沒有開啟比賽</div>`;
    else { S.mForm = S.mForm || initMatchForm(ev); body = matchFormHtml(ev); }
  } else if (S.mFormOpen && manage && m.status !== "ended") {
    S.mForm = S.mForm || initMatchForm(ev);
    body = matchFormHtml(ev);
  } else if (m.status === "setup") {
    body = manage
      ? `<div class="panel"><b>對戰表預覽（共 ${m.games.length} 場）</b><p class="muted">開始後會依序排上場地；有人還在打的場次會先跳過，等他打完。</p>
          <div class="acts"><button class="small" data-act="mShuffle">重新排</button><button class="small" data-act="mFormOpen">修改設定</button><button class="small danger" data-act="mDelete">刪除比賽</button></div>
          <button class="primary" data-act="mStart" style="width:100%;margin-top:10px">開始比賽</button></div>
         ${countsHtml(m, names)}
         <div class="games">${m.games.map((g) => gameRow(m, g, { manage, names })).join("")}</div>`
      : `<div class="empty">${MASCOT}比賽準備中，主揪排好對戰表後就會開始</div>`;
  } else {
    const playing = m.games.filter((g) => g.status === "playing").sort((a, b) => a.court - b.court);
    const pending = m.games.filter((g) => g.status === "pending").sort((a, b) => a.no - b.no);
    const finished = m.games.filter((g) => g.status === "done" || g.status === "void").sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
    const doneN = m.games.filter((g) => g.status === "done").length;
    const myNext = pending.find(inGame);
    body = `
      <div class="progress"><div style="width:${m.games.length ? Math.round((finished.length / m.games.length) * 100) : 0}%"></div></div>
      <p class="muted" style="margin-top:4px">已完成 ${doneN} 場${finished.length - doneN ? `、作廢 ${finished.length - doneN} 場` : ""}，共 ${m.games.length} 場</p>
      ${myNext && m.status === "running" ? `<div class="mynext">你的下一場：第 ${myNext.no} 場（${teamHtml(m, myNext.a, names)} vs ${teamHtml(m, myNext.b, names)}）</div>` : ""}
      ${m.status === "ended" ? standingsHtml(m) : ""}
      ${m.status === "running" ? `<h3>比賽中</h3>${playing.length ? `<div class="courts">${playing.map((g) => courtCard(m, g, { manage, names })).join("")}</div>`
        : `<div class="empty">${pending.length ? "等待場地中…" : "全部場次都打完了！"}</div>`}` : ""}
      ${m.status === "running" ? standingsHtml(m) : ""}
      ${pending.length ? `<h3>${m.status === "ended" ? "未進行" : "接下來"}（${pending.length}）</h3><div class="games">${pending.map((g) => gameRow(m, g, { manage, names })).join("")}</div>` : ""}
      ${finished.length ? `<h3>已完成（${finished.length}）</h3><div class="games">${finished.map((g) => gameRow(m, g, { manage, names })).join("")}</div>` : ""}
      ${countsHtml(m, names)}
      ${manage ? `<div class="panel"><b>管理</b><div class="acts">
          ${m.status === "running" ? `<button class="small" data-act="mFormOpen">換人／修改設定</button><button class="small" data-act="mEnd">結束比賽</button>` : `<button class="small" data-act="mResume">繼續比賽</button>`}
          <button class="small danger" data-act="mDelete">刪除比賽</button></div></div>` : ""}`;
  }
  box.innerHTML = head + body;
  for (const [id, v] of Object.entries(typed)) { const i = document.getElementById(id); if (i && v !== "") i.value = v; }
  if (focusId) document.getElementById(focusId)?.focus();
  if (S.mPickOpen) refreshMatchPickList();
}

// 排名（2026-12-17 改版，與 LINE「發布結果」相同，見 functions/src/match.js standings）：
//  只算已完成的場次；至少要打到「當天打最多場的人」的一半場數（無條件進位）才列入排名；
//  排序：勝率 → 平均分差（分差 ÷ 場數）→ 總得分
function standings(m) {
  const rows = new Map((m.players || []).map((p) => [p.uid, { uid: p.uid, name: p.name, manual: !!p.manual, out: !!p.out, played: 0, w: 0, l: 0, pf: 0, pa: 0 }]));
  for (const g of m.games || []) {
    if (g.status !== "done") continue;
    for (const [team, mine, theirs] of [[g.a, g.sa, g.sb], [g.b, g.sb, g.sa]]) {
      for (const u of team) {
        const r = rows.get(u);
        if (!r) continue;
        r.played += 1; r.pf += mine; r.pa += theirs;
        if (mine > theirs) r.w += 1; else r.l += 1;
      }
    }
  }
  const list = [...rows.values()].filter((r) => r.played > 0);
  const maxPlayed = list.reduce((mx, r) => Math.max(mx, r.played), 0);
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

const MEDAL = { 1: "🥇", 2: "🥈", 3: "🥉" };
const signed = (n) => (n > 0 ? `+${n}` : String(n));
// 平均分差：一位小數，正數加「+」
const signedAvg = (x) => (Math.abs(x) < 0.05 ? "0" : `${x > 0 ? "+" : ""}${x.toFixed(1)}`);
function standingsHtml(m) {
  const rows = standings(m);
  if (!rows.length) return "";
  const ranked = rows.filter((r) => r.ranked);
  const unranked = rows.filter((r) => !r.ranked);
  const row = (r) => `<div class="st-row ${r.uid === S.uid ? "me" : ""} ${r.rank && r.rank <= 3 ? "top" : ""} ${r.ranked ? "" : "unranked"}">
      <span>${r.ranked ? MEDAL[r.rank] || r.rank : "—"}</span><span class="nm">${esc(r.name)}</span><span>${r.w}-${r.l}</span><span>${Math.round(r.rate * 100)}%</span><span class="${r.avg > 0.04 ? "pos" : r.avg < -0.04 ? "neg" : ""}">${signedAvg(r.avg)}</span><span>${r.pf}</span></div>`;
  return `<div class="panel stand">
    <b class="mtitle">${ic("people")}${m.status === "ended" ? "最終排名" : "目前排名"}</b>
    <div class="st-row st-head"><span>名次</span><span>球員</span><span>勝-負</span><span>勝率</span><span>均差</span><span>得分</span></div>
    ${ranked.map(row).join("")}
    ${unranked.length ? `<div class="st-sub">場數不足（少於 ${rows.minGames} 場），不列入排名</div>${unranked.map(row).join("")}` : ""}
    <p class="muted" style="margin:6px 0 0">排名依序比較：勝率 → 平均分差（每場平均贏幾分）→ 總得分。至少要打到當天最多場數的一半（${rows.minGames} 場）才列入排名。</p>
  </div>`;
}

// 每人出賽次數
function countsHtml(m, names) {
  const cnt = new Map(m.players.map((p) => [p.uid, { done: 0, all: 0 }]));
  for (const g of m.games) for (const u of [...g.a, ...g.b]) {
    const c = cnt.get(u); if (!c) continue;
    if (g.status !== "void") c.all += 1;
    if (g.status === "done") c.done += 1;
  }
  const rows = m.players.map((p) => ({ ...p, ...cnt.get(p.uid) })).filter((p) => !p.out || p.all);
  return `<details class="panel counts"><summary><b>出賽次數</b></summary>
    ${rows.map((p) => `<div class="crow ${p.uid === S.uid ? "me-name" : ""}"><span>${esc(p.name)}${p.out ? ` <span class="muted">已換下</span>` : ""}</span><span class="muted">已打 ${p.done}／排定 ${p.all}</span></div>`).join("")}
  </details>`;
}

async function matchCall(op, data = {}) {
  return call("matchAction", { eventId: S.matchId, op, ...data });
}

async function submitMatchForm() {
  const ev = matchEvent();
  const f = S.mForm;
  const players = [...f.checked].map((uid) => ({ uid })).concat(f.members.map((m) => ({ uid: m.uid })), f.extras.map((name) => ({ name })));
  const op = ev.match ? (ev.match.status === "setup" ? "setup" : "update") : "setup";
  await matchCall(op, { format: f.format, courts: f.courts, perPlayer: f.perPlayer, players });
  S.mFormOpen = false;
  S.mForm = null;
  S.mPickOpen = false;
  toast(op === "update" ? "已更新賽程" : "對戰表排好了，確認後按「開始比賽」");
}

// ---------- 按鈕事件 ----------
$app.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || el.tagName === "SELECT") return;
  const act = el.dataset.act;
  const id = el.dataset.id;
  const ev = S.events.find((x) => x.id === id);

  const busy = async (fn) => {
    el.disabled = true;
    try { await fn(); } catch (err) { toast(`⚠️ ${err.message}`); } finally { el.disabled = false; }
  };

  switch (act) {
    case "login": {
      const url = new URL(location.href);
      if (url.searchParams.get("view") === "help") url.searchParams.delete("view");
      liff.login({ redirectUri: url.toString() });
      break;
    }
    case "goHelp": go("help"); break;
    case "join":
      if (!confirm(`確定要報名「${ev?.title || "匹克球揪團"}」${ev ? `\n${ev.location} ${fmtRange(ev.start, ev.end)}` : ""}？（一人一位）`)) return;
      await busy(async () => {
        const r = await call("joinEvent", { eventId: id });
        if (r.result === "already") toast("你已經報名過了");
        else toast(r.position.type === "main" ? `✅ 報名成功！正取第 ${r.position.n} 位` : `⏳ 已登記候補第 ${r.position.n} 位`);
      });
      break;
    case "cancel": {
      const pos = ev && myPos(ev);
      if (!confirm(`確定要取消「${ev?.title || "匹克球揪團"}」${pos?.type === "wait" ? "的候補" : ""}嗎？`)) return;
      await busy(async () => {
        const r = await call("cancelEvent", { eventId: id });
        toast(r.promoted ? `已取消，${r.promoted} 由候補遞補 🎉` : "已取消報名");
      });
      break;
    }
    case "openMatch": S.matchFrom = S.view === "match" ? S.matchFrom : S.view; openMatch(id); break;
    case "mBack": go(S.matchFrom || "my"); break;
    case "mFormat": S.mForm.format = el.dataset.v; updateMatch(); break;
    case "mAddExtra": {
      const i = document.getElementById("mExtra");
      const name = i.value.trim();
      if (!name) return;
      S.mForm.extras.push(name.slice(0, 30));
      i.value = "";
      updateMatch();
      break;
    }
    case "mDropExtra": e.preventDefault(); S.mForm.extras.splice(Number(el.dataset.i), 1); updateMatch(); break;
    case "mDropMember": e.preventDefault(); S.mForm.members.splice(Number(el.dataset.i), 1); updateMatch(); break;
    case "mPickToggle":
      S.mPickOpen = !S.mPickOpen;
      if (S.mPickOpen) loadCands(matchEvent().id);
      updateMatch();
      if (S.mPickOpen) document.getElementById("mPickQ")?.focus();
      break;
    case "mPickMember":
      S.mForm.members.push({ uid: el.dataset.uid, name: el.dataset.name });
      updateMatch();
      break;
    case "mFormOpen": S.mFormOpen = true; S.mPickOpen = false; S.mForm = initMatchForm(matchEvent()); updateMatch(); break;
    case "mFormClose": S.mFormOpen = false; S.mPickOpen = false; S.mForm = null; updateMatch(); break;
    case "mSubmit": await busy(submitMatchForm); break;
    case "mShuffle": await busy(async () => { await matchCall("shuffle"); toast("已重新排對戰表"); }); break;
    case "mStart":
      if (!confirm("開始比賽？開始後只能換人或修改設定，未開打的場次會重新排。")) return;
      await busy(async () => { await matchCall("start"); toast("🏓 比賽開始！"); });
      break;
    case "mScoreOpen": S.scoreOpen = el.dataset.g; updateMatch(); document.getElementById(`sa-${el.dataset.g}`)?.focus(); break;
    case "mScoreClose": S.scoreOpen = ""; updateMatch(); break;
    case "mLineupOpen": {
      const g = matchEvent()?.match?.games.find((x) => x.id === el.dataset.g);
      if (!g) return;
      S.lineupOpen = g.id;
      S.scoreOpen = "";
      S.lineupDraft = { a: g.a.slice(), b: g.b.slice() };
      updateMatch();
      break;
    }
    case "mLineupClose": S.lineupOpen = ""; S.lineupDraft = null; updateMatch(); break;
    case "mLineupSave": {
      const d = S.lineupDraft || (S.lineupDraft = { a: g.a.slice(), b: g.b.slice() });
      await busy(async () => {
        await matchCall("lineup", { gameId: el.dataset.g, a: d.a, b: d.b });
        S.lineupOpen = "";
        S.lineupDraft = null;
        toast("已換人");
      });
      break;
    }
    case "mScoreSend": {
      const gid = el.dataset.g;
      const m = matchEvent()?.match;
      const g = m?.games.find((x) => x.id === gid);
      const sa = document.getElementById(`sa-${gid}`).value;
      const sb = document.getElementById(`sb-${gid}`).value;
      if (sa === "" || sb === "") { toast("請輸入雙方比分"); return; }
      if (Number(sa) === Number(sb)) { toast("比分不能平手"); return; }
      const names = mNames(m);
      const tn = (t) => t.map((u) => names.get(u)).join("/");
      const edit = g && g.status !== "playing";
      if (!confirm(`第 ${g?.no} 場\n${tn(g.a)}　${sa}\n${tn(g.b)}　${sb}\n\n確認比分無誤？${edit ? "" : "\n送出後這場就定案，場地會排下一場。"}`)) return;
      await busy(async () => {
        await matchCall("score", { gameId: gid, scoreA: Number(sa), scoreB: Number(sb) });
        S.scoreOpen = "";
        toast(edit ? "已修改比分" : "✅ 比分已送出");
      });
      break;
    }
    case "mVoid": {
      const m = matchEvent()?.match;
      const g = m?.games.find((x) => x.id === el.dataset.g);
      if (!confirm(`作廢第 ${g?.no} 場？\n作廢的場次不計入排名與戰績，也不會自動重打。`)) return;
      await busy(async () => { await matchCall("void", { gameId: el.dataset.g }); toast("已作廢"); });
      break;
    }
    case "mEnd":
      if (!confirm("結束比賽？還沒打的場次不列入計算（之後可以按「繼續比賽」）。")) return;
      await busy(async () => { await matchCall("end"); toast("比賽已結束"); });
      break;
    case "mResume": await busy(async () => { await matchCall("resume"); toast("比賽繼續"); }); break;
    case "mDelete":
      if (!confirm("刪除這場比賽？所有場次和比分都會刪除，無法復原。（揪團本身不會刪除）")) return;
      await busy(async () => { await matchCall("delete"); S.mForm = null; S.mFormOpen = false; toast("已刪除比賽"); });
      break;
    case "homeTab": S.homeTab = el.dataset.tab; setTabParam(S.homeTab === "calendar" ? "calendar" : ""); render(); break;
    case "myTab": S.myTab = el.dataset.tab; render(); break;
    case "manageSub": {
      S.manageSub = el.dataset.sub;
      document.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("active", b.dataset.sub === S.manageSub));
      document.getElementById("upList").classList.toggle("hidden", S.manageSub !== "up");
      document.getElementById("pastList").classList.toggle("hidden", S.manageSub !== "past");
      document.getElementById("pastHint").classList.toggle("hidden", S.manageSub !== "past");
      if (needsPast()) ensurePast(); // 已結束的揪團：切過來才讀
      break;
    }
    case "showMyPast": S.showMyPast = true; ensurePast(); UPDATE.my(); break;
    case "calPrev": S.calMonth = new Date(S.calMonth.getFullYear(), S.calMonth.getMonth() - 1, 1); updateCalendar(); break;
    case "calNext": S.calMonth = new Date(S.calMonth.getFullYear(), S.calMonth.getMonth() + 1, 1); updateCalendar(); break;
    case "calDay": S.calSel = el.dataset.day; updateCalendar(); break;
    case "tab": S.adminTab = el.dataset.tab; render(); break;
    case "newEvent": openForm(null); break;
    case "editEvent": openForm(ev); break;
    case "copyEvent": openForm(ev, { copy: true }); break;
    case "closeForm": document.getElementById("formBox").innerHTML = ""; break;
    case "toggleEntries":
      S.openEntries.has(id) ? S.openEntries.delete(id) : S.openEntries.add(id);
      updateAdminEvents();
      break;
    case "deleteEvent":
      if (!confirm(`確定刪除「${ev?.title || "匹克球揪團"}」${ev ? fmtRange(ev.start, ev.end) : ""}？報名名單會一起刪除。`)) return;
      await busy(async () => { await call("adminDeleteEvent", { eventId: id }); toast("已刪除"); });
      break;
    case "addEntry": await addEntry(id, el); break;
    case "pickAdd":
      S.pick = { eventId: id, mode: "add" };
      loadCands(id);
      updateAdminEvents();
      document.getElementById(`pickq-${id}`)?.focus();
      break;
    case "pickReplace":
      S.pick = { eventId: id, mode: "replace", oldUid: el.dataset.uid, oldName: el.dataset.name };
      loadCands(id);
      updateAdminEvents();
      document.getElementById(`pickq-${id}`)?.focus();
      break;
    case "pickClose": S.pick = null; updateAdminEvents(); break;
    case "pickMember": {
      const member = { uid: el.dataset.uid, name: el.dataset.name };
      if (S.pick?.mode === "replace") await doReplace(id, member, "", el);
      else await doAddMember(id, member, el);
      break;
    }
    case "pickManual": {
      const name = (document.getElementById(`pickq-${id}`)?.value || "").trim();
      if (!name) { toast("請先在上面輸入名字"); return; }
      await doReplace(id, null, name.slice(0, 30), el);
      break;
    }
    case "toggleLogs":
      if (S.entryLogs[id]) { delete S.entryLogs[id]; updateAdminEvents(); } else await loadLogs(id);
      break;
    case "reloadLogs": await loadLogs(id); break;
    case "toggleStatus": {
      const next = ev?.status === "open" ? "closed" : "open";
      if (next === "closed" && !confirm("關閉報名後，一般用戶無法自行報名，只有管理員可以新增人員。確定關閉嗎？")) return;
      await busy(async () => {
        await call("adminSetEventStatus", { eventId: id, status: next });
        toast(next === "closed" ? "🔒 已關閉報名" : "🔓 已開放報名");
      });
      break;
    }
    case "removeEntry":
      if (!confirm(`確定把「${el.dataset.name}」從名單移除？`)) return;
      await busy(async () => {
        const r = await call("adminRemoveEntry", { eventId: id, uid: el.dataset.uid });
        toast(r.promoted ? `已移除，${r.promoted} 遞補為正取` : "已移除");
        if (S.entryLogs[id]) loadLogs(id);
      });
      break;
    case "selGroup": S.selGroup = el.dataset.gid; render(); break;
    case "gcal": {
      if (!ev) return;
      const url = gcalUrl(ev);
      // 在 LINE 裡用外部瀏覽器開啟，手機有 Google 日曆 App 時會直接跳過去
      if (liff.isInClient()) liff.openWindow({ url, external: true });
      else window.open(url, "_blank", "noopener");
      break;
    }
    case "toggleGroupBlock": {
      const blocked = el.dataset.on !== "1";
      if (blocked && !confirm(`封鎖後「${el.dataset.name}」將無法在「${groupName(S.memberGroup)}」報名，確定嗎？`)) return;
      await busy(async () => {
        await call("adminSetGroupMember", { groupId: S.memberGroup, uid: el.dataset.uid, blocked });
        toast(blocked ? "已封鎖" : "已解除封鎖");
        await loadMembers(true);
      });
      break;
    }
    case "setPerm": {
      const on = el.dataset.on !== "1";
      const perm = el.dataset.perm;
      const label = { isGroupAdmin: "群組管理員", canCreate: "開啟揪團", canManage: "揪團管理", canBlock: "人員封鎖" }[perm];
      if (perm === "isGroupAdmin" && on && !confirm(`把「${el.dataset.name}」設為群組管理員？\n群組管理員擁有這個群組的全部權限，也能指派其他人。`)) return;
      await busy(async () => {
        await call("adminSetGroupMember", { groupId: S.memberGroup, uid: el.dataset.uid, [perm]: on });
        toast(on ? `已給予「${label}」權限` : `已移除「${label}」權限`);
        await loadMembers(true);
      });
      break;
    }
    case "deleteGroup": {
      const g = findGroup(S.memberGroup);
      const n = S.events.filter((e) => e.groupId === S.memberGroup).length;
      if (!confirm(`確定刪除「${g?.name}」？\n這個群組的揪團（近期 ${n} 場與更早的紀錄）會一起刪除，無法復原。`)) return;
      await busy(async () => {
        const r = await call("adminDeleteGroup", { groupId: S.memberGroup });
        toast(`已刪除群組與 ${r.deletedEvents} 場揪團`);
        delete S.groupMembers[S.memberGroup];
        S.memberGroup = "";
      });
      break;
    }
    case "saveListLimit": {
      const n = Number(document.getElementById("listLimitSel").value);
      await busy(async () => {
        await call("adminSetGroupSettings", { groupId: S.memberGroup, listLimit: n });
        toast(`已設定：群組輸入「揪團」顯示 ${n} 場`);
      });
      break;
    }
    case "renameGroup": {
      const name = document.getElementById("groupNameInput").value.trim();
      await busy(async () => { await call("adminRenameGroup", { groupId: S.memberGroup, name }); toast("已更新群組名稱"); });
      break;
    }
  }
});

$app.addEventListener("change", async (e) => {
  const el = e.target;
  // 單場換人
  if (el.dataset.lu && S.lineupDraft) {
    const side = el.dataset.lu[0];
    const i = Number(el.dataset.lu.slice(1));
    S.lineupDraft[side][i] = el.value;
    updateMatch();
    return;
  }
  // 比賽設定表單
  if (el.dataset.mf && S.mForm) {
    if (el.dataset.mf === "player") el.checked ? S.mForm.checked.add(el.value) : S.mForm.checked.delete(el.value);
    else S.mForm[el.dataset.mf] = Number(el.value);
    updateMatch();
    return;
  }
  if (el.dataset.act !== "setRole") return;
  el.disabled = true;
  try {
    await call("adminSetUser", { uid: el.dataset.uid, role: el.value });
    toast(el.value === "admin" ? "已設為管理員" : "已改為一般用戶");
  } catch (err) {
    toast(`⚠️ ${err.message}`);
    updateAdminUsers();
  } finally {
    el.disabled = false;
  }
});

main();
