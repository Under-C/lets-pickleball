// 打球啦 匹克球報名系統 - Cloud Functions 入口
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { setGlobalOptions } = require("firebase-functions/v2");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret, defineString } = require("firebase-functions/params");

const core = require("./src/core");
const line = require("./src/line");
const { eventsCarousel, eventMessage, confirmMessage, createPreviewMessage, matchPickMessage, scoreConfirmMessage, resultsMessage, resultBubbles, matchInfoMessage } = require("./src/flex");
const { parseCreateCommand, FORMAT_HELP } = require("./src/command");
const { fmtRange, fmtDate, dayKey, taipeiMidnight, taipeiYMD } = require("./src/time");
const match = require("./src/match");

initializeApp();
setGlobalOptions({ region: "asia-east1", maxInstances: 5 });

// 機密（用 firebase functions:secrets:set 設定）
const LINE_CHANNEL_SECRET = defineSecret("LINE_CHANNEL_SECRET");
const LINE_CHANNEL_ACCESS_TOKEN = defineSecret("LINE_CHANNEL_ACCESS_TOKEN");
// 一般設定（寫在 functions/.env）
const LINE_LOGIN_CHANNEL_ID = defineString("LINE_LOGIN_CHANNEL_ID");
const LIFF_ID = defineString("LIFF_ID");
const SITE_URL = defineString("SITE_URL"); // 網站網址，字卡圖示從這裡讀取

// Bot 關鍵字
const LIST_KEYWORDS = ["揪團", "報名", "場次", "打球"];
const HELP_KEYWORDS = ["教學", "說明", "help"];
const SCORE_KEYWORDS = ["比分", "計分", "記分", "輸入比分"];
const ROSTER_KEYWORDS = ["參賽名單", "比賽名單", "出賽名單"];
const SCHEDULE_KEYWORDS = ["賽程", "對戰表", "比賽賽程"];
const PUBLISH_RE = /^發[佈布]結果\s*(?:(\d{1,2})\s*[\/／.月-]\s*(\d{1,2})\s*日?)?$/; // 發布結果、發布結果 11/18（也接受「發佈」）
const SCORE_RE = /^(\d{1,2})\s*[-:：比 ]\s*(\d{1,2})$/; // 11-7、11:7、11比7

const db = () => getFirestore();

// ---------- 共用檢查 ----------
function requireAuth(req) {
  if (!req.auth) throw new HttpsError("unauthenticated", "請先登入");
  return req.auth.uid;
}

async function requireSuper(req) {
  const uid = requireAuth(req);
  const user = await core.getUser(uid);
  if (!core.isSuper(user)) throw new HttpsError("permission-denied", "只有總管理員可以執行這個操作");
  return { uid, user };
}

const PERM_LABEL = { admin: "群組管理員", create: "開啟揪團", manage: "揪團管理", block: "人員封鎖" };

/**
 * 需要在該群組擁有某些權限（任一即可）。perms 例如 ["admin"]、["create", "manage"]。
 * 總管理員、群組管理員自動擁有全部權限。
 */
async function requireGroupPerm(req, gid, perms) {
  const uid = requireAuth(req);
  const [user, group] = await Promise.all([core.getUser(uid), core.getGroup(gid)]);
  if (!group) throw new HttpsError("not-found", "找不到這個群組");
  const p = core.permsOf(group, uid, user);
  if (!perms.some((k) => p[k])) {
    throw new HttpsError("permission-denied", `你在這個群組沒有「${perms.map((k) => PERM_LABEL[k]).join("／")}」權限`);
  }
  return { uid, user, group, perms: p };
}

// 需要能管理某場揪團：揪團管理權限，或自己開的團（且仍有開團權限）
async function requireEventAdmin(req, eventId) {
  const uid = requireAuth(req);
  const snap = await db().doc(`events/${String(eventId)}`).get();
  if (!snap.exists) throw new HttpsError("not-found", "找不到這場揪團");
  const ev = snap.data();
  if (!ev.groupId) {
    // 沒有群組的舊資料，只有總管理員能處理
    const r = await requireSuper(req);
    return { ...r, ref: snap.ref, ev };
  }
  const [user, group] = await Promise.all([core.getUser(uid), core.getGroup(ev.groupId)]);
  if (!group || !core.canManageEvent(group, ev, uid, user)) {
    throw new HttpsError("permission-denied", "你沒有管理這場揪團的權限");
  }
  return { uid, user, group, ref: snap.ref, ev };
}

function toHttpsError(err) {
  if (err instanceof HttpsError) return err;
  if (err instanceof core.AppError) return new HttpsError("failed-precondition", err.message, { code: err.code });
  console.error(err);
  return new HttpsError("internal", "系統發生錯誤，請稍後再試");
}

function cleanStr(v, max) {
  return String(v == null ? "" : v).trim().slice(0, max);
}

// ---------- 登入：LIFF ID Token 換 Firebase Custom Token ----------
exports.lineLogin = onCall(async (req) => {
  const idToken = req.data && req.data.idToken;
  if (!idToken) throw new HttpsError("invalid-argument", "缺少 idToken");
  let profile;
  try {
    profile = await line.verifyIdToken(idToken, LINE_LOGIN_CHANNEL_ID.value());
  } catch (e) {
    throw new HttpsError("unauthenticated", "LINE 登入驗證失敗，請重新登入", { reason: e.lineError || e.message });
  }
  const uid = profile.sub;
  let displayName = profile.name || "";
  let pictureUrl = profile.picture || "";
  // ID Token 裡沒有名稱時，改用 Access Token 向 LINE 查詢
  if ((!displayName || !pictureUrl) && req.data.accessToken) {
    try {
      const p = await line.getProfileByAccessToken(String(req.data.accessToken), LINE_LOGIN_CHANNEL_ID.value());
      if (p.userId === uid) {
        displayName = displayName || p.displayName;
        pictureUrl = pictureUrl || p.pictureUrl;
      }
    } catch (e) {
      console.warn("getProfileByAccessToken failed", e.message);
    }
  }
  const user = await core.upsertUser({ uid, displayName, pictureUrl });
  const token = await getAuth().createCustomToken(uid);
  return { token, role: user.role };
});

// 每次打開網站時同步 LINE 名稱與頭像（使用者改了 LINE 名稱也會更新）
exports.refreshProfile = onCall(async (req) => {
  const uid = requireAuth(req);
  const accessToken = req.data && req.data.accessToken;
  if (!accessToken) throw new HttpsError("invalid-argument", "缺少 accessToken");
  let p;
  try {
    p = await line.getProfileByAccessToken(String(accessToken), LINE_LOGIN_CHANNEL_ID.value());
  } catch (e) {
    throw new HttpsError("unauthenticated", e.message);
  }
  if (p.userId !== uid) throw new HttpsError("permission-denied", "LINE 帳號不符");
  await core.upsertUser({ uid, displayName: p.displayName, pictureUrl: p.pictureUrl });
  return { displayName: p.displayName };
});

