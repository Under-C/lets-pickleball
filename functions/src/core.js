// 報名 / 取消 / 使用者 / 群組 的核心邏輯（網站和 LINE Bot 共用）
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");

const DAY_MS = 24 * 60 * 60 * 1000;
// 「開打前 N 小時內不可取消正取」（欄位名稱沿用 cancelLock24h，避免既有揪團的設定失效）
const CANCEL_LOCK_HOURS = 12;

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const db = () => getFirestore();

// 依照順序：前 capacity 位是正取，其餘是候補
function splitEntries(ev) {
  const entries = ev.entries || [];
  return { main: entries.slice(0, ev.capacity), wait: entries.slice(ev.capacity) };
}

function positionOf(index, capacity) {
  return index < capacity ? { type: "main", n: index + 1 } : { type: "wait", n: index - capacity + 1 };
}

// ---------- 使用者 ----------

/**
 * 建立或更新使用者資料。
 * 如果系統裡還沒有任何總管理員，第一位登入的人會自動成為總管理員（role = "admin"）。
 */
// ---------- 截圖浮水印代碼 ----------
// 每人一組 4 碼，只用不易混淆的字元（沒有 0/O、1/I/L、5/S、2/Z、8/B、6/G、Q）
const WM_CHARS = "346789ACDEFHJKMNPRTUVWXY";
const randomWm = () => Array.from({ length: 4 }, () => WM_CHARS[Math.floor(Math.random() * WM_CHARS.length)]).join("");

async function ensureWmCode(uid, user) {
  if (user && user.wm) return user.wm;
  for (let i = 0; i < 20; i++) {
    const code = randomWm();
    const dup = await db().collection("users").where("wm", "==", code).limit(1).get();
    if (!dup.empty) continue;
    await db().doc(`users/${uid}`).update({ wm: code });
    return code;
  }
  return null;
}

async function upsertUser({ uid, displayName, pictureUrl }) {
  const user = await upsertUserDoc({ uid, displayName, pictureUrl });
  if (!user.wm) {
    const wm = await ensureWmCode(uid, user).catch((e) => { console.warn("wm code", e); return null; });
    if (wm) user.wm = wm;
  }
  return user;
}

async function upsertUserDoc({ uid, displayName, pictureUrl }) {
  const ref = db().doc(`users/${uid}`);
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const patch = { lastSeenAt: FieldValue.serverTimestamp() };
      if (displayName) patch.displayName = displayName;
      if (pictureUrl !== undefined) patch.pictureUrl = pictureUrl || "";
      tx.update(ref, patch);
      return { ...snap.data(), ...patch };
    }
    const admins = await tx.get(db().collection("users").where("role", "==", "admin").limit(1));
    const data = {
      displayName: displayName || "LINE 用戶",
      pictureUrl: pictureUrl || "",
      role: admins.empty ? "admin" : "user",
      createdAt: FieldValue.serverTimestamp(),
      lastSeenAt: FieldValue.serverTimestamp(),
    };
    tx.set(ref, data);
    return data;
  });
}

async function getUser(uid) {
  const snap = await db().doc(`users/${uid}`).get();
  return snap.exists ? snap.data() : null;
}

const isSuper = (user) => !!user && user.role === "admin";

// ---------- 群組 ----------

