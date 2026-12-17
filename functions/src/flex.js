// LINE Flex Message 揪團字卡
const { splitEntries } = require("./core");
const { fmtRange } = require("./time");

// 配色：黃色標題列 + 深藍文字與圖示 + 淺橘重點
const YELLOW = "#FFD43B";      // 標題列
const NAVY = "#293A4C";        // 文字、圖示
const ORANGE = "#F28A2E";      // 橘色文字（人數、狀態、候補）
const ORANGE_FILL = "#FFAE5C"; // 橘色填色（圓點、報名按鈕）
const LINE_GRAY = "#E3E6EA";   // 空位圓點、分隔
const BTN_GRAY = "#EEF0F3";    // 一般按鈕
const GRAY = "#6B7785";        // 次要文字
const RED = "#E06666";
const CLOSED_BG = "#D9D4C7";
const MAX_DOTS = 12;

function nameList(list, max = 6) {
  if (!list.length) return "";
  const names = list.slice(0, max).map((e) => e.name).join("、");
  return list.length > max ? `${names}、…等 ${list.length} 位` : names;
}

function statusText(mainCount, waitCount, capacity) {
  if (mainCount < capacity) return `還缺 ${capacity - mainCount} 人，快來揪！`;
  if (waitCount > 0) return `額滿囉，候補 ${waitCount} 人排隊中`;
  return "額滿囉！剛剛好一場";
}

// LINE 不接受空白文字（整則訊息會被拒收），空字串一律換成「-」
function text(t, opts = {}) {
  const s = t == null ? "" : String(t);
  return { type: "text", text: s.trim() ? s : "-", wrap: true, color: NAVY, ...opts };
}

// 圖示放在網站上（docs/icons），iconUrl 是 .../paddle.png，由它推出網站根目錄
const assetBase = (iconUrl) => (iconUrl ? iconUrl.replace(/\/[^/]*$/, "") : "");
const iconOf = (base, name) => `${base}/icons/ic_${name}.png`;

// 一行「圖示 + 文字」
function iconRow(base, name, t, textOpts = {}, iconSize = "sm") {
  if (!base) return text(t, textOpts);
  return {
    type: "box",
    layout: "baseline",
    spacing: "sm",
    contents: [{ type: "icon", url: iconOf(base, name), size: iconSize }, text(t, textOpts)],
  };
}

/**
 * 自訂按鈕（LINE 內建按鈕的主要樣式字一定是白色，所以用方塊自己畫）
 */
function boxBtn(label, action, { bg = BTN_GRAY, color = NAVY, icon } = {}) {
  return {
    type: "box",
    layout: "horizontal",
    flex: 1,
    backgroundColor: bg,
    cornerRadius: "10px",
    paddingTop: "10px",
    paddingBottom: "10px",
    justifyContent: "center",
    alignItems: "center",
    spacing: "sm",
    action,
    contents: [
      ...(icon ? [{ type: "image", url: icon, size: "16px", aspectMode: "fit", flex: 0 }] : []),
      { type: "text", text: label, color, weight: "bold", size: "md", flex: 0 },
    ],
  };
}