// 從群組字卡點進網站時，把使用者加入該群組
exports.linkGroup = onCall(async (req) => {
  const uid = requireAuth(req);
  const gid = cleanStr(req.data.groupId, 80);
  const group = await core.getGroup(gid);
  if (!group) {
    console.warn("linkGroup: group not found", { uid, gid });
    throw new HttpsError("not-found", "找不到這個群組，請在群組裡輸入「揪團」後再從字卡點進來");
  }
  if (group.active === false) {
    console.warn("linkGroup: bot left group", { uid, gid });
    throw new HttpsError("failed-precondition", "打球啦已經不在這個群組裡了");
  }
  const joined = !(group.members || []).includes(uid);
  await core.ensureMember(gid, uid, group);
  return { name: group.name, joined };
});

// 群組設定（群組管理員）：群組裡輸入「揪團」時顯示幾筆
const LIST_LIMIT_DEFAULT = 5;
const LIST_LIMIT_MAX = 10; // LINE 輪播最多 12 張，保留餘裕
exports.adminSetGroupSettings = onCall(async (req) => {
  const gid = cleanStr(req.data.groupId, 80);
  await requireGroupPerm(req, gid, ["admin"]);
  const n = Number(req.data.listLimit);
  if (!Number.isInteger(n) || n < 1 || n > LIST_LIMIT_MAX) {
    throw new HttpsError("invalid-argument", `顯示筆數需為 1–${LIST_LIMIT_MAX}`);
  }
  await db().doc(`groups/${gid}`).update({ listLimit: n });
  return { listLimit: n };
});

// ---------- 一般用戶：報名 / 取消 ----------
exports.joinEvent = onCall(async (req) => {
  const uid = requireAuth(req);
  try {
    const user = await core.getUser(uid);
    const r = await core.joinEvent({ eventId: String(req.data.eventId), uid, name: user && user.displayName });
    return { result: r.result, position: r.position };
  } catch (e) {
    throw toHttpsError(e);
  }
});

exports.cancelEvent = onCall(async (req) => {
  const uid = requireAuth(req);
  try {
    const r = await core.cancelEvent({ eventId: String(req.data.eventId), uid });
    return { result: r.result, promoted: r.promoted ? r.promoted.name : null };
  } catch (e) {
    throw toHttpsError(e);
  }
});

// ---------- 群組管理員：揪團 ----------
exports.adminSaveEvent = onCall(async (req) => {
  const d = req.data || {};
  const startAt = Number(d.startAt);
  const endAt = Number(d.endAt);
  const capacity = Number(d.capacity);
  const groupId = cleanStr(d.groupId, 80);
  const data = {
    title: cleanStr(d.title, 40) || "匹克球揪團",
    location: cleanStr(d.location, 60),
    courts: cleanStr(d.courts, 120),
    note: cleanStr(d.note, 200),
    capacity,
    cancelLock24h: !!d.cancelLock24h,
    status: d.status === "closed" ? "closed" : "open",
  };
  if (!groupId) throw new HttpsError("invalid-argument", "請選擇群組");
  if (!data.location) throw new HttpsError("invalid-argument", "請填寫地點");
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    throw new HttpsError("invalid-argument", "開始 / 結束時間不正確");
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 200) {
    throw new HttpsError("invalid-argument", "人數上限需為 1–200 的整數");
  }
  // 新增：目標群組要有開團權限；編輯並換群組：目標群組要有開團或揪團管理權限
  const { uid } = await requireGroupPerm(req, groupId, d.id ? ["create", "manage"] : ["create"]);
  data.groupId = groupId;
  data.startAt = Timestamp.fromMillis(startAt);
  data.endAt = Timestamp.fromMillis(endAt);
  data.updatedAt = FieldValue.serverTimestamp();

  if (d.id) {
    // 編輯時也要能管理這場揪團
    const { ref, ev: old, user } = await requireEventAdmin(req, d.id);
    const batch = db().batch();
    batch.update(ref, data);
    const by = core.who(uid, user && user.displayName);
    // 人數上限變更會讓正取／候補移動；開放／關閉報名也記錄
    if (old.capacity !== capacity) {
      batch.set(ref.collection("logs").doc(), { action: "capacity", from: old.capacity, to: capacity, by, source: "web", ts: Date.now(), at: FieldValue.serverTimestamp() });
    }
    if ((old.status || "open") !== data.status) {
      batch.set(ref.collection("logs").doc(), { action: "status", to: data.status, by, source: "web", ts: Date.now(), at: FieldValue.serverTimestamp() });
    }
    await batch.commit();
    return { id: ref.id };
  }
  const ref = await db().collection("events").add({
    ...data,
    entries: [],
    memberIds: [],
    createdAt: FieldValue.serverTimestamp(),
    createdBy: uid,
  });
  return { id: ref.id };
});

exports.adminDeleteEvent = onCall(async (req) => {
  const { ref } = await requireEventAdmin(req, req.data.eventId);
  await db().recursiveDelete(ref); // 連同異動紀錄（logs 子集合）一起刪除
  return { ok: true };
});

