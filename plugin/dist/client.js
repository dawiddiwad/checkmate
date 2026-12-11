"use strict";
(() => {
  // plugin/src/ui/client/format.js
  function plural(count, one, many = `${one}s`) {
    return `${count} ${count === 1 ? one : many}`;
  }
  var glyphText = { "\u25CF": "\u2588", "\u25CB": "\xB7", "\u25B8": "\u25BA", "\u25BE": "\u25BC" };
  var keyNames = { "\u2191": "Up", "\u2193": "Down", "\u2190": "Left", "\u2192": "Right" };
  function glyphHtml(text) {
    return text.replace(/[●○↑↓←→▸▾]/g, (symbol) => {
      const name = keyNames[symbol] ? `<span class="e84-sr">${keyNames[symbol]}</span>` : "";
      return `<span class="e84-glyph" aria-hidden="true">${glyphText[symbol] ?? symbol}</span>${name}`;
    });
  }
  function duration(ms) {
    const seconds = Math.round(ms / 1e3);
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }

  // plugin/src/ui/client/page-state.js
  var body = document.body;
  var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  var served = new Map(
    [...document.querySelectorAll("[data-region]")].map((region) => [region.dataset.region, region.cloneNode(true)])
  );
  var review = document.querySelector("[data-review]");
  var chatPage = document.querySelector("[data-chat-view]");
  var chatView = chatPage?.dataset.chatView;
  var planChat = chatPage?.closest("[data-plan-chat]");
  var chatNavigator = chatView === "list" && planChat && Boolean(document.querySelector("[data-navigator]"));
  var viewerPane = document.querySelector("[data-viewer-pane]");
  var address = new URL(location.href);
  var picks = /* @__PURE__ */ new Set();
  var drawer = document.querySelector("[data-drawer]");
  var state = {
    level: viewerPane ? "viewer" : drawer ? "detail" : review ? address.searchParams.get("focus") === "list" ? "list" : "nav" : "list",
    drawer,
    chatLane: chatView === "thread" ? "thread" : "list",
    chatListAt: address.searchParams.get("at"),
    chosenBuild: address.searchParams.get("build"),
    anchor: null,
    rangeBase: null,
    sending: false,
    gone: null
  };
  function replaceAddress() {
    if (body.dataset.address && location.pathname + location.search !== body.dataset.address)
      window.history.replaceState(window.history.state, "", body.dataset.address + location.hash);
  }

  // plugin/src/ui/client/dock.js
  function dockRoom() {
    const bulk2 = document.querySelector("[data-bulk]:not([hidden])")?.offsetHeight ?? 0;
    const message = document.querySelector("[data-say-strip]:not([hidden])")?.offsetHeight ?? 0;
    const note = document.querySelector("[data-toast]");
    if (note) note.hidden = false;
    let toast2 = note?.offsetHeight ?? 0;
    if (note && bulk2 && bulk2 + message + toast2 > window.innerHeight / 3) {
      note.hidden = true;
      toast2 = 0;
    }
    document.documentElement.style.setProperty("--bulk-h", `${bulk2}px`);
    document.documentElement.style.setProperty("--say-h", `${message}px`);
    document.documentElement.style.setProperty("--dock-h", `${bulk2 + message + toast2}px`);
    const row = document.querySelector(".is-sel[data-row]");
    if (row) reveal(row);
  }
  function showToast(text) {
    document.querySelector("[data-toast]")?.remove();
    const note = document.createElement("div");
    note.className = "e84-notice e84-notice--toast";
    note.setAttribute("role", "status");
    note.dataset.toast = "";
    note.textContent = text;
    body.append(note);
    dockRoom();
    setTimeout(() => {
      note.remove();
      dockRoom();
    }, 6e3);
  }
  var toast = document.querySelector("[data-toast]");
  function attachDock() {
    if (toast)
      setTimeout(() => {
        toast.classList.add("gone");
        setTimeout(
          () => {
            toast.remove();
            dockRoom();
          },
          reducedMotion.matches ? 0 : 320
        );
      }, 6e3);
  }

  // plugin/src/ui/client/navigator.js
  function storeKey() {
    return `checkmate-areas:${review?.dataset.plan ?? planChat?.dataset.planChat ?? ""}`;
  }
  function storedAreas() {
    try {
      const kept = window.localStorage.getItem(storeKey());
      return kept === null ? null : JSON.parse(kept);
    } catch {
      return null;
    }
  }
  function keepAreas() {
    const open2 = [...document.querySelectorAll('[data-nav][aria-expanded="true"]')].map((row) => row.dataset.label);
    try {
      window.localStorage.setItem(storeKey(), JSON.stringify(open2));
    } catch {
    }
  }
  function areaRules(area) {
    return [...document.querySelectorAll(`[data-in-area="${CSS.escape(area.dataset.label)}"]`)];
  }
  function expand(row, open2) {
    row.setAttribute("aria-expanded", open2 ? "true" : "false");
    row.querySelector(".e84-rail__id").innerHTML = glyphHtml(open2 ? "\u25BE" : "\u25B8");
    for (const rule of areaRules(row)) rule.hidden = !open2;
  }
  function areaOf(row) {
    return row.dataset.inArea ? document.querySelector(`[data-nav][aria-expanded][data-label="${CSS.escape(row.dataset.inArea)}"]`) : null;
  }
  function restoreAreas() {
    const areas = [...document.querySelectorAll("[data-nav][aria-expanded]")];
    if (!areas.length) return;
    let open2 = storedAreas();
    if (open2 === null) {
      const nav = document.querySelector("[data-navigator]");
      const attention = areas.filter((area) => areaRules(area).some((rule) => rule.querySelector(".k-fail, .k-q")));
      const extra = attention.reduce((sum, area) => sum + areaRules(area).length, 0);
      const rowHeight = navRows()[0]?.offsetHeight ?? 32;
      const room = nav ? nav.clientHeight + window.innerHeight - nav.getBoundingClientRect().bottom - 48 : 0;
      open2 = nav && nav.scrollHeight + extra * rowHeight <= room ? attention.map((area) => area.dataset.label) : [];
    }
    for (const area of areas)
      expand(area, area.getAttribute("aria-expanded") === "true" || open2.includes(area.dataset.label));
  }
  function remember() {
    if (!review || state.drawer || viewerPane) return;
    const url = new URL(location.href);
    url.searchParams.set("view", currentView() ?? "needs");
    url.searchParams.delete("nav");
    const row = current("list");
    if (row) url.searchParams.set("at", row.dataset.key);
    else url.searchParams.delete("at");
    url.searchParams.set("focus", state.level);
    if (state.chosenBuild && canChoose(currentView())) url.searchParams.set("build", state.chosenBuild);
    else url.searchParams.delete("build");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  }
  function canChoose(view) {
    return Boolean(view && (view.startsWith("rule:") || view.startsWith("area:")));
  }
  function applyBuild() {
    const view = currentView();
    const build = canChoose(view) ? state.chosenBuild : null;
    for (const row of document.querySelectorAll("[data-panel] [data-row]"))
      row.hidden = Boolean(build) && row.closest("[data-panel]").dataset.panel === view && !JSON.parse(row.dataset.builds ?? "[]").includes(build);
    const list = panel()?.querySelector("[data-list]");
    for (const head of list?.querySelectorAll(".e84-group") ?? []) {
      let count = 0;
      for (let next = head.nextElementSibling; next && !next.matches(".e84-group"); next = next.nextElementSibling)
        if (next.matches("[data-row]") && !next.hidden) count++;
      head.hidden = count === 0;
      const number = head.querySelector("span");
      if (number) number.textContent = String(count);
    }
    for (const mark2 of document.querySelectorAll("[data-nav] [data-mark]"))
      mark2.classList.toggle(
        "chosen",
        Boolean(build) && mark2.dataset.mark === build && mark2.closest("[data-nav]").dataset.target === view
      );
    const note = panel()?.querySelector("[data-build-note]");
    if (note) note.textContent = build ? `On build ${build} only. Press the same number again for all builds.` : "";
  }
  function chooseBuild(n) {
    const row = current("nav");
    if (!canChoose(row?.dataset.target)) return tell("Numbers choose a build column on a rule or an area.");
    const marks = [...row.querySelectorAll("[data-mark]")];
    const mark2 = marks[n - 1];
    if (!mark2) return tell(`The build columns go from 1 to ${marks.length}.`);
    if (chatNavigator || !review || state.drawer) {
      const destination = new URL(row.href);
      destination.searchParams.set("focus", "nav");
      destination.searchParams.set("build", mark2.dataset.mark);
      return location.assign(destination.href);
    }
    state.chosenBuild = state.chosenBuild === mark2.dataset.mark ? null : mark2.dataset.mark;
    if (currentView() !== row.dataset.target) showView(row.dataset.target);
    applyBuild();
    remember();
    tell(
      state.chosenBuild ? `${row.dataset.label} on build ${state.chosenBuild}` : `${row.dataset.label} on all builds`
    );
  }
  function showView(view) {
    if (!review) return;
    const chats = document.querySelector('[data-nav][data-target="chats"]');
    if (chats) {
      const destination = new URL(chats.href);
      destination.searchParams.set("view", view);
      chats.href = destination.href;
    }
    for (const each of document.querySelectorAll("[data-panel]")) {
      each.hidden = each.dataset.panel !== view;
      const heading = each.querySelector("[data-view-title]");
      const tag = each.hidden ? "H2" : "H1";
      if (heading && heading.tagName !== tag) {
        const fresh = document.createElement(tag);
        for (const { name, value } of heading.attributes) fresh.setAttribute(name, value);
        fresh.append(...heading.childNodes);
        heading.replaceWith(fresh);
      }
    }
    for (const row of document.querySelectorAll("[data-nav]")) {
      row.setAttribute("aria-selected", row.dataset.target === view ? "true" : "false");
    }
    const frame = panel()?.querySelector(":scope > template[data-frame]");
    if (frame) document.querySelector("[data-frame-title]")?.replaceChildren(frame.content.cloneNode(true));
    const title = panel()?.dataset.title;
    if (title) document.title = `${title} \xB7 ${review.dataset.plan} \xB7 Checkmate`;
    applyPicks();
    applyBuild();
  }
  function hasPanel(view) {
    return Boolean(view && document.querySelector(`[data-panel="${CSS.escape(view)}"]`));
  }

  // plugin/src/ui/client/picks.js
  var reviewPicksKey = "checkmate-review-picks";
  function extend(by) {
    if (state.level !== "list") return;
    const before2 = current();
    if (!before2) return;
    const rows = listRows();
    if (!state.anchor) {
      state.anchor = before2.dataset.key;
      state.rangeBase = new Set(picks);
    }
    const next = rows[rows.indexOf(before2) + by];
    if (!next) return;
    mark(next);
    const from = rows.findIndex((row) => row.dataset.key === state.anchor);
    const to = rows.indexOf(next);
    picks.clear();
    for (const item of state.rangeBase) picks.add(item);
    for (const row of rows.slice(Math.min(from, to), Math.max(from, to) + 1))
      if (row.dataset.pick) picks.add(row.dataset.pick);
    applyPicks();
    showPath();
    showHints();
    remember();
  }
  function pick(row, on = !picks.has(row.dataset.pick)) {
    if (!row.dataset.pick) return;
    if (on) picks.add(row.dataset.pick);
    else picks.delete(row.dataset.pick);
    applyPicks();
  }
  function keepReviewPicks() {
    if (!review || state.drawer || viewerPane || !picks.size) return;
    const items = listRows().map((row) => row.dataset.pick).filter((item) => picks.has(item));
    try {
      window.sessionStorage.setItem(
        reviewPicksKey,
        JSON.stringify({ plan: review.dataset.plan, view: currentView(), items })
      );
    } catch {
    }
  }
  function restoreReviewPicks() {
    if (!review || state.drawer || viewerPane) return;
    let kept;
    try {
      kept = JSON.parse(window.sessionStorage.getItem(reviewPicksKey));
      window.sessionStorage.removeItem(reviewPicksKey);
    } catch {
      return;
    }
    if (kept?.plan !== review.dataset.plan || kept.view !== currentView() || !Array.isArray(kept.items)) return;
    if (window.performance.getEntriesByType("navigation")[0]?.type === "reload") return;
    picks.clear();
    state.anchor = null;
    state.rangeBase = null;
    const items = new Set(kept.items);
    for (const row of listRows()) if (items.has(row.dataset.pick)) picks.add(row.dataset.pick);
    applyPicks();
  }
  function applyPicks() {
    const rows = [...document.querySelectorAll("[data-row][data-pick]")];
    const eligible = new Set(rows.map((row) => row.dataset.pick));
    for (const item of picks) if (!eligible.has(item)) picks.delete(item);
    showBulk();
    for (const row of rows) {
      const on = picks.has(row.dataset.pick);
      row.classList.toggle("is-picked", on);
      const box = row.querySelector("[data-pick-box]");
      if (box) box.checked = on;
    }
  }
  function clearPicks() {
    picks.clear();
    state.anchor = null;
    state.rangeBase = null;
    applyPicks();
    showHints();
  }
  function toggleSelect() {
    if (state.level !== "list") return tell("Space selects records in a list.");
    const row = current();
    if (!row?.dataset.pick) return tell("This record cannot be selected.");
    pick(row);
    state.anchor = null;
    state.rangeBase = null;
    showHints();
  }

  // plugin/src/ui/client/post.js
  async function post(action, fields) {
    const data = new URLSearchParams();
    for (const [name, value] of fields) data.append(name, value);
    try {
      let response = await fetch(action, { method: "POST", body: data });
      if (response.status === 403 && await renewToken()) {
        data.set("csrf", document.querySelector('input[name="csrf"]').value);
        response = await fetch(action, { method: "POST", body: data });
      }
      if (response.ok && response.redirected) return null;
      const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
      return fresh.querySelector('[role="alert"]')?.textContent?.trim() || "Checkmate refused the action. Nothing is recorded.";
    } catch {
      return "Checkmate did not answer. Check the record before you try again.";
    }
  }
  function csrf() {
    return document.querySelector('input[name="csrf"]')?.value ?? bulkBar?.dataset.csrf ?? "";
  }
  async function renewToken() {
    const response = await fetch(location.pathname + location.search, { cache: "no-store" });
    if (!response.ok) return false;
    const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
    const token = fresh.querySelector('input[name="csrf"]')?.value;
    if (!token) return false;
    for (const field of document.querySelectorAll('input[name="csrf"]')) field.value = token;
    return true;
  }

  // plugin/src/ui/client/bulk.js
  var bulkBar = document.querySelector("[data-bulk]");
  function picked(kind) {
    return [...picks].filter((pick2) => pick2.startsWith(`${kind}:`));
  }
  function bulkOptions() {
    if (!bulkBar || !picks.size) return [];
    return [...bulkBar.querySelectorAll("[data-bulk-action]")].filter((button) => !button.hidden);
  }
  function showBulk() {
    if (!bulkBar) return;
    const was = bulkBar.hidden;
    bulkBar.hidden = !picks.size;
    if (was !== bulkBar.hidden) window.requestAnimationFrame(dockRoom);
    if (!picks.size) return;
    const findings = picked("claim").length;
    const questions = picked("question").length + picked("gap").length;
    const defects = picked("defect").length;
    const requests = picked("permission").length;
    const labels = {
      accept: findings ? `Accept ${plural(findings, "finding")} as defects` : null,
      right: questions ? `${plural(questions, "question")} right as built` : null,
      defer: questions ? `Defer ${plural(questions, "question")}` : null,
      fix: defects ? `Request a fix of ${plural(defects, "defect")}` : null,
      copy: defects ? `Copy ${plural(defects, "defect")} for the developer` : null,
      allow: requests ? `Allow once (${requests})` : null,
      deny: requests ? `Deny\u2026 (${requests})` : null,
      clear: "Clear the selection"
    };
    bulkBar.querySelector("[data-bulk-count]").textContent = `${picks.size} selected`;
    let n = 0;
    for (const button of bulkBar.querySelectorAll("[data-bulk-action]")) {
      const label = labels[button.dataset.bulkAction];
      button.hidden = !label;
      if (!label) continue;
      button.querySelector("span").textContent = label;
      button.querySelector("kbd").textContent = String(++n);
    }
  }
  async function bulkRequests(action) {
    const keys = picked("permission");
    const count = plural(keys.length, "request");
    const answer = await ask(
      action === "allow" ? {
        title: "Allow once",
        text: `Allow ${count} once? Each replicant gets yes for its own call. Checkmate stores no rule.`,
        yes: `Allow once (${keys.length})`
      } : {
        title: "Deny",
        text: `Deny ${count}? Each replicant gets your reason.`,
        field: "Reason for the replicants",
        yes: `Deny (${keys.length})`
      }
    );
    if (!answer) return tell("Nothing is recorded. The selection stays.");
    tell("Sending\u2026");
    const refused = await post("/permissions/bulk", [
      ["csrf", csrf()],
      ["return", location.pathname + location.search],
      ["decision", action],
      ["reason", answer.value ?? ""],
      ...keys.map((key) => ["pick", key])
    ]);
    if (refused) return tell(refused);
    clearPicks();
    location.reload();
  }
  async function copyDefects(claims) {
    const query = claims.map((claim) => `claim=${encodeURIComponent(claim)}`).join("&");
    let text;
    try {
      const response = await fetch(`/plans/${encodeURIComponent(review.dataset.plan)}/defects.txt?${query}`, {
        cache: "no-store"
      });
      if (!response.ok) return tell("Checkmate could not make the text. Nothing is copied.");
      text = await response.text();
    } catch {
      return tell("Checkmate did not answer. Nothing is copied.");
    }
    const count = plural(claims.length, "defect");
    try {
      await window.navigator.clipboard.writeText(text);
      showToast(`Copied ${count}`);
    } catch {
      showCopy(text, count);
    }
  }
  async function bulk(action) {
    const back2 = location.pathname + location.search;
    const findings = picked("claim");
    const questions = [...picked("question"), ...picked("gap")];
    const defects = picked("defect");
    if (action === "clear") {
      clearPicks();
      if (current("list")) mark(current("list"), "list");
      return tell("The selection is cleared.");
    }
    if (action === "allow" || action === "deny") return bulkRequests(action);
    if (action === "copy") return copyDefects(defects.map((key) => key.split(":").slice(2).join(":")));
    const plans = {
      accept: [findings, "Accept as defects", `Accept ${plural(findings.length, "finding")} as defects?`],
      right: [questions, "Right as built", `Record ${plural(questions.length, "question")} as right as built?`],
      defer: [questions, "Defer", `Defer ${plural(questions.length, "question")}?`],
      fix: [defects, "Request fix", `Request a Factory fix of ${plural(defects.length, "defect")}?`]
    };
    const [keys, title, text] = plans[action];
    const answer = await ask({ title, text, field: null });
    if (!answer) return tell("Nothing is recorded. The selection stays.");
    tell("Sending\u2026");
    let refused;
    if (action === "fix") {
      const claims = keys.map((key) => key.split(":").slice(2).join(":"));
      refused = await post(`/plans/${review.dataset.plan}/handoff`, [
        ["csrf", csrf()],
        ["return", back2],
        ...claims.map((claim) => ["claim", claim])
      ]);
    } else {
      const fields = action === "accept" ? [
        ["what", "claims"],
        ["verdict", "approved"]
      ] : action === "right" ? [
        ["what", "questions"],
        ["kind", "accept_assumption"],
        ["value", "Right as built."]
      ] : [
        ["what", "questions"],
        ["kind", "defer"]
      ];
      refused = await post("/bulk", [
        ["csrf", csrf()],
        ["return", back2],
        ["confirmed", "1"],
        ...fields,
        ...keys.map((key) => ["pick", key])
      ]);
    }
    if (refused) return tell(refused);
    clearPicks();
    location.reload();
  }
  function attachBulk() {
    document.addEventListener("click", (event) => {
      const bulkButton = event.target.closest("[data-bulk-action]");
      if (bulkButton) bulk(bulkButton.dataset.bulkAction);
      const copy = event.target.closest("[data-copy]");
      if (copy) copyDefects([copy.dataset.copy]);
    });
  }

  // plugin/src/ui/client/drawer.js
  function optionsNow() {
    if (state.level === "detail")
      return [
        ...state.drawer.querySelectorAll(
          ".e84-drawer__top [data-option], .e84-options__section [data-option], [data-choose]:not([hidden]) [data-option]"
        )
      ];
    const row = state.level === "list" ? current("list") : null;
    if (row?.classList.contains("is-many")) return detailOptions(row);
    const options = row ? [...row.querySelectorAll("[data-option]")] : [];
    return options.length ? options : [...document.querySelectorAll("[data-choose]:not([hidden]) [data-option]")];
  }
  function detailOptions(row) {
    const detail = document.querySelector(
      `[data-region="exploration-detail"][data-key="detail:${CSS.escape(row.dataset.key)}"]`
    );
    return detail ? [...detail.querySelectorAll("[data-option]")] : [];
  }
  function nextKey(row) {
    const rows = listRows();
    const at = rows.indexOf(row);
    const later = [...rows.slice(at + 1), ...rows.slice(0, at)];
    const next = later.find((each) => "needs" in each.dataset) ?? rows[at + 1] ?? rows[at - 1];
    return next?.dataset.key ?? null;
  }
  function recordReturn(stays) {
    const url = new URL(location.href);
    const open2 = review.dataset.open;
    const row = listRows().find((each) => each.dataset.key === open2);
    const waiting = row && listRows().find((each) => each !== row && "needs" in each.dataset);
    const next = stays ? open2 : waiting ? nextKey(row) : null;
    url.searchParams.delete("file");
    if (next) url.searchParams.set("item", next);
    else {
      url.searchParams.delete("item");
      if (row && nextKey(row)) url.searchParams.set("at", nextKey(row));
      url.searchParams.set("focus", "list");
    }
    return url.pathname + url.search;
  }
  function returnTo(row, stays = false) {
    const url = new URL(location.href);
    url.searchParams.set("view", currentView() ?? "needs");
    const key = stays ? row.dataset.key : nextKey(row);
    if (key) url.searchParams.set("at", key);
    else url.searchParams.delete("at");
    url.searchParams.set("focus", key ? "list" : "nav");
    return url.pathname + url.search;
  }
  function showExtra(row, field) {
    const extra = row.querySelector(`[data-extra="${CSS.escape(field)}"]`);
    if (!extra) return;
    for (const other of row.querySelectorAll("[data-extra]")) other.hidden = other !== extra;
    row.classList.add("is-ext");
    const area = extra.querySelector("textarea");
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    showHints();
  }
  function focusField(field) {
    const area = state.drawer?.querySelector(`#${CSS.escape(field)}-text`);
    if (!area) return tell("This option has no field here.");
    const extra = area.closest("[data-extra]");
    if (extra) extra.hidden = false;
    area.scrollIntoView({ block: "nearest" });
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    showHints();
  }
  function hideExtra(row) {
    for (const extra of row.querySelectorAll("[data-extra]")) extra.hidden = true;
    row.classList.remove("is-ext");
  }
  function choose(n) {
    if (state.sending) return;
    if (state.gone && state.level === "list") {
      const text = `Nothing is recorded. ${state.gone} ${current("list")?.dataset.label ?? "The next row"} has the highlight now.`;
      state.gone = null;
      return tell(text);
    }
    const selection = bulkOptions();
    if (selection.length && (state.level === "list" || state.level === "nav")) {
      const option2 = selection[n - 1];
      return option2 ? option2.click() : tell(`The options go from 1 to ${selection.length}.`);
    }
    if (state.level === "nav" && current("nav")) return chooseBuild(n);
    const options = optionsNow();
    if (state.level === "list" && current("list")?.classList.contains("is-many") && !options.length)
      return tell("The options do not fit in the row. Open the row to see them.");
    if (!options.length) return tell("No options here.");
    const option = options[n - 1];
    if (!option) return tell(`The options go from 1 to ${options.length}.`);
    const rationale = option.disabled && option.form?.querySelector("[data-rationale]");
    if (rationale) {
      rationale.focus();
      return tell("Write the rationale first. Then press Ctrl+Enter.");
    }
    if (option.disabled) return tell("This option is not available here.");
    option.click();
  }
  function sendFailed(form) {
    state.sending = false;
    let message = form.querySelector("[data-send-error]");
    if (!message) {
      message = document.createElement("p");
      message.className = "e84-field__error";
      message.setAttribute("role", "alert");
      message.dataset.sendError = "";
      form.append(message);
    }
    message.textContent = "Checkmate did not answer. Nothing is recorded, and your text is kept. Start the UI again if it stopped, then send again.";
    announce(message.textContent);
    tell("Not sent.");
  }
  async function send(form, submitter) {
    const post2 = () => {
      const data = new URLSearchParams(new FormData(form));
      if (submitter?.name) data.set(submitter.name, submitter.value);
      return fetch(form.action, { method: "POST", body: data });
    };
    try {
      let response = await post2();
      if (response.status === 403 && await renewToken()) response = await post2();
      if (response.redirected && response.ok) {
        if (form.closest("[data-drawer]")?.matches('[data-region="permission-record"], [data-region="request-record"]')) {
          window.history.replaceState(null, "", location.href);
          return location.replace(response.url);
        }
        return location.assign(response.url);
      }
      state.sending = false;
      window.HTMLFormElement.prototype.submit.call(form);
    } catch {
      sendFailed(form);
    }
  }
  function attachDrawer() {
    document.addEventListener("submit", (event) => {
      if (event.defaultPrevented) return;
      const form = event.target;
      const row = form.closest("[data-row]");
      const record = form.closest("[data-drawer]");
      if (!row && !record || row?.hasAttribute("data-chat-turn")) return;
      event.preventDefault();
      if (state.sending) return;
      state.sending = true;
      const field = form.querySelector("[data-return]");
      const stays = form.getAttribute("action").endsWith("/handoff");
      if (field && review) field.value = row ? returnTo(row, stays) : recordReturn(stays);
      form.querySelector("[data-send-error]")?.remove();
      tell("Sending\u2026");
      send(form, event.submitter);
    });
  }
  function trapDrawerFocus(event) {
    if (event.key !== "Tab" || !state.drawer || state.level !== "detail") return false;
    const focusable = [
      ...state.drawer.querySelectorAll(
        'a[href], button:not([disabled]), textarea, input:not([type="hidden"]), select, [tabindex="0"]'
      )
    ].filter((element2) => !element2.closest("[hidden]") && element2.getClientRects().length);
    if (!focusable.length) return false;
    const first = focusable[0];
    const last2 = focusable.at(-1);
    const inside = state.drawer.contains(document.activeElement);
    if (!inside || event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      (event.shiftKey ? last2 : first).focus();
      return true;
    }
    if (!event.shiftKey && document.activeElement === last2) {
      event.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  // plugin/src/ui/client/move-on.js
  var modifierKeys = ["Shift", "Control", "Alt", "Meta"];
  var movingOn = null;
  function moveOn() {
    const moving = document.querySelector("[data-moves-on]");
    if (!moving) return false;
    clearTimeout(movingOn);
    movingOn = null;
    location.replace(moving.dataset.next);
    return true;
  }
  function watchMoveOn() {
    if (movingOn || !document.querySelector("[data-moves-on]")) return;
    movingOn = setTimeout(moveOn, 2e3);
  }
  function attachMoveOn() {
    watchMoveOn();
  }

  // plugin/src/ui/client/page-form.js
  var pageForm = document.querySelector("form[data-page-form]");
  async function confirmAddress(form) {
    const select = form.elements.target;
    const picked2 = form.querySelector('fieldset[data-instances]:not([hidden]) input[name="instance"]:checked');
    const marked = picked2 ?? select?.selectedOptions?.[0] ?? select;
    const address2 = form.dataset.nonlocal || (marked?.hasAttribute?.("data-nonlocal") ? marked.dataset.address : "");
    if (!address2) return true;
    const setup = form.getAttribute("action") === "/setup";
    const sure = await ask({
      title: "Use an address that is not local?",
      text: setup ? `${address2} is not a local address. Checkmate will set up a target there, and the replicants will open it from this computer.` : `${address2} is not a local address. The replicants will test the application there.`,
      yes: setup ? "Set up the target" : "Start the test",
      no: "Cancel"
    });
    if (sure) form.elements.confirmed.value = "1";
    return Boolean(sure);
  }
  function pageStops() {
    const seen = /* @__PURE__ */ new Set();
    return [...pageForm.querySelectorAll('input:not([type="hidden"]), textarea, select, summary, button, a[href]')].filter((element2) => element2.getClientRects().length).filter((element2) => {
      if (element2.type !== "radio") return true;
      if (seen.has(element2.closest("fieldset"))) return false;
      seen.add(element2.closest("fieldset"));
      return true;
    }).map(
      (element2) => element2.type === "radio" ? element2.closest("fieldset").querySelector(":checked") ?? element2 : element2
    );
  }
  function onFirstLine(area) {
    return !area.value.slice(0, area.selectionStart).includes("\n");
  }
  function onLastLine(area) {
    return !area.value.slice(area.selectionEnd).includes("\n");
  }
  function pageFormKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const target = event.target;
    const inside = pageForm.contains(target) || target === body || target.id === "main";
    if (!inside) return false;
    const key = event.key;
    const stops = pageStops();
    const own = target.type === "radio" ? stops.find((stop) => stop.closest("fieldset") === target.closest("fieldset")) : target;
    const at = stops.indexOf(own);
    const move = (to) => {
      event.preventDefault();
      const next = stops[Math.max(0, Math.min(stops.length - 1, to))];
      next.focus();
      if (next.matches('input[type="text"], input:not([type])'))
        next.setSelectionRange(next.value.length, next.value.length);
      showHints();
      return true;
    };
    if (at < 0) {
      if (["ArrowDown", "ArrowRight", "Enter"].includes(key) && !typingIn(target)) return move(0);
      if (key === "ArrowUp" && !typingIn(target)) return move(stops.length - 1);
      return false;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (target.tagName === "TEXTAREA" && !(key === "ArrowUp" ? onFirstLine(target) : onLastLine(target)))
        return false;
      return move(at + (key === "ArrowDown" ? 1 : -1));
    }
    if (target.tagName === "SUMMARY" && (key === "ArrowRight" || key === "ArrowLeft")) {
      event.preventDefault();
      target.parentElement.open = key === "ArrowRight";
      return true;
    }
    if (/^[1-9]$/.test(key) && target.type === "radio") {
      const group = [...target.closest("fieldset").querySelectorAll('input[type="radio"]')];
      const choice = group[Number(key) - 1];
      if (!choice) return false;
      event.preventDefault();
      choice.checked = true;
      choice.dispatchEvent(new window.Event("change", { bubbles: true }));
      choice.focus();
      return true;
    }
    return false;
  }
  function planName(text) {
    return text.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "").slice(0, 96);
  }
  var newTarget = pageForm?.querySelector("select[data-new-target]");
  var ticketFile = document.querySelector("[data-ticket-file]");
  var setupUrl = document.querySelector("[data-setup-url]");
  var modeHelp = document.querySelector("[data-mode-help]");
  function attachPageForm() {
    if (modeHelp) {
      for (const radio of pageForm.querySelectorAll('input[name="mode"]'))
        radio.addEventListener("change", () => {
          modeHelp.textContent = modeHelp.dataset[radio.value];
          pageForm.elements.build.required = radio.value !== "plan";
        });
    }
    if (newTarget) {
      showInstances(pageForm, newTarget.value);
      newTarget.addEventListener("change", () => showInstances(pageForm, newTarget.value));
    }
    if (ticketFile) {
      const ticketText = document.querySelector("[data-ticket-text]");
      const plan = document.querySelector("[data-plan-name]");
      const derive = () => {
        const file = ticketFile.value.trim().split("/").filter(Boolean).at(-1) ?? "";
        const line = ticketText.value.split("\n").find((each) => each.trim()) ?? "";
        const named = planName(file ? file.replace(/\.[^.]*$/, "") : line);
        if (plan.value === "" || plan.value === plan.dataset.derived) plan.value = plan.dataset.derived = named;
      };
      ticketFile.addEventListener("input", derive);
      ticketText.addEventListener("input", derive);
      derive();
    }
    if (setupUrl) {
      const assumed = pageForm.querySelector("[data-assumed]");
      const list = pageForm.querySelector("[data-assumed-list]");
      const help = pageForm.querySelector("[data-operations-help]");
      const target = pageForm.elements.target;
      const radios = [...pageForm.querySelectorAll('input[name="operations"]')];
      const entryFields = [...pageForm.querySelectorAll("[data-setup-entry]")];
      const requireAddress = () => {
        setupUrl.required = !entryFields.some((entry) => entry.value.trim());
      };
      let sequence = 0;
      let timer = null;
      let automatic = false;
      const preview = async () => {
        const mine = ++sequence;
        const data = new URLSearchParams({ csrf: csrf(), url: setupUrl.value });
        for (const entry of entryFields) data.set(entry.name, entry.value);
        if (target.dataset.touched) data.set("target", target.value);
        data.set("environment", pageForm.elements.environment.value);
        data.set("operations", pageForm.querySelector('input[name="operations"]:checked')?.value ?? "");
        const reply = await fetch("/setup/assumed", { method: "POST", body: data }).then(async (response) => {
          if (response.status !== 403 || !await renewToken()) return response;
          data.set("csrf", csrf());
          return fetch("/setup/assumed", { method: "POST", body: data });
        }).then((response) => response.json()).catch(() => null);
        if (!reply) return;
        if (mine !== sequence) return;
        if (!reply.address) {
          assumed.hidden = true;
          pageForm.dataset.nonlocal = "";
          help.textContent = reply.error ?? "Type the address, or the entries, first.";
          return;
        }
        assumed.hidden = false;
        if (!target.dataset.touched) target.value = reply.targetId;
        list.replaceChildren(
          ...reply.assumed.flatMap(([label, value]) => {
            const term = document.createElement("dt");
            term.textContent = label;
            const detail = document.createElement("dd");
            detail.textContent = value;
            return [term, detail];
          })
        );
        pageForm.dataset.nonlocal = reply.local ? "" : reply.address;
        const chosen = radios.find((radio) => radio.checked);
        if (reply.local && !chosen) {
          radios[0].checked = true;
          automatic = true;
        }
        if (!reply.local && automatic) {
          radios[0].checked = false;
          automatic = false;
        }
        help.textContent = reply.local ? "A local address: replicants may change data unless you choose No." : `${reply.address} is not a local address. Choose Yes or No. Checkmate asks once more before it sets up the target.`;
      };
      const later = () => {
        clearTimeout(timer);
        timer = setTimeout(preview, 250);
      };
      setupUrl.addEventListener("input", later);
      for (const entry of entryFields)
        entry.addEventListener("input", () => {
          requireAddress();
          later();
        });
      requireAddress();
      pageForm.elements.environment.addEventListener("input", later);
      target.addEventListener("input", () => {
        target.dataset.touched = "1";
        later();
      });
      for (const radio of radios)
        radio.addEventListener("change", () => {
          automatic = false;
          later();
        });
      if (setupUrl.value.trim() || entryFields.some((entry) => entry.value.trim())) preview();
    }
  }

  // plugin/src/ui/client/records.js
  var flashKey = "checkmate-record-flash";
  var deleteDialog = document.querySelector("[data-delete-dialog]");
  var undoBox = document.querySelector("[data-undo]");
  var before = /* @__PURE__ */ new Map();
  var made = 0;
  var deleting = null;
  var undoing = null;
  var toggleWas = null;
  var recordKeys = [
    { caps: ["Ctrl+Enter"], help: "Save the edit form. Checkmate shows the warnings of the save before you leave." },
    { caps: ["Alt+Enter"], help: "Add an item after the item where you are: a step, an assertion, a reference." },
    {
      caps: ["Alt+\u2191", "Alt+\u2193"],
      help: "Move the item where you are up or down in its list: a rule, a gap, a test, a step, an assertion."
    },
    { caps: ["Alt+Delete"], help: "Remove the item where you are." },
    { caps: ["\u2192", "\u2190"], help: "On a folded step, open or close it. A step opens when the focus enters it." },
    { caps: ["Esc"], help: "Leave the field. In a step, Esc goes to the step line. Esc again leaves the edit page." },
    { caps: ["U"], help: "Undo the archive that the notice at the bottom names." }
  ];
  function owner(element2) {
    return element2.parentElement.closest("[data-item], [data-record]");
  }
  function fieldValue(field) {
    const type = field.dataset.type;
    if (type === "bool") return field.checked;
    const text = field.value.trim();
    if (type === "words") return text.split(/[\s,]+/).filter(Boolean);
    if (type === "lines")
      return text.split("\n").map((line) => line.trim()).filter(Boolean);
    if (type === "command") return text ? fieldValue({ dataset: { type: "lines" }, value: text }) : null;
    if (!text) return void 0;
    if (type === "int") return Number(text);
    if (type === "json") return JSON.parse(text);
    return text;
  }
  function put(value, path, next) {
    const keys = path.split(".");
    const last2 = keys.pop();
    const trail = [];
    let at = value;
    for (const key of keys) {
      if (typeof at[key] !== "object" || at[key] === null || Array.isArray(at[key])) at[key] = {};
      trail.push([at, key]);
      at = at[key];
    }
    if (next === void 0) delete at[last2];
    else at[last2] = next;
    for (const [parent, key] of trail.reverse()) if (!Object.keys(parent[key]).length) delete parent[key];
  }
  function readRecord(scope) {
    const value = scope.dataset.base ? JSON.parse(scope.dataset.base) : {};
    for (const field of scope.querySelectorAll("[data-path]"))
      if (owner(field) === scope) put(value, field.dataset.path, fieldValue(field));
    for (const list of scope.querySelectorAll("[data-list]")) {
      if (owner(list) !== scope) continue;
      const items = [...list.querySelector(":scope > [data-items]").children];
      const values = "scalar" in list.dataset ? items.map((item) => fieldValue(item.querySelector("[data-path]"))).filter((item) => item !== void 0) : items.map(readRecord);
      const by = list.dataset.keyBy;
      if (!by) put(value, list.dataset.list, values);
      else
        put(
          value,
          list.dataset.list,
          values.length ? Object.fromEntries(values.map(({ [by]: key, ...rest }) => [key, rest])) : void 0
        );
    }
    return value;
  }
  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  function keyed(old = [], now = [], change) {
    const out = {};
    const prior = new Map(old.map((item) => [item.id, item]));
    for (const item of now) {
      if (!item.id) throw Error("Give each new item an ID.");
      if (item.id in out) throw Error(`The ID ${item.id} is used twice.`);
      const was = prior.get(item.id);
      if (was && same(was, item)) continue;
      const fields = change(was, item);
      if (Object.keys(fields).length) out[item.id] = fields;
    }
    for (const id of prior.keys()) if (!now.some((item) => item.id === id)) out[id] = null;
    return Object.keys(out).length ? out : void 0;
  }
  function order(old = [], now = []) {
    const ids = now.map((item) => item.id);
    return same(
      old.map((item) => item.id),
      ids
    ) ? void 0 : ids;
  }
  function changed(was = {}, item, keys, clearable = []) {
    const out = {};
    for (const key of keys) {
      if (key in item) {
        if (!same(was[key], item[key])) out[key] = item[key];
      } else if (key in was && clearable.includes(key)) out[key] = null;
    }
    return out;
  }
  function objectPatch(old, now) {
    const out = {};
    for (const key of /* @__PURE__ */ new Set([...Object.keys(old), ...Object.keys(now)]))
      if (!same(old[key], now[key])) out[key] = now[key] ?? null;
    return Object.keys(out).length ? out : null;
  }
  var assertionKeys = ["check", "checkKind", "observe", "expected", "request", "observeFrom"];
  var clearableAssertionKeys = ["observe", "expected", "request", "observeFrom"];
  var stepKeys = ["body", "target", "instance", "accountRole"];
  var testKeys = ["title", "requirementIds", "capability", "operations", "dependsOn", "metadata", "body"];
  function assertionChange(was, assertion) {
    return changed(was, assertion, assertionKeys, clearableAssertionKeys);
  }
  function assertionChanges(was = [], now = []) {
    if (was.length && !now.length) return null;
    return keyed(was, now, assertionChange);
  }
  function stepChange(was, step2) {
    const out = changed(was, step2, stepKeys, ["target", "instance", "accountRole"]);
    const assertions = assertionChanges(was?.assertions, step2.assertions);
    if (assertions !== void 0) out.assertions = assertions;
    const assertionsOrder = order(was?.assertions, step2.assertions);
    if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder;
    return out;
  }
  function testChange(was, test) {
    const out = changed(was, test, testKeys);
    const steps = keyed(was?.steps, test.steps, stepChange);
    if (steps) out.steps = steps;
    const stepsOrder = order(was?.steps, test.steps);
    if (stepsOrder?.length) out.stepsOrder = stepsOrder;
    const assertions = keyed(was?.assertions, test.assertions, assertionChange);
    if (assertions) out.assertions = assertions;
    const assertionsOrder = order(was?.assertions, test.assertions);
    if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder;
    return out;
  }
  function planPatch(old, now) {
    const patch = {};
    const request = {};
    for (const key of /* @__PURE__ */ new Set([...Object.keys(old.request ?? {}), ...Object.keys(now.request ?? {})]))
      if (!same(old.request?.[key], now.request?.[key])) request[key] = now.request?.[key] ?? null;
    if (!same(old.references ?? [], now.references ?? [])) request.references = now.references ?? [];
    if (Object.keys(request).length) patch.request = request;
    if (now.target && now.target !== old.target) patch.target = now.target;
    const requirements = keyed(
      old.requirements,
      now.requirements,
      (was, item) => changed(was, item, ["text", "source", "area", "metadata"])
    );
    const gaps = keyed(
      old.gaps,
      now.gaps,
      (was, item) => changed(was, item, ["severity", "requirementIds", "testIds", "question", "consequence"])
    );
    const tests = keyed(old.tests, now.tests, testChange);
    if (requirements) patch.requirements = requirements;
    if (gaps) patch.gaps = gaps;
    if (tests) patch.tests = tests;
    for (const [list, key] of [
      ["requirements", "requirementsOrder"],
      ["tests", "testsOrder"],
      ["gaps", "gapsOrder"]
    ]) {
      const ids = order(old[list], now[list]);
      if (ids) patch[key] = ids;
    }
    return Object.keys(patch).length ? { patch } : null;
  }
  var builders = {
    plan: planPatch,
    references: (old, now) => same(old, now) ? null : { patch: { request: { references: now.references } } },
    target: (old, now) => {
      if (now.reset && !now.reset.owner) delete now.reset;
      const profile = objectPatch(old, now);
      return profile && { profile };
    },
    instance: (old, now) => {
      const instance = objectPatch(old, now);
      return instance && { instance };
    },
    resource: (old, now) => {
      const resource = objectPatch(old, now);
      return resource && { resource };
    }
  };
  function csrfValue() {
    return document.querySelector('input[name="csrf"]')?.value ?? "";
  }
  async function send2(action, input) {
    const data = new URLSearchParams({ csrf: csrfValue(), input: JSON.stringify(input) });
    const actor = [...document.querySelectorAll("[data-actor]")].map((field) => field.value.trim()).find(Boolean);
    if (actor) data.set("actor", actor);
    try {
      let response = await fetch(action, { method: "POST", body: data });
      if (response.status === 403 && await renewToken()) {
        data.set("csrf", csrfValue());
        response = await fetch(action, { method: "POST", body: data });
      }
      const reply = await response.json().catch(() => ({}));
      if (response.ok) return { reply };
      return {
        error: reply.error ?? "Checkmate refused the change. Nothing is recorded.",
        holds: reply.holds ?? []
      };
    } catch {
      return { error: "Checkmate did not answer. Check the record before you try again.", holds: [] };
    }
  }
  function element(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text !== void 0) node.textContent = text;
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  }
  function noticeBox(kind, attrs) {
    const box = element("div", void 0, { class: `e84-notice e84-notice--${kind}`, ...attrs });
    const text = element("div", void 0, { class: "e84-notice__text e84-notice__text--stack" });
    box.append(element("span", void 0, { class: "e84-notice__mark", "aria-hidden": "true" }), text);
    return { box, text };
  }
  function linkList(links) {
    const list = element("ul", void 0, { class: "e84-notice__list" });
    for (const { label, href } of links) {
      const item = element("li");
      item.append(element("a", label, { href }));
      list.append(item);
    }
    return list;
  }
  function replyNotes(reply) {
    const data = reply.data ?? {};
    const notes = [...data.warnings ?? [], ...(reply.reasons ?? []).map((reason) => reason.replace(/^warning: /, ""))];
    const links = [];
    if (data.invalidated?.approval)
      notes.push(`The approval of ${data.invalidated.approval} does not carry over. The new revision needs approval.`);
    if (data.invalidated?.decisions?.length)
      notes.push(`The edit reopened the decisions ${data.invalidated.decisions.join(", ")}.`);
    if (data.removed?.length) notes.push(`Removed ${data.removed.join(", ")}.`);
    for (const gap of data.closedGaps ?? []) notes.push(`${gap.gapId}: ${gap.reason}`);
    if (data.pinned?.runs?.length) {
      notes.push("A run in progress keeps the record that it started with.");
      for (const runId of data.pinned.runs) links.push({ label: `Run ${runId} in progress`, href: `/runs/${runId}` });
    }
    if (data.pinned?.leases?.length)
      notes.push(`${data.pinned.leases.length} granted lease(s) keep the record that they started with.`);
    return { notes, links };
  }
  function nextAddress(form, reply) {
    const data = reply.data ?? {};
    if (data.planId && data.revision) return `/plans/${data.planId}@${data.revision}`;
    return form.dataset.next;
  }
  function flash(value) {
    try {
      window.sessionStorage.setItem(flashKey, JSON.stringify(value));
    } catch {
    }
  }
  function showRefusal(slot, error, holds) {
    const { box, text } = noticeBox("error", { role: "alert", tabindex: "-1" });
    text.append(element("p", error));
    if (holds.length) {
      text.append(element("p", "What holds it:"));
      text.append(linkList(holds));
    }
    slot.replaceChildren(box);
    return box;
  }
  async function save(form) {
    const slot = form.querySelector("[data-record-status]");
    let input;
    try {
      const change = builders[form.dataset.record](before.get(form), readRecord(form));
      if (!change) {
        showToast("No changes. Nothing is saved.");
        return;
      }
      input = { ...JSON.parse(form.dataset.input), ...change };
    } catch (error2) {
      return showRefusal(slot, error2.message, []).focus();
    }
    form.dataset.sending = "1";
    const { reply, error, holds } = await send2(form.getAttribute("action"), input);
    delete form.dataset.sending;
    if (error) return showRefusal(slot, error, holds).focus();
    const next = nextAddress(form, reply);
    const { notes, links } = replyNotes(reply);
    if (!notes.length && !links.length) {
      flash({ text: `Saved ${reply.subject}.` });
      return location.assign(next);
    }
    for (const child of form.children) if (child !== slot && child.type !== "hidden") child.hidden = true;
    slot.replaceChildren();
    const { box, text } = noticeBox("warn", { role: "status" });
    text.append(element("strong", `Saved ${reply.subject}. Read the warnings of the save.`));
    const list = element("ul", void 0, { class: "e84-notice__list" });
    for (const note of notes) list.append(element("li", note));
    text.append(list);
    if (links.length) text.append(linkList(links));
    const open2 = element("a", `Open ${reply.subject}`, { class: "e84-btn e84-btn--primary", href: next });
    text.append(open2);
    slot.append(box);
    open2.focus();
  }
  function nextId(list, field) {
    const prefix = field.dataset.nextId;
    const scope = list.closest('[data-noun="test"]') ?? list;
    const used = [...scope.querySelectorAll(`[data-next-id="${CSS.escape(prefix)}"]`)].map(
      (each) => Number(each.value.slice(prefix.length))
    );
    return `${prefix}${Math.max(0, ...used.filter(Number.isFinite)) + 1}`;
  }
  function recount(list) {
    const count = list.querySelector(":scope > .e84-list-ed__label [data-list-count]");
    if (count) count.textContent = list.querySelector(":scope > [data-items]").children.length;
  }
  function firstField(item) {
    return item.querySelector("textarea") ?? item.querySelector('input:not([type="hidden"]):not([readonly]):not([data-next-id]), select') ?? item.querySelector('input:not([type="hidden"]):not([readonly])');
  }
  function plural2(count, one) {
    return `${count} ${one}${count === 1 ? "" : "s"}`;
  }
  function itemSummary(item) {
    const step2 = readRecord(item);
    const nodes = [element("span", (step2.body ?? "").split("\n")[0], { class: "e84-list-ed__sum-text" })];
    const place = [step2.target, step2.instance].filter(Boolean).join(" \xB7 ");
    if (place) nodes.push(element("span", place, { class: "e84-chip" }));
    if (step2.accountRole?.label)
      nodes.push(element("span", step2.accountRole.label, { class: "e84-chip e84-chip--solid" }));
    nodes.push(element("span", plural2(step2.assertions?.length ?? 0, "assertion")));
    item.querySelector(":scope > .e84-list-ed__head [data-item-summary]").replaceChildren(...nodes);
    item.querySelector(":scope > .e84-list-ed__head [data-item-title]").textContent = step2.id || `New ${item.dataset.noun}`;
  }
  function setFold(item, open2) {
    item.classList.toggle("is-open", open2);
    item.querySelector(":scope > .e84-list-ed__head [data-fold-toggle]").setAttribute("aria-expanded", String(open2));
  }
  function openFolds(target) {
    for (let item = target.closest("[data-fold]"); item; item = item.parentElement.closest("[data-fold]")) {
      setFold(item, true);
      for (const other of item.parentElement.children)
        if (other !== item && other.matches("[data-fold].is-open")) setFold(other, false);
    }
  }
  function itemFocus(item) {
    return item.matches("[data-fold]") ? item.querySelector(":scope > .e84-list-ed__head [data-fold-toggle]") : firstField(item);
  }
  function targetOf(field) {
    const own = owner(field).querySelector(':scope [data-path="target"]');
    const target = own && owner(own) === owner(field) && own.value.trim() || document.querySelector("#edit-target")?.value;
    return (target ?? "").split("@")[0];
  }
  function pickList(field) {
    if ("listByTarget" in field.dataset) {
      const id = `edit-instances-${targetOf(field)}`;
      field.setAttribute("list", document.getElementById(id) ? id : "edit-instances");
    }
    if ("listGather" in field.dataset) {
      const list = document.getElementById(field.getAttribute("list"));
      const known = new Set([...list.options].map((option) => option.value));
      for (const other of field.form.querySelectorAll(`[data-path="${field.dataset.path}"]`))
        if (other !== field && other.value.trim() && !known.has(other.value.trim())) {
          known.add(other.value.trim());
          list.append(element("option", void 0, { value: other.value.trim() }));
        }
    }
  }
  function foldKey(event) {
    const toggle = event.target.closest?.("[data-fold-toggle]");
    if (toggle && !event.altKey && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      const item = toggle.closest("[data-fold]");
      setFold(item, event.key === "ArrowRight");
      if (event.key === "ArrowRight") firstField(item.querySelector(":scope > [data-item-body]"))?.focus();
      return true;
    }
    const body2 = event.target.closest?.("[data-fold] > [data-item-body]");
    if (body2 && event.key === "Escape" && typing(event.target)) {
      body2.parentElement.querySelector(":scope > .e84-list-ed__head [data-fold-toggle]").focus();
      return true;
    }
    return false;
  }
  function addItem(list, after = null) {
    const fragment = list.querySelector(":scope > template").content.cloneNode(true);
    made += 1;
    for (const node of fragment.querySelectorAll("[id], [for], [aria-describedby]"))
      for (const name of ["id", "for", "aria-describedby"]) {
        const value = node.getAttribute(name);
        if (value?.includes("__i__")) node.setAttribute(name, value.replaceAll("__i__", `n${made}`));
      }
    const item = fragment.querySelector("[data-item]");
    for (const field of fragment.querySelectorAll("[data-next-id]")) field.value = nextId(list, field);
    if (after) after.after(fragment);
    else list.querySelector(":scope > [data-items]").append(fragment);
    recount(list);
    if (item.matches("[data-fold]")) setFold(item, true);
    firstField(item)?.focus();
    item.closest("form")?.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  function removeItem(item) {
    const list = item.closest("[data-list]");
    const next = item.nextElementSibling ?? item.previousElementSibling;
    item.remove();
    recount(list);
    (next ? itemFocus(next) : list.querySelector(":scope > .e84-actions [data-list-add]"))?.focus();
    list.closest("form")?.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  function moveItem(item, step2) {
    const other = step2 < 0 ? item.previousElementSibling : item.nextElementSibling;
    if (!other) return;
    const focused = document.activeElement;
    if (step2 < 0) other.before(item);
    else other.after(item);
    focused?.focus();
    item.closest("form")?.dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  function recordKey(event) {
    const item = event.target.closest?.("[data-record] [data-item]");
    if (!event.altKey || !item) return false;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (item.querySelector(":scope > .e84-list-ed__head [data-item-move]"))
        moveItem(item, event.key === "ArrowUp" ? -1 : 1);
    } else if (event.key === "Enter") addItem(item.closest("[data-list]"), item);
    else if (event.key === "Delete" || event.key === "Backspace") removeItem(item);
    else return false;
    return true;
  }
  var rowNouns = {
    plan_revisions: ["revision", "revisions"],
    plan_request_edits: ["request edit", "request edits"],
    approvals: ["approval", "approvals"],
    decisions: ["decision", "decisions"],
    plan_builds: ["build", "builds"],
    plan_rules: ["rule setting", "rule settings"],
    plan_modes: ["mode setting", "mode settings"],
    plan_promotions: ["promotion", "promotions"],
    run_attempts: ["run attempt", "run attempts"],
    results: ["test result", "test results"],
    outcomes: ["test outcome", "test outcomes"],
    assertion_results: ["assertion result", "assertion results"],
    assertion_corrections: ["assertion correction", "assertion corrections"],
    findings: ["finding", "findings"],
    evidence: ["evidence item", "evidence items"],
    run_gaps: ["run question", "run questions"],
    journal_entries: ["journal entry", "journal entries"],
    work_events: ["event", "events"],
    work_links: ["work link", "work links"],
    work_event_costs: ["cost record", "cost records"],
    lease_events: ["lease event", "lease events"],
    target_requests: ["target request", "target requests"],
    target_request_corrections: ["target correction", "target corrections"],
    profiles: ["profile revision", "profile revisions"],
    instance_edits: ["instance edit", "instance edits"],
    instance_builds: ["instance build", "instance builds"],
    instance_retirements: ["instance retirement", "instance retirements"],
    resources: ["resource revision", "resource revisions"],
    resource_edits: ["resource edit", "resource edits"],
    resource_retirements: ["resource retirement", "resource retirements"],
    record_archives: ["archive entry", "archive entries"],
    requests: ["request", "requests"],
    blobs: ["stored file", "stored files"]
  };
  var listedRows = /* @__PURE__ */ new Set(["plan_requests", "runs", "explorations", "instances", "work", "leases", "operations"]);
  var shownItems = 5;
  function counted(count, [one, many]) {
    return `${count} ${count === 1 ? one : many}`;
  }
  function workSummary(items) {
    const types = /* @__PURE__ */ new Map();
    for (const { type } of items) types.set(type, (types.get(type) ?? 0) + 1);
    const split = [...types].map(([type, count]) => `${count} ${type}`).join(", ");
    return `${counted(items.length, ["work item", "work items"])} (${split})`;
  }
  function deleteSummary(data) {
    const parts = [];
    const add = (values, noun) => {
      if (values?.length) parts.push(counted(values.length, noun));
    };
    add(data.plans, ["plan", "plans"]);
    add(data.runs, ["run", "runs"]);
    add(data.explorations, ["exploration", "explorations"]);
    add(data.instances, ["instance", "instances"]);
    for (const [table, noun] of Object.entries(rowNouns))
      if (data.rows?.[table]) parts.push(counted(data.rows[table], noun));
    for (const [table, count] of Object.entries(data.rows ?? {}))
      if (!rowNouns[table] && !listedRows.has(table)) parts.push(`${count} ${table.replaceAll("_", " ")}`);
    if (data.workItems?.length) parts.push(workSummary(data.workItems));
    add(data.leases, ["lease", "leases"]);
    add(data.files, ["folder", "folders"]);
    return parts.join(", ");
  }
  function shortened(lines) {
    const shown2 = lines.slice(0, shownItems);
    if (lines.length > shown2.length) shown2.push(`and ${lines.length - shown2.length} more`);
    return shown2;
  }
  function deleteText(data) {
    const parts = [element("p", deleteSummary(data), { class: "e84-delete__summary", "data-delete-summary": "" })];
    const section = (label, lines) => {
      if (!lines?.length) return;
      const block = element("div", void 0, { "data-delete-section": label.toLowerCase() });
      block.append(element("strong", label));
      const list = element("ul");
      for (const line of shortened(lines)) list.append(element("li", line));
      block.append(list);
      parts.push(block);
    };
    section("Plans", data.plans);
    section("Runs", data.runs);
    section("Explorations", data.explorations);
    section(
      "Work",
      (data.workItems ?? []).map(({ id, type, subject }) => `\u2026${id.slice(-6)} ${type} ${subject}`)
    );
    return parts;
  }
  function deletePart(name) {
    return deleteDialog.querySelector(`[data-delete-${name}]`);
  }
  function syncDelete() {
    deletePart("yes").disabled = !deleting?.ready || deletePart("input").value !== deleting.key.id;
  }
  async function openDelete(key, name, after) {
    deleting = { key, name, after, ready: false };
    deletePart("title").textContent = `Delete ${name}?`;
    deletePart("text").textContent = "Checkmate removes these records and their files for good. This cannot be undone. To keep them, archive instead.";
    deletePart("list").replaceChildren(element("p", "Reading what the delete removes\u2026"));
    deletePart("error").replaceChildren();
    deletePart("label").textContent = `Type ${key.id} to delete it`;
    deletePart("input").value = "";
    deletePart("field").hidden = false;
    syncDelete();
    deleteDialog.showModal();
    deletePart("input").focus();
    const { reply, error, holds } = await send2("/records/delete", key);
    if (deleting?.key !== key) return;
    if (error) return deleteRefused(error, holds);
    deletePart("list").replaceChildren(...deleteText(reply.data ?? {}));
    deleting.ready = true;
    syncDelete();
  }
  function deleteRefused(error, holds) {
    const alert = showRefusal(deletePart("error"), error, holds);
    (alert.querySelector("a") ?? deletePart("no")).focus();
  }
  async function confirmDelete() {
    if (!deleting?.ready || deletePart("input").value !== deleting.key.id) return deletePart("input").focus();
    const { key, name, after } = deleting;
    deleting.ready = false;
    syncDelete();
    const { error, holds } = await send2("/records/delete", { ...key, confirm: key.id });
    if (error) {
      deletePart("title").textContent = `Checkmate cannot delete ${name}`;
      deletePart("field").hidden = true;
      return deleteRefused(error, holds);
    }
    flash({ text: `Deleted ${name}.` });
    location.assign(after);
  }
  function closeDelete() {
    deleting = null;
    deleteDialog.close();
  }
  function deleteKey(event) {
    if (event.key === "Escape") closeDelete();
    else if (event.key === "Enter" && event.target.closest("a")) return event.stopPropagation();
    else if (event.key === "Enter") {
      if (event.target.closest("[data-delete-no]")) closeDelete();
      else confirmDelete();
    } else return event.stopPropagation();
    event.preventDefault();
    event.stopPropagation();
  }
  function recordAddress(key) {
    if (key.kind === "plan") return `/plans/${key.id}`;
    if (key.kind === "target") return `/settings/targets/${key.id}`;
    return `/settings/targets/${key.targetId}`;
  }
  async function archive(key, name, archived, after, origin) {
    const { error, holds } = await send2("/records/archive", { ...key, archived });
    if (error) {
      const slot = origin.closest("[data-record-host]")?.querySelector("[data-record-status]");
      if (slot) return showRefusal(slot, error, holds).focus();
      deleting = null;
      deleteDialog.showModal();
      deletePart("title").textContent = `Checkmate cannot ${archived ? "archive" : "restore"} ${name}`;
      deletePart("text").textContent = "";
      deletePart("list").replaceChildren();
      deletePart("field").hidden = true;
      syncDelete();
      return deleteRefused(error, holds);
    }
    flash(archived ? { text: `Archived ${name}.`, undo: key, name } : { text: `Restored ${name}.` });
    location.assign(archived ? after : recordAddress(key));
  }
  async function undo() {
    if (!undoing) return;
    const { key, name } = undoing;
    undoing = null;
    undoBox.hidden = true;
    await archive(key, name, false, recordAddress(key), undoBox);
  }
  function act(button) {
    const { recordAction: action, recordKind: kind, recordId: id, recordTarget: targetId } = button.dataset;
    const key = { kind, id, ...targetId ? { targetId } : {} };
    const name = targetId ? `${targetId}/${id}` : id;
    if (action === "delete") return openDelete(key, name, button.dataset.recordAfter);
    return archive(key, name, action === "archive", button.dataset.recordAfter, button);
  }
  function showFlash() {
    let kept = null;
    try {
      kept = JSON.parse(window.sessionStorage.getItem(flashKey) ?? "null");
      window.sessionStorage.removeItem(flashKey);
    } catch {
    }
    if (!kept) return;
    if (!kept.undo) return showToast(kept.text);
    undoing = { key: kept.undo, name: kept.name };
    undoBox.querySelector("[data-undo-text]").textContent = kept.text;
    undoBox.hidden = false;
  }
  function typing(target) {
    return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }
  function attachRecords() {
    for (const form of document.querySelectorAll("form[data-record]")) before.set(form, readRecord(form));
    showFlash();
    document.addEventListener(
      "keydown",
      (event) => {
        if (deleteDialog?.open) return deleteKey(event);
        if (recordKey(event) || foldKey(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (undoing && event.key.toLowerCase() === "u" && !event.ctrlKey && !event.metaKey && !event.altKey && !typing(event.target)) {
          event.preventDefault();
          event.stopPropagation();
          undo();
        }
      },
      true
    );
    document.addEventListener(
      "submit",
      (event) => {
        const form = event.target;
        if (form.matches("[data-delete-form]")) {
          event.preventDefault();
          if (event.submitter?.value === "yes") confirmDelete();
          else closeDelete();
          return;
        }
        if (!form.matches("form[data-record]")) return;
        event.preventDefault();
        if (!form.dataset.sending) save(form);
      },
      true
    );
    document.addEventListener("click", (event) => {
      const toggle = event.target.closest("[data-fold-toggle]");
      if (toggle) {
        const was = toggleWas ?? toggle.getAttribute("aria-expanded") === "true";
        toggleWas = null;
        return setFold(toggle.closest("[data-fold]"), !was);
      }
      const add = event.target.closest("[data-list-add]");
      if (add) return addItem(add.closest("[data-list]"));
      const remove = event.target.closest("[data-item-remove]");
      if (remove) return removeItem(remove.closest("[data-item]"));
      const move = event.target.closest("[data-item-move]");
      if (move) return moveItem(move.closest("[data-item]"), Number(move.dataset.itemMove));
      const action = event.target.closest("[data-record-action]");
      if (action) return act(action);
      if (event.target.closest("[data-undo-button]")) undo();
    });
    document.addEventListener(
      "pointerdown",
      (event) => {
        const toggle = event.target.closest?.("[data-fold-toggle]");
        toggleWas = toggle ? toggle.getAttribute("aria-expanded") === "true" : null;
      },
      true
    );
    document.addEventListener("focusin", (event) => {
      if (!event.target.closest?.("form[data-record]")) return;
      openFolds(event.target);
      if (event.target.matches("[data-list-by-target], [data-list-gather]")) pickList(event.target);
    });
    document.addEventListener("input", (event) => {
      const item = event.target.closest?.("form[data-record] [data-fold]");
      for (let at = item; at; at = at.parentElement.closest("[data-fold]")) itemSummary(at);
    });
    document.addEventListener(
      "invalid",
      (event) => {
        if (event.target.closest?.("[data-fold]")) openFolds(event.target);
      },
      true
    );
    deletePart("input")?.addEventListener("input", syncDelete);
    deleteDialog?.addEventListener("close", () => deleting = null);
  }

  // plugin/src/ui/client/keyboard.js
  var keysDialog = document.querySelector("[data-keys]");
  function openKeys() {
    if (keysDialog.open) return keysDialog.close();
    pushLayer("keys");
    keysDialog.showModal();
    keysDialog.querySelector("[data-keys-close]").focus();
  }
  var arrows = (event) => event.key === "ArrowUp" || event.key === "ArrowDown";
  var rowKeys = (event) => arrows(event) || event.key === "j" || event.key === "k";
  var down = (event) => event.key === "ArrowDown" || event.key === "j" ? 1 : -1;
  var plain = (event) => !event.shiftKey && !event.ctrlKey && !event.metaKey;
  var editLink = () => document.querySelector("[data-edit-key]");
  var keyTable = [
    {
      cap: "\u2191\u2193",
      caps: ["\u2191", "\u2193", "J", "K"],
      help: "Move the highlight through the rows where you are: the plans, the navigator, the records, the sections of a page, the files. The highlight crosses the section headings. J moves down and K moves up.",
      test: (event) => rowKeys(event) && !event.shiftKey && rowsAt().length > 0,
      run: (event) => step(down(event)),
      hint: () => rowsAt().length > (state.level === "detail" || state.level === "viewer" ? 1 : 0) ? {
        nav: "views",
        list: chatView === "thread" && state.chatLane === "thread" ? "turns" : chatPage ? "chats" : review ? "records" : "rows",
        detail: "sub-records",
        viewer: "files"
      }[state.level] : null
    },
    {
      caps: ["Home", "End", "PgUp", "PgDn"],
      help: "Go to the first or the last row where you are. Page Up and Page Down move ten rows.",
      test: (event) => ["Home", "End", "PageUp", "PageDown"].includes(event.key) && plain(event) && rowsAt().length > 0,
      run: (event) => leap(event.key),
      hint: () => null
    },
    {
      cap: "\u2192",
      caps: ["\u2192", "Enter"],
      help: "Go one step deeper: open the plan, enter the list, open the record. On a file of evidence, the first press shows its preview and the next press opens its full view. An area of rules or a section of a page expands. Enter on an open section collapses it.",
      test: (event) => event.key === "ArrowRight" || event.key === "Enter",
      run: deeper,
      hint: () => {
        const row = current();
        if (!row) return null;
        if (state.level === "nav") return row.getAttribute("aria-expanded") === "false" ? "expand" : "enter list";
        if (state.level === "detail")
          return row.dataset.href ? "preview" in row.dataset ? "preview" : "view" : null;
        if (state.level === "viewer") return openerOf(row) ? "full view" : null;
        if (row.classList.contains("is-many") || row.querySelector(":scope > .e84-row__options--asks"))
          return "options";
        if (row.matches("[data-evidence]")) return openerOf(row) ? "full view" : null;
        if (row.dataset.href) return "open";
        return foldOf(row) && !foldOf(row).open ? "expand" : null;
      }
    },
    {
      cap: "\u2190",
      caps: ["\u2190", "Esc"],
      help: "Go one step back: from the full view of evidence to its preview, from the preview to the files of the record, close the record, return to the navigator, return to the plans. An area or a section collapses. Esc first clears a selection.",
      test: (event) => event.key === "ArrowLeft" || event.key === "Escape",
      run: back,
      hint: () => state.level === "list" && current() && foldOf(current())?.open ? "collapse" : state.level === "list" && review || state.level === "detail" || state.level === "viewer" || body.dataset.back ? "back" : null
    },
    {
      cap: "[ ]",
      caps: ["[", "]"],
      help: "Go to the first row of the previous or next section: a group of the list, a part of the navigator, or a part of the plan page.",
      test: (event) => (event.key === "[" || event.key === "]") && plain(event) && rowsAt().length > 0,
      run: (event) => jumpSection(event.key === "]" ? 1 : -1),
      hint: () => (state.level === "list" || state.level === "nav") && sections().starts.length > 1 ? "sections" : null
    },
    {
      cap: "N P",
      caps: ["N", "P"],
      help: "On an open item, open the next or previous item of its list. The list and its order stay the same.",
      test: (event) => (event.key === "n" || event.key === "p") && plain(event),
      run: (event) => stepItem(event.key === "n" ? 1 : -1),
      hint: () => openItem() ? "next item" : null
    },
    {
      caps: ["1", "2", "3", "\u2026", "9"],
      help: "Choose an option of the highlighted record. The options are numbered from left to right as shown. An option that records a decision asks first, and Enter records it. When the record has no options and the page waits for a decision, the numbers choose the decision. When records are selected, the numbers act on the selection, and an action on more than one record asks first. On a rule or an area in the navigator, choose a build column; the same number again shows all builds.",
      test: (event) => /^[1-9]$/.test(event.key),
      run: (event) => choose(Number(event.key)),
      hint: () => {
        const selection = bulkOptions().length;
        if (selection && (state.level === "list" || state.level === "nav"))
          return [selection === 1 ? "1" : `1\u2013${selection}`, "selection"];
        if (state.level === "nav" && canChoose(current("nav")?.dataset.target)) {
          const count2 = current("nav").querySelectorAll("[data-mark]").length;
          return count2 ? [count2 === 1 ? "1" : `1\u2013${count2}`, "builds"] : null;
        }
        const count = optionsNow().length;
        return count ? [count === 1 ? "1" : `1\u2013${count}`, "options"] : null;
      }
    },
    {
      cap: "Space",
      caps: ["Space"],
      help: "Select or unselect the highlighted record, to act on several records at once.",
      test: (event) => event.key === " " && !event.shiftKey && Boolean(review) && state.level === "list" && listRows().length > 0,
      run: toggleSelect,
      hint: () => state.level === "list" && current()?.dataset.pick ? "select" : null
    },
    {
      caps: ["Shift+\u2191", "Shift+\u2193"],
      help: "Select the records on the way, from the highlighted record.",
      test: (event) => arrows(event) && event.shiftKey && Boolean(review) && state.level === "list",
      run: (event) => extend(down(event)),
      hint: () => null
    },
    {
      cap: "E",
      caps: ["E"],
      help: "Edit the record of the page: the plan, the request of a plan with no revision yet, or the target. The page shows the Edit button.",
      test: (event) => event.key === "e" && plain(event),
      run: () => editLink() ? location.assign(editLink().href) : tell("Nothing to edit here."),
      hint: () => null
    },
    {
      cap: "/",
      caps: ["/", "Ctrl+K"],
      help: "Find a plan, a defect, or a question, or ask Checkmate. In the find bar, Up and Down move in the results, Enter opens one, Left and Right move the caret, and Esc closes it.",
      test: (event) => event.key === "/" || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k",
      run: () => openFind(),
      hint: () => "find"
    },
    {
      cap: "?",
      caps: ["?"],
      help: "Show or close this list of keys.",
      test: (event) => event.key === "?",
      run: openKeys,
      hint: () => "keys"
    }
  ];
  var viewerTable = [
    { caps: ["\u2191", "\u2193", "J", "K", "N", "P"], help: "Show the previous or next evidence of the page." },
    { caps: ["\u2190", "Esc"], help: "Close the full view. The highlight returns to the preview of the same file." },
    { caps: ["PgUp", "PgDn", "Home", "End"], help: "Scroll the file." },
    { caps: ["W"], help: "Wrap the lines of a text file, or stop the wrap." },
    { caps: ["+", "-", "0"], help: "Zoom in, zoom out, or fit an image to the window." },
    { caps: ["Space"], help: "Play or pause a video." }
  ];
  function viewerHints() {
    const tool = { image: ["+ -", "zoom"], text: ["W", "wrap"], html: ["W", "wrap"] }[viewer.dataset.kind];
    return [["\u2191\u2193", "files"], ["\u2190", "preview"], ...tool ? [tool] : [], ["?", "keys"]];
  }
  var fieldTable = [
    { caps: ["Enter"], help: "Send a one-line answer, a reason, or a name." },
    { caps: ["Shift+Enter"], help: "Start a new line." },
    { caps: ["Ctrl+Enter"], help: "Send a larger form. In a rationale, go to the numbered decisions." },
    { caps: ["Esc"], help: "Leave the field. The text stays in the field." },
    { caps: ["\u2190", "\u2192"], help: "Move the caret. The arrows do not move the highlight while you type." }
  ];
  function keyCaps(caps) {
    return caps.map((cap) => `<kbd class="e84-key">${glyphHtml(cap)}</kbd>`).join("");
  }
  function keysTable() {
    const row = (entry) => `<tr><th scope="row"><span class="e84-keyset">${keyCaps(entry.caps)}</span></th><td>${entry.help}</td></tr>`;
    return `<table class="e84-table e84-keys">${keyTable.map(row).join("")}<tr><th scope="row" colspan="2" class="e84-keys__sub">In the full view of evidence</th></tr>${viewerTable.map(row).join("")}<tr><th scope="row" colspan="2" class="e84-keys__sub">In a text field</th></tr>${fieldTable.map(row).join("")}<tr><th scope="row" colspan="2" class="e84-keys__sub">In an edit form and after an archive</th></tr>${recordKeys.map(row).join("")}</table><p class="e84-note">F1 to F10 press the keys of the bar at the bottom. Tab and Shift+Tab move between the regions: the navigator, the list, the record, and the status bar. The navigator and the list each keep one stop at the highlighted row, so Tab returns to the same row. Inside a region the arrows move. Each action also works with the mouse.</p>`;
  }
  function typingIn(target) {
    return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }
  function sendKey(event) {
    const owner2 = event.target.closest?.("form");
    if (!owner2) return false;
    event.preventDefault();
    if (!owner2.reportValidity()) return true;
    if (owner2.matches("[data-verdict-form]") && !owner2.dataset.confirming) {
      owner2.querySelector("[data-choose] button")?.focus();
      return true;
    }
    const asks = owner2.querySelector("button[data-ask-title]");
    if (asks) {
      asks.click();
      return true;
    }
    owner2.requestSubmit(owner2.dataset.confirming ? owner2.querySelector("[data-confirm-submit]") : void 0);
    return true;
  }
  function fieldKey(event) {
    const target = event.target;
    const form = target.closest("[data-field-form]");
    if (event.key === "Escape") {
      event.preventDefault();
      const row = target.closest("[data-row]");
      if (row) {
        hideExtra(row);
        mark(row, "list");
      } else if (target.closest("[data-chat-composer]") && current("list")) mark(current("list"), "list");
      else target.blur();
      return showHints();
    }
    if (form && event.key === "Enter" && !event.shiftKey && target.tagName === "TEXTAREA") {
      event.preventDefault();
      if (!target.value.trim()) return fieldError(target, "Write the text first, then press Enter.");
      form.requestSubmit();
    }
  }
  function functionKey(event) {
    const match = /^F(\d{1,2})$/.exec(event.key);
    if (!match || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    const key = document.querySelector(`[data-fkey="${match[1]}"]`);
    if (!key) return false;
    event.preventDefault();
    const tabs = key.matches('[aria-current="page"]') ? [...document.querySelectorAll("[data-page-tabs] a")] : [];
    const next = tabs[(tabs.findIndex((tab) => tab.matches('[aria-current="page"]')) + 1) % tabs.length];
    (next ?? key).click();
    return true;
  }
  function attachKeyboard() {
    document.querySelector("[data-keys-table]").innerHTML = keysTable();
    document.addEventListener("keydown", (event) => functionKey(event), true);
    document.addEventListener("keydown", (event) => {
      if (!keysDialog.open && trapViewer(event)) return;
      if (viewer && !viewer.hidden && !keysDialog.open) {
        if (event.key !== "?") return viewerKey(event);
        event.preventDefault();
        return openKeys();
      }
      if (confirmDialog.open) return confirmKey(event);
      if (!actDialog() && !findDialog.open && !keysDialog.open && trapDrawerFocus(event)) return;
      if (!modifierKeys.includes(event.key) && moveOn()) return event.preventDefault();
      if (actDialog()) return actKey(event, actDialog());
      if (findDialog.open) return findKey(event);
      if (pageForm && !keysDialog.open && pageFormKey(event)) return;
      if (keysDialog.open) {
        if (event.key === "?" || event.key === "ArrowLeft") {
          event.preventDefault();
          keysDialog.close();
        }
        return;
      }
      if (event.defaultPrevented || event.altKey) return;
      const target = event.target.closest?.("dialog:not([open])") ? body : event.target;
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && sendKey(event)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        return openFind();
      }
      if (typingIn(target)) return fieldKey(event);
      if (event.ctrlKey || event.metaKey) return;
      if (target.closest?.("[data-actions]") && actionsKey(event)) return;
      const fold = target.matches?.("details:not([data-menu]) > summary") ? target.parentElement : null;
      if (fold && (event.key === "ArrowRight" || event.key === "ArrowLeft" && fold.open)) {
        fold.open = event.key === "ArrowRight";
        return event.preventDefault();
      }
      const menu = document.querySelector("details[data-menu][open]") ?? target.closest?.("details[open]:not(.fold)");
      if (menu && (event.key === "Escape" || event.key === "ArrowLeft" && !menu.matches("[data-menu]"))) {
        menu.open = false;
        menu.querySelector("summary").focus();
        return event.preventDefault();
      }
      const inRecords = target.closest?.("[data-row], [data-nav], [data-sub], [data-vfile]") || target === body || target.id === "main";
      const chatTurn = target.closest?.("[data-chat-turn]");
      const chatControl = target.closest?.('a, button, summary, [role="region"]');
      if (chatTurn?.contains(chatControl) && (event.key === "Enter" || event.key === " " || /^Arrow/.test(event.key)))
        return;
      if (!inRecords && (event.key === "Enter" || event.key === " ")) return;
      const leavesFold = fold && event.key === "ArrowLeft";
      if (!inRecords && !leavesFold && /^Arrow/.test(event.key) && target.closest?.("form, details, .e84-menu__list"))
        return;
      const entry = keyTable.find((each) => each.test(event));
      if (!entry) return;
      event.preventDefault();
      setSay("");
      if (!/^[1-9]$/.test(event.key)) state.gone = null;
      entry.run(event);
    });
    document.addEventListener("click", (event) => {
      if (event.target.closest("[data-keys-open]")) openKeys();
      if (event.target.closest("[data-keys-close]")) keysDialog.close();
    });
  }

  // plugin/src/ui/client/status-bar.js
  var say = document.querySelector("[data-say]");
  var sayStrip = document.querySelector("[data-say-strip]");
  var sayTimer = null;
  var sayText = "";
  function setSay(text) {
    if (sayText === text) return;
    sayText = text;
    showHints();
  }
  function tell(text) {
    setSay(text);
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => setSay(""), 4e3);
  }
  function fitPath() {
    const list = document.querySelector("[data-where] ol");
    if (!list) return;
    for (const item of list.children) item.hidden = false;
    list.querySelector("[data-more-path]")?.remove();
    const items = [...list.children];
    for (const item of items) item.title = item.textContent.trim();
    const keep = window.matchMedia("(max-width: 760px)").matches ? 1 : 2;
    let cut = 0;
    while (list.scrollWidth > list.clientWidth && items.length - cut > keep) items[cut++].hidden = true;
    if (!cut) return;
    const more = document.createElement("li");
    more.dataset.morePath = "";
    more.textContent = "\u2026";
    more.title = items.map((item) => item.textContent).join(" \u203A ");
    list.prepend(more);
    while (list.scrollWidth > list.clientWidth && items.length - cut > keep) items[cut++].hidden = true;
  }
  function showPath() {
    const list = document.querySelector("[data-where] ol");
    if (!review || !list || state.drawer || viewerPane) return fitPath();
    const fixed = [...list.querySelectorAll("li")].slice(0, 2);
    const tail = [panel()?.dataset.title ?? ""];
    const row = state.level === "list" ? current("list") : null;
    if (row) tail.push(row.dataset.label);
    list.replaceChildren(...fixed);
    for (const text of tail) {
      const item = document.createElement("li");
      item.textContent = text;
      list.append(item);
    }
    for (const item of list.children) item.removeAttribute("aria-current");
    list.lastElementChild?.setAttribute("aria-current", "page");
    fitPath();
  }
  var hints = document.querySelector("[data-hints]");
  function capsOf(cap) {
    return /^[↑↓←→]+$/.test(cap) ? [...cap] : cap.split(" ");
  }
  var hintOrder = ["?", "\u2191\u2193", "1", "\u2192", "\u2190", "N P", "[ ]", "Space", "/"];
  function fitHints() {
    const rank = (hint) => hint.textContent.endsWith("selection") ? 0 : hintOrder.findIndex((cap) => hint.dataset.cap.startsWith(cap));
    const order2 = [...hints.children].sort((a, b) => rank(b) - rank(a));
    const hintsFit = () => hints.scrollWidth <= hints.clientWidth + 0.5;
    const sayFits = () => !say.textContent || say.offsetWidth > 0 && say.scrollWidth <= say.clientWidth + 0.5;
    const drop = (fits) => {
      for (const hint of order2) {
        if (fits()) return true;
        hint.hidden = true;
      }
      return fits();
    };
    for (const hint of order2) hint.hidden = false;
    say.hidden = false;
    say.textContent = sayText;
    const moved = !drop(() => hintsFit() && sayFits());
    if (moved) {
      for (const hint of order2) hint.hidden = false;
      say.hidden = true;
      say.textContent = "";
      drop(hintsFit);
    }
    const text = moved ? sayText : "";
    if (sayStrip.textContent !== text) sayStrip.textContent = text;
    if (sayStrip.hidden !== !text) {
      sayStrip.hidden = !text;
      dockRoom();
    }
  }
  function showHints() {
    const list = [];
    if (document.activeElement?.closest?.("[data-field-form]"))
      list.push(["Enter", "send"], ["Shift+Enter", "new line"], ["Esc", "leave"]);
    else if (viewer && !viewer.hidden) list.push(...viewerHints());
    else
      for (const entry of keyTable) {
        const hint = entry.hint();
        if (!hint) continue;
        list.push(Array.isArray(hint) ? hint : [entry.cap, hint]);
      }
    const keys = list.find(([cap]) => cap === "?");
    const selection = list.filter(([, text]) => text === "selection");
    const others = list.filter(([cap, text]) => cap !== "?" && text !== "selection");
    const shown2 = list.length > 3 ? [...selection, ...others].slice(0, keys ? 2 : 3).concat(keys ? [keys] : []) : list;
    const source2 = shown2.map(
      ([cap, text]) => cap === "?" ? `<button type="button" class="e84-hint" data-cap="?" data-keys-open><kbd class="e84-key">?</kbd><span>${text}</span></button>` : `<span class="e84-hint" data-cap="${cap}">${capsOf(cap).map((one) => `<kbd class="e84-key">${glyphHtml(one)}</kbd>`).join("")}<span>${text}</span></span>`
    ).join("");
    if (hints.dataset.source !== source2) {
      hints.innerHTML = source2;
      hints.dataset.source = source2;
    }
    fitHints();
  }
  var announcer = document.querySelector("[data-announcer]");
  function announce(text) {
    if (!text) return;
    announcer.textContent = "";
    setTimeout(() => announcer.textContent = text, 50);
  }
  function onWidth(element2, fit) {
    if (!element2) return;
    let width = element2.clientWidth;
    new window.ResizeObserver(() => {
      if (element2.clientWidth === width) return;
      width = element2.clientWidth;
      fit();
    }).observe(element2);
  }
  function attachStatusBar() {
    window.addEventListener("resize", fitPath);
    onWidth(hints, fitHints);
    onWidth(document.querySelector("[data-where] ol"), fitPath);
    document.fonts.ready.then(() => {
      fitPath();
      showHints();
    });
    window.addEventListener("resize", () => {
      dockRoom();
      showHints();
      const row = document.querySelector(".is-sel[data-row]");
      if (row) {
        fitOptions(row);
        padTitle(row);
      }
    });
  }

  // plugin/src/ui/client/evidence-viewer.js
  var viewer = document.querySelector("[data-viewer]");
  var viewerStage = viewer?.querySelector("[data-viewer-body]");
  var viewerImage = viewer?.querySelector("[data-viewer-image]");
  var viewerVideo = viewer?.querySelector("[data-viewer-video]");
  var viewerFull = viewer?.querySelector("[data-viewer-full]");
  var viewerText = viewer?.querySelector("[data-viewer-text]");
  var viewerCut = viewer?.querySelector("[data-viewer-cut]");
  var viewerNote = viewer?.querySelector("[data-viewer-note]");
  var viewerScales = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
  var fullCap = { lines: 5e3, chars: 1024 * 1024 };
  var viewerOpener = null;
  var viewerRow = null;
  var viewerScale = 0;
  function zoomViewer(step2) {
    if (viewerImage.hidden) return;
    const index = viewerScales.indexOf(viewerScale);
    if (step2 === "fit") viewerScale = 0;
    else if (step2 === "actual") viewerScale = 1;
    else if (step2 === "in") viewerScale = index === 0 ? 1 : viewerScales[Math.min(viewerScales.length - 1, index + 1)];
    else if (step2 === "out") viewerScale = index <= 1 ? 0 : viewerScales[index - 1];
    viewer.querySelector("[data-viewer-scale]").textContent = viewerScale ? `${Math.round(viewerScale * 100)} %` : "Fit";
    viewer.dataset.zoomed = viewerScale ? "1" : "";
    viewerImage.style.width = viewerScale ? `${Math.round(viewerImage.naturalWidth * viewerScale)}px` : "";
  }
  function wrapViewer(on) {
    viewer.querySelector("[data-viewer-wrap]").checked = on;
    viewerText.classList.toggle("is-nowrap", !on);
  }
  function decode(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 255 && bytes[1] === 254) return new window.TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new window.TextDecoder("utf-16be").decode(bytes);
    return new window.TextDecoder().decode(bytes);
  }
  async function viewerSource(link) {
    const inline = link.closest("figure")?.querySelector("[data-view-source]");
    if (inline) return inline.content ? inline.content.textContent : inline.textContent;
    const response = await fetch(link.dataset.src, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    return decode(await response.arrayBuffer());
  }
  function excerpt(text) {
    const all = text.split("\n");
    const total = all.length - (text.endsWith("\n") ? 1 : 0);
    const cut = all.slice(0, fullCap.lines).join("\n").slice(0, fullCap.chars);
    if (cut.length >= text.length - (text.endsWith("\n") ? 1 : 0)) return { text, lines: total, total };
    return { text: cut, lines: cut.split("\n").length, total };
  }
  function showText(link) {
    viewerText.textContent = "Loading\u2026";
    viewerCut.hidden = true;
    viewerSource(link).then((text) => {
      if (viewerOpener !== link) return;
      if (!text) return viewerMessage("Empty file.");
      const part = excerpt(text);
      viewerText.textContent = part.text;
      viewerCut.hidden = part.lines === part.total;
      viewerCut.textContent = `Showing the first ${part.lines} of ${part.total} lines. Download the file to see all of it.`;
    }).catch(() => viewerOpener === link && viewerMessage("Checkmate could not load this file."));
  }
  function viewerMessage(text) {
    for (const tools of viewer.querySelectorAll("[data-viewer-tools]")) tools.hidden = true;
    viewerImage.hidden = true;
    viewerVideo.hidden = true;
    viewerFull.hidden = true;
    viewerNote.querySelector("[data-viewer-message]").textContent = text;
    viewerNote.querySelector("[data-viewer-note-download]").hidden = !viewerOpener?.dataset.src;
    viewerNote.hidden = false;
  }
  function stopVideo() {
    viewerVideo.pause();
    viewerVideo.removeAttribute("src");
    viewerVideo.load();
  }
  function openerOf(row) {
    if (!row) return null;
    if (row.matches("[data-vfile]")) return document.querySelector(`[data-vfig="${row.dataset.vfile}"] a[data-view]`);
    return row.matches("a[data-view]") ? row : row.querySelector("a[data-view]");
  }
  function rowOf(link) {
    const figure = link.closest("[data-vfig]");
    if (figure) return document.querySelector(`[data-vfile="${figure.dataset.vfig}"]`);
    return link.closest("[data-evidence]");
  }
  function markRow(row) {
    const level = row.matches("[data-vfile]") ? "viewer" : row.matches("[data-sub]") ? "detail" : "list";
    state.level = level;
    mark(row, level);
    if (level === "viewer") showFile(row);
  }
  function evidenceRows() {
    return [...document.querySelectorAll("[data-evidence]")].filter(shown);
  }
  function viewerMeta(link) {
    const rows = evidenceRows();
    const at = rows.indexOf(viewerRow);
    return [link.dataset.kind, link.dataset.size, at < 0 ? "" : `${at + 1} of ${rows.length}`].filter(Boolean).join(" \xB7 ");
  }
  function showEvidence(link) {
    viewerOpener = link;
    viewerRow = rowOf(link);
    const kind = link.dataset.view;
    const text = kind === "text" || kind === "html";
    viewer.dataset.kind = kind;
    viewer.querySelector("[data-viewer-name]").textContent = link.dataset.name ?? "";
    viewer.querySelector("[data-viewer-meta]").textContent = viewerMeta(link);
    const supports = viewer.querySelector("[data-viewer-supports]");
    supports.textContent = link.dataset.supports ? `Supports ${link.dataset.supports}` : "";
    supports.hidden = !link.dataset.supports;
    for (const download of viewer.querySelectorAll("[data-viewer-download], [data-viewer-note-download]")) {
      download.href = link.dataset.src || link.href;
      download.setAttribute("download", link.dataset.name ?? "");
    }
    viewer.querySelector("[data-viewer-download]").hidden = !link.dataset.src;
    for (const tools of viewer.querySelectorAll("[data-viewer-tools]"))
      tools.hidden = tools.dataset.viewerTools !== (text ? "text" : kind);
    stopVideo();
    viewerImage.hidden = kind !== "image";
    viewerVideo.hidden = kind !== "video";
    viewerFull.hidden = !text;
    viewerNote.hidden = true;
    viewerStage.scrollTo(0, 0);
    if (kind === "image") {
      viewerImage.src = link.dataset.src || link.href;
      viewerImage.alt = link.querySelector("img")?.alt ?? link.dataset.name ?? "";
      zoomViewer("fit");
      if (viewerImage.complete && viewerImage.naturalWidth) zoomViewer("actual");
    } else if (kind === "video") {
      viewerVideo.src = link.dataset.src;
      viewerVideo.setAttribute("aria-label", `Evidence ${link.dataset.name}`);
    } else if (text) {
      wrapViewer(true);
      showText(link);
    } else
      viewerMessage(
        kind === "empty" ? "Empty file." : `${link.dataset.kind}${link.dataset.size ? ` \xB7 ${link.dataset.size}` : ""}. Checkmate does not preview a binary file. Download it to open it.`
      );
    if (viewerRow) markRow(viewerRow);
    const focus = kind === "video" ? viewerVideo : viewerStage;
    focus.focus({ preventScroll: true });
    showHints();
  }
  function openViewer(link) {
    if (!viewer) return false;
    viewer.hidden = false;
    document.querySelector("main").inert = true;
    showEvidence(link);
    return true;
  }
  function stepViewer(by) {
    const rows = evidenceRows();
    const at = rows.indexOf(viewerRow);
    const next = at < 0 ? null : rows[at + by];
    const link = openerOf(next);
    if (!link) return tell(by > 0 ? "This is the last evidence." : "This is the first evidence.");
    showEvidence(link);
  }
  function trapViewer(event) {
    if (!viewer || viewer.hidden || event.key !== "Tab") return false;
    const stops = [...viewer.querySelectorAll('a[href], button, input, video, [tabindex="0"]')].filter(
      (element2) => !element2.closest("[hidden]") && !element2.hidden
    );
    const first = stops[0];
    const last2 = stops[stops.length - 1];
    if (event.shiftKey && document.activeElement === first) last2.focus();
    else if (!event.shiftKey && document.activeElement === last2) first.focus();
    else if (!viewer.contains(document.activeElement)) first.focus();
    else return false;
    event.preventDefault();
    return true;
  }
  function closeViewer() {
    if (!viewer || viewer.hidden) return false;
    viewer.hidden = true;
    document.querySelector("main").inert = false;
    viewerImage.removeAttribute("src");
    viewerImage.style.width = "";
    stopVideo();
    viewerText.textContent = "";
    if (viewerRow?.isConnected) markRow(viewerRow);
    else viewerOpener?.focus();
    showHints();
    return true;
  }
  var viewerSteps = { ArrowDown: 1, j: 1, n: 1, ArrowUp: -1, k: -1, p: -1 };
  var viewerZooms = { "+": "in", "=": "in", "-": "out", 0: "fit" };
  function viewerKey(event) {
    if (!viewer || viewer.hidden) return false;
    if (event.ctrlKey || event.metaKey || event.altKey) return true;
    const key = event.key;
    if (key === "Escape" || key === "ArrowLeft") closeViewer();
    else if (key in viewerSteps && !(event.shiftKey && key.startsWith("Arrow"))) stepViewer(viewerSteps[key]);
    else if (key === "w" && !viewerFull.hidden) wrapViewer(!viewer.querySelector("[data-viewer-wrap]").checked);
    else if (key in viewerZooms && !viewerImage.hidden) zoomViewer(viewerZooms[key]);
    else return true;
    event.preventDefault();
    return true;
  }
  function brokenImage(image) {
    image.hidden = true;
    image.nextElementSibling.hidden = false;
  }
  function attachEvidenceViewer() {
    viewerImage?.addEventListener("load", () => {
      if (!viewer.hidden && viewerScale === 0) zoomViewer("actual");
    });
    viewerImage?.addEventListener("error", () => {
      if (!viewer.hidden && viewerImage.getAttribute("src")) viewerMessage("This image cannot be shown.");
    });
    viewerVideo?.addEventListener("error", () => {
      if (!viewer.hidden && viewerVideo.getAttribute("src"))
        viewerMessage("This browser cannot play this video. Download it to open it.");
    });
    document.addEventListener("change", (event) => {
      if (event.target.matches("[data-viewer-wrap]")) wrapViewer(event.target.checked);
    });
    document.addEventListener(
      "error",
      (event) => {
        if (event.target.matches?.("[data-ev-image]")) brokenImage(event.target);
      },
      true
    );
    for (const image of document.querySelectorAll("[data-ev-image]"))
      if (image.complete && !image.naturalWidth) brokenImage(image);
    document.addEventListener("click", (event) => {
      const opener = event.target.closest("a[data-view]");
      if (opener && viewer && plainClick(event)) {
        event.preventDefault();
        return openViewer(opener);
      }
      const step2 = event.target.closest("[data-viewer-step]");
      if (step2) return stepViewer(Number(step2.dataset.viewerStep));
      const zoom = event.target.closest("[data-zoom]");
      if (zoom) zoomViewer(zoom.dataset.zoom);
      if (event.target.matches?.("[data-viewer-image]")) zoomViewer(viewerScale === 0 ? "actual" : "fit");
      if (event.target.closest("[data-viewer-close]") || event.target.matches?.("[data-viewer]")) closeViewer();
    });
  }

  // plugin/src/ui/client/navigation.js
  function shown(element2) {
    return !element2.hidden && !element2.closest("[hidden], details:not([open], [data-menu]) > :not(summary)");
  }
  function navRows() {
    return [...document.querySelectorAll("[data-nav]")].filter(shown);
  }
  function panel() {
    return document.querySelector("[data-panel]:not([hidden])");
  }
  function listRows() {
    const root = chatPage ? chatPage.querySelector(`[data-chat-lane="${state.chatLane}"]`) : review ? panel() : document;
    return root ? [...root.querySelectorAll("[data-row]")].filter(shown) : [];
  }
  function rowsAt(where = state.level) {
    if (where === "viewer") return [...document.querySelectorAll("[data-vfile]")];
    if (where === "detail") return [...state.drawer.querySelectorAll("[data-sub]")].filter(shown);
    return where === "nav" ? navRows() : listRows();
  }
  function leave(target) {
    const referrer = document.referrer ? new URL(document.referrer) : null;
    if (referrer && referrer.origin === location.origin && referrer.pathname + referrer.search === target)
      return window.history.back();
    location.assign(target);
  }
  function leavePane() {
    const file = current()?.dataset.vfile ?? "0";
    if (file === (address.searchParams.get("file") ?? "0")) return leave(viewerPane.dataset.back);
    location.replace(`${viewerPane.dataset.back}#file-${file}`);
  }
  function showFile(row) {
    for (const figure of document.querySelectorAll("[data-vfig]"))
      figure.hidden = figure.dataset.vfig !== row.dataset.vfile;
    for (const file of document.querySelectorAll("[data-vfile]"))
      file.setAttribute("aria-selected", String(file === row));
    const name = document.querySelector("[data-file-name]");
    if (name) name.textContent = row.dataset.label;
    window.history.replaceState(window.history.state, "", row.href);
  }
  function current(where = state.level) {
    return rowsAt(where).find((row) => row.classList.contains("is-sel")) ?? null;
  }
  function currentView() {
    return panel()?.dataset.panel ?? null;
  }
  function keysOn() {
    document.querySelector("[data-navigator]")?.classList.toggle("is-keys-on", state.level === "nav" && canChoose(current("nav")?.dataset.target));
  }
  var zones = { nav: "[data-nav]", list: "[data-row]", detail: "[data-sub]", viewer: "[data-vfile]" };
  function highlight(row, where = state.level) {
    const rows = chatPage && where === "list" ? listRows() : document.querySelectorAll(zones[where]);
    for (const other of rows) {
      other.classList.toggle("is-sel", other === row);
      other.tabIndex = other === row ? 0 : -1;
    }
    railStop();
    if (!row) return;
    if (chatView === "list" && where === "list") state.chatListAt = row.dataset.key;
    fitOptions(row);
    padTitle(row);
  }
  function mark(row, where = state.level) {
    highlight(row, where);
    if (!row) return;
    row.focus({ preventScroll: true });
    reveal(row);
  }
  function reveal(row) {
    row.scrollIntoView({ block: "nearest" });
    const strip = row.matches("[data-nav]") ? 0 : parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--strip-h")) || 0;
    const top = strip;
    if (row.getBoundingClientRect().top < top) row.scrollIntoView({ block: "start" });
    const docks = [
      ...document.querySelectorAll(".e84-review__panel:not([hidden]) .e84-review__foot, [data-bulk]:not([hidden])")
    ];
    const floor = Math.min(...docks.map((dock) => dock.getBoundingClientRect().top));
    const below = row.getBoundingClientRect().bottom - floor;
    if (below > 0 && !row.matches("[data-nav]")) row.closest("[data-scroll]")?.scrollBy(0, below);
  }
  function padTitle(row) {
    const options = row.querySelector(":scope > .e84-row__options");
    if (!options || window.getComputedStyle(options).position !== "absolute")
      return row.style.removeProperty("--title-pad");
    const meta = row.querySelector(":scope > .e84-row__meta");
    const beside = meta && window.getComputedStyle(meta).display !== "none" ? meta.offsetWidth + 12 : 0;
    row.style.setProperty("--title-pad", `${Math.max(0, options.offsetWidth + 12 - beside)}px`);
  }
  function railStop() {
    const rows = navRows();
    if (!rows.length) return;
    const stop = rows.find((row) => row.classList.contains("is-sel")) ?? rows.find((row) => row.getAttribute("aria-selected") === "true") ?? rows[0];
    for (const row of rows) row.tabIndex = row === stop ? 0 : -1;
  }
  function hashTarget() {
    return location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  }
  function startRow() {
    const rows = listRows();
    const wanted = chatView === "list" ? state.chatListAt : address.searchParams.get("at") ?? address.searchParams.get("item");
    if (location.hash === "#last") return rows.at(-1);
    const target = hashTarget();
    return rows.find((row) => row.dataset.key === wanted) ?? (target && rows.find((row) => row.contains(target) || target.contains(row))) ?? rows.find((row) => row.classList.contains("is-open")) ?? rows.find((row) => "needs" in row.dataset) ?? (chatView === "thread" ? rows.at(-1) : rows[0]);
  }
  function focusTarget() {
    const target = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (!target || target.contains(document.activeElement)) return;
    const control = target.matches("a, button, summary, input, select, textarea") ? target : target.querySelector("summary, button, a[href], input, select, textarea");
    if (control) control.focus();
    else {
      target.tabIndex = -1;
      target.focus();
    }
  }
  function settle() {
    keysOnLater();
    if (state.level === "viewer" || state.level === "detail") {
      const open2 = review?.dataset.open;
      const listed = open2 && listRows().find((row) => row.dataset.key === open2);
      if (listed) {
        listed.classList.add("is-open");
        listed.scrollIntoView({ block: "nearest" });
      }
      const rows = rowsAt();
      const kept = location.hash.length > 1 && rows.find((row) => row.id === location.hash.slice(1));
      mark(kept || (rows.find((row) => row.classList.contains("is-sel")) ?? rows[0]), state.level);
      const field = state.drawer?.querySelector(".e84-field__error") ? state.drawer.querySelector("[data-field-form] textarea") : null;
      const asked = location.hash && state.drawer?.querySelector(`${CSS.escape(location.hash)} textarea`);
      const typing2 = field || asked;
      if (typing2) {
        typing2.focus();
        typing2.setSelectionRange(typing2.value.length, typing2.value.length);
      }
      showPath();
      return showHints();
    }
    if (state.level === "nav") {
      const wanted = chatNavigator ? "chats" : address.searchParams.get("nav") ?? currentView();
      const row = navRows().find((each) => each.dataset.target === wanted) ?? navRows()[0];
      for (const each of listRows()) each.classList.remove("is-sel");
      mark(row, "nav");
    } else {
      for (const each of navRows()) {
        each.classList.remove("is-sel");
        each.tabIndex = -1;
      }
      const row = current("list") ?? startRow();
      if (row?.matches("[data-evidence]") && !hashTarget()?.contains(row)) {
        highlight(row, "list");
        row.focus({ preventScroll: true });
      } else if (row) mark(row, "list");
      else if (review) {
        state.level = "nav";
        return settle();
      }
      railStop();
    }
    showPath();
    showHints();
    remember();
    keysOn();
  }
  function keysOnLater() {
    window.requestAnimationFrame(keysOn);
  }
  function step(by, to = null) {
    const rows = rowsAt();
    if (!rows.length) return;
    const index = rows.indexOf(current());
    const next = to ?? (index < 0 ? 0 : index + by);
    const region = !review && state.level === "list" ? current()?.closest("[data-list-region]") : null;
    const turn = region?.querySelector(`a[rel="${by > 0 ? "next" : "prev"}"]`);
    if ((next < 0 || next >= rows.length) && turn) return void location.assign(turn.href + (by > 0 ? "" : "#last"));
    if (next < 0 && state.level === "list" && enterActions()) return;
    if (next < 0 || next >= rows.length) return tell(by > 0 ? "This is the last row." : "This is the first row.");
    mark(rows[next]);
    if (state.level === "viewer") showFile(rows[next]);
    state.anchor = null;
    state.rangeBase = null;
    if (state.level === "nav") {
      if (review && !state.drawer && hasPanel(rows[next].dataset.target)) {
        state.chosenBuild = null;
        showView(rows[next].dataset.target);
      }
      keysOn();
    }
    state.anchor = null;
    showPath();
    showHints();
    remember();
  }
  var leaps = { Home: -Infinity, End: Infinity, PageUp: -10, PageDown: 10 };
  function leap(key) {
    const rows = rowsAt();
    const at = Math.max(0, rows.indexOf(current()));
    const to = Math.min(rows.length - 1, Math.max(0, at + leaps[key]));
    if (to === at) return tell(leaps[key] > 0 ? "This is the last row." : "This is the first row.");
    step(leaps[key] > 0 ? 1 : -1, to);
  }
  function enterList() {
    if (state.chosenBuild) {
      state.chosenBuild = null;
      applyBuild();
    }
    if (!startRow()) return enterActions() || tell("Nothing here.");
    if (review) window.history.pushState({ level: "list" }, "", location.pathname + location.search);
    state.level = "list";
    settle();
  }
  function foldOf(row) {
    return row.matches("summary") ? row.parentElement : row.querySelector(":scope > details");
  }
  function viewOf(href) {
    const url = new URL(href, location.href);
    return url.pathname === location.pathname && !url.searchParams.has("item") ? url.searchParams.get("view") : null;
  }
  function openView(view) {
    remember();
    const url = new URL(location.href);
    url.searchParams.set("view", view);
    url.searchParams.delete("at");
    url.searchParams.delete("build");
    url.searchParams.set("focus", "list");
    window.history.pushState({ level: "list", opened: view }, "", url.pathname + url.search);
    const rail = document.querySelector(`[data-nav][data-target="${CSS.escape(view)}"]`);
    const area = rail && areaOf(rail);
    if (area?.getAttribute("aria-expanded") === "false") expand(area, true);
    state.chosenBuild = null;
    showView(view);
    for (const each of listRows()) each.classList.remove("is-sel");
    state.level = startRow() ? "list" : "nav";
    if (state.level === "nav") highlight(rail ?? null, "nav");
    settle();
  }
  function open(row, event) {
    const evidence = row?.matches("[data-evidence]") && openerOf(row);
    if (evidence) return openViewer(evidence);
    const fold = !row?.dataset.href && row && foldOf(row);
    if (fold) {
      fold.open = event?.key === "Enter" ? !fold.open : true;
      return showHints();
    }
    if (!row?.dataset.href) return tell("Nothing deeper.");
    keepReviewPicks();
    const view = review && !state.drawer && viewOf(row.dataset.href);
    if (view && hasPanel(view)) return openView(view);
    location.assign(row.dataset.href);
  }
  function groupOf(row) {
    for (let before2 = row.previousElementSibling; before2; before2 = before2.previousElementSibling)
      if (before2.matches(".e84-group")) return before2;
    return row.closest("details, section, .e84-rail__sec, .e84-rail__nav, [data-list-region], table, ul, ol") ?? body;
  }
  function sections() {
    const rows = rowsAt();
    const starts = rows.filter((row, index) => index === 0 || groupOf(row) !== groupOf(rows[index - 1]));
    return { rows, starts };
  }
  function jumpSection(by) {
    const { rows, starts } = sections();
    if (starts.length < 2) return tell("This list has one section.");
    const at = rows.indexOf(current());
    const here = starts.findLastIndex((row) => rows.indexOf(row) <= at);
    const onStart = starts[here] === rows[at];
    const target = by > 0 ? starts[here + 1] : onStart || here < 0 ? starts[here - 1] : starts[here];
    if (!target) return tell(by > 0 ? "This is the last section." : "This is the first section.");
    step(0, rows.indexOf(target));
  }
  function openItem() {
    const open2 = review?.dataset.open ?? address.searchParams.get("item");
    return open2 ? listRows().find((row) => row.dataset.key === open2) ?? null : null;
  }
  function stepItem(by) {
    const row = openItem();
    if (!row) return tell("Open an item first. Then N and P move to the next and previous item.");
    const rows = listRows();
    const next = rows[rows.indexOf(row) + by];
    if (!next?.dataset.href) return tell(by > 0 ? "This is the last item." : "This is the first item.");
    location.assign(next.dataset.href);
  }
  function deeper(event) {
    const row = current();
    if (state.level === "viewer") return openerOf(row) ? openViewer(openerOf(row)) : tell("Nothing deeper.");
    if (state.level === "detail") {
      if (!row?.dataset.href) return tell("Nothing deeper.");
      if (row.id)
        window.history.replaceState(window.history.state, "", `${location.pathname}${location.search}#${row.id}`);
      return location.assign(row.dataset.href);
    }
    if (state.level === "nav") {
      if (!row) return;
      if (row.getAttribute("aria-expanded") === "false") {
        expand(row, true);
        keepAreas();
        window.history.pushState({ ...window.history.state, area: row.dataset.label }, "", location.href);
        return showHints();
      }
      if (chatNavigator && row.dataset.target === "chats") return enterList();
      if (!review || state.drawer || !hasPanel(row.dataset.target)) return void location.assign(row.href);
      return enterList();
    }
    open(row, event);
  }
  function back(event) {
    if (state.level === "viewer") return leavePane();
    if (state.level === "detail") return leave(state.drawer.dataset.back);
    if (event.key === "Escape" && picks.size) {
      clearPicks();
      return tell("The selection is cleared.");
    }
    const fold = state.level === "list" && current() && foldOf(current());
    if (fold?.open) {
      fold.open = false;
      return showHints();
    }
    if (state.level === "list" && chatNavigator) {
      state.level = "nav";
      return settle();
    }
    if (state.level === "list" && review) {
      if (window.history.state?.level === "list") return window.history.back();
      state.level = "nav";
      return settle();
    }
    if (state.level === "nav") {
      const row = current();
      if (review && window.history.state?.opened === row?.dataset.target) {
        state.level = "list";
        return window.history.back();
      }
      if (row?.getAttribute("aria-expanded") === "true") {
        expand(row, false);
        keepAreas();
        dropLayer("area");
        return showHints();
      }
      const area = row && areaOf(row);
      if (area) {
        expand(area, false);
        keepAreas();
        dropLayer("area");
        mark(area);
        if (hasPanel(area.dataset.target)) showView(area.dataset.target);
        showPath();
        showHints();
        return remember();
      }
    }
    if (body.dataset.back) return void leavePage(body.dataset.back);
    tell("This is the first page.");
  }
  function fitOptions(row) {
    const opts = row.querySelector(":scope > .e84-row__options[data-fit]");
    if (!opts) return;
    row.classList.remove("is-many");
    const absolute = window.getComputedStyle(opts).position === "absolute";
    opts.style.width = "max-content";
    const need = opts.offsetWidth;
    opts.style.removeProperty("width");
    const title = row.querySelector(":scope > .e84-row__title");
    const room = absolute ? row.clientWidth - 24 - (title?.offsetLeft ?? 0) - 80 : opts.clientWidth;
    row.classList.toggle("is-many", need > room + 1);
  }
  function plainClick(event) {
    return !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0;
  }
  function openTarget() {
    if (!location.hash) return;
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    const details = target?.closest("details");
    if (details && !details.open) details.open = true;
  }
  function focusDecision() {
    if (location.hash !== "#decide" && location.hash !== "#answer") return;
    document.querySelector(`${location.hash} textarea, ${location.hash} input:not([type="hidden"])`)?.focus();
  }
  function attachNavigation() {
    document.addEventListener("focusin", (event) => {
      const target = event.target;
      const lane = chatPage?.contains(target) && target.closest("[data-chat-lane]");
      if (lane) state.chatLane = lane.dataset.chatLane;
      if (lane && target.matches("[data-row]")) {
        state.level = "list";
        if (chatNavigator) highlight(null, "nav");
        highlight(target, "list");
      } else if (target.matches("[data-nav]:not(.is-sel)") && !viewerPane) {
        state.level = "nav";
        for (const each of listRows()) each.classList.remove("is-sel");
        highlight(target, "nav");
        keysOn();
      } else if (!lane && !state.drawer && target.closest("[data-row]:not(.is-sel)")) {
        state.level = "list";
        for (const each of navRows()) each.classList.remove("is-sel");
        highlight(target.closest("[data-row]"), "list");
        if (review) remember();
      }
      showHints();
    });
    document.addEventListener("click", (event) => {
      if (event.defaultPrevented) return;
      const box = event.target.closest("[data-pick-box]");
      if (box) {
        const row2 = box.closest("[data-row]");
        state.level = "list";
        if (event.shiftKey && state.anchor) {
          const rows = listRows();
          const from = rows.findIndex((each) => each.dataset.key === state.anchor);
          const to = rows.indexOf(row2);
          for (const each of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) pick(each, true);
        } else {
          pick(row2, box.checked);
          state.anchor = row2.dataset.key;
        }
        if (review) for (const each of navRows()) each.classList.remove("is-sel");
        mark(row2, "list");
        showPath();
        showHints();
        return remember();
      }
      const revealer = event.target.closest("[data-reveal]");
      if (revealer && plainClick(event)) {
        event.preventDefault();
        const row2 = revealer.closest("[data-row]");
        if (!row2) return focusField(revealer.dataset.reveal);
        state.level = "list";
        mark(row2, "list");
        return showExtra(row2, revealer.dataset.reveal);
      }
      if (!plainClick(event)) return;
      const markHit = event.target.closest("[data-nav] [data-mark]");
      if (markHit && review) {
        event.preventDefault();
        const row2 = markHit.closest("[data-nav]");
        state.level = "nav";
        if (row2.getAttribute("aria-expanded") === "false") expand(row2, true);
        mark(row2, "nav");
        state.chosenBuild = null;
        showView(row2.dataset.target);
        chooseBuild([...row2.querySelectorAll("[data-mark]")].indexOf(markHit) + 1);
        keepAreas();
        showPath();
        showHints();
        return keysOn();
      }
      const nav = event.target.closest("[data-nav]");
      if (nav && review) {
        if (!hasPanel(nav.dataset.target)) return;
        event.preventDefault();
        state.level = "nav";
        if (nav.getAttribute("aria-expanded") === "false") expand(nav, true);
        showView(nav.dataset.target);
        for (const each of listRows()) each.classList.remove("is-sel");
        mark(nav, "nav");
        state.chosenBuild = null;
        applyBuild();
        keepAreas();
        showPath();
        showHints();
        keysOn();
        return remember();
      }
      const vfile = event.target.closest("[data-vfile]");
      if (vfile) {
        event.preventDefault();
        mark(vfile, "viewer");
        showFile(vfile);
        return showHints();
      }
      const sub = event.target.closest("[data-drawer]");
      if (sub && state.level !== "detail" && !event.target.closest("a, button, input, textarea, select")) {
        state.level = "detail";
        mark(event.target.closest("[data-sub]") ?? rowsAt("detail")[0], "detail");
        return showHints();
      }
      const row = event.target.closest("[data-row]");
      const link = event.target.closest("a[href]");
      if (link && row?.dataset.href === link.getAttribute("href")) keepReviewPicks();
      if (!row || row.matches("summary") || row.hasAttribute("data-chat-turn") || event.target.closest("a, button, input, textarea, label, select, form"))
        return;
      state.level = "list";
      if (review) for (const each of navRows()) each.classList.remove("is-sel");
      mark(row, "list");
      remember();
      open(row);
    });
    window.addEventListener("popstate", () => {
      if (!review) return;
      const url = new URL(location.href);
      state.level = url.searchParams.get("focus") === "list" ? "list" : "nav";
      state.chosenBuild = url.searchParams.get("build");
      const view = url.searchParams.get("view");
      if (hasPanel(view)) showView(view);
      const row = listRows().find((each) => each.dataset.key === url.searchParams.get("at"));
      if (state.level === "list" && row) mark(row, "list");
      settle();
    });
    window.addEventListener("hashchange", () => {
      openTarget();
      focusDecision();
    });
  }

  // plugin/src/ui/client/forms.js
  function syncRationale(root = document) {
    for (const form of root.querySelectorAll("form")) {
      const rationale = form.querySelector("[data-rationale]");
      if (!rationale) continue;
      const empty = !rationale.value.trim();
      for (const button of form.querySelectorAll("[data-needs-rationale]")) button.disabled = empty;
    }
  }
  function syncSource(root = document) {
    for (const form of root.querySelectorAll("[data-gap-form]")) {
      const kind = form.querySelector('input[name="kind"]:checked');
      const source2 = form.querySelector("[data-source]");
      if (source2) source2.required = kind?.value === "clarify";
    }
  }
  function confirmStart(form, button) {
    let verdict = form.querySelector("[data-verdict-input]");
    if (!verdict) {
      verdict = document.createElement("input");
      verdict.type = "hidden";
      verdict.name = "verdict";
      verdict.dataset.verdictInput = "";
      form.append(verdict);
    }
    verdict.value = button.value;
    form.dataset.confirming = "1";
    form.querySelector("[data-confirm-summary]").textContent = button.dataset.summary;
    form.querySelector("[data-confirm-submit]").textContent = button.dataset.confirmLabel;
    form.querySelector("[data-confirm]").hidden = false;
    form.querySelector("[data-confirm-buttons]").hidden = false;
    form.querySelector("[data-choose]").hidden = true;
    form.querySelector("[data-rationale]").readOnly = true;
    form.querySelector("[data-confirm-submit]").focus();
  }
  function confirmStop(form) {
    form.querySelector("[data-verdict-input]")?.remove();
    delete form.dataset.confirming;
    form.querySelector("[data-confirm]").hidden = true;
    form.querySelector("[data-confirm-buttons]").hidden = true;
    form.querySelector("[data-choose]").hidden = false;
    const rationale = form.querySelector("[data-rationale]");
    rationale.readOnly = false;
    rationale.focus();
  }
  function fieldError(field, text) {
    let message = field.form.querySelector("[data-field-error]");
    if (!message) {
      message = document.createElement("p");
      message.className = "e84-field__error";
      message.setAttribute("role", "alert");
      message.dataset.fieldError = "";
    }
    if (message.previousElementSibling !== field) field.after(message);
    message.textContent = text;
    field.focus();
  }
  function syncRemoval(area) {
    const field = area.form.querySelector("[data-removal]");
    let tests;
    try {
      tests = JSON.parse(area.value).tests;
    } catch {
      return;
    }
    if (!Array.isArray(tests)) return;
    const kept = new Set(tests.map((test) => test?.id));
    const removed = area.form.dataset.testIds.split(" ").filter((id) => id && !kept.has(id));
    field.hidden = !removed.length;
    field.querySelector("[data-removal-tests]").textContent = removed.join(", ");
  }
  function clearRefusal(field) {
    if (!field.form || !field.name) return;
    for (const message of field.form.querySelectorAll("[data-refusal]"))
      if (message.dataset.field === field.name) message.remove();
  }
  function placeAlert() {
    const alert = [...document.querySelectorAll('main .e84-field__error[role="alert"]')].find(
      (element2) => element2.textContent.trim() && shown(element2)
    );
    if (!alert) return false;
    const pageForm2 = alert.closest("[data-page-form]");
    if (pageForm2 && alert.hasAttribute("data-refusal")) {
      refuseAt(pageForm2, alert);
      return true;
    }
    const field = alert.dataset.field && document.getElementById(alert.dataset.field);
    if (field) {
      alert.id ||= `${field.id}-error`;
      field.closest(".e84-field, .e84-setup__row, li, td")?.append(alert);
      field.setAttribute("aria-invalid", "true");
      field.setAttribute(
        "aria-describedby",
        [field.getAttribute("aria-describedby"), alert.id].filter(Boolean).join(" ")
      );
      field.focus();
    } else {
      alert.tabIndex = -1;
      alert.focus();
    }
    return true;
  }
  var editors = [...document.querySelectorAll("[data-edit-form]")];
  var edited = false;
  async function leavePage(address2) {
    if (edited) {
      const sure = await ask({
        title: "Leave the editor?",
        text: "Your changes are not saved.",
        yes: "Leave and lose the changes",
        no: "Keep editing"
      });
      if (!sure) return;
      edited = false;
    }
    location.assign(address2);
  }
  function draftKey(field, address2 = new URL(location.href)) {
    const item = address2.searchParams.get("item") ?? "";
    return `checkmate-draft:${address2.pathname}:${item}:${field.form.getAttribute("action")}:${field.name}`;
  }
  function draftFields() {
    return [
      ...document.querySelectorAll('form[method="post"] :is(textarea, input[type="text"], input:not([type]))')
    ].filter((field) => field.name && field.name !== "actor" && !field.closest("[data-edit-form], dialog"));
  }
  function fitHeight(area) {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
  }
  function forgetDrafts(form) {
    for (const field of form.querySelectorAll("textarea, input"))
      try {
        if (field.name) window.sessionStorage.removeItem(draftKey(field));
      } catch {
      }
  }
  function attachForms() {
    document.addEventListener(
      "invalid",
      (event) => {
        const field = event.target;
        event.preventDefault();
        const first = [...field.form.elements].find((element2) => element2.willValidate && !element2.validity.valid);
        if (first === field) fieldError(field, field.dataset.missing || field.validationMessage);
      },
      true
    );
    document.addEventListener("input", (event) => {
      clearRefusal(event.target);
      const form = event.target.closest?.("form");
      if (form) syncRationale(form.parentElement ?? document);
      if (event.target.nextElementSibling?.matches("[data-field-error]")) event.target.nextElementSibling.remove();
      if (event.target.name === "json" && form?.dataset.testIds !== void 0) syncRemoval(event.target);
    });
    document.addEventListener("change", (event) => {
      clearRefusal(event.target);
      if (event.target.name === "kind") syncSource();
    });
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (form.matches("[data-verdict-form]") && !form.dataset.confirming) {
        const button = event.submitter;
        if (!button || button.name !== "verdict") return;
        event.preventDefault();
        confirmStart(form, button);
      }
    });
    document.addEventListener("click", (event) => {
      const confirmBack = event.target.closest("[data-confirm-back]");
      if (confirmBack) confirmStop(confirmBack.closest("form"));
    });
    for (const form of editors) form.addEventListener("input", () => edited = true);
    for (const form of editors) form.addEventListener("submit", () => edited = false);
    window.addEventListener("beforeunload", (event) => {
      if (edited) event.preventDefault();
    });
    for (const field of draftFields()) {
      field.addEventListener("input", () => {
        try {
          if (field.value.trim()) window.sessionStorage.setItem(draftKey(field), field.value);
          else window.sessionStorage.removeItem(draftKey(field));
        } catch {
        }
      });
      let kept = null;
      try {
        kept = window.sessionStorage.getItem(draftKey(field));
      } catch {
      }
      if (kept && (!field.value.trim() || field.value === field.defaultValue && kept !== field.value)) {
        field.value = kept;
        const note = document.createElement("p");
        note.className = "e84-field__help draft-note";
        note.textContent = "Draft kept.";
        field.after(note);
      }
    }
    document.addEventListener("submit", (event) => {
      if (event.target.matches?.("[data-act-form], [data-chat-composer]")) return;
      for (const field of event.target.querySelectorAll?.("textarea, input") ?? [])
        try {
          if (field.name) window.sessionStorage.removeItem(draftKey(field));
        } catch {
        }
    });
    if (!CSS.supports("field-sizing", "content")) {
      const areas = [...document.querySelectorAll(".e84-edit__card textarea")];
      for (const area of areas) {
        fitHeight(area);
        area.addEventListener("input", () => fitHeight(area));
      }
      window.addEventListener("resize", () => areas.forEach(fitHeight));
    }
  }

  // plugin/src/ui/client/models.js
  async function fetchModelCatalog(harness) {
    const response = await fetch(`/settings/harness/models?harness=${encodeURIComponent(harness)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load dolls. Try again.");
    return data;
  }
  function modelEfforts(catalog, value) {
    return (value ? catalog?.models.find((model) => model.value === value) : catalog?.defaultModel)?.effortLevels ?? [];
  }
  function showEffort(select, levels, identity, automatic, label) {
    const current2 = select.dataset.model === void 0 ? select.dataset.savedEffort ?? "" : select.value;
    const chosen = select.dataset.model === void 0 || select.dataset.model === identity ? current2 : "";
    select.dataset.model = identity;
    const field = select.closest("[data-effort-field]") ?? select.parentElement;
    field.hidden = !levels.length;
    select.disabled = !levels.length;
    select.replaceChildren(
      newOption(automatic ? `${label} (${automatic})` : label, ""),
      ...levels.map((level) => newOption(level, level))
    );
    select.value = levels.includes(chosen) ? chosen : "";
  }
  function modelCatalog(panel2) {
    const status = panel2.querySelector("[data-model-status]");
    const refresh2 = panel2.querySelector("[data-model-refresh]");
    const filter = panel2.querySelector("#model-filter");
    const fields = [...panel2.querySelectorAll("[data-model-select]")];
    let catalog = null;
    function showModels() {
      const query = filter.value.trim().toLowerCase();
      for (const field of fields) {
        const models = catalog?.models;
        const selected = field.value;
        const found = models?.find((model) => model.value === selected);
        setModelOptions(field, models ?? [], query, field.options[0].textContent);
        const note = panel2.querySelector(`[data-model-unavailable="${field.id}"]`);
        const missing = models && selected && !found;
        note.hidden = !missing;
        note.textContent = missing ? "This saved doll is not in the current list. You can keep it or choose another." : "";
        const value = selected || (field.id === "tester-model" ? panel2.dataset.testerDefault : "");
        const levels = modelEfforts(catalog, value);
        const effort = panel2.querySelector(`[data-effort-for="${field.id}"]`);
        showEffort(effort, levels, value, levels.includes("medium") ? "medium" : "", "Default");
      }
    }
    async function load() {
      refresh2.disabled = true;
      status.textContent = "Loading dolls\u2026";
      try {
        catalog = await fetchModelCatalog(panel2.dataset.modelCatalog);
        const models = catalog.models;
        status.textContent = models.length ? `${models.length} dolls available. Use the filter to narrow the list.` : "No dolls found. Check the host settings and refresh.";
        showModels();
      } catch (error) {
        status.textContent = error.message || "Could not load dolls. Try again.";
      } finally {
        refresh2.disabled = false;
      }
    }
    for (const field of fields) field.addEventListener("change", showModels);
    filter.addEventListener("input", showModels);
    refresh2.addEventListener("click", load);
    load();
  }
  var modelPanel = document.querySelector("[data-model-catalog]");
  var helpPanel = document.querySelector("[data-item-help]");
  function itemHelp(panel2) {
    const title = panel2.querySelector("[data-item-help-title]");
    const text = panel2.querySelector("[data-item-help-text]");
    const first = [title.textContent, text.textContent];
    document.addEventListener("focusin", (event) => {
      const row = event.target.closest?.(".e84-setup__row");
      const help = row && document.getElementById(event.target.getAttribute("aria-describedby") ?? "");
      title.textContent = help ? row.querySelector(".e84-setup__label").textContent : first[0];
      text.textContent = help ? help.textContent.replace(/\s+/g, " ").trim() : first[1];
    });
  }
  var testerModelState = /* @__PURE__ */ new WeakMap();
  function showTesterModels(details) {
    const state2 = testerModelState.get(details);
    if (!state2) return;
    const query = details.querySelector("[data-tester-model-filter]").value.trim().toLowerCase();
    for (const row of details.querySelectorAll("[data-tester-model-row]")) {
      if (row.hidden) continue;
      const select = row.querySelector("[data-tester-model-select]");
      setModelOptions(select, state2.catalog?.models ?? [], query, "Use workspace replicant doll");
      const value = select.value || state2.model || "";
      const levels = modelEfforts(state2.catalog, value);
      const automatic = !select.value && state2.effort ? levels.includes(state2.effort) ? state2.effort : "" : levels.includes("medium") ? "medium" : "";
      const effort = row.querySelector("[data-tester-effort-select]");
      showEffort(effort, levels, value, automatic, select.value ? "Default" : "Use workspace effort");
    }
  }
  function newOption(label, value) {
    const option = document.createElement("option");
    option.textContent = label;
    option.value = value;
    return option;
  }
  function setModelOptions(select, models, query, defaultLabel) {
    const selected = select.value;
    const options = [];
    if (selected && !models.some((model) => model.value === selected))
      options.push(newOption(`${selected} (not in list)`, selected));
    for (const model of models) {
      if (model.value === selected || !query || `${model.value} ${model.label}`.toLowerCase().includes(query))
        options.push(newOption(model.label, model.value));
    }
    options.push(newOption(defaultLabel, ""));
    select.replaceChildren(...options);
    select.value = selected;
  }
  async function testerModelCount(details) {
    const form = details.closest("form");
    const state2 = testerModelState.get(details);
    if (!form || !state2) return;
    const sequence = ++state2.sequence;
    state2.countLoading = true;
    for (const select of details.querySelectorAll("[data-tester-model-row] select")) select.disabled = true;
    const level = form.querySelector('[name="level"]:checked')?.value ?? "normal";
    const params = new URLSearchParams({ harness: details.dataset.harness, level });
    const plan = new URL(form.action).pathname.match(/^\/plans\/([^/]+)\/test$/);
    if (plan) params.set("plan", decodeURIComponent(plan[1]));
    else params.set("target", form.elements.target?.value ?? "");
    try {
      const response = await fetch(`/settings/harness/tester-count?${params}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load replicants.");
      if (sequence !== state2.sequence) return;
      state2.countError = false;
      state2.model = data.model;
      state2.effort = data.effort;
      details.querySelector("[data-tester-count-status]").textContent = "";
      for (const row of details.querySelectorAll("[data-tester-model-row]")) {
        const visible = Number(row.dataset.testerModelRow) <= data.count;
        row.hidden = !visible;
        const select = row.querySelector("[data-tester-model-select]");
        select.disabled = !visible;
        if (!visible) row.querySelector("[data-tester-effort-select]").disabled = true;
      }
      showTesterModels(details);
      state2.countLoading = false;
    } catch (error) {
      if (sequence !== state2.sequence) return;
      for (const row of details.querySelectorAll("[data-tester-model-row]")) {
        row.hidden = true;
        for (const select of row.querySelectorAll("select")) select.disabled = true;
      }
      state2.countLoading = false;
      state2.countError = true;
      details.querySelector("[data-tester-count-status]").textContent = error.message || "Could not load replicants.";
    }
  }
  async function loadTesterModels(details) {
    let state2 = testerModelState.get(details);
    if (!state2) {
      state2 = { catalog: null, sequence: 0, loading: false };
      testerModelState.set(details, state2);
    }
    testerModelCount(details);
    if (state2.loading) return;
    state2.loading = true;
    const status = details.querySelector("[data-tester-model-status]");
    const refresh2 = details.querySelector("[data-tester-model-refresh]");
    refresh2.disabled = true;
    status.textContent = "Loading dolls\u2026";
    try {
      state2.catalog = await fetchModelCatalog(details.dataset.harness);
      showTesterModels(details);
      const { models } = state2.catalog;
      status.textContent = models.length ? `${models.length} dolls available.` : "No dolls found. Check the host settings and refresh.";
    } catch (error) {
      status.textContent = error.message || "Could not load dolls. Try again.";
    } finally {
      state2.loading = false;
      refresh2.disabled = false;
    }
  }
  function attachModels() {
    if (modelPanel) modelCatalog(modelPanel);
    if (helpPanel) itemHelp(helpPanel);
    document.addEventListener(
      "toggle",
      (event) => {
        const details = event.target;
        if (details.matches?.("[data-tester-models]") && details.open) loadTesterModels(details);
      },
      true
    );
    document.addEventListener("change", (event) => {
      const form = event.target.form;
      if (event.target.matches?.("[data-tester-model-select]")) {
        showTesterModels(event.target.closest("[data-tester-models]"));
        return;
      }
      if (!form || !["level", "target"].includes(event.target.name)) return;
      const details = form.querySelector("[data-tester-models]");
      if (details && testerModelState.has(details)) testerModelCount(details);
    });
    document.addEventListener("input", (event) => {
      if (event.target.matches?.("[data-tester-model-filter]"))
        showTesterModels(event.target.closest("[data-tester-models]"));
    });
    document.addEventListener("click", (event) => {
      if (event.target.closest?.("[data-tester-model-refresh]"))
        loadTesterModels(event.target.closest("[data-tester-models]"));
    });
    document.addEventListener(
      "submit",
      (event) => {
        const details = event.target.querySelector?.("[data-tester-models]");
        if (!details) return;
        const state2 = testerModelState.get(details);
        const hasChoices = [
          ...details.querySelectorAll("[data-tester-model-select], [data-tester-effort-select]")
        ].some((field) => field.value);
        if (!state2?.countLoading && !(state2?.countError && hasChoices)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        details.open = true;
        details.querySelector("[data-tester-count-status]").textContent = state2.countError ? "Could not check the replicant count. Refresh or reload before starting." : "Wait for the replicant count before starting.";
      },
      true
    );
  }

  // plugin/src/ui/client/chat.js
  function scrollChatToLatest(history) {
    const bottom = () => history.scrollTop = history.scrollHeight;
    bottom();
    for (const image of history.querySelectorAll("[data-chat-turn]:last-child [data-chat-content] img"))
      if (!image.complete) image.addEventListener("load", bottom, { once: true });
  }
  function chatKey(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingIn(event.target) || document.querySelector("dialog[open]")) return;
    const letter = event.key.toLowerCase();
    const control = letter === "n" ? document.querySelector("[data-chat-new]") : letter === "s" ? document.querySelector("[data-chat-stop]") : null;
    if (!control) return;
    event.preventDefault();
    control.click();
  }
  function attachChat() {
    if (chatPage) document.addEventListener("keydown", chatKey);
    const activePlanChat = document.querySelector('[data-navigator] [data-target="chats"][aria-selected="true"]');
    if (activePlanChat && window.matchMedia("(max-width: 900px)").matches) {
      const nav = activePlanChat.closest("[data-navigator]");
      const shift = activePlanChat.getBoundingClientRect().right - nav.getBoundingClientRect().right + 8;
      if (shift > 0) nav.scrollLeft += shift;
    }
    for (const history of document.querySelectorAll("[data-chat-history]"))
      if (current("list")?.dataset.key !== address.searchParams.get("at")) scrollChatToLatest(history);
    for (const form of document.querySelectorAll("[data-chat-composer]")) {
      let showModels2 = function() {
        const query = search.value.trim().toLowerCase();
        const shown2 = query || !primary ? models : models.filter((item) => item.value.startsWith(`${primary}/`));
        const matches = query ? models.filter((item) => `${item.value} ${item.label}`.toLowerCase().includes(query)) : shown2;
        setModelOptions(model, shown2, query, "Host default");
        status.textContent = query && !matches.length ? "No doll matches this search." : "";
      }, showEffort3 = function() {
        const selected = models.find((item) => item.value === (model.value || defaultModel));
        const levels = selected?.effortLevels ?? [];
        const selectedEffort = effort.value || effort.dataset.selected;
        effort.replaceChildren(newOption("Host default", ""));
        for (const level of levels) effort.append(newOption(level, level));
        effort.value = levels.includes(selectedEffort) ? selectedEffort : "";
        effort.dataset.selected = "";
        effortLabel.hidden = !levels.length;
      };
      var showModels = showModels2, showEffort2 = showEffort3;
      const harness = form.querySelector("[data-chat-harness]");
      const model = form.querySelector("[data-chat-model]");
      const effort = form.querySelector("[data-chat-effort]");
      const effortLabel = effort.closest("label");
      const status = form.querySelector("[data-chat-model-status]");
      const error = form.querySelector("[data-chat-error]");
      const submit = form.querySelector("[type=submit]");
      let sendingChat = false;
      const search = form.querySelector("[data-chat-model-search]");
      let models = [];
      let primary = null;
      let defaultModel = null;
      let sequence = 0;
      search.addEventListener("input", () => {
        showModels2();
        showEffort3();
      });
      async function loadChatModels() {
        const ticket = ++sequence;
        status.textContent = "Loading dolls\u2026";
        try {
          const response = await fetch(
            `/settings/harness/models?harness=${encodeURIComponent(harness.value)}&scope=chat`
          );
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Could not load dolls.");
          if (ticket !== sequence) return;
          models = data.models;
          primary = data.primary ?? null;
          defaultModel = data.defaultModel?.value ?? null;
          showModels2();
          showEffort3();
        } catch (error2) {
          if (ticket !== sequence) return;
          models = [];
          primary = null;
          setModelOptions(model, [], "", "Host default");
          showEffort3();
          status.textContent = error2.message || "Could not load dolls.";
        }
      }
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (sendingChat) return;
        sendingChat = true;
        submit.disabled = true;
        error.hidden = true;
        const fields = new URLSearchParams(new FormData(form));
        const send3 = () => {
          fields.set("csrf", csrf());
          return fetch(form.action, { method: "POST", body: fields });
        };
        try {
          let response = await send3();
          if (response.status === 403 && await renewToken()) response = await send3();
          const destination = response.ok && response.redirected ? new URL(response.url) : null;
          if (!destination || destination.origin !== location.origin || !(/^\/chats\/[^/]+$/.test(destination.pathname) || /^\/plans\/[^/]+$/.test(destination.pathname))) {
            const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
            throw new Error(
              fresh.querySelector('[role="alert"]')?.textContent?.trim() || "Could not send the message."
            );
          }
          const message = form.elements.text;
          if (message.value === fields.get("text") || !message.value.trim()) forgetDrafts(form);
          else {
            try {
              const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
              const next = fresh.querySelector("[data-chat-composer] textarea");
              if (next) {
                const previous = draftKey(message);
                const target = draftKey(next, destination);
                window.sessionStorage.setItem(target, message.value);
                if (previous !== target) window.sessionStorage.removeItem(previous);
              }
            } catch {
            }
          }
          location.assign(destination.pathname + destination.search);
        } catch (problem) {
          error.textContent = problem.message || "Could not send the message.";
          error.hidden = false;
          sendingChat = false;
          submit.disabled = false;
        }
      });
      harness.addEventListener("change", loadChatModels);
      model.addEventListener("change", () => {
        if (model.value) showEffort3();
        else loadChatModels();
      });
      loadChatModels();
    }
  }

  // plugin/src/ui/client/live.js
  function normalize(text) {
    return text.replace(/<time[^>]*>[\s\S]*?<\/time>/g, "").replace(/(data-since="[^"]*">)[^<]*/g, "$1").replace(/ (class|tabindex|aria-selected|aria-expanded)="[^"]*"/g, "").replace(/ hidden(="")?/g, "").replace(/\s+/g, " ");
  }
  function typingInside(region) {
    const field = document.activeElement;
    return region.contains(field) && field.matches('textarea, select, input:not([type="checkbox"], [type="radio"])');
  }
  function dirty(region) {
    if (region.querySelector("dialog[open]")) return true;
    if (region.querySelector("form[data-confirming], form[data-asking]")) return true;
    if (region.querySelector(".e84-field__error")) return true;
    if (typingInside(region)) return true;
    for (const field of region.querySelectorAll("textarea, input, select")) {
      if (field.type === "hidden" || field.matches("[data-pick-box]")) continue;
      if (field.type === "radio" || field.type === "checkbox") {
        if (field.checked !== field.defaultChecked) return true;
      } else if (field.tagName === "SELECT") {
        if ([...field.options].some((option) => option.selected !== option.defaultSelected)) return true;
      } else if (field.value !== field.defaultValue) return true;
    }
    return false;
  }
  function staleNotice(region, replacement) {
    const slot = region.querySelector("[data-stale-slot]");
    if (!slot) return;
    const text = replacement.dataset.decidedMessage || region.dataset.staleMessage || "This item changed. Review it before you decide.";
    let notice = slot.querySelector("[data-live-stale]");
    if (notice?.textContent === text) return;
    if (!notice) {
      notice = document.createElement("div");
      notice.className = "e84-notice e84-notice--warn";
      notice.setAttribute("role", "status");
      notice.dataset.liveStale = "";
      slot.prepend(notice);
    }
    notice.textContent = text;
    announce(text);
  }
  function staleGapDrafts(region, replacement) {
    for (const form of region.querySelectorAll("[data-extra]:not([hidden]) form:has([data-stale-slot])")) {
      if (!dirty(form)) continue;
      const row = form.closest("[data-row]");
      const panel2 = row.closest("[data-panel]").dataset.panel;
      const key = row.dataset.key;
      const fresh = replacement.querySelector(
        `[data-panel="${CSS.escape(panel2)}"] [data-row][data-key="${CSS.escape(key)}"] [data-extra] form`
      );
      if (fresh && fresh.getAttribute("action") === form.getAttribute("action")) continue;
      const label = row.dataset.label;
      staleNotice(form, {
        dataset: { decidedMessage: `${label} changed or was answered in another session.` }
      });
    }
  }
  function keyed2(root) {
    const map = /* @__PURE__ */ new Map();
    for (const element2 of root.querySelectorAll("[data-key]")) map.set(element2.dataset.key, element2);
    return map;
  }
  function markChanged(before2, next) {
    const changed2 = [...keyed2(next)].filter(
      ([key, element2]) => !before2.has(key) || normalize(before2.get(key).outerHTML) !== normalize(element2.outerHTML)
    ).map(([, element2]) => element2);
    const innermost = changed2.filter(
      (element2) => !changed2.some((other) => other !== element2 && element2.contains(other))
    );
    for (const element2 of innermost) {
      element2.classList.add("changed");
      if (!reducedMotion.matches) setTimeout(() => element2.classList.remove("changed"), 2e3);
    }
    return innermost.map((element2) => element2.dataset.announce).filter(Boolean);
  }
  function replaceRegion(region, fresh, previous) {
    const before2 = keyed2(previous ?? region);
    const opened = new Map(
      [...region.querySelectorAll("details[data-open-key]")].map((details) => [details.dataset.openKey, details.open])
    );
    const focusedKey = region.contains(document.activeElement) ? document.activeElement?.closest?.("[data-key]")?.dataset.key ?? null : null;
    const focusedId = region.contains(document.activeElement) ? document.activeElement.id : null;
    const view = currentView();
    const navKey = current("nav")?.dataset.target;
    const keyOf = (row) => row?.closest("[data-key]")?.dataset.key;
    const rowKey = keyOf(current("list"));
    const rowLabel = current("list")?.dataset.label;
    const rowAsk = current("list")?.dataset.ask ?? "";
    const rowTop = current("list")?.getBoundingClientRect().top ?? 0;
    const order2 = listRows().map(keyOf);
    const listStop = keyOf(listRows().find((row) => row.tabIndex === 0));
    const areas = [...document.querySelectorAll('[data-nav][aria-expanded="true"]')].map((row) => row.dataset.label);
    const actFocus = document.activeElement?.closest?.("[data-actions]") ? document.activeElement.dataset.act : null;
    const next = document.importNode(fresh, true);
    for (const details of next.querySelectorAll("details[data-open-key]"))
      if (opened.has(details.dataset.openKey)) details.open = opened.get(details.dataset.openKey);
    const chatHistory = region.matches("[data-chat-history]");
    const active = document.activeElement;
    const chatChanged = chatHistory && JSON.stringify(
      [...region.querySelectorAll("[data-chat-content], [data-chat-terminal]")].map(
        (item) => item.hasAttribute("data-chat-terminal") ? item.getAttribute("data-chat-terminal") : item.innerHTML
      )
    ) !== JSON.stringify(
      [...fresh.querySelectorAll("[data-chat-content], [data-chat-terminal]")].map(
        (item) => item.hasAttribute("data-chat-terminal") ? item.getAttribute("data-chat-terminal") : item.innerHTML
      )
    );
    const scrolled = region.scrollTop;
    const detailMarked = state.level === "detail" && region.matches("[data-drawer]");
    const detailLabel = detailMarked ? current("detail")?.dataset.label : null;
    region.replaceWith(next);
    if (chatHistory) {
      const turns = [...next.querySelectorAll("[data-chat-turn]")];
      const selected = !chatChanged && turns.find((row) => keyOf(row) === rowKey) || turns.at(-1);
      if (state.chatLane === "thread") highlight(selected, "list");
      if (active === region) next.focus({ preventScroll: true });
      else if (region.contains(active)) {
        const turn = turns.find((row) => keyOf(row) === focusedKey);
        const control = [...turn?.querySelectorAll("a, button, summary, [tabindex]") ?? []].find(
          (each) => each.outerHTML === active.outerHTML
        );
        const target = control ?? selected;
        target?.focus({ preventScroll: true });
      }
      if (chatChanged) scrollChatToLatest(next);
      else next.scrollTop = scrolled;
      return markChanged(before2, next);
    }
    next.scrollTop = scrolled;
    if (next.matches("[data-drawer]")) state.drawer = next;
    for (const area of document.querySelectorAll("[data-nav][aria-expanded]"))
      expand(area, areas.includes(area.dataset.label));
    if (review && view) showView(view);
    const railFocus = state.level === "nav" && (region.contains(active) || active === body);
    if (railFocus && next.matches("[data-navigator]"))
      mark(navRows().find((row) => row.dataset.target === navKey) ?? navRows()[0], "nav");
    else if (next.matches("[data-navigator]")) railStop();
    const onRow = review || document.activeElement === body || focusedKey === rowKey;
    const lost = state.level === "list" && rowKey && !current("list");
    const refocus = lost && onRow;
    const place = refocus ? mark : highlight;
    if (lost) {
      const rows = listRows();
      const kept = rows.find((row) => keyOf(row) === rowKey);
      if (kept) {
        const shift = kept.getBoundingClientRect().top - rowTop;
        if (Math.abs(shift) > 1) (document.querySelector("[data-scroll]") ?? window).scrollBy(0, shift);
        place(kept, "list");
        if ((kept.dataset.ask ?? "") !== rowAsk) {
          state.gone = `The request of ${rowLabel} changed.`;
          tell(state.gone);
        }
      } else {
        const at = order2.indexOf(rowKey);
        const next2 = [...order2.slice(at + 1), ...order2.slice(0, at).reverse()].map((key) => rows.find((row) => keyOf(row) === key)).find(Boolean);
        place(next2 ?? rows[0], "list");
        if (review) {
          const what = rowKey.startsWith("c:") ? "was decided in another session" : rowKey.startsWith("perm:") ? "was answered or closed" : "was answered in another session";
          state.gone = `${rowLabel} ${what}.`;
          tell(state.gone);
        }
      }
      if (review) remember();
    }
    if (!refocus && !review && focusedId && document.getElementById(focusedId))
      document.getElementById(focusedId).focus();
    else if (!refocus && !review && focusedKey) {
      const owner2 = document.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`);
      const target = owner2?.matches("[data-row]") ? owner2 : owner2?.querySelector("a, summary");
      target?.focus({ preventScroll: true });
    }
    const stop = !current("list") && listRows().find((row) => keyOf(row) === listStop);
    if (stop) stop.tabIndex = 0;
    if (actFocus) document.querySelector(`[data-actions] button[data-act="${CSS.escape(actFocus)}"]`)?.focus();
    if (detailMarked && next.matches("[data-drawer]")) {
      const sections2 = rowsAt("detail");
      mark(sections2.find((section) => section.dataset.label === detailLabel) ?? sections2[0], "detail");
    }
    const messages = markChanged(before2, next);
    syncRationale(next);
    syncSource(next);
    return messages;
  }
  var refreshing = false;
  var again = false;
  var leaving = false;
  async function refresh() {
    if (leaving) return;
    if (refreshing || state.sending) return void (again = true);
    refreshing = true;
    try {
      const response = await fetch(location.pathname + location.search, { cache: "no-store" });
      if (!response.ok) return;
      const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
      if (state.sending) return void (again = true);
      if (leaving) return;
      const messages = [];
      for (const region of [...document.querySelectorAll("[data-region]")]) {
        const name = region.dataset.region;
        const replacement = fresh.querySelector(`[data-region="${name}"]`);
        const previous = served.get(name);
        if (!replacement && region.matches("[data-drawer]")) {
          staleNotice(region, {
            dataset: { decidedMessage: "This item does not wait for you now. Somebody decided it." }
          });
          continue;
        }
        if (!replacement || previous && normalize(previous.outerHTML) === normalize(replacement.outerHTML))
          continue;
        closeGone(region, replacement);
        if (dirty(region)) {
          if (name === "review") staleGapDrafts(region, replacement);
          else staleNotice(region, replacement);
          continue;
        }
        messages.push(...replaceRegion(region, replacement, previous));
        served.set(name, replacement.cloneNode(true));
      }
      if (!review) document.title = fresh.title;
      if (messages.length) announce(messages.join(". "));
      showHints();
      watchMoveOn();
    } catch {
    } finally {
      refreshing = false;
      if (again) {
        again = false;
        refresh();
      }
    }
  }
  var live = document.querySelector("[data-live]");
  var source = null;
  var last = body.dataset.cursor ?? "0";
  function setLive(up) {
    live.hidden = false;
    live.classList.toggle("is-off", !up);
    live.textContent = up ? "Live" : "Reconnecting";
  }
  function connect() {
    if (source || !body.dataset.subjects || !window.EventSource) return;
    const subjects = encodeURIComponent(body.dataset.subjects);
    source = new EventSource(`/events?subjects=${subjects}&after=${encodeURIComponent(last)}`);
    source.onopen = () => {
      if (live.classList.contains("is-off")) renewToken().catch(() => {
      });
      setLive(true);
    };
    source.onerror = () => setLive(false);
    source.onmessage = (event) => {
      if (event.lastEventId) last = event.lastEventId;
      refresh();
    };
  }
  function disconnect() {
    source?.close();
    source = null;
  }
  function attachLive() {
    window.addEventListener("pageshow", (event) => {
      state.sending = false;
      leaving = false;
      if (event.persisted) {
        restoreReviewPicks();
        connect();
        refresh();
        for (const history of document.querySelectorAll("[data-chat-history]")) scrollChatToLatest(history);
      }
    });
    window.navigation?.addEventListener("navigate", (event) => {
      if (event.destination.sameDocument) return;
      leaving = true;
      setTimeout(() => leaving = false, 5e3);
    });
    window.setInterval(() => {
      for (const element2 of document.querySelectorAll("[data-since]"))
        element2.textContent = duration(Math.max(0, Date.now() - Date.parse(element2.dataset.since)));
    }, 1e3);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) disconnect();
      else {
        connect();
        refresh();
      }
    });
  }

  // plugin/src/ui/client/find.js
  var findDialog = document.querySelector("[data-find]");
  var findTimer = null;
  var findTicket = 0;
  var findMode = "find";
  var findAsking = null;
  function findLinks() {
    return [...findDialog.querySelectorAll("[data-find-results] a")];
  }
  function findMark(link) {
    for (const each of findLinks()) each.setAttribute("aria-selected", each === link ? "true" : "false");
    link?.scrollIntoView({ block: "nearest" });
    findDialog.querySelector("[data-find-enter]").textContent = link?.matches("[data-find-ask]") ? "Ask" : "Go";
  }
  function askRow(query) {
    const item = document.createElement("li");
    item.setAttribute("role", "none");
    const link = document.createElement("a");
    link.href = "/chats";
    link.dataset.findAsk = "";
    link.className = "e84-find__item e84-find__item--ask";
    link.setAttribute("role", "option");
    link.tabIndex = -1;
    const kind = document.createElement("span");
    kind.className = "e84-find__kind";
    kind.textContent = "ask";
    const title = document.createElement("span");
    title.className = "e84-find__title";
    title.textContent = `Ask Checkmate: ${query}`;
    title.title = query;
    link.append(kind, title);
    item.append(link);
    return item;
  }
  function findResults(results, query) {
    const list = findDialog.querySelector("[data-find-results]");
    list.replaceChildren(
      ...results.map((entry) => {
        const item = document.createElement("li");
        item.setAttribute("role", "none");
        const link = document.createElement("a");
        link.href = entry.href;
        link.className = "e84-find__item";
        link.setAttribute("role", "option");
        link.tabIndex = -1;
        const kind = document.createElement("span");
        kind.className = "e84-find__kind";
        kind.textContent = entry.kind;
        const id = document.createElement("span");
        id.className = "e84-find__id";
        id.textContent = entry.id;
        const title = document.createElement("span");
        title.className = "e84-find__title";
        title.textContent = entry.title;
        title.title = entry.title;
        link.append(kind, id, title);
        item.append(link);
        return item;
      }),
      ...query ? [askRow(query)] : []
    );
  }
  function clearFindResults() {
    clearTimeout(findTimer);
    findTicket++;
    findResults([], "");
    findDialog.querySelector("[data-find-none]").hidden = true;
    findDialog.querySelector("[data-find-more]").hidden = true;
    findMark();
  }
  async function findNow() {
    const ticket = ++findTicket;
    const query = findDialog.querySelector("[data-find-input]").value.trim();
    if (findAsking) return;
    if (findMode === "ask") {
      findResults([], query);
      return findMark(findLinks()[0]);
    }
    try {
      const response = await fetch(`/find?q=${encodeURIComponent(query)}`, { cache: "no-store" });
      const found = await response.json();
      if (!findDialog.open || ticket !== findTicket || findAsking) return;
      findResults(found.results, query);
      findDialog.querySelector("[data-find-none]").hidden = found.results.length > 0 || !query;
      const more = findDialog.querySelector("[data-find-more]");
      more.hidden = !found.more;
      more.textContent = `${plural(found.more, "more result")}. Type more words to narrow the list.`;
      findMark(findLinks()[0]);
    } catch {
    }
  }
  function openFind(mode = "find") {
    if (document.querySelector("dialog[open]")) return;
    findMode = mode;
    findAsking = null;
    findDialog.dataset.mode = mode;
    findDialog.querySelector("[data-find-asking]").hidden = true;
    findDialog.querySelector("[data-find-error]").hidden = true;
    findDialog.querySelector("[data-find-results]").hidden = false;
    clearFindResults();
    const input = findDialog.querySelector("[data-find-input]");
    input.readOnly = false;
    input.placeholder = mode === "ask" ? "Ask a follow-up" : "";
    input.setAttribute(
      "aria-label",
      mode === "ask" ? "Ask a follow-up" : "Find a plan, a defect, or a question. Or ask Checkmate."
    );
    pushLayer("find");
    findDialog.showModal();
    input.focus();
    input.select();
    findNow();
  }
  async function askNow() {
    const input = findDialog.querySelector("[data-find-input]");
    const text = input.value.trim();
    if (!text || findAsking) return;
    const sending = /* @__PURE__ */ Symbol();
    findAsking = sending;
    input.readOnly = true;
    const error = findDialog.querySelector("[data-find-error]");
    error.hidden = true;
    const send3 = () => fetch("/requests", {
      method: "POST",
      body: new URLSearchParams({
        csrf: csrf(),
        text,
        chat: "1",
        harness: findDialog.dataset.harness,
        screen: document.querySelector("[data-chat-back]")?.dataset.chatBack ?? location.pathname + location.search
      })
    });
    try {
      let response = await send3();
      if (response.status === 403 && await renewToken()) response = await send3();
      const destination = response.ok && response.redirected ? new URL(response.url) : null;
      if (!destination || destination.origin !== location.origin || !(/^\/chats\/[^/]+$/.test(destination.pathname) || /^\/plans\/[^/]+$/.test(destination.pathname))) {
        const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
        throw new Error(
          fresh.querySelector('[role="alert"]')?.textContent?.trim() || "Checkmate could not send the message."
        );
      }
      if (findAsking !== sending || !findDialog.open) return;
      openFindResult(destination.href);
    } catch (problem) {
      if (findAsking !== sending) return;
      findAsking = null;
      input.readOnly = false;
      error.textContent = problem.message;
      error.hidden = false;
    }
  }
  function openFindResult(href) {
    if (href === location.href) {
      findDialog.close("no");
      return refresh();
    }
    if (window.history.state?.layer === "find") location.replace(href);
    else location.assign(href);
  }
  function findKey(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      findAsking = null;
      return findDialog.close("no");
    }
    const links = findLinks();
    const at = links.findIndex((link) => link.getAttribute("aria-selected") === "true");
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = links[Math.min(links.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))];
      return findMark(next);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (findAsking) return;
      if (!links[at]) return;
      if (links[at].matches("[data-find-ask]")) return askNow();
      openFindResult(links[at].href);
    }
  }
  function attachFind() {
    findDialog.querySelector("[data-find-input]").addEventListener("input", () => {
      if (findAsking) return;
      clearFindResults();
      if (findMode === "ask") return findNow();
      findTimer = setTimeout(findNow, 120);
    });
    findDialog.addEventListener("close", () => {
      if (!findDialog.open) findAsking = null;
    });
    findDialog.addEventListener("click", (event) => {
      const link = event.target.closest("[data-find-results] a");
      if (!link || !plainClick(event)) return;
      event.preventDefault();
      if (link.hasAttribute("data-find-ask")) askNow();
      else openFindResult(link.href);
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest("[data-ask-follow]") || !plainClick(event)) return;
      event.preventDefault();
      openFind("ask");
    });
    document.addEventListener("click", (event) => {
      if (event.target.closest("[data-find-open]")) openFind();
    });
  }

  // plugin/src/ui/client/layers.js
  function layers() {
    return { find: findDialog, keys: keysDialog, confirm: confirmDialog, act: actDialog() };
  }
  var quietPop = false;
  var relayer = null;
  function pushLayer(name) {
    if (quietPop) relayer = name;
    else if (window.history.state?.layer !== name)
      window.history.pushState({ ...window.history.state, layer: name }, "", location.href);
  }
  function dropLayer(key, value = null) {
    const held = window.history.state?.[key];
    if (!held || value && held !== value) return;
    quietPop = true;
    window.history.back();
  }
  function attachLayers() {
    for (const [name, dialog] of Object.entries(layers()))
      dialog?.addEventListener("close", () => {
        if (!dialog.open && dialog.returnValue !== "yes") dropLayer("layer", name);
      });
    window.addEventListener("popstate", (event) => {
      if (quietPop) {
        quietPop = false;
        if (relayer && layers()[relayer]?.open) pushLayer(relayer);
        relayer = null;
        return event.stopImmediatePropagation();
      }
      const layer = Object.values(layers()).find((dialog) => dialog?.open);
      if (layer) {
        layer.close("no");
        return event.stopImmediatePropagation();
      }
      const area = (review || chatNavigator) && document.querySelector('[data-nav][aria-expanded="true"]');
      if (area && !event.state?.area && state.level === "nav") {
        const row = current("nav");
        const owner2 = row?.getAttribute("aria-expanded") === "true" ? row : row && areaOf(row) || area;
        expand(owner2, false);
        keepAreas();
        mark(owner2, "nav");
        showHints();
        return event.stopImmediatePropagation();
      }
    });
  }

  // plugin/src/ui/client/confirm-dialog.js
  var confirmDialog = document.querySelector("dialog[data-confirm]");
  var confirmation = null;
  async function ask({ title, text, field = null, yes = "Confirm", no = "Cancel" }) {
    while (confirmation) await confirmation;
    confirmation = new Promise((resolve) => {
      confirmDialog.querySelector("[data-confirm-title]").textContent = title;
      confirmDialog.querySelector("[data-confirm-text]").textContent = text;
      confirmDialog.querySelector("[data-confirm-yes] span").textContent = yes;
      confirmDialog.querySelector("[data-confirm-no] span").textContent = no;
      const box = confirmDialog.querySelector("[data-confirm-field]");
      const input = box.querySelector("input");
      box.hidden = !field;
      input.value = "";
      input.required = Boolean(field);
      if (field) box.querySelector("label").textContent = field;
      confirmDialog.returnValue = "";
      pushLayer("confirm");
      confirmDialog.showModal();
      if (field) input.focus();
      else confirmDialog.querySelector("[data-confirm-yes]").focus();
      confirmDialog.addEventListener(
        "close",
        () => resolve(confirmDialog.returnValue === "yes" ? { value: input.value.trim() } : null),
        { once: true }
      );
    });
    try {
      return await confirmation;
    } finally {
      confirmation = null;
    }
  }
  function confirmKey(event) {
    const typing2 = event.target.matches?.("input");
    const cancel = event.key === "Enter" && event.target.closest("[data-confirm-no]");
    if (cancel || event.key === "Escape" || event.key === "ArrowLeft" && !typing2) {
      event.preventDefault();
      confirmDialog.close("no");
    } else if (event.key === "Enter" || event.key === "1" && !typing2) {
      event.preventDefault();
      const input = confirmDialog.querySelector("[data-confirm-field]:not([hidden]) input");
      if (input && !input.value.trim()) return input.focus();
      confirmDialog.close("yes");
    }
  }

  // plugin/src/ui/client/actions.js
  function showCopy(text, count) {
    const dialog = document.querySelector('dialog[data-act-dialog="copy"]');
    if (!dialog || document.querySelector("dialog[open]")) return tell("Checkmate could not copy the text.");
    dialog.querySelector("[data-copy-title]").textContent = `Copy ${count}`;
    const field = dialog.querySelector("[data-copy-text]");
    field.value = text;
    actFrom = document.activeElement;
    pushLayer("act");
    dialog.showModal();
    field.focus();
    field.select();
    showHints();
  }
  var actFrom = null;
  var actLast = null;
  function actDialog() {
    return document.querySelector("dialog[data-act-dialog][open]");
  }
  function actButtons() {
    return [
      ...(panel() ?? document).querySelectorAll(
        "[data-actions] button[data-act], [data-actions] button[data-ask-title]"
      )
    ].filter(shown);
  }
  function fillAct(form, values) {
    for (const [name, value] of Object.entries(values)) {
      const field = form.elements[name];
      if (field) field.value = value;
    }
    if (["since", "until", "repo"].some((name) => values[name])) form.querySelector("[data-more]").open = true;
  }
  function showInstances(form, key) {
    for (const group of form.querySelectorAll("fieldset[data-instances]")) {
      const shown2 = group.dataset.instances === key;
      group.hidden = !shown2;
      group.disabled = !shown2;
    }
  }
  function firstField2(form) {
    return form.querySelector('input:not([type="hidden"]):not([type="radio"])') ?? form.querySelector("button");
  }
  function openAct(button) {
    const dialog = document.querySelector(`dialog[data-act-dialog="${CSS.escape(button.dataset.act)}"]`);
    if (!dialog || document.querySelector("dialog[open]")) return;
    const form = dialog.querySelector("[data-act-form]");
    if (button.dataset.action) form.action = button.dataset.action;
    if (button.dataset.title) dialog.querySelector("[data-act-title]").textContent = button.dataset.title;
    showInstances(form, button.dataset.plan);
    if (button.dataset.fill) fillAct(form, JSON.parse(button.dataset.fill));
    const testerModels = form.querySelector("[data-tester-models]");
    if (testerModels?.open && testerModelState.has(testerModels)) testerModelCount(testerModels);
    dialog.querySelector("[data-act-error]").replaceChildren();
    actFrom = document.activeElement;
    pushLayer("act");
    dialog.showModal();
    firstField2(form).focus();
    showHints();
  }
  function backFromAct(dialog) {
    const from = actFrom;
    actFrom = null;
    if (!dialogHadFocus(dialog)) return showHints();
    const key = from?.closest?.("[data-key]")?.dataset.key;
    const target = from?.isConnected ? from : key ? document.querySelector(`[data-row][data-key="${CSS.escape(key)}"]`) : from?.dataset?.act ? document.querySelector(`[data-act="${CSS.escape(from.dataset.act)}"]`) : null;
    target?.focus({ preventScroll: true });
    showHints();
  }
  function closeGone(region, replacement) {
    for (const dialog of region.querySelectorAll("dialog[data-act-dialog][open]")) {
      if (dialog.querySelector("[data-sending], [data-refusal]")) continue;
      if (replacement.querySelector(`dialog[data-act-dialog="${CSS.escape(dialog.dataset.actDialog)}"]`)) continue;
      dialog.close("gone");
      tell(dialog.dataset.gone || "This changed. Nothing was done.");
    }
  }
  function actStops(dialog) {
    const stops = [...dialog.querySelectorAll("[data-stop]")].filter(
      (element2) => element2.getClientRects().length && (!element2.closest("details:not([open])") || element2.matches("summary"))
    );
    const kept = /* @__PURE__ */ new Map();
    for (const radio of stops.filter((element2) => element2.type === "radio")) {
      const group = radio.closest("fieldset");
      if (!kept.has(group) || radio.checked) kept.set(group, radio);
    }
    return stops.filter((element2) => element2.type !== "radio" || kept.get(element2.closest("fieldset")) === element2);
  }
  function actKey(event, dialog) {
    const target = event.target;
    const typing2 = target.matches?.('input[type="text"], input[type="search"], input:not([type]), textarea');
    const key = event.key;
    if (key === "Escape") {
      event.preventDefault();
      if (!typing2) return dialog.close("no");
      actLast = target;
      return target.blur();
    }
    if (target.matches("select")) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        const direction = key === "ArrowDown" ? 1 : -1;
        target.selectedIndex = Math.max(0, Math.min(target.options.length - 1, target.selectedIndex + direction));
        target.dispatchEvent(new window.Event("change", { bubbles: true }));
      }
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault();
      const stops = actStops(dialog);
      const at = stops.indexOf(stops.includes(target) ? target : actLast);
      const next = at < 0 ? 0 : at + (key === "ArrowDown" ? 1 : -1);
      return stops[Math.max(0, Math.min(stops.length - 1, next))].focus();
    }
    if (typing2) return;
    const fold = target.matches("summary") ? target.parentElement : null;
    if (key === "ArrowRight") {
      event.preventDefault();
      if (fold) fold.open = true;
    } else if (key === "ArrowLeft") {
      event.preventDefault();
      if (fold?.open) fold.open = false;
      else dialog.close("no");
    } else if (/^[1-9]$/.test(key)) {
      const choice = (target.closest("fieldset") ?? dialog).querySelector(`[data-key-n="${key}"]`);
      if (!choice) return;
      event.preventDefault();
      if (choice.matches("input")) {
        choice.checked = true;
        choice.dispatchEvent(new window.Event("change", { bubbles: true }));
        choice.focus();
      } else choice.click();
    }
  }
  function actionsKey(event) {
    const buttons = actButtons();
    const at = buttons.indexOf(event.target);
    const toList = () => {
      const row = current("list") ?? listRows()[0];
      if (row) mark(row, "list");
    };
    if (event.key === "ArrowRight" && at < buttons.length - 1) buttons[at + 1].focus();
    else if (event.key === "ArrowLeft" && at > 0) buttons[at - 1].focus();
    else if (["ArrowDown", "ArrowLeft", "Escape"].includes(event.key)) toList();
    else return false;
    event.preventDefault();
    return true;
  }
  function enterActions() {
    const first = actButtons()[0];
    if (!first) return false;
    first.focus();
    tell("Actions of this list. Right moves between them, Enter chooses, Down returns to the list.");
    return true;
  }
  function refuseAt(form, message) {
    const named = form.elements[message.dataset.field ?? ""];
    const field = named?.tagName ? named : [...named ?? []].find((element2) => !element2.disabled);
    message.dataset.refusal = "";
    if (!field) {
      form.querySelector("[data-act-error]").replaceChildren(message);
      return firstField2(form).focus();
    }
    field.closest("details")?.setAttribute("open", "");
    (field.closest("fieldset") ?? field).after(message);
    field.focus();
  }
  function dialogHadFocus(dialog) {
    return dialog.matches?.("dialog") && (document.activeElement === body || dialog.contains(document.activeElement));
  }
  function attachActions() {
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-act]");
      if (button) {
        event.preventDefault();
        openAct(button);
      }
      if (event.target.closest("[data-act-cancel]")) actDialog()?.close("no");
    });
    document.addEventListener("submit", async (event) => {
      const form = event.target;
      if (!form.matches("[data-act-form]")) return;
      event.preventDefault();
      if (form.dataset.sending) return;
      form.dataset.sending = "1";
      if (form.matches("[data-page-form]") && !await confirmAddress(form)) return void delete form.dataset.sending;
      form.querySelector("[data-act-error]").replaceChildren();
      for (const old of form.querySelectorAll("[data-refusal]")) old.remove();
      const send3 = () => fetch(form.action, { method: "POST", body: new URLSearchParams(new FormData(form)) });
      const alertText = (message) => {
        const text = document.createElement("p");
        text.className = "e84-field__error";
        text.setAttribute("role", "alert");
        text.textContent = message;
        return text;
      };
      try {
        let response = await send3();
        if (response.status === 403 && await renewToken()) response = await send3();
        if (response.redirected && response.ok) {
          forgetDrafts(form);
          return location.replace(response.url);
        }
        const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
        const alert = fresh.querySelector('main [role="alert"]');
        refuseAt(
          form,
          alert ? document.importNode(alert, true) : alertText("Checkmate refused the action. Nothing is done.")
        );
      } catch {
        refuseAt(
          form,
          alertText(
            "Checkmate did not answer. Nothing is done. Start the UI again if it stopped, then try again."
          )
        );
      }
      delete form.dataset.sending;
    });
    document.addEventListener(
      "close",
      (event) => {
        const dialog = event.target;
        if (!dialog.matches?.("dialog[data-act-dialog]") || dialog.open) return;
        if (dialog.returnValue !== "yes") dropLayer("layer", "act");
        backFromAct(dialog);
      },
      true
    );
    document.addEventListener(
      "close",
      (event) => {
        if (dialogHadFocus(event.target)) current()?.focus({ preventScroll: true });
      },
      true
    );
    document.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-ask-title]");
      if (!button || state.sending) return;
      event.preventDefault();
      const form = button.form;
      form.dataset.asking = "1";
      const answer = await ask({
        title: button.dataset.askTitle,
        text: button.dataset.askText,
        yes: button.dataset.askYes
      });
      delete form.dataset.asking;
      if (!answer) return tell("Nothing is recorded.");
      if (!button.isConnected) return tell("The page changed. Nothing is recorded. Choose again.");
      form.requestSubmit(button);
    });
  }

  // plugin/src/ui/client/lists.js
  var listForm = document.querySelector("[data-list-form]");
  var typingTimer = null;
  var listTicket = 0;
  function listUrl(form) {
    const params = new URLSearchParams();
    for (const field of form.elements) {
      if (!field.name || field.value === "" || field.value === (field.dataset.default ?? "")) continue;
      params.set(field.name, field.value);
    }
    const query = params.toString();
    return form.getAttribute("action") + (query ? `?${query}` : "");
  }
  function syncListForm(url) {
    const params = new URL(url, location.href).searchParams;
    for (const field of listForm.elements) {
      if (!field.name || field === document.activeElement && field.type === "search") continue;
      field.value = params.get(field.name) ?? field.dataset.default ?? "";
    }
  }
  async function showList(url, mode) {
    clearTimeout(typingTimer);
    const ticket = ++listTicket;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (ticket !== listTicket) return;
      if (!response.ok) return void location.assign(url);
      const fresh = new DOMParser().parseFromString(await response.text(), "text/html");
      const region = document.querySelector("[data-list-region]");
      const replacement = fresh.querySelector("[data-list-region]");
      if (!region || !replacement) return void location.assign(url);
      if (mode === "push") window.history.pushState(null, "", url);
      if (mode === "replace") window.history.replaceState(null, "", url);
      region.replaceWith(document.importNode(replacement, true));
      served.set(replacement.dataset.region, replacement.cloneNode(true));
      document.title = fresh.title;
      syncListForm(url);
      showHints();
    } catch {
      location.assign(url);
    }
  }
  async function showHistory(link) {
    link.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(link.dataset.historyMore, { cache: "no-store" });
      if (!response.ok) return void location.assign(link.href);
      const fragment = document.createRange().createContextualFragment(await response.text());
      const list = link.closest("[data-history]");
      const before2 = list.querySelectorAll("ol.e84-versions > li").length;
      list.replaceWith(fragment);
      const entries = document.querySelectorAll("[data-history] ol.e84-versions > li");
      entries[before2]?.querySelector("summary")?.focus();
      announce(`Showing ${entries.length} revisions`);
    } catch {
      location.assign(link.href);
    }
  }
  function attachLists() {
    if (listForm) {
      listForm.querySelector("[data-list-submit]").hidden = true;
      listForm.addEventListener("input", (event) => {
        if (event.target.type !== "search") return;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => showList(listUrl(listForm), "replace"), 250);
      });
      listForm.addEventListener("change", (event) => {
        if (event.target.tagName === "SELECT") showList(listUrl(listForm), "push");
      });
      listForm.addEventListener("submit", (event) => {
        event.preventDefault();
        showList(listUrl(listForm), "push");
      });
      window.addEventListener("popstate", () => showList(location.href, null));
    }
    document.addEventListener("click", (event) => {
      if (!plainClick(event)) return;
      const link = event.target.closest("a[data-list-link]");
      if (link && listForm) {
        event.preventDefault();
        return void showList(link.href, "push");
      }
      const clear = event.target.closest("[data-list-clear]");
      if (clear && listForm) {
        event.preventDefault();
        for (const field of listForm.elements) if (field.name) field.value = field.dataset.default ?? "";
        return void showList(clear.href, "push");
      }
      const more = event.target.closest("[data-history-more]");
      if (more) {
        event.preventDefault();
        return void showHistory(more);
      }
    });
  }

  // plugin/src/ui/client/menu.js
  function placeMenu(menu) {
    const list = menu.querySelector(".e84-menu__list");
    if (!list) return;
    const edge = 8;
    const box = menu.getBoundingClientRect();
    const top = edge;
    const bottom = document.querySelector(".e84-bar").getBoundingClientRect().top - edge;
    const above = Math.min(bottom, box.top - edge);
    const below = Math.max(top, box.bottom + edge);
    const roomAbove = Math.max(0, above - top);
    const roomBelow = Math.max(0, bottom - below);
    list.style.position = "fixed";
    list.style.left = "0px";
    list.style.right = "auto";
    list.style.bottom = "auto";
    const height = list.scrollHeight + list.offsetHeight - list.clientHeight;
    const up = roomBelow < height && roomAbove > roomBelow;
    list.style.maxHeight = `${up ? roomAbove : roomBelow}px`;
    list.style.top = `${up ? above - list.offsetHeight : below}px`;
    const width = list.offsetWidth;
    const left = Math.max(edge, Math.min(box.right - width, window.innerWidth - edge - width));
    list.style.left = `${left}px`;
  }
  function placeOpenMenus(event) {
    if (event.target.closest?.(".e84-menu__list")) return;
    document.querySelectorAll("details[data-menu][open]").forEach(placeMenu);
  }
  function keepsMenusOpen(event) {
    if (event.target.closest("[data-confirm-back]")) return true;
    return event.defaultPrevented && Boolean(event.target.closest("a[data-view]"));
  }
  function attachMenus() {
    document.addEventListener(
      "toggle",
      (event) => {
        if (event.target.matches?.("details[data-menu]") && event.target.open) placeMenu(event.target);
      },
      true
    );
    window.addEventListener("resize", placeOpenMenus);
    window.addEventListener("scroll", placeOpenMenus, true);
    document.addEventListener("click", (event) => {
      if (keepsMenusOpen(event)) return;
      for (const menu of document.querySelectorAll("details[data-menu][open]"))
        if (!menu.contains(event.target)) menu.open = false;
    });
  }

  // plugin/src/ui/client/scroll-mark.js
  function hasMore(element2) {
    return element2.scrollTop + element2.clientHeight < element2.scrollHeight - 1;
  }
  function attachScrollMark() {
    const scroller = document.querySelector("[data-scroll]");
    if (!scroller) return;
    const frame = scroller.parentElement;
    const inner = () => [...scroller.querySelectorAll("[data-scroll-inner]")];
    const update = () => frame.classList.toggle("is-more", [scroller, ...inner()].some(hasMore));
    frame.addEventListener("scroll", update, { capture: true, passive: true });
    const sizes = new window.ResizeObserver(update);
    const watch = () => {
      for (const element2 of [scroller, ...scroller.children, ...inner()]) sizes.observe(element2);
    };
    watch();
    new window.MutationObserver(() => {
      watch();
      update();
    }).observe(scroller, { childList: true });
    update();
  }

  // plugin/src/ui/client/tables.js
  function labelCells(table) {
    const heads = [...table.querySelectorAll("thead th")].map((head) => head.textContent.trim());
    for (const row of table.tBodies[0]?.rows ?? [])
      for (const cell of row.cells) {
        const head = heads[cell.cellIndex] ?? "";
        if (cell.dataset.th !== head) cell.dataset.th = head;
      }
  }
  function attachTables() {
    const scroller = document.querySelector("[data-scroll]");
    if (!scroller) return;
    const label = () => {
      for (const table of scroller.querySelectorAll(".e84-tablewrap > table")) labelCells(table);
    };
    label();
    new window.MutationObserver(label).observe(scroller, { childList: true, subtree: true });
  }

  // plugin/src/ui/client/theme.js
  function applySwitch(button) {
    const root = document.documentElement;
    if (button.name === "theme") {
      root.dataset.theme = button.value;
      const contrast = button.value === "contrast";
      button.value = contrast ? "crt" : "contrast";
      button.textContent = contrast ? "Theme:Contrast" : "Theme:CRT";
      for (const frame of document.querySelectorAll(".e84-evidence__frame")) {
        const url = new URL(frame.src);
        url.searchParams.set("theme", root.dataset.theme);
        frame.src = url.href;
      }
      return;
    }
    root.dataset.effects = button.value;
    const off = button.value === "off";
    button.value = off ? "on" : "off";
    button.textContent = off ? "FX:Off" : "FX:On";
  }
  function attachTheme() {
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (!form.matches("[data-theme-form]")) return;
      event.preventDefault();
      const button = form.querySelector("button");
      const data = new URLSearchParams(new FormData(form));
      data.set(button.name, button.value);
      fetch(form.action, { method: "POST", body: data, redirect: "manual" }).catch(() => {
      });
      applySwitch(button);
    });
  }

  // plugin/src/ui/client/main.js
  replaceAddress();
  attachForms();
  attachRecords();
  attachTheme();
  attachEvidenceViewer();
  attachStatusBar();
  attachDock();
  attachFind();
  attachKeyboard();
  attachLayers();
  attachBulk();
  attachActions();
  attachNavigation();
  attachDrawer();
  attachMoveOn();
  attachLive();
  attachLists();
  attachMenus();
  attachScrollMark();
  attachTables();
  var docked = new window.ResizeObserver(() => dockRoom());
  for (const element2 of document.querySelectorAll("[data-bulk], [data-say-strip]")) docked.observe(element2);
  dockRoom();
  document.querySelector("[data-find-open]").hidden = false;
  if (review && state.chosenBuild) applyBuild();
  restoreReviewPicks();
  syncRationale();
  syncSource();
  openTarget();
  restoreAreas();
  if (location.hash === "#decide" || location.hash === "#answer")
    window.addEventListener("load", () => window.requestAnimationFrame(focusDecision), { once: true });
  else if (chatView === "new") document.querySelector("[data-chat-composer] textarea")?.focus();
  else if (review || state.drawer || listRows().length) settle();
  else showHints();
  if (!review && !state.drawer && !listRows().length)
    window.addEventListener("load", () => placeAlert() || focusTarget(), { once: true });
  connect();
  attachPageForm();
  attachModels();
  attachChat();
})();