function eventBubble(ev, liffId, iconUrl) {
  const base = assetBase(iconUrl);
  const { main, wait } = splitEntries(ev);
  const cap = ev.capacity;
  const liffBase = `https://liff.line.me/${liffId}`;
  const g = ev.groupId ? `&g=${encodeURIComponent(ev.groupId)}` : "";

  const dots = [];
  for (let i = 0; i < Math.min(cap, MAX_DOTS); i++) {
    dots.push(text("●", { flex: 0, size: "lg", color: i < main.length ? ORANGE_FILL : LINE_GRAY, wrap: false }));
  }
  if (cap > MAX_DOTS) dots.push(text(`+${cap - MAX_DOTS}`, { flex: 0, size: "sm", color: GRAY, gravity: "center", wrap: false }));

  const body = [
    iconRow(base, "pin", ev.location, { weight: "bold", size: "md" }, "md"),
    iconRow(base, "calendar", fmtRange(ev.startAt.toMillis(), ev.endAt.toMillis()), { size: "sm" }),
  ];
  if (ev.courts) body.push(iconRow(base, "court", `場地：${ev.courts}`, { size: "sm" }));
  body.push({ type: "separator", margin: "md", color: LINE_GRAY });
  body.push({ type: "box", layout: "horizontal", spacing: "xs", margin: "md", contents: dots });
  body.push({
    type: "box",
    layout: "baseline",
    spacing: "sm",
    contents: [
      ...(base ? [{ type: "icon", url: iconOf(base, "people"), size: "md" }] : []),
      text(`${main.length}/${cap}`, { flex: 0, size: "xl", weight: "bold", color: ORANGE, wrap: false }),
      text(`候補 ${wait.length}`, { flex: 0, size: "sm", color: GRAY, wrap: false, margin: "md" }),
    ],
  });
  body.push(text(statusText(main.length, wait.length, cap), { weight: "bold", color: ORANGE, size: "sm" }));
  if (main.length) body.push(text(`正取：${nameList(main)}`, { size: "xs", color: GRAY }));
  if (wait.length) body.push(text(`候補：${nameList(wait, 4)}`, { size: "xs", color: ORANGE, weight: "bold" }));
  if (ev.note) {
    const note = iconRow(base, "note", ev.note, { size: "sm" });
    note.margin = "md";
    body.push(note);
  }
  if (ev.cancelLock24h) body.push(iconRow(base, "clock", "開打前 12 小時內不可取消正取", { size: "xxs", color: GRAY }, "xs"));

  const isOpen = ev.status === "open";
  return {
    type: "bubble",
    size: "kilo",
    header: {
      type: "box",
      layout: "vertical",
      spacing: "xs",
      backgroundColor: isOpen ? YELLOW : CLOSED_BG,
      paddingAll: "14px",
      contents: [
        {
          type: "box",
          layout: "baseline",
          spacing: "sm",
          contents: [
            ...(iconUrl ? [{ type: "icon", url: iconUrl, size: "xl" }] : []),
            text(ev.title || "匹克球揪團", { weight: "bold", size: "md" }),
            ...(isOpen ? [] : [text("已截止", { size: "xs", flex: 0, wrap: false, weight: "bold" })]),
          ],
        },
        ...(ev.groupName ? [iconRow(base, "people", ev.groupName, { size: "xs", weight: "bold" }, "xs")] : []),
      ],
    },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    footer: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            boxBtn("取消 -1", { type: "postback", label: "取消 -1", data: `a=cancel&e=${ev.id}` }),
            boxBtn("報名 +1", { type: "postback", label: "報名 +1", data: `a=join&e=${ev.id}` }, { bg: ORANGE_FILL }),
          ],
        },
        {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            boxBtn("教學", { type: "uri", label: "教學", uri: `${liffBase}?view=help${g}` }),
            boxBtn("行事曆", { type: "uri", label: "行事曆", uri: `${liffBase}?view=home&tab=calendar${g}` },
              { icon: base ? iconOf(base, "calendar") : undefined }),
          ],
        },
      ],
    },
  };
}

function eventsCarousel(events, liffId, iconUrl) {
  return {
    type: "flex",
    altText: `近期揪團（${events.length} 場）`,
    contents: { type: "carousel", contents: events.map((e) => eventBubble(e, liffId, iconUrl)) },
  };
}

// 單場字卡（報名 / 取消後回覆）
function eventMessage(ev, liffId, altText, iconUrl) {
  return { type: "flex", altText: altText || ev.title || "匹克球揪團", contents: eventBubble(ev, liffId, iconUrl) };
}

/**
 * 確認視窗。kind = "join" | "cancel"
 * 按鈕的 postback 帶有本人的 userId，只有本人按才有效。
 */