exports.adminSetEventStatus = onCall(async (req) => {
  const { ref, ev, uid, user } = await requireEventAdmin(req, req.data.eventId);
  const status = req.data.status === "closed" ? "closed" : "open";
  const batch = db().batch();
  batch.update(ref, { status, updatedAt: FieldValue.serverTimestamp() });
  if ((ev.status || "open") !== status) {
    batch.set(ref.collection("logs").doc(), {
      action: "status", to: status, by: core.who(uid, user && user.displayName), source: "web",
      ts: Date.now(), at: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
  return { status };
});

exports.adminAddEntry = onCall(async (req) => {
  const { uid, user } = await requireEventAdmin(req, req.data.eventId);
  const name = cleanStr(req.data.name, 30);
  const memberUid = cleanStr(req.data.memberUid, 80);
  if (!name && !memberUid) throw new HttpsError("invalid-argument", "請輸入名字或選擇群組成員");
  try {
    const r = await core.adminAddEntry({ eventId: String(req.data.eventId), name, memberUid, by: uid, byName: user && user.displayName });
    return { position: r.position, name: r.entry.name };
  } catch (e) {
    throw toHttpsError(e);
  }
});

exports.adminRemoveEntry = onCall(async (req) => {
  const { uid, user } = await requireEventAdmin(req, req.data.eventId);
  try {
    const r = await core.cancelEvent({
      eventId: String(req.data.eventId), uid: String(req.data.uid), force: true,
      by: uid, byName: user && user.displayName,
    });
    return { promoted: r.promoted ? r.promoted.name : null };
  } catch (e) {
    throw toHttpsError(e);
  }
});

// 把報名名單上的某人換成群組成員（memberUid）或手動輸入的名字（name），位置不變；
// 這場有比賽時，進行中與未開始的場次一併換人
exports.adminReplaceEntry = onCall(async (req) => {
  const { uid, user } = await requireEventAdmin(req, req.data.eventId);
  const oldUid = cleanStr(req.data.uid, 80);
  const memberUid = cleanStr(req.data.memberUid, 80);
  const name = cleanStr(req.data.name, 30);
  if (!oldUid) throw new HttpsError("invalid-argument", "缺少要替換的人");
  if (!name && !memberUid) throw new HttpsError("invalid-argument", "請輸入名字或選擇群組成員");
  try {
    const r = await match.replaceEntry({
      eventId: String(req.data.eventId), oldUid, newUid: memberUid, newName: name,
      by: uid, byName: user && user.displayName,
    });
    return { name: r.entry.name, games: r.games, position: r.position };
  } catch (e) {
    throw toHttpsError(e);
  }
});

// 能管理這場揪團的人：列出群組成員（沒被封鎖、有名字的），給報名名單與比賽名單挑人用
exports.adminListEventCandidates = onCall({ secrets: [LINE_CHANNEL_ACCESS_TOKEN] }, async (req) => {
  const { group } = await requireEventAdmin(req, req.data.eventId);
  if (!group) return { members: [] };
  const ids = [...new Set([...(group.members || []), ...(group.admins || [])])].filter((id) => core.isPickableMember(group, id));
  const snaps = ids.length ? await db().getAll(...ids.map((id) => db().doc(`users/${id}`))) : [];
  const users = snaps.map((s) => (s.exists ? s.data() : null));
  // 還沒有名字的人：向 LINE 補查（每次最多 30 位）
  const token = LINE_CHANNEL_ACCESS_TOKEN.value();
  const missing = ids.map((id, i) => ({ id, i })).filter(({ i }) => !(users[i] && users[i].displayName)).slice(0, 30);
  await Promise.all(missing.map(async ({ id, i }) => {
    const name = await syncMemberProfile(group.id, group.type, id, token, users[i]);
    if (name) users[i] = { ...(users[i] || {}), ...(await core.getUser(id)) };
  }));
  const members = ids
    .map((id, i) => ({ uid: id, name: (users[i] && users[i].displayName) || "", pictureUrl: (users[i] && users[i].pictureUrl) || "" }))
    .filter((m) => m.name)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"));
  return { members };
});

// 報名異動紀錄（能管理這場揪團的人可以看），新的在前，最多 500 筆
exports.adminListEventLogs = onCall(async (req) => {
  const { ref } = await requireEventAdmin(req, req.data.eventId);
  const snap = await ref.collection("logs").orderBy("ts", "desc").limit(500).get();
  const logs = snap.docs.map((d) => {
    const x = d.data();
    delete x.at;
    return { id: d.id, ...x };
  });
  return { logs };
});

// ---------- 比賽模式 ----------
// op：setup 設定並排賽程、shuffle 重新排、start 開始、update 換人/改設定、lineup 單場換人、score 輸入比分、
//     void 作廢、end 結束、resume 繼續、delete 刪除比賽
const MATCH_OPS = ["setup", "shuffle", "start", "update", "lineup", "score", "void", "end", "resume", "delete"];
exports.matchAction = onCall(async (req) => {
  const uid = requireAuth(req);
  const d = req.data || {};
  if (!MATCH_OPS.includes(d.op)) throw new HttpsError("invalid-argument", "未知的操作");
  try {
    const r = await match.applyMatchOp({ eventId: String(d.eventId || ""), uid, op: d.op, data: d });
    return { ok: true, status: r.match ? r.match.status : null };
  } catch (e) {
    if (e instanceof core.AppError && e.code === "forbidden") throw new HttpsError("permission-denied", e.message);
    throw toHttpsError(e);
  }
});

// ---------- 群組管理員：成員 ----------

// 列出群組成員（含名稱、頭像、權限、是否封鎖）：群組管理員或有人員封鎖權限的人可看
exports.adminListGroupMembers = onCall({ secrets: [LINE_CHANNEL_ACCESS_TOKEN] }, async (req) => {
  const { group } = await requireGroupPerm(req, cleanStr(req.data.groupId, 80), ["admin", "block"]);
  const ids = [...new Set([
    ...(group.members || []), ...(group.admins || []), ...(group.blocked || []),
    ...(group.canCreate || []), ...(group.canManage || []), ...(group.canBlock || []),
  ])];
  const refs = ids.map((id) => db().doc(`users/${id}`));
  const snaps = refs.length ? await db().getAll(...refs) : [];
  const users = snaps.map((s) => (s.exists ? s.data() : null));

  // 還沒有名字、而且還在群組裡的人：向 LINE 補查（每次最多 30 位，避免等太久）
  const token = LINE_CHANNEL_ACCESS_TOKEN.value();
  const missing = ids
    .map((id, i) => ({ id, i }))
    .filter(({ id, i }) => !(users[i] && users[i].displayName) && (group.members || []).includes(id))
    .slice(0, 30);
  await Promise.all(missing.map(async ({ id, i }) => {
    const name = await syncMemberProfile(group.id, group.type, id, token, users[i]);
    if (name) users[i] = { ...(users[i] || {}), ...(await core.getUser(id)) };
  }));

  const members = users.map((u0, i) => {
    const u = u0 || {};
    return {
      uid: ids[i],
      name: u.displayName || "（查不到名字的用戶）",
      pictureUrl: u.pictureUrl || "",
      isGroupAdmin: (group.admins || []).includes(ids[i]),
      isSuper: u.role === "admin",
      canCreate: (group.canCreate || []).includes(ids[i]),
      canManage: (group.canManage || []).includes(ids[i]),
      canBlock: (group.canBlock || []).includes(ids[i]),
      blocked: (group.blocked || []).includes(ids[i]),
      inGroup: (group.members || []).includes(ids[i]),
    };
  });
  return { members };
});

/**
 * 設定群組成員：
 *  blocked                          需要「人員封鎖」權限（不能封鎖總管理員、群組管理員）
 *  isGroupAdmin / canCreate / canManage / canBlock   需要是群組管理員
 */
exports.adminSetGroupMember = onCall(async (req) => {
  const gid = cleanStr(req.data.groupId, 80);
  const d = req.data || {};
  const wantsPerm = ["isGroupAdmin", "canCreate", "canManage", "canBlock"].some((k) => d[k] !== undefined);
  const { uid: me, group } = await requireGroupPerm(req, gid, wantsPerm ? ["admin"] : ["block"]);
  const target = cleanStr(d.uid, 80);
  if (!target) throw new HttpsError("invalid-argument", "缺少使用者");
  if (target === me) throw new HttpsError("failed-precondition", "不能變更自己的權限或封鎖自己");
  const targetUser = await core.getUser(target);
  if (core.isSuper(targetUser)) throw new HttpsError("failed-precondition", "不能變更總管理員");

  const ref = db().doc(`groups/${gid}`);
  const patch = {};
  const toggle = (field, on) => { patch[field] = on ? FieldValue.arrayUnion(target) : FieldValue.arrayRemove(target); };
  if (d.blocked !== undefined) {
    if (d.blocked && (group.admins || []).includes(target)) throw new HttpsError("failed-precondition", "不能封鎖群組管理員");
    toggle("blocked", !!d.blocked);
  }
  if (d.isGroupAdmin !== undefined) toggle("admins", !!d.isGroupAdmin);
  if (d.canCreate !== undefined) toggle("canCreate", !!d.canCreate);
  if (d.canManage !== undefined) toggle("canManage", !!d.canManage);
  if (d.canBlock !== undefined) toggle("canBlock", !!d.canBlock);
  // 給了任何權限的人一定是群組成員
  if (wantsPerm && [d.isGroupAdmin, d.canCreate, d.canManage, d.canBlock].some((v) => v === true)) {
    patch.members = FieldValue.arrayUnion(target);
  }
  await ref.update(patch);
  return { ok: true };
});

// 改群組顯示名稱（群組管理員）
exports.adminRenameGroup = onCall(async (req) => {
  await requireGroupPerm(req, cleanStr(req.data.groupId, 80), ["admin"]);
  const gid = cleanStr(req.data.groupId, 80);
  const name = cleanStr(req.data.name, 30);
  if (!name) throw new HttpsError("invalid-argument", "請輸入群組名稱");
  const ref = db().doc(`groups/${gid}`);
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "找不到這個群組");
  await ref.update({ name });
  return { ok: true };
});

// 刪除 Bot 已離開的群組，連同該群組的揪團（只有總管理員）
exports.adminDeleteGroup = onCall(async (req) => {
  await requireSuper(req);
  const gid = cleanStr(req.data.groupId, 80);
  const ref = db().doc(`groups/${gid}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "找不到這個群組");
  if (snap.data().active !== false) throw new HttpsError("failed-precondition", "Bot 還在這個群組裡，請先把 Bot 移出群組再刪除");
  const evs = await db().collection("events").where("groupId", "==", gid).get();
  // 揪團連同異動紀錄（logs 子集合）一起刪除
  for (const d of evs.docs) await db().recursiveDelete(d.ref);
  await ref.delete();
  return { deletedEvents: evs.size };
});

// ---------- 總管理員 ----------
exports.adminSetUser = onCall(async (req) => {
  const { uid: me } = await requireSuper(req);
  const target = String(req.data.uid || "");
  if (!target) throw new HttpsError("invalid-argument", "缺少使用者");
  if (target === me) throw new HttpsError("failed-precondition", "不能變更自己的權限");
  const ref = db().doc(`users/${target}`);
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "找不到這位使用者");
  if (req.data.role !== undefined) await ref.update({ role: req.data.role === "admin" ? "admin" : "user" });
  return { ok: true };
});

// ---------- LINE Bot Webhook ----------
exports.lineWebhook = onRequest(
  { secrets: [LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN], invoker: "public" },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }
    const ok = line.verifySignature(req.rawBody, req.get("x-line-signature"), LINE_CHANNEL_SECRET.value());
    if (!ok) {
      res.status(401).send("Bad signature");
      return;
    }
    const events = (req.body && req.body.events) || [];
    await Promise.all(
      events.map((ev) => handleLineEvent(ev).catch((e) => console.error("handleLineEvent error", e)))
    );
    res.status(200).send("ok");
  }
);

/**
 * 群組成員還沒有名字時，向 LINE 查詢名稱與頭像並存起來。
 * 對方不需要加好友或授權；查不到就略過。回傳名稱（或空字串）。
 */
async function syncMemberProfile(gid, type, uid, token, knownUser) {
  try {
    const user = knownUser !== undefined ? knownUser : await core.getUser(uid);
    if (user && user.displayName) return user.displayName;
    const source = type === "room" ? { type: "room", roomId: gid, userId: uid } : { type: "group", groupId: gid, userId: uid };
    const p = await line.getProfile(source, token);
    if (!p.displayName) return "";
    await core.upsertUser({ uid, displayName: p.displayName, pictureUrl: p.pictureUrl });
    return p.displayName;
  } catch (e) {
    console.warn("syncMemberProfile failed", uid, e.message);
    return "";
  }
}

// 群組 / 多人聊天室的 ID（一對一聊天為 null）
function chatGroupId(source) {
  if (!source) return null;
  if (source.type === "group") return source.groupId;
  if (source.type === "room") return source.roomId;
  return null;
}

async function handleLineEvent(ev) {
  const token = LINE_CHANNEL_ACCESS_TOKEN.value();
  const liffId = LIFF_ID.value();
  const iconUrl = siteIcon();
  const gid = chatGroupId(ev.source);
  const userId = ev.source && ev.source.userId;
  const sayText = (t) => line.reply(ev.replyToken, { type: "text", text: t }, token);

  // Bot 被加入群組 / 聊天室
  if (ev.type === "join" && gid) {
    const summary = ev.source.type === "group" ? await line.getGroupSummary(gid, token) : { name: "", pictureUrl: "" };
    await core.registerGroup({ gid, type: ev.source.type, name: summary.name, pictureUrl: summary.pictureUrl });
    await sayText(`大家好！我是打球啦 🎉\n在群組輸入「揪團」就能查看近期場次並報名。\n輸入「教學」可以看使用說明。\n\n揪團網站（點進去會自動加入這個群組）：\nhttps://liff.line.me/${liffId}?g=${encodeURIComponent(gid)}`);
    return;
  }
  // Bot 離開群組
  if (ev.type === "leave" && gid) {
    await db().doc(`groups/${gid}`).update({ active: false }).catch(() => {});
    return;
  }
  // 有人加入 / 離開群組
  if (ev.type === "memberJoined" && gid) {
    for (const m of (ev.joined && ev.joined.members) || []) {
      if (!m.userId) continue;
      await core.ensureMember(gid, m.userId);
      await syncMemberProfile(gid, ev.source.type, m.userId, token);
    }
    return;
  }
  if (ev.type === "memberLeft" && gid) {
    for (const m of (ev.left && ev.left.members) || []) {
      if (m.userId) await core.removeMember(gid, m.userId);
    }
    return;
  }

  // 在群組裡發言或按按鈕的人，記錄為群組成員（Bot 加入前就存在的群組也會自動建立）
  let group = null;
  if (gid && userId) {
    group = await core.getGroup(gid);
    if (!group) {
      const summary = ev.source.type === "group" ? await line.getGroupSummary(gid, token) : { name: "", pictureUrl: "" };
      await core.registerGroup({ gid, type: ev.source.type, name: summary.name, pictureUrl: summary.pictureUrl });
      group = await core.getGroup(gid);
    }
    const isNewMember = !(group.members || []).includes(userId);
    group = await core.ensureMember(gid, userId, group);
    if (isNewMember) await syncMemberProfile(gid, ev.source.type, userId, token);
  }

  if (ev.type === "message" && ev.message.type === "text") {
    const msg = ev.message.text.trim();
    if (/^開團/.test(msg)) {
      await handleCreateCommand(ev, msg, gid, group, userId, sayText);
      return;
    }
    const pm = msg.match(PUBLISH_RE);
    if (pm) {
      if (!gid) await sayText("請在群組裡輸入「發布結果」，會發布那個群組的比賽結果");
      else await handlePublish(ev, gid, group, pm[1] ? { m: Number(pm[1]), d: Number(pm[2]) } : null, sayText, liffId, iconUrl, token);
      return;
    }
    if (ROSTER_KEYWORDS.includes(msg) || SCHEDULE_KEYWORDS.includes(msg)) {
      await handleMatchInfo(ev, ROSTER_KEYWORDS.includes(msg) ? "roster" : "schedule", gid, userId, sayText, liffId, iconUrl, token);
      return;
    }
    // 比賽比分：私訊或群組都可以（群組只列出這個群組的場次）
    if (userId && SCORE_KEYWORDS.includes(msg)) {
      await handleScoreStart(ev, userId, gid, sayText, liffId, token);
      return;
    }
    const sm = userId ? msg.match(SCORE_RE) : null;
    if (sm && (await handleScoreInput(ev, userId, gid, Number(sm[1]), Number(sm[2]), sayText, token))) return;
    if (LIST_KEYWORDS.includes(msg)) {
      let list;
      if (gid) {
        const limit = Math.min(Math.max(Number(group && group.listLimit) || LIST_LIMIT_DEFAULT, 1), LIST_LIMIT_MAX);
        list = (await core.upcomingEvents(gid, limit)).map((e) => ({ ...e, groupName: group && group.name }));
      } else if (userId) {
        // 一對一聊天：顯示使用者所在所有群組的揪團，並標示群組名稱
        const groups = await core.groupsOfUser(userId);
        const names = Object.fromEntries(groups.map((g) => [g.id, g.name]));
        list = (await core.upcomingEvents(groups.map((g) => g.id), 5)).map((e) => ({ ...e, groupName: names[e.groupId] }));
      } else {
        list = [];
      }
      if (!list.length) {
        await sayText(gid ? "這個群組目前沒有即將到來的揪團喔！" : "你所在的群組目前沒有即將到來的揪團喔！");
      } else {
        await line.reply(ev.replyToken, eventsCarousel(list, liffId, iconUrl), token);
      }
    } else if (HELP_KEYWORDS.includes(msg)) {
      const g = gid ? `&g=${encodeURIComponent(gid)}` : "";
      await sayText(`📖 使用教學\nhttps://liff.line.me/${liffId}?view=help${g}\n\n在群組輸入「揪團」即可查看近期場次並報名。`);
    }
    return;
  }

  if (ev.type === "postback") {
    const params = new URLSearchParams(ev.postback.data);
    const action = params.get("a");
    const eventId = params.get("e");
    if (action === "cd" || action === "xd") {
      await handleDraft(ev, params, userId, sayText, liffId, iconUrl, token);
      return;
    }
    if (["mpick", "mredo", "msend"].includes(action) && userId) {
      await handleScorePostback(ev, action, params, userId, gid, sayText, token);
      return;
    }
    // 「先不要 / 按錯了」：不需要回覆
    if (!eventId || !["join", "cancel", "cjoin", "ccancel"].includes(action)) return;

    if (!userId) {
      await sayText("⚠️ 無法取得你的 LINE 身分，請先將「打球啦」加為好友後再試一次");
      return;
    }
    // 確認按鈕只有本人按才有效
    if ((action === "cjoin" || action === "ccancel") && params.get("u") !== userId) {
      await sayText(`⚠️ 這個確認按鈕不是給你的喔，請點字卡上的「${action === "cjoin" ? "報名 +1" : "取消 -1"}」`);
      return;
    }

    const profile = await line.getProfile(ev.source, token);
    const user = await core.upsertUser({ uid: userId, displayName: profile.displayName, pictureUrl: profile.pictureUrl });
    const name = user.displayName || profile.displayName || "LINE 用戶";

    const snap = await db().doc(`events/${eventId}`).get();
    if (!snap.exists) {
      await sayText("⚠️ 找不到這場揪團，可能已被管理員刪除");
      return;
    }
    const event = { id: snap.id, ...snap.data() };
    const eventGroup = event.groupId === (group && group.id) ? group : await core.getGroup(event.groupId);

    // 第一步：檢查後跳出確認視窗
    if (action === "join" || action === "cancel") {
      const blocker = action === "join" ? core.joinBlocker(event, userId, eventGroup, user) : core.cancelBlocker(event, userId);
      if (blocker) {
        await sayText(`${name}：${blocker}\n${eventLabel(event)}`);
        return;
      }
      await line.reply(ev.replyToken, confirmMessage(action, { name, uid: userId, ev: event }), token);
      return;
    }

    // 第二步：本人按下確定 → 執行並回覆結果與最新字卡
    try {
      let text;
      let result;
      if (action === "cjoin") {
        result = await core.joinEvent({ eventId, uid: userId, name, source: "line" });
        const pos = result.position;
        if (result.result === "already") {
          text = pos.type === "main" ? `${name} 已經報名過囉（正取第 ${pos.n} 位）` : `${name} 已經在候補名單囉（候補第 ${pos.n} 位）`;
        } else if (pos.type === "main") {
          text = `✅ ${name} 報名成功！正取第 ${pos.n} 位`;
        } else {
          text = `⏳ ${name} 已登記候補第 ${pos.n} 位，有人取消時會自動遞補`;
        }
      } else {
        result = await core.cancelEvent({ eventId, uid: userId, source: "line" });
        text = `👋 ${name} 已取消報名`;
        if (result.promoted) text += `\n🎉 ${result.promoted.name} 由候補遞補為正取！`;
      }
      const cardEv = { ...result.ev, groupName: eventGroup && eventGroup.name };
      await line.reply(ev.replyToken, [{ type: "text", text }, eventMessage(cardEv, liffId, text, iconUrl)], token);
    } catch (e) {
      if (!(e instanceof core.AppError)) console.error(e);
      await sayText(`⚠️ ${name}：${e instanceof core.AppError ? e.message : "系統忙碌，請稍後再試"}`);
    }
  }
}

// 字卡標題的匹克球拍圖示（其他線條圖示放在同一個網站的 icons/ 底下）
function siteIcon() {
  return `${SITE_URL.value().replace(/\/$/, "")}/paddle.png`;
}

// ---------- 開團指令 ----------

// 這個人可以開團的群組（在群組內傳指令 = 只看這個群組）
async function creatableGroups(userId, gid, group) {
  const user = await core.getUser(userId);
  if (gid) return group && core.permsOf(group, userId, user).create ? [group] : [];
  let groups;
  if (core.isSuper(user)) {
    const snap = await db().collection("groups").where("active", "==", true).get();
    groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } else {
    groups = await core.groupsOfUser(userId);
  }
  return groups
    .filter((g) => g.active !== false && core.permsOf(g, userId, user).create)
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-Hant"));
}

async function handleCreateCommand(ev, msg, gid, group, userId, sayText) {
  const token = LINE_CHANNEL_ACCESS_TOKEN.value();
  if (!userId) {
    await sayText("⚠️ 無法取得你的 LINE 身分，請先將「打球啦」加為好友後再試一次");
    return;
  }
  const groups = await creatableGroups(userId, gid, group);
  if (!groups.length) {
    // 群組裡沒有權限的人：不回應，避免一般聊天剛好打到「開團」被打擾
    if (!gid) await sayText("⚠️ 你沒有任何群組的「開啟揪團」權限，請聯繫群組管理員");
    return;
  }
  // 只輸入「開團」或「開團說明」：回覆格式
  if (/^開團\s*(說明|格式|教學)?$/.test(msg) && !msg.includes("\n")) {
    await sayText(FORMAT_HELP);
    return;
  }
  const parsed = parseCreateCommand(msg);
  if (!parsed.ok) {
    await sayText(`⚠️ 開團資料不完整：${parsed.error}\n\n${FORMAT_HELP}`);
    return;
  }
  // 先存成草稿，等本人按「確定開團」才真正建立
  const draft = await db().collection("drafts").add({
    uid: userId,
    data: parsed.data,
    groupIds: groups.map((g) => g.id),
    createdAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 3600e3),
  });
  await line.reply(ev.replyToken, createPreviewMessage(parsed.data, groups, draft.id, siteIcon()), token);
}

async function handleDraft(ev, params, userId, sayText, liffId, iconUrl, token) {
  const ref = db().doc(`drafts/${params.get("d")}`);
  const snap = await ref.get();
  if (!snap.exists) {
    await sayText("這個開團預覽已經處理過或失效了，請重新傳送開團指令");
    return;
  }
  const draft = snap.data();
  if (draft.uid !== userId) {
    await sayText("⚠️ 只有傳送開團指令的人可以確認");
    return;
  }
  if (params.get("a") === "xd") {
    await ref.delete();
    await sayText("已取消開團");
    return;
  }
  if (draft.expiresAt && draft.expiresAt.toMillis() < Date.now()) {
    await ref.delete();
    await sayText("這個開團預覽已超過 24 小時，請重新傳送開團指令");
    return;
  }
  const gid = params.get("g");
  if (!(draft.groupIds || []).includes(gid)) {
    await sayText("⚠️ 群組不正確，請重新傳送開團指令");
    return;
  }
  // 再確認一次權限（預覽之後權限可能被拿掉）
  const [user, group] = await Promise.all([core.getUser(userId), core.getGroup(gid)]);
  if (!group || group.active === false || !core.permsOf(group, userId, user).create) {
    await sayText("⚠️ 你在這個群組沒有「開啟揪團」權限了");
    return;
  }
  const d = draft.data;
  if (d.startAt <= Date.now()) {
    await ref.delete();
    await sayText("⚠️ 開團時間已經過了，請重新傳送開團指令");
    return;
  }
  const data = {
    groupId: gid,
    title: d.title,
    location: d.location,
    courts: "",
    note: d.note || "",
    capacity: d.capacity,
    cancelLock24h: true,
    status: "open",
    startAt: Timestamp.fromMillis(d.startAt),
    endAt: Timestamp.fromMillis(d.endAt),
    entries: [],
    memberIds: [],
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    createdBy: userId,
  };
  const evRef = await db().collection("events").add(data);
  await ref.delete();
  const text = `✅ 已在「${group.name}」開團！\n在群組輸入「揪團」就能看到並報名。`;
  await line.reply(ev.replyToken, [
    { type: "text", text },
    eventMessage({ ...data, id: evRef.id, groupName: group.name }, liffId, text, iconUrl),
  ], token);
}

function eventLabel(ev) {
  return `${ev.title || "匹克球揪團"}｜${fmtRange(ev.startAt.toMillis(), ev.endAt.toMillis())}`;
}

// ---------- 比賽模式：私訊輸入比分 ----------
// 流程：傳「比分」→ 選場次（只有一場時略過）→ 輸入「11-7」→ 按「確認比分無誤」
const SCORE_STATE_MS = 15 * 60 * 1000; // 選好場次後 15 分鐘內輸入比分
const stateRef = (uid) => db().doc(`chatStates/${uid}`);

// 這個人現在可以輸入比分的場次：自己在場上的，或有管理權限的揪團裡所有進行中的場次
// onlyGid：在群組裡輸入時，只看這個群組
async function scorableGames(userId, onlyGid) {
  const user = await core.getUser(userId);
  let groups;
  if (onlyGid) {
    const g = await core.getGroup(onlyGid);
    groups = g ? [g] : [];
  } else if (core.isSuper(user)) {
    const snap = await db().collection("groups").where("active", "==", true).get();
    groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } else {
    groups = (await core.groupsOfUser(userId)).filter((g) => g.active !== false);
  }
  const byId = new Map(groups.map((g) => [g.id, g]));
  const ids = [...byId.keys()];
  const from = Timestamp.fromMillis(Date.now() - 3 * core.DAY_MS);
  const to = Timestamp.fromMillis(Date.now() + core.DAY_MS);
  const items = [];
  for (let i = 0; i < ids.length; i += 30) {
    const chunk = ids.slice(i, i + 30);
    const q = db().collection("events").where("groupId", chunk.length === 1 ? "==" : "in", chunk.length === 1 ? chunk[0] : chunk)
      .where("startAt", ">=", from).where("startAt", "<=", to);
    const snap = await q.get();
    for (const d of snap.docs) {
      const ev = { id: d.id, ...d.data() };
      const m = ev.match;
      if (!m || m.status !== "running") continue;
      const group = byId.get(ev.groupId);
      const canManage = core.canManageEvent(group, ev, userId, user);
      const names = match.nameMap(m);
      for (const g of m.games) {
        if (g.status !== "playing") continue;
        const mine = [...g.a, ...g.b].includes(userId);
        if (mine || canManage) items.push({ ev, game: g, names, mine, groupName: group && group.name });
      }
    }
  }
  items.sort((x, y) => (y.mine - x.mine) || (x.groupName || "").localeCompare(y.groupName || "") || x.ev.startAt.toMillis() - y.ev.startAt.toMillis() || x.game.court - y.game.court);
  return items;
}

function scorePrompt(it, who) {
  const g = it.game;
  return `${who ? `${who}，` : ""}🏓 ${it.groupName ? it.groupName + "｜" : ""}${it.ev.title || "匹克球揪團"}\n場地 ${g.court}｜第 ${g.no} 場\n\nA 隊：${match.teamName({ players: [] }, g.a, it.names)}\nB 隊：${match.teamName({ players: [] }, g.b, it.names)}\n\n請輸入比分（A 隊在前），例如：11-7`;
}

// 記住「這個人在哪個聊天室選了哪一場」；chat = 群組 ID 或 "user"（私訊）
async function setScoreState(userId, it, gid) {
  await stateRef(userId).set({ eventId: it.ev.id, gameId: it.game.id, chat: gid || "user", expiresAt: Date.now() + SCORE_STATE_MS });
}

// 群組裡的回覆加上名字，讓大家知道是誰在輸入
async function whoInGroup(userId, gid) {
  if (!gid) return "";
  const u = await core.getUser(userId);
  return (u && u.displayName) || "";
}

async function handleScoreStart(ev, userId, gid, sayText, liffId, token) {
  const items = await scorableGames(userId, gid);
  const who = await whoInGroup(userId, gid);
  if (!items.length) {
    await sayText(`${who ? `${who}，` : ""}目前沒有你可以輸入比分的場次。\n比賽進行中時，場上的參賽者或該場的管理者可以輸入比分。`);
    return;
  }
  if (items.length === 1) {
    await setScoreState(userId, items[0], gid);
    await sayText(scorePrompt(items[0], who));
    return;
  }
  await line.reply(ev.replyToken, matchPickMessage(items, liffId), token);
}

// 讀取某場次，並確認這個人可以輸入比分
async function loadScorable(userId, eventId, gameId) {
  const snap = await db().doc(`events/${String(eventId)}`).get();
  if (!snap.exists) return { error: "找不到這場揪團" };
  const ev = { id: snap.id, ...snap.data() };
  const m = ev.match;
  if (!m || m.status !== "running") return { error: "這場比賽沒有在進行中" };
  const g = m.games.find((x) => x.id === gameId);
  if (!g) return { error: "找不到這個場次，請重新輸入「比分」" };
  if (g.status !== "playing") return { error: `第 ${g.no} 場已經${g.status === "done" ? "送出比分" : "結束"}了` };
  const [user, group] = await Promise.all([core.getUser(userId), core.getGroup(ev.groupId)]);
  const mine = [...g.a, ...g.b].includes(userId);
  if (!mine && !(group && core.canManageEvent(group, ev, userId, user))) return { error: "只有這場的參賽者或管理者可以輸入比分" };
  return { it: { ev, game: g, names: match.nameMap(m), mine, groupName: group && group.name } };
}

// 回傳 true = 已處理；群組裡沒有選場次的人打數字（一般聊天）不回應
async function handleScoreInput(ev, userId, gid, sa, sb, sayText, token) {
  const st = await stateRef(userId).get();
  const s = st.exists ? st.data() : null;
  const valid = s && s.expiresAt >= Date.now() && (s.chat || "user") === (gid || "user");
  if (!valid) {
    if (gid) return false;
    await sayText("請先輸入「比分」，選擇要輸入的場次");
    return true;
  }
  const r = await loadScorable(userId, s.eventId, s.gameId);
  if (r.error) {
    await stateRef(userId).delete().catch(() => {});
    await sayText(`⚠️ ${r.error}`);
    return;
  }
  if (sa === sb) {
    await sayText("⚠️ 比分不能平手，請重新輸入，例如：11-7");
    return true;
  }
  await line.reply(ev.replyToken, scoreConfirmMessage({ ...r.it, sa, sb, uid: userId }), token);
  return true;
}

async function handleScorePostback(ev, action, params, userId, gid, sayText, token) {
  const eventId = params.get("e");
  const gameId = params.get("g");
  // 確認卡上的按鈕只有輸入比分的本人按才有效（群組裡大家都看得到）
  if ((action === "msend" || action === "mredo") && params.get("u") && params.get("u") !== userId) {
    await sayText("⚠️ 這個確認按鈕不是給你的喔，要輸入比分請自己傳「比分」");
    return;
  }
  if (action === "mpick" || action === "mredo") {
    const r = await loadScorable(userId, eventId, gameId);
    const who = await whoInGroup(userId, gid);
    if (r.error) { await sayText(`⚠️ ${who ? `${who}：` : ""}${r.error}`); return; }
    await setScoreState(userId, r.it, gid);
    await sayText(scorePrompt(r.it, who));
    return;
  }
  // msend：送出比分
  const sa = Number(params.get("sa"));
  const sb = Number(params.get("sb"));
  try {
    const r = await match.applyMatchOp({ eventId, uid: userId, op: "score", data: { gameId, scoreA: sa, scoreB: sb } });
    await stateRef(userId).delete().catch(() => {});
    const m = r.match;
    const names = match.nameMap(m);
    const g = m.games.find((x) => x.id === gameId);
    const before = new Set(((r.ev.match && r.ev.match.games) || []).filter((x) => x.status === "playing").map((x) => x.id));
    const started = m.games.filter((x) => x.status === "playing" && !before.has(x.id)).sort((x, y) => x.court - y.court);
    const left = m.games.filter((x) => x.status === "pending" || x.status === "playing").length;
    const who = await whoInGroup(userId, gid);
    let t = `✅ ${who ? `${who} 送出` : ""}第 ${g.no} 場比分${who ? "" : "已送出"}\n${match.teamName(m, g.a, names)}　${sa}\n${match.teamName(m, g.b, names)}　${sb}`;
    if (started.length) t += `\n\n🏓 接著開打：\n${started.map((x) => `場地 ${x.court}：${match.teamName(m, x.a, names)} vs ${match.teamName(m, x.b, names)}`).join("\n")}`;
    else if (!left) t += "\n\n🎉 全部場次都打完了！主揪可以到網站按「結束比賽」";
    const myNext = m.games.filter((x) => x.status === "pending" && [...x.a, ...x.b].includes(userId)).sort((x, y) => x.no - y.no)[0];
    if (myNext) t += `\n\n你的下一場：第 ${myNext.no} 場（${match.teamName(m, myNext.a, names)} vs ${match.teamName(m, myNext.b, names)}）`;
    await sayText(t);
  } catch (e) {
    if (!(e instanceof core.AppError)) console.error(e);
    await sayText(`⚠️ ${e instanceof core.AppError ? e.message : "系統忙碌，請稍後再試"}`);
  }
}

// ---------- 比賽模式：發布結果 ----------
// 依揪團開打日（台灣時間）分組；跨午夜的場次仍算開打當天。只發布已結束的比賽。
// date = null → 最近一個有已結束比賽的開打日（往前找 180 天）；date = {m, d} → 指定日期
async function handlePublish(ev, gid, group, date, sayText, liffId, iconUrl, token) {
  const now = Date.now();
  let from;
  let to;
  if (date) {
    if (date.m < 1 || date.m > 12 || date.d < 1 || date.d > 31) { await sayText("日期格式不正確，例如：發布結果 11/18"); return; }
    const today = taipeiYMD(now);
    let y = today.y;
    if (taipeiMidnight(y, date.m, date.d) > now) y -= 1; // 還沒到的日期 → 去年
    from = taipeiMidnight(y, date.m, date.d);
    to = from + core.DAY_MS;
  } else {
    from = now - 180 * core.DAY_MS;
    to = now + core.DAY_MS;
  }
  const snap = await db().collection("events").where("groupId", "==", gid)
    .where("startAt", ">=", Timestamp.fromMillis(from)).where("startAt", "<", Timestamp.fromMillis(to)).get();
  const ended = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.match && e.match.status === "ended")
    .sort((a, b) => a.startAt.toMillis() - b.startAt.toMillis());
  if (!ended.length) {
    await sayText(date ? `${date.m}/${date.d} 沒有已結束的比賽` : "最近沒有已結束的比賽。\n比賽要由主揪按「結束比賽」後才能發布結果。");
    return;
  }
  const key = dayKey(ended[ended.length - 1].startAt.toMillis());
  const day = ended.filter((e) => dayKey(e.startAt.toMillis()) === key);
  const items = day.map((e) => ({ ev: e, match: e.match, rows: match.standings(e.match) }));
  const label = fmtDate(day[0].startAt.toMillis());
  // 同一天還有比賽沒結束時提醒
  const running = snap.docs.map((d) => d.data()).filter((e) => e.match && e.match.status === "running" && dayKey(e.startAt.toMillis()) === key).length;
  let t = `📣 ${group && group.name ? group.name + " " : ""}${label} 比賽結果（${items.length} 場比賽）`;
  for (const it of items) {
    const top = it.rows.filter((r) => r.rank === 1).map((r) => r.name).join("、");
    if (top) t += `\n🏆 ${it.ev.title || "匹克球揪團"}：${top}`;
  }
  if (running) t += `\n\n※ 當天還有 ${running} 場比賽進行中，結束後可以再發布一次`;
  // LINE 限制：一則卡片訊息最多 12 張、約 50KB；一次回覆最多 5 則（文字 1 則＋卡片最多 4 則）。
  // 一場比賽打很久（例如跨午夜、四五十場）時，光一場的卡片就會超過 50KB，所以以「張」為單位分裝。
  const size = (x) => Buffer.byteLength(JSON.stringify(x));
  const wrap = (bubbles) => ({ type: "flex", altText: `${label} 比賽結果`, contents: { type: "carousel", contents: bubbles } });
  const all = resultBubbles(items, liffId, iconUrl);
  const msgs = [];
  let cur = [];
  let full = false;
  for (const x of all) {
    const next = [...cur, x.bubble];
    if (cur.length && (next.length > 12 || size(wrap(next)) > 45000)) {
      msgs.push(cur);
      cur = [x.bubble];
      if (msgs.length === 4) { full = true; cur = []; break; }
    } else {
      cur = next;
    }
  }
  if (cur.length && msgs.length < 4) msgs.push(cur);
  const sentCount = msgs.reduce((n, m) => n + m.length, 0);
  if (full || sentCount < all.length) {
    // 卡片放不完：說明完整放進去的有幾場比賽
    const cut = all[sentCount] ? all[sentCount].i : items.length; // 第一個沒放完整的比賽
    t += cut > 0
      ? `\n\n※ 結果較多，卡片只放得下前 ${cut} 場比賽${cut < items.length ? `（第 ${cut + 1} 場起只有部分或沒有卡片）` : ""}，完整結果請到網站查看`
      : "\n\n※ 結果較多，卡片只放得下部分賽程，完整結果請到網站查看";
  }
  const ok = await line.reply(ev.replyToken, [{ type: "text", text: t }, ...msgs.map(wrap)], token);
  if (!ok) {
    // 卡片被 LINE 拒收時，至少回覆文字和網站連結（回覆一定要有，不能靜悄悄失敗）
    const links = items.map((it) => `${it.ev.title || "匹克球揪團"}：https://liff.line.me/${liffId}?view=match&e=${it.ev.id}`).join("\n");
    await line.reply(ev.replyToken, [{ type: "text", text: `${t}\n\n完整結果請看網站：\n${links}` }], token);
  }
}

// ---------- 比賽模式：參賽名單／賽程 ----------
// 群組：這個群組的比賽；私訊：自己所在群組的比賽
// 優先順序：比賽中 → 準備中（開打時間近的優先）；都沒有時顯示今天已結束的
async function handleMatchInfo(ev, kind, gid, userId, sayText, liffId, iconUrl, token) {
  let gids;
  if (gid) gids = [gid];
  else if (userId) gids = (await core.groupsOfUser(userId)).filter((g) => g.active !== false).map((g) => g.id);
  else return;
  if (!gids.length) { await sayText("你還沒有加入任何群組"); return; }
  const now = Date.now();
  const from = Timestamp.fromMillis(now - 2 * core.DAY_MS);
  const to = Timestamp.fromMillis(now + 14 * core.DAY_MS);
  const evs = [];
  for (let i = 0; i < gids.length; i += 30) {
    const chunk = gids.slice(i, i + 30);
    const snap = await db().collection("events").where("groupId", chunk.length === 1 ? "==" : "in", chunk.length === 1 ? chunk[0] : chunk)
      .where("startAt", ">=", from).where("startAt", "<=", to).get();
    for (const d of snap.docs) { const e = { id: d.id, ...d.data() }; if (e.match) evs.push(e); }
  }
  const rank = { running: 0, setup: 1 };
  let list = evs.filter((e) => e.match.status in rank)
    .sort((a, b) => rank[a.match.status] - rank[b.match.status] || a.startAt.toMillis() - b.startAt.toMillis());
  if (!list.length) {
    const today = dayKey(now);
    list = evs.filter((e) => e.match.status === "ended" && dayKey(e.startAt.toMillis()) === today);
  }
  if (!list.length) {
    await sayText("目前沒有進行中或準備中的比賽。\n主揪可以在網站「我的 → 我管理的揪團」開啟比賽模式；已結束的比賽請輸入「發布結果」。");
    return;
  }
  list = list.slice(0, 6);
  const items = list.map((e) => ({ ev: e, when: fmtRange(e.startAt.toMillis(), e.endAt.toMillis()) }));
  // 卡片太大（約 50KB 上限）時減少比賽數
  let n = items.length;
  let msg = matchInfoMessage(kind, items, liffId, iconUrl);
  while (n > 1 && Buffer.byteLength(JSON.stringify(msg)) > 45000) {
    n -= 1;
    msg = matchInfoMessage(kind, items.slice(0, n), liffId, iconUrl);
  }
  await line.reply(ev.replyToken, msg, token);
}
