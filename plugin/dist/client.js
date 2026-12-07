"use strict";
(() => {
  // plugin/src/ui/client/format.js
  function plural(count, one, many = `${one}s`) {
    return `${count} ${count === 1 ? one : many}`;
  }
  var glyphNames = {
    "\u25CF": "dot",
    "\u25CB": "ring",
    "\u2191": "up",
    "\u2193": "down",
    "\u2190": "left",
    "\u2192": "right",
    "\u25B8": "closed",
    "\u25BE": "open"
  };
  var keyNames = { "\u2191": "Up", "\u2193": "Down", "\u2190": "Left", "\u2192": "Right" };
  function glyphHtml(text) {
    return text.replace(/[●○↑↓←→▸▾]/g, (symbol) => {
      const name = keyNames[symbol] ? `<span class="sc-sr">${keyNames[symbol]}</span>` : "";
      return `<span class="glyph g-${glyphNames[symbol]}" aria-hidden="true"></span>${name}`;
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
    const note = document.querySelector(".toast");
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
    note.className = "toast";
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

  // plugin/src/ui/client/evidence-viewer.js
  var viewer = document.querySelector("[data-viewer]");
  var viewerImage = viewer?.querySelector("[data-viewer-image]");
  var viewerText = viewer?.querySelector("[data-viewer-text]");
  var viewerNote = viewer?.querySelector("[data-viewer-note]");
  var viewerScales = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
  var viewerOpener = null;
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
  async function viewerSource(link) {
    const inline = link.closest("figure")?.querySelector("[data-view-source]");
    if (inline) return inline.textContent;
    const response = await fetch(link.dataset.src, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    return response.text();
  }
  function viewerMessage(text) {
    for (const tools of viewer.querySelectorAll("[data-viewer-tools]")) tools.hidden = true;
    viewerImage.hidden = true;
    viewerText.hidden = true;
    viewerNote.querySelector("[data-viewer-message]").textContent = text;
    viewerNote.hidden = false;
  }
  function openViewer(link) {
    viewerOpener = link;
    const kind = link.dataset.view;
    viewer.dataset.kind = kind;
    viewer.querySelector("[data-viewer-name]").textContent = link.dataset.name ?? "";
    for (const download of viewer.querySelectorAll("[data-viewer-download], [data-viewer-note-download]")) {
      download.href = link.dataset.src || link.href;
      download.setAttribute("download", link.dataset.name ?? "");
    }
    for (const tools of viewer.querySelectorAll("[data-viewer-tools]"))
      tools.hidden = tools.dataset.targeterTools !== kind;
    viewerImage.hidden = kind !== "image";
    viewerText.hidden = kind !== "text";
    viewerNote.hidden = true;
    if (kind === "image") {
      viewerImage.src = link.dataset.src || link.href;
      viewerImage.alt = link.querySelector("img")?.alt ?? link.dataset.name ?? "";
      zoomViewer("fit");
    } else {
      viewerText.textContent = "Loading\u2026";
      wrapViewer(true);
      viewerSource(link).then((text) => text ? viewerText.textContent = text : viewerMessage("Empty file.")).catch(() => viewerMessage("Checkmate could not load this file."));
    }
    viewer.hidden = false;
    document.querySelector("main").inert = true;
    viewer.querySelector("[data-viewer-close]").focus();
  }
  function trapViewer(event) {
    if (!viewer || viewer.hidden || event.key !== "Tab") return false;
    const stops = [...viewer.querySelectorAll("a[href], button, input, pre[tabindex]")].filter(
      (element) => !element.closest("[hidden]")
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
    viewerText.textContent = "";
    viewerOpener?.focus();
    return true;
  }
  function brokenImage(image) {
    image.hidden = true;
    image.nextElementSibling.hidden = false;
  }
  function attachEvidenceViewer() {
    viewerImage?.addEventListener("error", () => {
      if (!viewer.hidden && viewerImage.getAttribute("src")) viewerMessage("This image cannot be shown.");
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
      const zoom = event.target.closest("[data-zoom]");
      if (zoom) zoomViewer(zoom.dataset.zoom);
      if (event.target.matches?.("[data-viewer-image]")) zoomViewer(viewerScale === 0 ? "actual" : "fit");
      if (event.target.closest("[data-viewer-close]") || event.target.matches?.("[data-viewer]")) closeViewer();
    });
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
      text: setup ? `${address2} is not a local address. Checkmate will set up a target there, and the testers will open it from this computer.` : `${address2} is not a local address. The testers will test the application there.`,
      yes: setup ? "Set up the target" : "Start the test",
      no: "Cancel"
    });
    if (sure) form.elements.confirmed.value = "1";
    return Boolean(sure);
  }
  function pageStops() {
    const seen = /* @__PURE__ */ new Set();
    return [...pageForm.querySelectorAll('input:not([type="hidden"]), textarea, select, summary, button, a[href]')].filter((element) => element.getClientRects().length).filter((element) => {
      if (element.type !== "radio") return true;
      if (seen.has(element.closest("fieldset"))) return false;
      seen.add(element.closest("fieldset"));
      return true;
    }).map(
      (element) => element.type === "radio" ? element.closest("fieldset").querySelector(":checked") ?? element : element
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
        help.textContent = reply.local ? "A local address: testers may change data unless you choose No." : `${reply.address} is not a local address. Choose Yes or No. Checkmate asks once more before it sets up the target.`;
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
      cap: "\u2192",
      caps: ["\u2192", "Enter"],
      help: "Go one step deeper: open the plan, enter the list, open the record, view the file. An area of rules or a section of a page expands. Enter on an open section collapses it.",
      test: (event) => event.key === "ArrowRight" || event.key === "Enter",
      run: deeper,
      hint: () => {
        const row = current();
        if (!row) return null;
        if (state.level === "nav") return row.getAttribute("aria-expanded") === "false" ? "expand" : "enter list";
        if (state.level === "detail") return row.dataset.href ? "view" : null;
        if (state.level === "viewer") return null;
        if (row.classList.contains("is-many") || row.querySelector(":scope > .asks")) return "options";
        if (row.dataset.href) return "open";
        return foldOf(row) && !foldOf(row).open ? "expand" : null;
      }
    },
    {
      cap: "\u2190",
      caps: ["\u2190", "Esc"],
      help: "Go one step back: close the viewer, close the record, return to the navigator, return to the plans. An area or a section collapses. Esc first clears a selection.",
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
      help: "Edit the plan, when the page shows Edit plan.",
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
  var fieldTable = [
    { caps: ["Enter"], help: "Send a one-line answer, a reason, or a name." },
    { caps: ["Shift+Enter"], help: "Start a new line." },
    { caps: ["Ctrl+Enter"], help: "Send a larger form. In a rationale, go to the numbered decisions." },
    { caps: ["Esc"], help: "Leave the field. The text stays in the field." },
    { caps: ["\u2190", "\u2192"], help: "Move the caret. The arrows do not move the highlight while you type." }
  ];
  function keyCaps(caps) {
    return caps.map((cap) => `<kbd class="sc-key">${glyphHtml(cap)}</kbd>`).join("");
  }
  function keysTable() {
    const row = (entry) => `<tr><th scope="row"><span class="sc-keyset">${keyCaps(entry.caps)}</span></th><td>${entry.help}</td></tr>`;
    return `<table class="sc-table sc-keys-table">${keyTable.map(row).join("")}<tr><th scope="row" colspan="2" class="sc-keys-sub">In a text field</th></tr>${fieldTable.map(row).join("")}</table><p class="sc-note">Tab and Shift+Tab move between the regions: the navigator, the list, the record, and the status bar. The navigator and the list each keep one stop at the highlighted row, so Tab returns to the same row. Inside a region the arrows move. Each action also works with the mouse.</p>`;
  }
  function typingIn(target) {
    return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }
  function sendKey(event) {
    const owner = event.target.closest?.("form");
    if (!owner) return false;
    event.preventDefault();
    if (!owner.reportValidity()) return true;
    if (owner.matches("[data-verdict-form]") && !owner.dataset.confirming) {
      owner.querySelector("[data-choose] button")?.focus();
      return true;
    }
    const asks = owner.querySelector("button[data-ask-title]");
    if (asks) {
      asks.click();
      return true;
    }
    owner.requestSubmit(owner.dataset.confirming ? owner.querySelector("[data-confirm-submit]") : void 0);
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
  function attachKeyboard() {
    document.querySelector("[data-keys-table]").innerHTML = keysTable();
    document.addEventListener("keydown", (event) => {
      if (trapViewer(event)) return;
      if (viewer && !viewer.hidden) {
        if (event.key === "Escape" && closeViewer()) event.preventDefault();
        return;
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
      if (!inRecords && !leavesFold && /^Arrow/.test(event.key) && target.closest?.("form, details, .menu-list"))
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
    const rank = (hint) => hintOrder.findIndex((cap) => hint.dataset.cap.startsWith(cap));
    const order = [...hints.children].sort((a, b) => rank(b) - rank(a));
    const hintsFit = () => hints.scrollWidth <= hints.clientWidth + 0.5;
    const sayFits = () => !say.textContent || say.offsetWidth > 0 && say.scrollWidth <= say.clientWidth + 0.5;
    const drop = (fits) => {
      for (const hint of order) {
        if (fits()) return true;
        if (hint.dataset.cap !== "?") hint.hidden = true;
      }
      return fits();
    };
    for (const hint of order) hint.hidden = false;
    say.hidden = false;
    say.textContent = sayText;
    const moved = !drop(() => hintsFit() && sayFits());
    if (moved) {
      for (const hint of order) hint.hidden = false;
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
    else
      for (const entry of keyTable) {
        const hint = entry.hint();
        if (!hint) continue;
        list.push(Array.isArray(hint) ? hint : [entry.cap, hint]);
      }
    const keys = list.find(([cap]) => cap === "?");
    const shown2 = list.length > 3 ? [...list.filter(([cap]) => cap !== "?").slice(0, keys ? 2 : 3), ...keys ? [keys] : []] : list;
    const source2 = shown2.map(
      ([cap, text]) => cap === "?" ? `<button type="button" class="sc-key-hint" data-cap="?" data-keys-open><kbd class="sc-key">?</kbd><span class="sc-key-text">${text}</span></button>` : `<span class="sc-key-hint" data-cap="${cap}">${capsOf(cap).map((one) => `<kbd class="sc-key">${glyphHtml(one)}</kbd>`).join("")}${text}</span>`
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
  function attachStatusBar() {
    window.addEventListener("resize", fitPath);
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
    row.querySelector(".sc-rail-id").innerHTML = glyphHtml(open2 ? "\u25BE" : "\u25B8");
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
    for (const head of list?.querySelectorAll(".sc-group-h") ?? []) {
      let count = 0;
      for (let next = head.nextElementSibling; next && !next.matches(".sc-group-h"); next = next.nextElementSibling)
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
    const before = current();
    if (!before) return;
    const rows = listRows();
    if (!state.anchor) {
      state.anchor = before.dataset.key;
      state.rangeBase = new Set(picks);
    }
    const next = rows[rows.indexOf(before) + by];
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
        text: `Allow ${count} once? Each tester gets yes for its own call. Checkmate stores no rule.`,
        yes: `Allow once (${keys.length})`
      } : {
        title: "Deny",
        text: `Deny ${count}? Each tester gets your reason.`,
        field: "Reason for the testers",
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
          ".sc-drawer-top [data-option], .sc-opt-section [data-option], [data-choose]:not([hidden]) [data-option]"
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
      message.className = "sc-error";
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
    ].filter((element) => !element.closest("[hidden]") && element.getClientRects().length);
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

  // plugin/src/ui/client/navigation.js
  function shown(element) {
    return !element.hidden && !element.closest("[hidden], details:not([open], [data-menu]) > :not(summary)");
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
  function showFile(row) {
    for (const figure of document.querySelectorAll("[data-vfig]"))
      figure.hidden = figure.dataset.vfig !== row.dataset.vfile;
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
  }
  function padTitle(row) {
    const options = row.querySelector(":scope > .sc-c-opts");
    if (!options || window.getComputedStyle(options).position !== "absolute")
      return row.style.removeProperty("--title-pad");
    const meta = row.querySelector(":scope > .sc-c-meta");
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
      mark(rows.find((row) => row.classList.contains("is-sel")) ?? rows[0], state.level);
      const field = state.drawer?.querySelector(".sc-error") ? state.drawer.querySelector("[data-field-form] textarea") : null;
      const asked = location.hash && state.drawer?.querySelector(`${CSS.escape(location.hash)} textarea`);
      const typing = field || asked;
      if (typing) {
        typing.focus();
        typing.setSelectionRange(typing.value.length, typing.value.length);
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
      if (row) mark(row, "list");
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
    for (let before = row.previousElementSibling; before; before = before.previousElementSibling)
      if (before.matches(".sc-group-h")) return before;
    return row.closest("details, section, .sc-rail-sec, .sc-rail-nav, [data-list-region], table, ul, ol") ?? body;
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
    if (state.level === "viewer") return tell("Nothing deeper.");
    if (state.level === "detail") return row?.dataset.href ? location.assign(row.dataset.href) : tell("Nothing deeper.");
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
    if (state.level === "viewer") return leave(viewerPane.dataset.back);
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
    const opts = row.querySelector(":scope > .sc-c-opts[data-fit]");
    if (!opts) return;
    row.classList.remove("is-many");
    const absolute = window.getComputedStyle(opts).position === "absolute";
    opts.style.width = "max-content";
    const need = opts.offsetWidth;
    opts.style.removeProperty("width");
    const title = row.querySelector(":scope > .sc-c-title");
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
      message.className = "sc-error";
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
    const alert = [...document.querySelectorAll('main .sc-error[role="alert"]')].find(
      (element) => element.textContent.trim() && shown(element)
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
      field.closest(".sc-field, li, td")?.append(alert);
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
        const first = [...field.form.elements].find((element) => element.willValidate && !element.validity.valid);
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
        note.className = "sc-help draft-note";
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
      const areas = [...document.querySelectorAll(".edit-card textarea")];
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
    if (!response.ok) throw new Error(data.error || "Could not load models. Try again.");
    return data;
  }
  function modelEfforts(catalog, value) {
    return (value ? catalog?.models.find((model) => model.value === value) : catalog?.defaultModel)?.effortLevels ?? [];
  }
  function showEffort(select, levels, identity, automatic, label) {
    const current2 = select.dataset.model === void 0 ? select.dataset.savedEffort ?? "" : select.value;
    const chosen = select.dataset.model === void 0 || select.dataset.model === identity ? current2 : "";
    select.dataset.model = identity;
    select.parentElement.hidden = !levels.length;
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
        note.textContent = missing ? "This saved model is not in the current list. You can keep it or choose another." : "";
        const value = selected || (field.id === "tester-model" ? panel2.dataset.testerDefault : "");
        const levels = modelEfforts(catalog, value);
        const effort = panel2.querySelector(`[data-effort-for="${field.id}"]`);
        showEffort(effort, levels, value, levels.includes("medium") ? "medium" : "", "Default");
      }
    }
    async function load() {
      refresh2.disabled = true;
      status.textContent = "Loading models\u2026";
      try {
        catalog = await fetchModelCatalog(panel2.dataset.modelCatalog);
        const models = catalog.models;
        status.textContent = models.length ? `${models.length} models available. Use the filter to narrow the list.` : "No models found. Check the host settings and refresh.";
        showModels();
      } catch (error) {
        status.textContent = error.message || "Could not load models. Try again.";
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
  var testerModelState = /* @__PURE__ */ new WeakMap();
  function showTesterModels(details) {
    const state2 = testerModelState.get(details);
    if (!state2) return;
    const query = details.querySelector("[data-tester-model-filter]").value.trim().toLowerCase();
    for (const row of details.querySelectorAll("[data-tester-model-row]")) {
      if (row.hidden) continue;
      const select = row.querySelector("[data-tester-model-select]");
      setModelOptions(select, state2.catalog?.models ?? [], query, "Use workspace tester model");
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
      if (!response.ok) throw new Error(data.error || "Could not load testers.");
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
      details.querySelector("[data-tester-count-status]").textContent = error.message || "Could not load testers.";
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
    status.textContent = "Loading models\u2026";
    try {
      state2.catalog = await fetchModelCatalog(details.dataset.harness);
      showTesterModels(details);
      const { models } = state2.catalog;
      status.textContent = models.length ? `${models.length} models available.` : "No models found. Check the host settings and refresh.";
    } catch (error) {
      status.textContent = error.message || "Could not load models. Try again.";
    } finally {
      state2.loading = false;
      refresh2.disabled = false;
    }
  }
  function attachModels() {
    if (modelPanel) modelCatalog(modelPanel);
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
        details.querySelector("[data-tester-count-status]").textContent = state2.countError ? "Could not check the tester count. Refresh or reload before starting." : "Wait for the tester count before starting.";
      },
      true
    );
  }

  // plugin/src/ui/client/chat.js
  function scrollChatToLatest(history) {
    const bottom = () => history.scrollTop = history.scrollHeight;
    bottom();
    for (const image of history.querySelectorAll(".chat-turn:last-child [data-chat-content] img"))
      if (!image.complete) image.addEventListener("load", bottom, { once: true });
  }
  function attachChat() {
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
        status.textContent = query && !matches.length ? "No model matches this search." : "";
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
        status.textContent = "Loading models\u2026";
        try {
          const response = await fetch(
            `/settings/harness/models?harness=${encodeURIComponent(harness.value)}&scope=chat`
          );
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || "Could not load models.");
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
          status.textContent = error2.message || "Could not load models.";
        }
      }
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (sendingChat) return;
        sendingChat = true;
        submit.disabled = true;
        error.hidden = true;
        const fields = new URLSearchParams(new FormData(form));
        const send2 = () => {
          fields.set("csrf", csrf());
          return fetch(form.action, { method: "POST", body: fields });
        };
        try {
          let response = await send2();
          if (response.status === 403 && await renewToken()) response = await send2();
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
    if (region.querySelector(".sc-error")) return true;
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
      notice.className = "sc-notice is-warn";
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
  function keyed(root) {
    const map = /* @__PURE__ */ new Map();
    for (const element of root.querySelectorAll("[data-key]")) map.set(element.dataset.key, element);
    return map;
  }
  function markChanged(before, next) {
    const changed = [...keyed(next)].filter(
      ([key, element]) => !before.has(key) || normalize(before.get(key).outerHTML) !== normalize(element.outerHTML)
    ).map(([, element]) => element);
    const innermost = changed.filter(
      (element) => !changed.some((other) => other !== element && element.contains(other))
    );
    for (const element of innermost) {
      element.classList.add("changed");
      if (!reducedMotion.matches) setTimeout(() => element.classList.remove("changed"), 2e3);
    }
    return innermost.map((element) => element.dataset.announce).filter(Boolean);
  }
  function replaceRegion(region, fresh, previous) {
    const before = keyed(previous ?? region);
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
    const order = listRows().map(keyOf);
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
      return markChanged(before, next);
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
        if (Math.abs(shift) > 1) window.scrollBy(0, shift);
        place(kept, "list");
        if ((kept.dataset.ask ?? "") !== rowAsk) {
          state.gone = `The request of ${rowLabel} changed.`;
          tell(state.gone);
        }
      } else {
        const at = order.indexOf(rowKey);
        const next2 = [...order.slice(at + 1), ...order.slice(0, at).reverse()].map((key) => rows.find((row) => keyOf(row) === key)).find(Boolean);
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
      const owner = document.querySelector(`[data-key="${CSS.escape(focusedKey)}"]`);
      const target = owner?.matches("[data-row]") ? owner : owner?.querySelector("a, summary");
      target?.focus({ preventScroll: true });
    }
    const stop = !current("list") && listRows().find((row) => keyOf(row) === listStop);
    if (stop) stop.tabIndex = 0;
    if (actFocus) document.querySelector(`[data-actions] button[data-act="${CSS.escape(actFocus)}"]`)?.focus();
    if (detailMarked && next.matches("[data-drawer]")) {
      const sections2 = rowsAt("detail");
      mark(sections2.find((section) => section.dataset.label === detailLabel) ?? sections2[0], "detail");
    }
    const messages = markChanged(before, next);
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
      for (const element of document.querySelectorAll("[data-since]"))
        element.textContent = duration(Math.max(0, Date.now() - Date.parse(element.dataset.since)));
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
    link.setAttribute("role", "option");
    link.tabIndex = -1;
    const kind = document.createElement("span");
    kind.className = "f";
    kind.textContent = "ask";
    const title = document.createElement("span");
    title.className = "t";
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
        link.setAttribute("role", "option");
        link.tabIndex = -1;
        const kind = document.createElement("span");
        kind.className = "f";
        kind.textContent = entry.kind;
        const id = document.createElement("span");
        id.className = "k";
        id.textContent = entry.id;
        const title = document.createElement("span");
        title.className = "t";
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
    const send2 = () => fetch("/requests", {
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
      let response = await send2();
      if (response.status === 403 && await renewToken()) response = await send2();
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
        const owner = row?.getAttribute("aria-expanded") === "true" ? row : row && areaOf(row) || area;
        expand(owner, false);
        keepAreas();
        mark(owner, "nav");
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
    const typing = event.target.matches?.("input");
    const cancel = event.key === "Enter" && event.target.closest("[data-confirm-no]");
    if (cancel || event.key === "Escape" || event.key === "ArrowLeft" && !typing) {
      event.preventDefault();
      confirmDialog.close("no");
    } else if (event.key === "Enter" || event.key === "1" && !typing) {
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
  function firstField(form) {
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
    firstField(form).focus();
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
      (element) => element.getClientRects().length && (!element.closest("details:not([open])") || element.matches("summary"))
    );
    const kept = /* @__PURE__ */ new Map();
    for (const radio of stops.filter((element) => element.type === "radio")) {
      const group = radio.closest("fieldset");
      if (!kept.has(group) || radio.checked) kept.set(group, radio);
    }
    return stops.filter((element) => element.type !== "radio" || kept.get(element.closest("fieldset")) === element);
  }
  function actKey(event, dialog) {
    const target = event.target;
    const typing = target.matches?.('input[type="text"], input[type="search"], input:not([type]), textarea');
    const key = event.key;
    if (key === "Escape") {
      event.preventDefault();
      if (!typing) return dialog.close("no");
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
    if (typing) return;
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
    const field = named?.tagName ? named : [...named ?? []].find((element) => !element.disabled);
    message.dataset.refusal = "";
    if (!field) {
      form.querySelector("[data-act-error]").replaceChildren(message);
      return firstField(form).focus();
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
      const send2 = () => fetch(form.action, { method: "POST", body: new URLSearchParams(new FormData(form)) });
      const alertText = (message) => {
        const text = document.createElement("p");
        text.className = "sc-error";
        text.setAttribute("role", "alert");
        text.textContent = message;
        return text;
      };
      try {
        let response = await send2();
        if (response.status === 403 && await renewToken()) response = await send2();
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
      const before = list.querySelectorAll("ol.history > li").length;
      list.replaceWith(fragment);
      const entries = document.querySelectorAll("[data-history] ol.history > li");
      entries[before]?.querySelector("summary")?.focus();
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
    const list = menu.querySelector(".menu-list");
    if (!list) return;
    const edge = 8;
    const box = menu.getBoundingClientRect();
    const top = edge;
    const bottom = document.querySelector(".sc-bar").getBoundingClientRect().top - edge;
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
    if (event.target.closest?.(".menu-list")) return;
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

  // plugin/src/ui/client/theme.js
  function effectiveTheme() {
    const set = document.documentElement.dataset.theme;
    if (set) return set;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function applyTheme(form, theme) {
    document.documentElement.dataset.theme = theme;
    const button = form.querySelector('button[name="theme"]');
    button.value = theme === "dark" ? "light" : "dark";
    button.dataset.current = theme;
    for (const frame of document.querySelectorAll(".sc-evidence-frame")) {
      const url = new URL(frame.src);
      url.searchParams.set("theme", theme);
      frame.src = url.href;
    }
  }
  function attachTheme() {
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (!form.matches("[data-theme-form]")) return;
      event.preventDefault();
      const theme = effectiveTheme() === "dark" ? "light" : "dark";
      const data = new URLSearchParams(new FormData(form));
      data.set("theme", theme);
      fetch(form.action, { method: "POST", body: data, redirect: "manual" }).catch(() => {
      });
      applyTheme(form, theme);
    });
  }

  // plugin/src/ui/client/main.js
  replaceAddress();
  attachForms();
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
  var docked = new window.ResizeObserver(() => dockRoom());
  for (const element of document.querySelectorAll("[data-bulk], [data-say-strip]")) docked.observe(element);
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