function confirmMessage(kind, { name, uid, ev }) {
  const isJoin = kind === "join";
  const when = `${ev.location} ${fmtRange(ev.startAt.toMillis(), ev.endAt.toMillis())}`;
  const title = isJoin ? `${name}，確定要報名嗎？（一人一位）` : `${name}，確定要取消報名嗎？`;
  const hint = isJoin
    ? "※ 只有你本人按「確定報名」才算，幫別人報名請他自己按"
    : "※ 只有你本人按「確定取消」才會取消你的名額";
  const okLabel = isJoin ? "確定報名" : "確定取消";
  const noLabel = isJoin ? "先不要" : "按錯了，不取消";
  return {
    type: "flex",
    altText: title,
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          text(title, { weight: "bold", size: "md" }),
          text(when, { weight: "bold", size: "sm" }),
          text(hint, { size: "xxs", color: GRAY, margin: "md" }),
        ],
      },
      footer: {
        type: "box",
        layout: "horizontal",
        spacing: "sm",
        contents: [
          boxBtn(noLabel, { type: "postback", label: noLabel, data: "a=no", displayText: noLabel }),
          boxBtn(okLabel, {
            type: "postback",
            label: okLabel,
            data: `a=${isJoin ? "cjoin" : "ccancel"}&e=${ev.id}&u=${uid}`,
            displayText: okLabel,
          }, isJoin ? { bg: ORANGE_FILL } : { bg: RED, color: "#FFFFFF" }),
        ],
      },
    },
  };
}

/**
 * 開團指令的預覽確認卡。groups = 可以開團的群組（一個以上時讓使用者選）
 */
function createPreviewMessage(data, groups, draftId, iconUrl) {
  const base = assetBase(iconUrl);
  const row = (label, value) => ({
    type: "box",
    layout: "baseline",
    spacing: "md",
    contents: [
      text(label, { size: "sm", color: GRAY, flex: 2, wrap: false }),
      text(value || "—", { size: "sm", flex: 6, weight: "bold" }),
    ],
  });
  const body = [
    row("團名", data.title),
    row("時間", fmtRange(data.startAt, data.endAt)),
    row("地點", data.location),
    row("人數", `${data.capacity} 人`),
    row("備註", data.note),
    { type: "separator", margin: "md", color: LINE_GRAY },
    text("預設：開打前 12 小時內不可取消正取\n要修改內容請重新傳送指令，或到網站管理頁編輯", { size: "xxs", color: GRAY, margin: "md" }),
  ];
  const act = (label, d, display = label) => ({ type: "postback", label: label.slice(0, 20), data: d, displayText: display });
  const cancel = boxBtn("取消", act("取消", `a=xd&d=${draftId}`, "取消開團"));
  let footer;
  if (groups.length === 1) {
    const r = iconRow(base, "people", `開在「${groups[0].name}」`, { size: "sm", weight: "bold" });
    r.margin = "md";
    body.push(r);
    footer = {
      type: "box",
      layout: "horizontal",
      spacing: "sm",
      contents: [cancel, boxBtn("確定開團", act("確定開團", `a=cd&d=${draftId}&g=${groups[0].id}`), { bg: ORANGE_FILL })],
    };
  } else {
    const r = iconRow(base, "people", "要開在哪個群組？", { size: "sm", weight: "bold" });
    r.margin = "md";
    body.push(r);
    footer = {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        ...groups.slice(0, 8).map((g) =>
          boxBtn(`開在「${g.name}」`.slice(0, 20), act(`開在「${g.name}」`, `a=cd&d=${draftId}&g=${g.id}`, `確定開在「${g.name}」`), { bg: ORANGE_FILL })),
        cancel,
      ],
    };
  }
  return {
    type: "flex",
    altText: `開團預覽：${data.title}`,
    contents: {
      type: "bubble",
      size: "kilo",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: YELLOW,
        paddingAll: "14px",
        contents: [iconRow(base, "note", "開團預覽", { weight: "bold", size: "md" }, "md")],
      },
      body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
      footer,
    },
  };
}


// ---------- 比賽模式：私訊輸入比分 ----------
const teamText = (names, team) => team.map((u) => names.get(u) || "?").join(" / ");