async function getGroup(gid) {
  if (!gid) return null;
  const snap = await db().doc(`groups/${gid}`).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

const inList = (list, uid) => Array.isArray(list) && list.includes(uid);
const isGroupAdmin = (group, uid, user) => isSuper(user) || (!!group && inList(group.admins, uid));
const isGroupMember = (group, uid, user) => isGroupAdmin(group, uid, user) || (!!group && inList(group.members, uid));
// 管理者可以從群組名單挑選的人：群組成員或群組管理員，且沒有被封鎖
const isPickableMember = (group, uid) => !!group && !!uid && !uid.startsWith("manual_")
  && (inList(group.members, uid) || inList(group.admins, uid)) && !inList(group.blocked, uid);

// 群組內的個別權限欄位
const PERM_FIELDS = { create: "canCreate", manage: "canManage", block: "canBlock" };

/**
 * 某人在某群組的權限：
 *  admin  群組管理員（最高權限，可指派權限與其他管理員）
 *  create 開啟揪團（並可管理自己開的團）
 *  manage 揪團管理（可管理群組內所有揪團）
 *  block  人員封鎖
 */
function permsOf(group, uid, user) {
  const admin = isGroupAdmin(group, uid, user);
  const has = (k) => admin || (!!group && inList(group[PERM_FIELDS[k]], uid));
  return { admin, create: has("create"), manage: has("manage"), block: has("block") };
}

// 能不能管理某場揪團：有揪團管理權限，或是自己開的團且仍有開團權限
function canManageEvent(group, ev, uid, user) {
  const p = permsOf(group, uid, user);
  return p.manage || (p.create && ev.createdBy === uid);
}

// Bot 被加入群組 / 聊天室時建立群組資料（已存在則只更新名稱與狀態）
async function registerGroup({ gid, type, name, pictureUrl }) {
  const ref = db().doc(`groups/${gid}`);
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const base = { type, active: true, updatedAt: FieldValue.serverTimestamp() };
    if (name) base.lineName = name;
    if (pictureUrl !== undefined) base.pictureUrl = pictureUrl || "";
    if (snap.exists) {
      tx.update(ref, base);
    } else {
      tx.set(ref, {
        ...base,
        name: name || (type === "room" ? "多人聊天室" : "LINE 群組"),
        members: [],
        admins: [],
        blocked: [],
        canCreate: [],
        canManage: [],
        canBlock: [],
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });
}

/**
 * 確認使用者是群組成員（不是的話加入）。
 * 先讀再寫，已經是成員就不會產生寫入。
 */
async function ensureMember(gid, uid, cachedGroup) {
  const group = cachedGroup || (await getGroup(gid));
  if (!group) return null;
  if (inList(group.members, uid)) return group;
  await db().doc(`groups/${gid}`).update({ members: FieldValue.arrayUnion(uid) });
  return { ...group, members: [...(group.members || []), uid] };
}

async function removeMember(gid, uid) {
  await db().doc(`groups/${gid}`).update({ members: FieldValue.arrayRemove(uid) }).catch(() => {});
}

// ---------- 報名異動紀錄 ----------
// 存在 events/{id}/logs，和名單變更在同一個 transaction 寫入，只由後端存取
// action：join 報名、cancel 本人取消、add 管理員新增、remove 管理員刪除、capacity 改人數上限、status 開放/關閉報名
// source：web 網站、line LINE
const who = (uid, name) => ({ uid: uid || "", name: name || "" });

function logEntryChange(tx, evRef, log) {
  const ref = evRef.collection("logs").doc();
  tx.set(ref, { ...log, ts: Date.now(), at: FieldValue.serverTimestamp() });
}

// ---------- 報名 / 取消 ----------

/**
 * 報名前的檢查（Bot 跳出確認視窗前、以及真正報名時都會用到），回傳錯誤訊息或 null。
 */
function joinBlocker(ev, uid, group, user) {
  if (!group) return "這場揪團沒有所屬群組，請聯繫管理員";
  if (inList(group.blocked, uid)) return "你已被這個群組的管理員停權，無法報名";
  if (!isGroupMember(group, uid, user)) return `這場是「${group.name}」的揪團，只有該群組成員可以報名`;
  if (ev.status !== "open") return "🔒 這場已截止報名，如需報名請聯繫管理員";
  if (ev.startAt.toMillis() <= Date.now()) return "這場已經開始，無法報名";
  const idx = (ev.entries || []).findIndex((e) => e.uid === uid);
  if (idx >= 0) {
    const p = positionOf(idx, ev.capacity);
    return p.type === "main" ? `你已經報名過囉（正取第 ${p.n} 位）` : `你已經在候補名單囉（候補第 ${p.n} 位）`;
  }
  return null;
}

function cancelBlocker(ev, uid) {
  const idx = (ev.entries || []).findIndex((e) => e.uid === uid);
  if (idx < 0) return "你沒有報名這場喔";
  const startMs = ev.startAt.toMillis();
  if (startMs <= Date.now()) return "這場已經開始，無法取消";
  if (idx < ev.capacity && ev.cancelLock24h && startMs - Date.now() < CANCEL_LOCK_HOURS * 3600e3) {
    return `開打前 ${CANCEL_LOCK_HOURS} 小時內無法取消正取，請聯繫管理員`;
  }
  return null;
}

async function joinEvent({ eventId, uid, name, source = "web" }) {
  const userRef = db().doc(`users/${uid}`);
  const evRef = db().doc(`events/${eventId}`);
  return db().runTransaction(async (tx) => {
    const [uSnap, eSnap] = await tx.getAll(userRef, evRef);
    if (!eSnap.exists) throw new AppError("not-found", "找不到這場揪團");
    const ev = eSnap.data();
    const gSnap = ev.groupId ? await tx.get(db().doc(`groups/${ev.groupId}`)) : null;
    const group = gSnap && gSnap.exists ? { id: gSnap.id, ...gSnap.data() } : null;
    const user = uSnap.exists ? uSnap.data() : null;

    const idx = (ev.entries || []).findIndex((e) => e.uid === uid);
    if (idx >= 0) {
      return { result: "already", position: positionOf(idx, ev.capacity), ev: { ...ev, id: eventId } };
    }
    const blocker = joinBlocker(ev, uid, group, user);
    if (blocker) throw new AppError("blocked", blocker);

    const entries = [...(ev.entries || []), { uid, name: name || "LINE 用戶", at: Date.now() }];
    tx.update(evRef, {
      entries,
      memberIds: FieldValue.arrayUnion(uid),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const position = positionOf(entries.length - 1, ev.capacity);
    logEntryChange(tx, evRef, { action: "join", target: who(uid, name || "LINE 用戶"), by: who(uid, name || "LINE 用戶"), position, source });
    return {
      result: "joined",
      position,
      ev: { ...ev, id: eventId, entries },
    };
  });
}

/**
 * 取消報名。force = true 時（管理員移除）不檢查取消時限與開始時間。
 * by / byName：實際操作的人（管理員移除時是管理員，否則是本人）。
 * 正取取消後，候補第一位會自動遞補。
 */
async function cancelEvent({ eventId, uid, force = false, by, byName, source = "web" }) {
  const evRef = db().doc(`events/${eventId}`);
  return db().runTransaction(async (tx) => {
    const eSnap = await tx.get(evRef);
    if (!eSnap.exists) throw new AppError("not-found", "找不到這場揪團");
    const ev = eSnap.data();
    const entries = [...(ev.entries || [])];
    const idx = entries.findIndex((e) => e.uid === uid);
    if (idx < 0) throw new AppError("not-registered", "你沒有報名這場喔");

    const wasMain = idx < ev.capacity;
    if (!force) {
      const blocker = cancelBlocker(ev, uid);
      if (blocker) throw new AppError("locked", blocker);
    }

    const [removed] = entries.splice(idx, 1);
    // 正取有人退出，原本候補第一位（現在排在 capacity-1 的位置）遞補
    const promoted = wasMain && entries.length >= ev.capacity ? entries[ev.capacity - 1] : null;
    tx.update(evRef, {
      entries,
      memberIds: FieldValue.arrayRemove(uid),
      updatedAt: FieldValue.serverTimestamp(),
    });
    const log = {
      action: force ? "remove" : "cancel",
      target: who(removed.uid, removed.name),
      by: force ? who(by, byName) : who(uid, removed.name),
      position: positionOf(idx, ev.capacity),
      source,
    };
    if (removed.manual) log.manual = true;
    if (promoted) log.promoted = who(promoted.uid, promoted.name);
    logEntryChange(tx, evRef, log);
    return { result: "cancelled", removed, promoted, wasMain, ev: { ...ev, id: eventId, entries } };
  });
}

/**
 * 管理員新增報名者，佔一個名額。不受「關閉報名」與開始時間限制。
 *  - memberUid：從群組成員挑選（等於代替本人報名，本人會在「我的報名」看到）
 *  - name：手動輸入名字（沒有 LINE 帳號的人）
 */
async function adminAddEntry({ eventId, name, memberUid, by, byName, source = "web" }) {
  const evRef = db().doc(`events/${eventId}`);
  return db().runTransaction(async (tx) => {
    const eSnap = await tx.get(evRef);
    if (!eSnap.exists) throw new AppError("not-found", "找不到這場揪團");
    const ev = eSnap.data();
    const entries = [...(ev.entries || [])];
    let entry;
    const patch = {};
    if (memberUid) {
      if (entries.some((e) => e.uid === memberUid)) throw new AppError("invalid", "這個人已經在報名名單上");
      const gSnap = ev.groupId ? await tx.get(db().doc(`groups/${ev.groupId}`)) : null;
      const group = gSnap && gSnap.exists ? { id: gSnap.id, ...gSnap.data() } : null;
      if (!isPickableMember(group, memberUid)) throw new AppError("invalid", "只能挑選這個群組的成員（被封鎖的人不能加入）");
      const uSnap = await tx.get(db().doc(`users/${memberUid}`));
      entry = { uid: memberUid, name: (uSnap.exists && uSnap.data().displayName) || "LINE 用戶", at: Date.now(), addedBy: by };
      patch.memberIds = FieldValue.arrayUnion(memberUid);
    } else {
      const uid = `manual_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      entry = { uid, name, at: Date.now(), manual: true, addedBy: by };
    }
    entries.push(entry);
    tx.update(evRef, { ...patch, entries, updatedAt: FieldValue.serverTimestamp() });
    const position = positionOf(entries.length - 1, ev.capacity);
    const log = { action: "add", target: who(entry.uid, entry.name), by: who(by, byName), position, source };
    if (entry.manual) log.manual = true;
    logEntryChange(tx, evRef, log);
    return { position, entry, ev: { ...ev, id: eventId, entries } };
  });
}

// 某個群組（或多個群組）即將到來的揪團（含已截止報名的場次，字卡上會標示）
async function upcomingEvents(groupIds, limit = 5) {
  const ids = [].concat(groupIds).filter(Boolean).slice(0, 30);
  if (!ids.length) return [];
  let q = db().collection("events");
  q = ids.length === 1 ? q.where("groupId", "==", ids[0]) : q.where("groupId", "in", ids);
  const snap = await q.where("startAt", ">=", Timestamp.now()).orderBy("startAt").limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

// 使用者所在的所有群組
async function groupsOfUser(uid) {
  const snap = await db().collection("groups").where("members", "array-contains", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

module.exports = {
  WM_CHARS,
  ensureWmCode,
  AppError, DAY_MS, splitEntries, positionOf,
  upsertUser, getUser, isSuper,
  getGroup, isGroupAdmin, isGroupMember, isPickableMember, permsOf, canManageEvent, PERM_FIELDS, registerGroup, ensureMember, removeMember, groupsOfUser,
  logEntryChange, who,
  joinBlocker, cancelBlocker, joinEvent, cancelEvent, adminAddEntry, upcomingEvents,
};