// 選擇要輸入比分的場次（可能跨群組、跨揪團）
function matchPickMessage(items, liffId) {
  const rows = [];
  let lastHead = "";
  for (const it of items.slice(0, 10)) {
    const head = `${it.groupName || ""}｜${it.ev.title || "匹克球揪團"}`;
    if (head !== lastHead) {
      rows.push(text(head, { size: "xs", color: GRAY, weight: "bold", margin: rows.length ? "lg" : "none" }));
      lastHead = head;
    }
    const g = it.game;
    rows.push({
      type: "box",
      layout: "vertical",
      backgroundColor: it.mine ? "#FFF3E3" : BTN_GRAY,
      cornerRadius: "10px",
      paddingAll: "10px",
      margin: "sm",
      action: { type: "postback", label: `第${g.no}場`, data: `a=mpick&e=${it.ev.id}&g=${g.id}`, displayText: `輸入第 ${g.no} 場比分` },
      contents: [
        text(`場地 ${g.court}｜第 ${g.no} 場`, { size: "xs", color: ORANGE, weight: "bold" }),
        text(`${teamText(it.names, g.a)}  vs  ${teamText(it.names, g.b)}`, { size: "sm", weight: "bold", wrap: true }),
      ],
    });
  }
  return {
    type: "flex",
    altText: "選擇要輸入比分的場次",
    contents: {
      type: "bubble",
      body: { type: "box", layout: "vertical", contents: [text("要輸入哪一場的比分？", { weight: "bold", size: "md", margin: "none" }), ...rows] },
      footer: {
        type: "box", layout: "horizontal",
        contents: [boxBtn("到網站看賽程", { type: "uri", label: "到網站看賽程", uri: `https://liff.line.me/${liffId}?view=match&e=${items[0].ev.id}` })],
      },
    },
  };
}

function scoreConfirmMessage({ ev, game, names, sa, sb, groupName, uid }) {
  const row = (team, score, win) => ({
    type: "box", layout: "horizontal", alignItems: "center",
    contents: [
      text(teamText(names, team), { size: "md", weight: win ? "bold" : "regular", wrap: true, flex: 4 }),
      text(String(score), { size: "xxl", weight: "bold", align: "end", flex: 1, color: win ? ORANGE : NAVY }),
    ],
  });
  return {
    type: "flex",
    altText: `確認比分：${sa} : ${sb}`,
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box", layout: "vertical", spacing: "md",
        contents: [
          text(`${groupName ? groupName + "｜" : ""}${ev.title || "匹克球揪團"}`, { size: "xs", color: GRAY }),
          text(`第 ${game.no} 場比分`, { weight: "bold", size: "md" }),
          row(game.a, sa, sa > sb),
          { type: "separator", color: LINE_GRAY },
          row(game.b, sb, sb > sa),
          text("※ 確認後這場就定案，場地會排下一場", { size: "xxs", color: GRAY }),
        ],
      },
      footer: {
        type: "box", layout: "horizontal", spacing: "sm",
        contents: [
          boxBtn("重新輸入", { type: "postback", label: "重新輸入", data: `a=mredo&e=${ev.id}&g=${game.id}&u=${uid}`, displayText: "重新輸入" }),
          boxBtn("確認比分無誤", { type: "postback", label: "確認比分無誤", data: `a=msend&e=${ev.id}&g=${game.id}&sa=${sa}&sb=${sb}&u=${uid}`, displayText: "確認比分無誤" }, { bg: ORANGE_FILL }),
        ],
      },
    },
  };
}


// ---------- 比賽模式：發布結果 ----------
const MEDAL = { 1: "🥇", 2: "🥈", 3: "🥉" };
const FORMAT_NAME = { singles: "單打", doubles: "雙打" };

function resultHeader(title, sub, iconUrl) {
  return {
    type: "box", layout: "horizontal", backgroundColor: YELLOW, paddingAll: "14px", spacing: "md", alignItems: "center",
    contents: [
      ...(iconUrl ? [{ type: "image", url: iconUrl, size: "36px", aspectMode: "fit", flex: 0 }] : []),
      { type: "box", layout: "vertical", contents: [
        text(title, { weight: "bold", size: "lg" }),
        text(sub, { size: "xs", color: NAVY }),
      ] },
    ],
  };
}

function resultFooter(liffId, eventId) {
  return {
    type: "box", layout: "horizontal",
    contents: [boxBtn("看完整結果", { type: "uri", label: "看完整結果", uri: `https://liff.line.me/${liffId}?view=match&e=${eventId}` })],
  };
}

// 球敘總結：排名表（大字）
function summaryBubble(ev, m, rows, liffId, iconUrl) {
  const done = m.games.filter((g) => g.status === "done").length;
  const cell = (t, flex, opts = {}) => text(t, { size: "md", flex, wrap: false, ...opts });
  const head = {
    type: "box", layout: "horizontal", spacing: "sm",
    contents: [cell("名次", 2, { color: GRAY, size: "xs" }), cell("球員", 6, { color: GRAY, size: "xs" }), cell("勝-負", 3, { color: GRAY, size: "xs", align: "center" }), cell("均差", 3, { color: GRAY, size: "xs", align: "end" })],
  };
  // 平均分差：一位小數，正數加「+」
  const avgText = (x) => (Math.abs(x) < 0.05 ? "0" : `${x > 0 ? "+" : ""}${x.toFixed(1)}`);
  const shown = rows.slice(0, 20);
  const body = [];
  let subShown = false;
  shown.forEach((r, i) => {
    if (!r.ranked && !subShown) {
      subShown = true;
      body.push(text(`場數不足（少於 ${rows.minGames} 場），不列入排名`, { size: "xs", color: GRAY, margin: "md" }));
    } else if (i) {
      body.push({ type: "separator", color: LINE_GRAY });
    }
    const top = r.ranked && r.rank <= 3;
    body.push({
      type: "box", layout: "horizontal", spacing: "sm", paddingTop: "8px", paddingBottom: "8px", alignItems: "center",
      contents: [
        cell(r.ranked ? MEDAL[r.rank] || String(r.rank) : "—", 2, { weight: "bold", size: top ? "lg" : "md", color: !r.ranked ? GRAY : top ? ORANGE : NAVY }),
        cell(r.name, 6, { weight: r.ranked ? "bold" : "regular", wrap: true, color: r.ranked ? NAVY : GRAY }),
        cell(`${r.w}-${r.l}`, 3, { align: "center", color: r.ranked ? NAVY : GRAY }),
        cell(avgText(r.avg), 3, { align: "end", weight: "bold", color: !r.ranked ? GRAY : r.avg > 0.04 ? ORANGE : r.avg < -0.04 ? GRAY : NAVY }),
      ],
    });
  });
  if (rows.length > shown.length) body.push(text(`…還有 ${rows.length - shown.length} 人，請看完整結果`, { size: "xs", color: GRAY, margin: "md" }));
  return {
    type: "bubble",
    size: "mega",
    header: resultHeader("球敘總結", `${ev.title || "匹克球揪團"}｜${FORMAT_NAME[m.format]}｜${rows.length} 人｜${done} 場`, iconUrl),
    body: { type: "box", layout: "vertical", spacing: "none", contents: [head, { type: "separator", color: NAVY, margin: "sm" }, ...(body.length ? body : [text("沒有完成的場次", { size: "md", color: GRAY })]),
      text(`排名：勝率 → 平均分差（每場平均贏幾分）→ 總得分；至少要打 ${rows.minGames} 場（當天最多場數的一半）`, { size: "xs", color: GRAY, margin: "lg", wrap: true })] },
    footer: resultFooter(liffId, ev.id),
  };
}

// 完成賽程：每張 8 場；每場兩行（隊伍＋比分），勝方粗體橘色比分
const GAMES_PER_CARD = 8;
function scheduleBubbles(ev, m, liffId, iconUrl) {
  const names = new Map((m.players || []).map((p) => [p.uid, p.name]));
  const team = (t) => t.map((u) => names.get(u) || "?").join(" / ");
  const games = m.games.filter((g) => g.status === "done" || g.status === "void").sort((a, b) => a.no - b.no);
  const pages = Math.max(1, Math.ceil(games.length / GAMES_PER_CARD));
  const teamLine = (t, score, win, v) => ({
    type: "box", layout: "horizontal", spacing: "md", alignItems: "center",
    contents: [
      text(team(t), { size: "md", flex: 6, wrap: true, weight: win ? "bold" : "regular", color: v ? GRAY : NAVY }),
      text(v ? "-" : String(score), { size: "lg", flex: 1, align: "end", weight: "bold", color: v ? GRAY : win ? ORANGE : GRAY }),
    ],
  });
  const out = [];
  for (let p = 0; p < pages; p++) {
    const chunk = games.slice(p * GAMES_PER_CARD, (p + 1) * GAMES_PER_CARD);
    const rows = [];
    chunk.forEach((g, i) => {
      const v = g.status === "void";
      if (i) rows.push({ type: "separator", color: LINE_GRAY });
      rows.push({
        type: "box", layout: "vertical", spacing: "xs", paddingTop: "8px", paddingBottom: "8px",
        contents: [
          text(`第 ${g.no} 場${v ? "（作廢）" : ""}`, { size: "xs", color: v ? GRAY : ORANGE, weight: "bold" }),
          teamLine(g.a, g.sa, !v && g.sa > g.sb, v),
          teamLine(g.b, g.sb, !v && g.sb > g.sa, v),
        ],
      });
    });
    out.push({
      type: "bubble",
      size: "mega",
      header: resultHeader("完成賽程", `${ev.title || "匹克球揪團"}｜共 ${games.length} 場${pages > 1 ? `｜${p + 1}/${pages}` : ""}`, iconUrl),
      body: { type: "box", layout: "vertical", spacing: "none", contents: rows.length ? rows : [text("沒有完成的場次", { size: "md", color: GRAY })] },
      footer: resultFooter(liffId, ev.id),
    });
  }
  return out;
}

// 發布結果用：把每場比賽的卡片（總結＋賽程各頁）攤平成一串，交給呼叫端依大小分裝成多則訊息
function resultBubbles(items, liffId, iconUrl) {
  const out = [];
  items.forEach((it, i) => {
    out.push({ i, bubble: summaryBubble(it.ev, it.match, it.rows, liffId, iconUrl) });
    for (const b of scheduleBubbles(it.ev, it.match, liffId, iconUrl)) out.push({ i, bubble: b });
  });
  return out;
}

// 同一天的多場比賽：依序放 [總結, 賽程1, 賽程2…, 總結, 賽程…]（一則最多 12 張）
function resultsMessage(items, liffId, iconUrl, altText) {
  const bubbles = [];
  for (const it of items) {
    bubbles.push(summaryBubble(it.ev, it.match, it.rows, liffId, iconUrl));
    bubbles.push(...scheduleBubbles(it.ev, it.match, liffId, iconUrl));
  }
  const msg = { type: "flex", altText, contents: { type: "carousel", contents: bubbles.slice(0, 12) } };
  if (bubbles.length > 12) Object.defineProperty(msg, "overflow", { value: true, enumerable: false }); // 超過 12 張（不會送出這個屬性）
  return msg;
}


// ---------- 比賽模式：參賽名單、賽程（群組輸入關鍵字查詢） ----------
const MATCH_STATUS = { setup: "準備中", running: "比賽中", ended: "已結束" };

function matchFooter(liffId, eventId, other) {
  return {
    type: "box", layout: "horizontal", spacing: "sm",
    contents: [
      boxBtn(other, { type: "message", label: other, text: other }),
      boxBtn("網站", { type: "uri", label: "網站", uri: `https://liff.line.me/${liffId}?view=match&e=${eventId}` }),
    ],
  };
}

function matchSub(ev, m, when) {
  return `${ev.title || "匹克球揪團"}｜${when}｜${MATCH_STATUS[m.status]}`;
}

// 參賽名單：賽制與每個人的場數
function rosterBubble(ev, m, when, liffId, iconUrl) {
  const cnt = new Map(m.players.map((p) => [p.uid, { done: 0, all: 0 }]));
  for (const g of m.games) for (const u of [...g.a, ...g.b]) {
    const c = cnt.get(u);
    if (!c) continue;
    if (g.status !== "void") c.all += 1;
    if (g.status === "done") c.done += 1;
  }
  const active = m.players.filter((p) => !p.out);
  const cell = (p) => {
    const c = cnt.get(p.uid);
    return {
      type: "box", layout: "horizontal", flex: 1, spacing: "xs",
      contents: [
        text(p.name, { size: "sm", flex: 5, wrap: false }),
        text(m.status === "setup" ? `${c.all}場` : `${c.done}/${c.all}`, { size: "xs", color: GRAY, flex: 2, align: "end", wrap: false }),
      ],
    };
  };
  const rows = [];
  const shown = active.slice(0, 40);
  for (let i = 0; i < shown.length; i += 2) {
    rows.push({ type: "box", layout: "horizontal", spacing: "lg", paddingTop: "3px", paddingBottom: "3px",
      contents: [cell(shown[i]), shown[i + 1] ? cell(shown[i + 1]) : { type: "filler" }] });
  }
  return {
    type: "bubble", size: "mega",
    header: resultHeader("參賽名單", matchSub(ev, m, when), iconUrl),
    body: { type: "box", layout: "vertical", spacing: "xs", contents: [
      text(`${FORMAT_NAME[m.format]}｜${active.length} 人｜每人最多 ${m.perPlayer} 場｜同時 ${m.courts} 面場地｜共 ${m.games.filter((g) => g.status !== "void").length} 場`, { size: "xs", color: ORANGE, weight: "bold" }),
      { type: "separator", color: LINE_GRAY, margin: "md" },
      ...rows,
      text(m.status === "setup" ? "右邊數字：排定場數" : "右邊數字：已打／排定場數", { size: "xxs", color: GRAY, margin: "md" }),
    ] },
    footer: matchFooter(liffId, ev.id, "賽程"),
  };
}

// 一場比賽的大字版：左邊標籤（場地／場次），右邊兩隊上下排列
function bigGameRow(label, labelColor, ta, tb, right) {
  return {
    type: "box", layout: "horizontal", spacing: "md", alignItems: "center", paddingTop: "8px", paddingBottom: "8px",
    contents: [
      text(label, { size: "sm", weight: "bold", color: labelColor, flex: 2, wrap: false }),
      { type: "box", layout: "vertical", flex: 7, spacing: "xs", contents: [
        text(ta, { size: "md", weight: "bold", wrap: true }),
        text("vs", { size: "xxs", color: GRAY }),
        text(tb, { size: "md", weight: "bold", wrap: true }),
      ] },
      ...(right ? [right] : []),
    ],
  };
}

// 賽程：比賽中的場地＋接下來 5 場（字放大，方便在手機上看）
const NEXT_SHOWN = 5;
function scheduleNowBubble(ev, m, when, liffId, iconUrl) {
  const names = new Map(m.players.map((p) => [p.uid, p.name]));
  const team = (t) => t.map((u) => names.get(u) || "?").join(" / ");
  const section = (t, first) => text(t, { size: "md", weight: "bold", color: ORANGE, margin: first ? "none" : "xl" });
  const sep = () => ({ type: "separator", color: LINE_GRAY });
  const playing = m.games.filter((g) => g.status === "playing").sort((a, b) => a.court - b.court);
  const pending = m.games.filter((g) => g.status === "pending").sort((a, b) => a.no - b.no);
  const body = [];
  if (playing.length) {
    body.push(section("比賽中", true));
    playing.forEach((g, i) => { if (i) body.push(sep()); body.push(bigGameRow(`場地${g.court}`, ORANGE, team(g.a), team(g.b))); });
  }
  const next = pending.slice(0, NEXT_SHOWN);
  if (next.length) {
    body.push(section(m.status === "setup" ? "預排的前 5 場" : m.status === "ended" ? "未進行" : "接下來", !body.length));
    next.forEach((g, i) => { if (i) body.push(sep()); body.push(bigGameRow(`第${g.no}場`, NAVY, team(g.a), team(g.b))); });
    if (pending.length > next.length) body.push(text(`之後還有 ${pending.length - next.length} 場`, { size: "xs", color: GRAY, margin: "md" }));
  }
  if (!body.length) body.push(text(m.status === "running" ? "全部場次都打完了！" : "沒有待打的場次", { size: "md", weight: "bold" }));
  if (m.status === "setup") body.push(text("比賽還沒開始，開始後場地有空就依序上場", { size: "xs", color: GRAY, wrap: true, margin: "md" }));
  const doneN = m.games.filter((g) => g.status === "done").length;
  return {
    type: "bubble", size: "mega",
    header: resultHeader("賽程", `${matchSub(ev, m, when)}｜完成 ${doneN}/${m.games.filter((g) => g.status !== "void").length}`, iconUrl),
    body: { type: "box", layout: "vertical", spacing: "none", contents: body },
    footer: matchFooter(liffId, ev.id, "參賽名單"),
  };
}

function matchInfoMessage(kind, items, liffId, iconUrl) {
  const bubbles = items.map((it) => (kind === "roster" ? rosterBubble : scheduleNowBubble)(it.ev, it.ev.match, it.when, liffId, iconUrl));
  const altText = kind === "roster" ? "參賽名單" : "賽程";
  return { type: "flex", altText, contents: bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles.slice(0, 10) } };
}

module.exports = { eventBubble, eventsCarousel, eventMessage, confirmMessage, createPreviewMessage, statusText, nameList, matchPickMessage, scoreConfirmMessage, resultsMessage, resultBubbles, matchInfoMessage };
