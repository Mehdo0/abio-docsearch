/* Abionic DocSearch — logique de l'interface. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const KIND_LABEL = {
  pdf: "PDF", word: "DOC", excel: "XLS", ppt: "PPT",
  image: "IMG", text: "TXT", other: "FILE",
};

const S = {
  boot: null,
  view: "search",
  query: "",
  type: "all",
  sort: "relevance",
  browse: "",      // dossier parcouru (contenu affiché)
  scope: "",       // recherche explicitement limitée à ce dossier
  mode: "idle",    // idle | browse | search
  results: [],
  folders: [],
  total: 0,
  pageSize: 200,
  selected: -1,
  previewItem: null,
  previewToken: 0,
  previewTimer: null,
  searchTimer: null,
  searchToken: 0,
  page: 1,
  pages: 1,
  pageToken: 0,
  zoom: 1,
  history: [],
  hIndex: -1,
  lastPush: 0,
  scanning: false,
  pollTimer: null,
  pollBusy: false,
  nextRun: null,
  cfg: { roots: [], exclude_dirs: [], exclude_exts: [], exclude_names: [], threads: 24, auto_scan: true, scan_interval_min: 30 },
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function fmtInt(n) {
  return new Intl.NumberFormat("fr-FR").format(Number(n) || 0);
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" })
    + " à " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.toggle("err", isError);
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

function highlight(text, query) {
  const raw = esc(text);
  const terms = (query || "").split(/[^\p{L}\p{N}\-]+/u).filter((t) => t.length > 1);
  if (!terms.length) return raw;
  const pattern = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return raw.replace(pattern, "<mark>$1</mark>");
}

function typeTile(kind) {
  const k = KIND_LABEL[kind] ? kind : "other";
  return `<div class="type-icon type-${k}">${KIND_LABEL[k]}</div>`;
}

/* Un chemin trop long est coupé au milieu : le début s'efface, la fin reste
   lisible (c'est elle qui dit où se trouve le document). */
function pathHtml(path) {
  const full = String(path || "");
  if (full.length <= 46) {
    return `<span class="p-full" title="${esc(full)}">${esc(full)}</span>`;
  }
  const segs = full.split(/[\\/]/);
  const sep = full.includes("\\") ? "\\" : "/";
  const tail = [];
  let size = 0;
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    tail.unshift(segs[i]);
    size += segs[i].length + 1;
    if (size >= 24 || tail.length >= 2) break;
  }
  const tailText = sep + tail.join(sep);
  const headText = full.slice(0, Math.max(0, full.length - tailText.length));
  return `<span class="p-head" title="${esc(full)}">${esc(headText)}</span>`
    + `<span class="p-tail">${esc(tailText)}</span>`;
}

/* ------------------------------------------------------------------ init */

async function init() {
  wire();
  try {
    S.boot = await Bridge.call("bootstrap");
  } catch (err) {
    toast("Impossible de charger l'application : " + err.message, true);
    return;
  }
  S.cfg = S.boot.config || S.cfg;
  S.cfg.roots = S.cfg.roots || [];
  S.cfg.exclude_exts = S.cfg.exclude_exts || [];
  S.cfg.exclude_names = S.cfg.exclude_names || [];
  renderChip();
  renderHead();
  renderRecent();
  showEmpty(true, "search");
  renderRoots();
  fillSettings();
  renderIndex();
  renderAbout();
  renderData();
  renderScope();
  renderMore();
  updateHistoryButtons();
  pollScan();
  S.pollTimer = setInterval(pollScan, 1500);

  if (!S.boot.stats.files) {
    nav("index");
  } else {
    $("#q").focus();
  }
}

function wire() {
  $$("[data-nav]").forEach((el) => {
    el.addEventListener("click", (event) => {
      event.preventDefault();
      nav(el.dataset.nav);
    });
  });

  const input = $("#q");
  input.addEventListener("input", () => {
    S.query = input.value.trim();
    clearTimeout(S.searchTimer);
    S.searchTimer = setTimeout(() => runSearch({ coalesce: true }), 130);
  });
  input.addEventListener("keydown", (event) => {
    // Entrée valide la recherche. Elle n'ouvre jamais un document :
    // ouvrir reste un geste de souris (double-clic ou bouton Ouvrir).
    if (event.key === "Enter") {
      event.preventDefault();
      runSearch();
    }
  });
  $("#btnSearch").addEventListener("click", () => { runSearch(); input.focus(); });

  $("#typeChips").addEventListener("click", (event) => {
    const chip = event.target.closest(".chip");
    if (!chip) return;
    $$("#typeChips .chip").forEach((c) => c.classList.toggle("active", c === chip));
    S.type = chip.dataset.type;
    runSearch();
  });
  $("#sort").addEventListener("change", () => { S.sort = $("#sort").value; runSearch(); });

  $("#results").addEventListener("click", (event) => {
    const folder = event.target.closest(".folder-row");
    if (folder) {
      const action = event.target.closest("[data-act]");
      if (action && action.dataset.act === "open") {
        Bridge.call("open_folder", folder.dataset.path).then((r) => {
          if (!r.ok) toast(r.error || "Dossier introuvable", true);
        });
        return;
      }
      if (action && action.dataset.act === "scope") {
        scopeTo(folder.dataset.path);
        return;
      }
      enterFolder(folder.dataset.path);
      return;
    }
    const row = event.target.closest(".result");
    if (row) select(Number(row.dataset.i), false, false, 0);
  });
  $("#results").addEventListener("dblclick", (event) => {
    const row = event.target.closest(".result");
    if (row) openItem(S.results[Number(row.dataset.i)]);
  });
  $("#results").addEventListener("mouseover", (event) => {
    const row = event.target.closest(".result");
    const index = row ? Number(row.dataset.i) : -1;
    if (row && index !== S.selected) select(index, false, true);
  });
  $("#recentList").addEventListener("click", (event) => {
    const row = event.target.closest(".recent-item");
    if (!row) return;
    const item = S.boot.recent[Number(row.dataset.i)];
    if (item) {
      S.previewItem = null;
      $("#previewBody").dataset.path = "";
      previewFor(item);
    }
  });

  document.addEventListener("keydown", onKey);

  // historique, dossier, pagination
  $("#btnBack").addEventListener("click", () => goHistory(-1));
  $("#btnForward").addEventListener("click", () => goHistory(1));
  $("#crumbs").addEventListener("click", (event) => {
    const crumb = event.target.closest("[data-path]");
    if (crumb) enterFolder(crumb.dataset.path);
  });
  $("#scopeActions").addEventListener("click", (event) => {
    const button = event.target.closest("[data-act]");
    if (!button) return;
    if (button.dataset.act === "clear") clearScope();
    if (button.dataset.act === "scope-here") scopeTo(S.browse);
  });
  $("#resultsHead").addEventListener("click", (event) => {
    if (event.target.closest("[data-act='scope-here']")) scopeTo(S.browse);
  });
  $("#btnMore").addEventListener("click", () => runSearch({ append: true, push: false }));
  $("#pagePrev").addEventListener("click", () => goPage(S.page - 1));
  $("#pageNext").addEventListener("click", () => goPage(S.page + 1));
  $("#zoomOut").addEventListener("click", () => setZoom(S.zoom - 0.25));
  $("#zoomIn").addEventListener("click", () => setZoom(S.zoom + 0.25));
  $("#zoomVal").addEventListener("click", () => setZoom(1));
  $("#btnRetryOffice").addEventListener("click", retryOffice);
  $("#previewBody").addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(S.zoom + (event.deltaY < 0 ? 0.25 : -0.25));
  }, { passive: false });
  document.addEventListener("auxclick", (event) => {
    if (event.button === 3) { event.preventDefault(); goHistory(-1); }
    if (event.button === 4) { event.preventDefault(); goHistory(1); }
  });

  // index
  $("#btnAddRoot").addEventListener("click", addRoot);
  $("#btnScan").addEventListener("click", startScan);
  $("#btnFullScan").addEventListener("click", () => startScan(true));
  $("#btnCancelScan").addEventListener("click", cancelScan);
  $("#btnGoSearch").addEventListener("click", () => nav("search"));
  $("#btnStepSearch").addEventListener("click", () => nav("search"));
  $("#btnOpenData").addEventListener("click", async () => {
    const r = await Bridge.call("open_data_dir");
    if (!r.ok) toast(r.error || "Impossible d'ouvrir le dossier", true);
  });
  $("#btnCopyData").addEventListener("click", async () => {
    const path = S.boot?.data?.path || S.boot?.data_dir;
    if (!path) return;
    const r = await Bridge.call("copy_path", path);
    toast(r.ok ? "Chemin copié" : "Copie impossible", !r.ok);
  });
  $("#btnDiag").addEventListener("click", async () => {
    const r = await Bridge.call("copy_diagnostic");
    toast(r.ok ? "Diagnostic copié : collez-le dans un message"
               : "Copie impossible", !r.ok);
  });
  $("#btnScanLog").addEventListener("click", async () => {
    const r = await Bridge.call("open_scan_log");
    if (!r.ok) toast(r.error || "Journal indisponible", true);
  });
  $("#btnPickData").addEventListener("click", async () => {
    const r = await Bridge.call("choose_data_dir");
    if (r.cancelled) return;
    if (!r.ok) { toast(r.error || "Dossier non valide", true); return; }
    await refreshBoot();
    toast(`Bibliothèque reprise : ${fmtInt(r.stats?.files || 0)} fichiers`);
  });
  $("#btnClearCache").addEventListener("click", async () => {
    const r = await Bridge.call("clear_cache");
    toast(r.ok ? `Cache vidé (${r.freed})` : "Échec du nettoyage", !r.ok);
    refreshCache();
  });
  $("#roots").addEventListener("click", (event) => {
    const btn = event.target.closest(".root-del");
    if (!btn) return;
    S.cfg.roots.splice(Number(btn.dataset.i), 1);
    persistConfig();
    renderRoots();
    renderIndex();
  });
  $("#threads").addEventListener("change", () => {
    S.cfg.threads = Math.max(1, Math.min(64, Number($("#threads").value) || 24));
    persistConfig();
  });
  $("#autoScan").addEventListener("change", () => {
    S.cfg.auto_scan = $("#autoScan").checked;
    persistConfig();
    renderAuto();
  });
  $("#scanInterval").addEventListener("change", () => {
    S.cfg.scan_interval_min = Number($("#scanInterval").value) || 30;
    persistConfig();
    renderAuto();
  });
  $("#excludes").addEventListener("change", () => {
    S.cfg.exclude_dirs = $("#excludes").value.split(",").map((s) => s.trim()).filter(Boolean);
    persistConfig();
  });
  $("#excludeExts").addEventListener("change", () => {
    S.cfg.exclude_exts = $("#excludeExts").value.split(",").map((s) => s.trim()).filter(Boolean);
    persistConfig();
    updateAdvancedSummary();
  });
  $("#excludeNames").addEventListener("change", () => {
    S.cfg.exclude_names = $("#excludeNames").value.split(",").map((s) => s.trim()).filter(Boolean);
    persistConfig();
    updateAdvancedSummary();
  });
}

/* ------------------------------------------------------------------- nav */

function nav(name) {
  S.view = name;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.nav === name));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  if (name === "index") {
    renderIndex();
    refreshCache();
  }
  if (name === "search") {
    setTimeout(() => $("#q").focus(), 40);
  }
}

function renderChip() {
  const chip = $("#indexChip");
  const stats = S.boot?.stats || { files: 0 };
  chip.classList.remove("stale", "empty");
  if (!stats.files) {
    chip.classList.add("empty");
    $("#indexChipText").textContent = "Aucun index";
  } else {
    $("#indexChipText").textContent = `${fmtInt(stats.files)} documents`;
    if (stats.last_scan) {
      const age = (Date.now() - new Date(stats.last_scan).getTime()) / 86400000;
      if (age > 7) chip.classList.add("stale");
    }
  }
}

/* --------------------------------------------------------------- recherche */

function renderHead(data) {
  const head = $("#resultsHead");
  if (!data || S.mode === "idle") {
    head.innerHTML = "";
    return;
  }
  const shown = S.results.length;
  const total = S.total || shown;
  const here = S.scope || S.browse;
  const name = folderName(here);
  let html = "";
  if (S.mode === "browse") {
    html = `<strong>Contenu de</strong> ${esc(name)}`;
    if (total) html += `<span class="dot"></span>${fmtInt(total)} document${total > 1 ? "s" : ""}`;
    if (S.folders.length) {
      html += `<span class="dot"></span><strong>${fmtInt(S.folders.length)}</strong> dossier${S.folders.length > 1 ? "s" : ""}`;
    }
  } else {
    const label = S.query ? "résultat" : "document";
    html = `<strong>${fmtInt(total)}</strong> ${label}${total > 1 ? "s" : ""}`;
    html += S.scope
      ? ` dans <strong>${esc(name)}</strong>`
      : ` <span class="scope-all">dans tout le partage</span>`;
    if (total > shown) html += `<span class="dot"></span>${fmtInt(shown)} affichés`;
    if (S.folders.length) {
      html += `<span class="dot"></span><strong>${fmtInt(S.folders.length)}</strong> dossier${S.folders.length > 1 ? "s" : ""}`;
    }
    if (S.browse && !S.scope) {
      html += `<button class="head-action" data-act="scope-here" title="Limiter la recherche au dossier ${esc(name)}">Chercher dans « ${esc(name)} »</button>`;
    }
  }
  html += `<span class="dot"></span>${String(data.ms ?? 0).replace(".", ",")} ms`;
  const sortLabel = S.mode === "browse" && S.sort === "relevance"
    ? "date"
    : $("#sort").selectedOptions[0].textContent.toLowerCase();
  html += `<span class="spacer"></span><span class="index-summary">trié par ${esc(sortLabel)}</span>`;
  head.innerHTML = html;
}

/* -------------------------------------------------------------- historique */

function currentState() {
  return { q: S.query, type: S.type, sort: S.sort, browse: S.browse, scope: S.scope };
}

function sameState(a, b) {
  return !!a && !!b && a.q === b.q && a.type === b.type
    && a.sort === b.sort && a.browse === b.browse && a.scope === b.scope;
}

function pushHistory(coalesce = false) {
  const state = currentState();
  const top = S.history[S.hIndex];
  if (sameState(top, state)) return;
  const now = Date.now();
  // Une frappe continue met à jour la même entrée : le retour ramène au
  // début de la recherche, pas à chaque lettre.
  const replace = coalesce && top && S.hIndex === S.history.length - 1
    && now - S.lastPush < 1400;
  if (replace) {
    S.history[S.hIndex] = state;
  } else {
    S.history = S.history.slice(0, S.hIndex + 1);
    S.history.push(state);
    if (S.history.length > 40) S.history.shift();
    S.hIndex = S.history.length - 1;
  }
  S.lastPush = now;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  $("#btnBack").disabled = S.hIndex <= 0;
  $("#btnForward").disabled = S.hIndex >= S.history.length - 1;
}

async function goHistory(delta) {
  const target = S.hIndex + delta;
  if (target < 0 || target >= S.history.length) return;
  const state = S.history[target];
  S.hIndex = target;
  S.lastPush = 0;
  S.query = state.q;
  S.type = state.type;
  S.sort = state.sort;
  S.browse = state.browse || "";
  S.scope = state.scope || "";
  $("#q").value = state.q;
  $("#sort").value = state.sort;
  $$("#typeChips .chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.type === state.type);
  });
  renderScope();
  updateHistoryButtons();
  await runSearch({ push: false });
  $("#q").focus();
}

/* -------------------------------------------------------- dossier parcouru */

function baseName(path) {
  const clean = String(path || "").replace(/[\\/]+$/, "");
  return clean.split(/[\\/]/).pop() || clean;
}

function folderName(path) {
  return path ? baseName(path) : "tout le partage";
}

function parentPath(path) {
  const clean = String(path || "").replace(/[\\/]+$/, "");
  const cut = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  return cut > 2 ? clean.slice(0, cut) : "";
}

function crumbTrail(path) {
  const trail = [];
  let current = String(path || "").replace(/[\\/]+$/, "");
  while (current) {
    trail.unshift(current);
    const cut = Math.max(current.lastIndexOf("\\"), current.lastIndexOf("/"));
    if (cut <= 2) break;
    current = current.slice(0, cut);
  }
  return trail;
}

function renderScope() {
  const bar = $("#scopeBar");
  const here = S.scope || S.browse;
  bar.hidden = !here;
  if (!here) return;

  const trail = crumbTrail(here);
  const crumbs = trail.map((path, index) => {
    const last = index === trail.length - 1;
    const label = index === 0 ? path : baseName(path);
    return `<span class="crumb-sep">›</span>`
      + (last
        ? `<span class="crumb here" title="${esc(path)}">${esc(label)}</span>`
        : `<button class="crumb" data-path="${esc(path)}" title="${esc(path)}">${esc(label)}</button>`);
  }).join("");

  const scoped = !!S.scope;
  $("#crumbs").innerHTML =
    `<span class="scope-label">${scoped ? "Recherche dans" : "Vous êtes dans"}</span>`
    + `<button class="crumb" data-path="" title="Revenir à tout le partage">Tout le partage</button>`
    + crumbs;

  let actions = "";
  if (scoped) {
    actions = `<span class="scope-badge"><svg><use href="#i-search"/></svg>Limitée à <strong>${esc(baseName(S.scope))}</strong>`
      + `<button class="scope-clear" data-act="clear" title="Chercher dans tout le partage">×</button></span>`;
  } else if (S.mode === "search") {
    actions = `<span class="scope-note">Recherche sur tout le partage</span>`;
  }
  $("#scopeActions").innerHTML = actions;
}

function renderMore() {
  const button = $("#btnMore");
  const remaining = (S.total || 0) - S.results.length;
  button.hidden = remaining <= 0 || S.results.length === 0;
  if (!button.hidden) {
    button.textContent = `Afficher les ${fmtInt(Math.min(S.pageSize, remaining))} suivants`;
  }
}

function setQuery(value) {
  S.query = value;
  $("#q").value = value;
  clearTimeout(S.searchTimer);
}

function enterFolder(path) {
  S.browse = path || "";
  S.scope = "";
  setQuery("");
  renderScope();
  runSearch({ push: true });
  $("#q").focus();
}

function scopeTo(path) {
  if (!path) return;
  S.scope = path;
  S.browse = path;
  renderScope();
  runSearch({ push: true });
}

function clearScope() {
  if (!S.scope) return;
  S.scope = "";
  setQuery("");
  renderScope();
  runSearch({ push: true });
  $("#q").focus();
}

async function runSearch(opts = {}) {
  const { push = true, coalesce = false, append = false } = opts;
  const token = ++S.searchToken;
  const searching = S.query.length >= 2 || S.type !== "all";
  const scoped = !!S.scope;
  S.mode = searching || scoped ? "search" : (S.browse ? "browse" : "idle");

  if (S.mode === "idle") {
    S.results = [];
    S.folders = [];
    S.total = 0;
    S.selected = -1;
    $("#results").innerHTML = "";
    renderHead();
    renderMore();
    renderScope();
    showEmpty(true, "search");
    return;
  }
  if (push) pushHistory(coalesce);

  const offset = append ? S.results.length : 0;
  const groups = S.type === "all" ? [] : [S.type];
  let data;
  if (S.mode === "browse") {
    // Parcours : le contenu direct du dossier, et lui seul.
    data = await Bridge.call("search", "", groups, S.sort, S.pageSize, null, offset, S.browse);
  } else {
    // Recherche : tout le partage, sauf limitation explicite à un dossier.
    data = await Bridge.call("search", S.query, groups, S.sort, S.pageSize, S.scope || null, offset);
  }
  if (token !== S.searchToken) return;
  if (data.error) {
    toast("Recherche impossible : " + data.error, true);
    return;
  }

  const files = data.files || [];
  S.results = append ? S.results.concat(files) : files;
  S.folders = data.folders || [];
  S.total = Number(data.total || 0);
  if (!append) S.selected = -1;

  renderResults();
  renderHead(data);
  renderScope();
  renderMore();
  if (!append && files.length) select(0, false, false, 320);
}

function renderResults() {
  const box = $("#results");
  let html = "";

  if (S.folders.length) {
    html += `<div class="section-label">Dossiers</div>`;
    S.folders.forEach((folder) => {
      const scopeButton = S.mode === "search" && S.query
        ? `<button class="mini-btn" data-act="scope" title="Limiter la recherche à ce dossier">
             <svg><use href="#i-search"/></svg><span>Chercher ici</span>
           </button>`
        : "";
      html += `
        <div class="folder-row" data-path="${esc(folder.path)}" data-name="${esc(folder.name)}">
          <div class="type-icon type-folder"><svg><use href="#i-folder"/></svg></div>
          <div class="folder-text">
            <div class="folder-name">${highlight(folder.name, S.query)}</div>
            <div class="folder-path">${pathHtml(folder.path)}</div>
          </div>
          <div class="folder-actions">
            ${scopeButton}
            <button class="mini-btn icon" data-act="open" title="Ouvrir dans l'explorateur">
              <svg><use href="#i-external"/></svg>
            </button>
          </div>
        </div>`;
    });
    if (S.results.length) html += `<div class="section-label">Documents</div>`;
  }

  S.results.forEach((item, index) => {
    html += `
      <div class="result" data-i="${index}">
        ${typeTile(item.kind)}
        <div class="result-text">
          <div class="result-name">${highlight(item.name, S.query)}</div>
          <div class="result-path">${pathHtml(item.folder)}</div>
        </div>
        <div class="result-meta">
          <div class="size">${esc(item.size_human)}</div>
          <div class="date">${esc(item.date)}</div>
        </div>
      </div>`;
  });

  box.innerHTML = html;
  showEmpty(S.results.length === 0 && S.folders.length === 0, "noresult");
}

function showEmpty(show, mode = "search") {
  const el = $("#emptyState");
  el.classList.toggle("show", show);
  if (!show) return;
  if (mode === "noresult") {
    if (S.mode === "browse") {
      $("#emptyTitle").textContent = "Ce dossier est vide";
      $("#emptyText").innerHTML = "Remontez d'un dossier avec le fil d'Ariane ci-dessus,<br>ou lancez une recherche sur tout le partage.";
    } else {
      const where = S.scope ? ` dans ${folderName(S.scope)}` : "";
      $("#emptyTitle").textContent = S.query
        ? `Rien pour « ${S.query} »${where}`
        : (S.scope ? "Rien dans ce dossier" : "Rien dans cette catégorie");
      $("#emptyText").innerHTML = S.scope
        ? "Retirez la limitation avec la croix au-dessus,<br>ou changez de mot."
        : "Essayez un mot plus court, un nom de dossier,<br>ou retirez le filtre de type.";
    }
    $("#recentBlock").hidden = true;
  } else {
    $("#emptyTitle").textContent = "Cherchez dans tout le partage";
    $("#emptyText").innerHTML = "Tapez quelques lettres pour retrouver un document.<br>Les résultats restent dans l'application.";
    $("#recentBlock").hidden = !(S.boot?.recent?.length > 0);
  }
}

function renderRecent() {
  const list = $("#recentList");
  const recent = S.boot?.recent || [];
  if (!recent.length) {
    $("#recentBlock").hidden = true;
    return;
  }
  list.innerHTML = recent.map((item, index) => `
    <button class="recent-item" data-i="${index}">
      ${typeTile(item.kind)}
      <span class="name">${esc(item.name)}</span>
      <span class="date">${esc(item.date)}</span>
    </button>`).join("");
  $("#recentBlock").hidden = false;
}

function select(index, openPreview = false, fromHover = false, delay = null) {
  if (index < 0 || index >= S.results.length) return;
  S.selected = index;
  $$("#results .result").forEach((row) => {
    const active = Number(row.dataset.i) === index;
    row.classList.toggle("active", active);
    if (active && !fromHover) row.scrollIntoView({ block: "nearest" });
  });
  const item = S.results[index];
  // Les informations et les boutons apparaissent dès la sélection,
  // avant même le début du rendu de l'aperçu.
  if (S.previewItem?.path !== item.path) {
    renderPreviewDoc(item);
    renderActions(item);
    renderSkeleton();
    $("#previewFlag").textContent = "préparation…";
  }
  const wait = delay === null ? (fromHover ? 130 : 0) : delay;
  clearTimeout(S.previewTimer);
  S.previewTimer = setTimeout(() => previewFor(item), wait);
}

/* ---------------------------------------------------------------- aperçu */

function previewFacts(item) {
  return `<div class="preview-facts">
      <span class="fact">${esc(item.size_human)}</span>
      ${item.date ? `<span class="fact">${esc(item.date)}</span>` : ""}
    </div>`;
}

function renderPreviewDoc(item) {
  $("#previewDoc").innerHTML = `
    <div class="preview-name">${esc(item.name)}</div>
    <div class="preview-sub">${pathHtml(item.folder)}</div>
    ${previewFacts(item)}`;
}

function renderActions(item) {
  const actions = $("#previewActions");
  actions.innerHTML = `
    <button class="btn primary small" id="pOpen"><svg><use href="#i-external"/></svg> Ouvrir</button>
    <button class="btn ghost small" id="pReveal"><svg><use href="#i-folder"/></svg> Dossier</button>
    <button class="btn ghost small icon-btn" id="pCopy" title="Copier le chemin"><svg><use href="#i-copy"/></svg></button>`;
  $("#pOpen").addEventListener("click", () => openItem(item));
  $("#pReveal").addEventListener("click", async () => {
    const r = await Bridge.call("reveal", item.path);
    if (!r.ok) toast(r.error || "Dossier introuvable", true);
  });
  $("#pCopy").addEventListener("click", async () => {
    const r = await Bridge.call("copy_path", item.path);
    toast(r.ok ? "Chemin copié" : "Copie impossible", !r.ok);
  });
}

function renderSkeleton() {
  $("#previewBody").innerHTML = `
    <div class="preview-loading">
      <div class="skel skel-page"></div>
      <div class="skel skel-line"></div>
      <div class="skel skel-line short"></div>
    </div>`;
  updatePreviewTools(null);
  updateOfficeWarn(null);
}


/* ------------------------------------------------ Word sans passer par Office */

/* Word : la page est reconstruite dans la fenêtre à partir du fichier.
   Titres, listes, tableaux, images et mise en forme sont conservés ;
   rien à installer, aucune conversion à attendre. */
const DOCX_EXTS = new Set([".docx", ".docm"]);
const DOCX_HTML_MAX = 500000;
const DOCX_STYLE_MAP = [
  "p[style-name='Titre 1'] => h1:fresh",
  "p[style-name='Titre 2'] => h2:fresh",
  "p[style-name='Titre 3'] => h3:fresh",
  "p[style-name='Titre 4'] => h4:fresh",
  "p[style-name='Titre'] => h1:fresh",
  "p[style-name='Titre du document'] => h1:fresh",
  "p[style-name='Sous-titre'] => p.subtitle",
  "p[style-name='Légende'] => p.caption",
];
const docxCache = new Map();

function base64ToBytes(b64) {
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/* Le HTML vient du document : on retire ce qui pourrait s'exécuter. */
function sanitizeDocxHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/href\s*=\s*"(?:javascript|data):[^"]*"/gi, 'href="#"');
}

function clipDocxHtml(html) {
  if (html.length <= DOCX_HTML_MAX) return { html, cut: false };
  const pivot = html.lastIndexOf("</p>", DOCX_HTML_MAX);
  return { html: html.slice(0, pivot > 0 ? pivot + 4 : DOCX_HTML_MAX), cut: true };
}

function paintDocx(entry, item, fromCache = false) {
  const body = $("#previewBody");
  body.dataset.path = item.path;
  body.dataset.failed = "";
  body.innerHTML = `
    <div class="paper docx-paper">
      <div class="docx-body">${entry.html}</div>
      ${entry.cut ? `<div class="docx-cut">Aperçu limité au début du document — le bouton Ouvrir montre la suite.</div>` : ""}
    </div>`;
  $("#previewFlag").textContent = fromCache ? "document · déjà ouvert" : `document · ${entry.ms} ms`;
  updatePreviewTools({ kind: "docx" });
  updateOfficeWarn(null);
  applyZoom();
}

async function renderDocx(item, token) {
  if (!window.mammoth) return false;
  const cached = docxCache.get(item.path);
  if (cached) {
    paintDocx(cached, item, true);
    return true;
  }
  if (token !== S.previewToken) return false;
  $("#previewFlag").innerHTML = "texte immédiat · mise en page en cours…";
  const started = performance.now();
  let payload;
  try {
    payload = await Bridge.call("docx_bytes", item.path);
  } catch (err) {
    payload = { ok: false };
  }
  if (token !== S.previewToken) return false;
  if (!payload || !payload.ok) {
    $("#previewFlag").textContent = payload?.too_big ? "aperçu texte (document lourd)" : "aperçu texte";
    return false;
  }
  try {
    const result = await window.mammoth.convertToHtml(
      { arrayBuffer: base64ToBytes(payload.data).buffer },
      { styleMap: DOCX_STYLE_MAP, includeDefaultStyleMap: true }
    );
    if (token !== S.previewToken) return false;
    const clipped = clipDocxHtml(sanitizeDocxHtml(result.value));
    const entry = { html: clipped.html, cut: clipped.cut, ms: Math.round(performance.now() - started) };
    docxCache.set(item.path, entry);
    if (docxCache.size > 6) docxCache.delete(docxCache.keys().next().value);
    paintDocx(entry, item);
    return true;
  } catch (err) {
    if (token === S.previewToken) $("#previewFlag").textContent = "aperçu texte";
    return false;
  }
}

async function previewFor(item) {
  if (!item) return;
  const body = $("#previewBody");
  if (S.previewItem?.path === item.path && body.dataset.path === item.path && !body.dataset.failed) {
    return;
  }
  S.previewItem = item;
  const token = ++S.previewToken;

  // Les infos et les boutons sont affichés avant tout rendu.
  renderPreviewDoc(item);
  renderActions(item);
  body.dataset.path = item.path;
  body.dataset.failed = "";
  renderSkeleton();
  $("#previewFlag").textContent = "préparation…";

  let fast;
  try {
    fast = await Bridge.call("preview_fast", item.path);
  } catch (err) {
    fast = { ok: false, error: err.message };
  }
  if (token !== S.previewToken) return;

  const isDocx = DOCX_EXTS.has(String(item.ext || "").toLowerCase());
  if (!fast || !fast.ok) {
    if (isDocx && await renderDocx(item, token)) return;
    let full;
    try {
      full = await Bridge.call("preview", item.path, "full");
    } catch (err) {
      full = { ok: false, error: err.message };
    }
    if (token !== S.previewToken) return;
    if (full && full.ok) renderPreviewBody(full, item, "full");
    else renderPreviewError(full);
    return;
  }

  renderPreviewBody(fast, item, "fast");

  if (isDocx) {
    // Word : mise en page immédiate dans la fenêtre, sans dépendre d'Office.
    await renderDocx(item, token);
    return;
  }

  // Excel / PowerPoint : le texte arrive tout de suite, la vraie page suit.
  const isOffice = ["excel", "ppt"].includes(item.kind);
  if (fast.kind === "text" && isOffice && S.boot?.office) {
    $("#previewFlag").innerHTML = `texte immédiat · page réelle en cours…`;
    let full;
    try {
      full = await Bridge.call("preview", item.path, "full");
    } catch (err) {
      full = null;
    }
    if (token !== S.previewToken) return;
    if (full && full.ok) renderPreviewBody(full, item, "full");
    else $("#previewFlag").textContent = "aperçu texte";
  }
}

function renderPreviewBody(result, item) {
  const body = $("#previewBody");
  body.dataset.path = item.path;

  if (result.kind === "image") {
    body.innerHTML = `
      <div class="paper-frame">
        <img class="paper-img" alt="Page ${result.page || 1} de ${esc(item.name)}"
             src="data:image/jpeg;base64,${result.data}">
      </div>`;
    const src = result.source === "pdf" ? "PDF" : result.source === "image" ? "Image" : "Office";
    $("#previewFlag").innerHTML = `${result.cached ? '<span class="spark">●</span> ' : ""}page ${result.page || 1} · ${src} · ${result.ms} ms`;
    updatePreviewTools(result);
    updateOfficeWarn(result);
    return;
  }

  const table = (result.table || []).length
    ? `<table class="paper-table">${result.table.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</table>`
    : "";
  const text = result.text ? `<p class="paper-text">${esc(result.text)}</p>` : "";
  body.innerHTML = `
    <div class="paper-frame">
      <div class="paper">
        <div class="paper-title">${esc(result.title || item.name)}</div>
        <div class="paper-rule"></div>
        ${text}${table}
        ${result.note ? `<div class="paper-note">${esc(result.note)}</div>` : ""}
        <div class="paper-sheetmeta"><span>Abionic · DocSearch</span><span>Page 1</span></div>
      </div>
    </div>`;
  $("#previewFlag").textContent = result.note ? "aperçu texte" : `texte · ${result.ms} ms`;
  updatePreviewTools(null);
  updateOfficeWarn(result);
}

/* --------------------------------------------------- pages, zoom, reprise */

const ZOOMS = [0.75, 1, 1.25, 1.5, 2];

function updatePreviewTools(result) {
  const tools = $("#previewTools");
  const kind = result && result.kind;
  if (kind !== "image" && kind !== "docx") {
    tools.hidden = true;
    return;
  }
  tools.hidden = false;
  // Un document Word mis en page n'a pas de pages à feuilleter ici : seule
  // la taille s'ajuste.
  $(".pager").hidden = kind !== "image";
  S.page = Number(result.page || 1);
  S.pages = Number(result.pages || 1);
  $("#pageNow").textContent = S.page;
  $("#pageTotal").textContent = S.pages;
  $("#pagePrev").disabled = S.page <= 1;
  $("#pageNext").disabled = S.page >= S.pages;
  $("#zoomVal").textContent = `${Math.round(S.zoom * 100)} %`;
  applyZoom();
}

function applyZoom() {
  const docx = document.querySelector("#previewBody .docx-body");
  if (docx) {
    docx.style.zoom = String(S.zoom);
    docx.style.width = S.zoom === 1 ? "" : `${Math.round(100 / S.zoom)}%`;
    return;
  }
  const img = document.querySelector("#previewBody .paper-img");
  if (!img) return;
  if (S.zoom === 1) {
    img.style.width = "";
    img.style.maxWidth = "";
    img.style.maxHeight = "";
    return;
  }
  img.style.width = `${Math.round(S.zoom * 100)}%`;
  img.style.maxWidth = "none";
  img.style.maxHeight = "none";
}

function updateOfficeWarn(result) {
  const box = $("#officeWarn");
  if (result && result.office_failed) {
    box.hidden = false;
    $("#officeWarnText").textContent = result.note
      || `${result.office_app || "Office"} n'a pas répondu. Aperçu texte affiché.`;
  } else {
    box.hidden = true;
  }
}

async function goPage(page) {
  const item = S.previewItem;
  if (!item) return;
  const target = Math.max(1, Math.min(S.pages, Number(page) || 1));
  if (target === S.page) return;
  const token = ++S.pageToken;
  $("#previewFlag").textContent = `page ${target}…`;
  const result = await Bridge.call("preview_page", item.path, target, S.zoom);
  if (token !== S.pageToken) return;
  if (!result.ok) {
    toast(result.error || "Page indisponible", true);
    $("#pageNow").textContent = S.page;
    return;
  }
  renderPreviewBody(result, item);
}

let _zoomTimer = 0;

function setZoom(value) {
  const next = ZOOMS.reduce(
    (best, candidate) => (Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best),
    1
  );
  if (next === S.zoom) return;
  S.zoom = next;
  $("#zoomVal").textContent = `${Math.round(S.zoom * 100)} %`;
  applyZoom();
  clearTimeout(_zoomTimer);
  _zoomTimer = setTimeout(async () => {
    const item = S.previewItem;
    if (!item) return;
    // Le document Word est du texte dans la fenêtre : le zoom est déjà appliqué.
    if (document.querySelector("#previewBody .docx-paper")) return;
    const token = ++S.pageToken;
    const result = await Bridge.call("preview_page", item.path, S.page, S.zoom);
    if (token !== S.pageToken || !result.ok) return;
    renderPreviewBody(result, item);
  }, 180);
}

function renderPreviewError(result) {
  const body = $("#previewBody");
  body.dataset.failed = "1";
  body.innerHTML = `
    <div class="preview-error">
      <svg><use href="#i-doc"/></svg>
      <div>${esc(result?.error || "Aperçu indisponible pour ce document.")}</div>
      <div style="margin-top:6px;font-size:10.5px">Vous pouvez quand même l'ouvrir avec le bouton ci-dessous.</div>
    </div>`;
  $("#previewFlag").textContent = "";
  updatePreviewTools(null);
  updateOfficeWarn(null);
}

async function openItem(item) {
  if (!item) return;
  const r = await Bridge.call("open_file", item.path);
  if (!r.ok) toast(r.error || "Impossible d'ouvrir le document", true);
  else if (r.note) toast(r.note);
}

async function retryOffice() {
  const item = S.previewItem;
  if (!item) return;
  const result = await Bridge.call("retry_office");
  if (!result.ok) {
    toast("Impossible de réessayer", true);
    return;
  }
  const body = $("#previewBody");
  body.dataset.path = "";
  body.dataset.failed = "";
  S.previewItem = null;
  toast(result.office ? "Nouvelle tentative…" : "Office reste indisponible");
  await previewFor(item);
}

/* ------------------------------------------------------------------ index */

function renderIndex() {
  if (!S.boot) return;
  const stats = S.boot.stats;

  $("#statLine").innerHTML = [
    `<span class="mini-stat"><strong>${fmtInt(stats.files)}</strong> documents</span>`,
    `<span class="mini-stat"><strong>${fmtInt(stats.dirs)}</strong> dossiers</span>`,
    `<span class="mini-stat"><strong>${esc(stats.size_human || "0 o")}</strong></span>`,
    `<span class="mini-stat">${stats.last_scan ? "analysé le " + esc(fmtDate(stats.last_scan).split(" à ")[0]) : "jamais analysé"}</span>`,
  ].join("");

  const step = $("#nextStep");
  const text = $("#nextStepText");
  step.classList.remove("warn", "ready");
  if (stats.files) {
    step.classList.add("ready");
    text.innerHTML = "<strong>Votre index est prêt.</strong> Ouvrez l'onglet « Rechercher » et tapez le nom d'un document.";
  } else if (!S.cfg.roots.length) {
    step.classList.add("warn");
    text.innerHTML = "<strong>Commencez ici :</strong> cliquez sur « Ajouter un dossier » pour choisir l'endroit où se trouvent vos documents.";
  } else {
    step.classList.add("ready");
    text.innerHTML = "<strong>Tout est prêt.</strong> Cliquez sur « Analyser maintenant » : l'opération ne modifie rien et prend quelques secondes.";
  }

  const hasRoots = S.cfg.roots.length > 0;
  $("#btnScan").disabled = !hasRoots;
  const count = S.cfg.roots.length;
  $("#scanHint").textContent = hasRoots
    ? (count === 1 ? "1 dossier prêt. L'analyse ne modifie rien."
                   : `${fmtInt(count)} dossiers prêts. L'analyse ne modifie rien.`)
    : "Ajoutez d'abord un dossier à l'étape 1.";
  updateAdvancedSummary();
  renderAuto();
  renderDataAlert();
}

function renderAuto() {
  const on = S.cfg.auto_scan !== false;
  const mins = Number(S.cfg.scan_interval_min) || 30;
  const label = mins >= 60 ? `${Math.round(mins / 60 * 10) / 10} h` : `${mins} min`;
  $("#autoScan").checked = on;
  $("#scanInterval").disabled = !on;
  const hint = $("#autoHint");
  hint.classList.toggle("off", !on);
  if (!on) {
    hint.textContent = "Désactivée : l'index ne se met à jour que sur « Analyser maintenant ».";
    return;
  }
  if (!S.cfg.roots.length) {
    hint.textContent = "Ajoutez un dossier : la mise à jour démarrera toute seule.";
    return;
  }
  const iso = S.nextRun || S.boot?.next_run;
  const next = iso ? new Date(iso) : null;
  const soon = !next || Number.isNaN(next.getTime())
    || next.getTime() - Date.now() < 60000;
  const heure = soon ? "dès que possible"
    : "prochaine à " + next.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  hint.textContent = `Toutes les ${label}, en arrière-plan · ${heure}.`;
}

function updateAdvancedSummary() {
  const sub = document.querySelector("#advanced .adv-sub");
  if (!sub) return;
  const exts = (S.cfg.exclude_exts || []).length;
  const names = (S.cfg.exclude_names || []).length;
  sub.textContent = `${fmtInt(exts)} extensions et ${fmtInt(names)} noms ignorés · dossiers exclus · cache · dossier de données`;
}

function renderRoots() {
  const box = $("#roots");
  if (!S.cfg.roots.length) {
    box.innerHTML = `<div class="roots-empty">Aucun dossier choisi pour l'instant.<br>Utilisez le bouton ci-dessus.</div>`;
    return;
  }
  box.innerHTML = S.cfg.roots.map((root, index) => `
    <div class="root-row">
      <div class="type-icon type-folder"><svg><use href="#i-folder"/></svg></div>
      <div class="root-info">
        <div class="root-path">${esc(root)}</div>
        <div class="root-state" data-check="${index}">Vérification…</div>
      </div>
      <button class="root-del" data-i="${index}" title="Retirer"><svg><use href="#i-x"/></svg></button>
    </div>`).join("");

  Bridge.call("check_paths", S.cfg.roots).then((states) => {
    (states || []).forEach((state, index) => {
      const el = box.querySelector(`[data-check="${index}"]`);
      if (!el) return;
      el.textContent = state.exists ? "Accessible" : "Introuvable — lecteur non connecté ?";
      el.classList.toggle("bad", !state.exists);
    });
  });
}

function fillSettings() {
  $("#threads").value = S.cfg.threads || 24;
  $("#excludes").value = (S.cfg.exclude_dirs || []).join(", ");
  $("#excludeExts").value = (S.cfg.exclude_exts || []).join(", ");
  $("#excludeNames").value = (S.cfg.exclude_names || []).join(", ");
  $("#autoScan").checked = S.cfg.auto_scan !== false;
  $("#scanInterval").value = String(S.cfg.scan_interval_min || 30);
}

async function addRoot() {
  const folders = await Bridge.call("choose_folders");
  if (!folders || !folders.length) return;
  const known = new Set(S.cfg.roots.map((r) => r.toLowerCase()));
  folders.forEach((folder) => {
    if (!known.has(folder.toLowerCase())) S.cfg.roots.push(folder);
  });
  await persistConfig();
  renderRoots();
  renderIndex();
}

async function persistConfig() {
  try {
    await Bridge.call("save_config", {
      roots: S.cfg.roots,
      exclude_dirs: S.cfg.exclude_dirs,
      exclude_exts: S.cfg.exclude_exts,
      exclude_names: S.cfg.exclude_names,
      threads: S.cfg.threads,
      auto_scan: S.cfg.auto_scan !== false,
      scan_interval_min: S.cfg.scan_interval_min || 30,
    });
  } catch (err) {
    toast("Réglages non enregistrés : " + err.message, true);
  }
}

async function startScan(full) {
  if (!S.cfg.roots.length) {
    toast("Ajoutez d'abord un dossier à analyser", true);
    return;
  }
  const r = await Bridge.call("start_scan", S.cfg.roots, full === true ? true : null);
  if (!r.ok) {
    toast(r.error || "Analyse impossible", true);
    return;
  }
  S.scanning = true;
  $("#scanIdle").hidden = true;
  $("#scanDone").hidden = true;
  $("#scanRun").hidden = false;
  $("#btnScan").disabled = true;
  $("#scanCurrent").textContent = "Préparation…";
  pollScan();
}

async function pollScan() {
  if (S.pollBusy) return;
  S.pollBusy = true;
  let st;
  try {
    st = await Bridge.call("scan_status");
  } catch (err) {
    S.pollBusy = false;
    return;
  }
  S.pollBusy = false;
  if (st.next_run !== undefined) S.nextRun = st.next_run;

  // Analyse lancée en arrière-plan (mise à jour automatique) : on l'affiche
  // comme si l'utilisateur l'avait demandée.
  if (st.running && !S.scanning) {
    S.scanning = true;
    $("#scanIdle").hidden = true;
    $("#scanDone").hidden = true;
    $("#scanRun").hidden = false;
    $("#btnScan").disabled = true;
    $("#scanCurrent").textContent = st.auto ? "Mise à jour automatique…" : "Préparation…";
    renderAuto();
  }

  $("#scanFiles").textContent = fmtInt(st.files);
  $("#scanDirs").textContent = fmtInt(
    st.mode === "rapide" ? (st.unchanged || 0) + (st.listed || 0) : st.dirs);
  $("#scanTime").textContent = `${Math.round(st.elapsed)} s`;
  if (st.current) {
    const text = String(st.current).replace(/^.*?([\\/][^\\/]+[\\/][^\\/]+)$/, "…$1");
    $("#scanCurrent").textContent = text;
  }
  if (!st.running && S.scanning) {
    S.scanning = false;
    $("#btnScan").disabled = false;
    $("#scanRun").hidden = true;
    $("#scanDone").hidden = false;
    if (st.error) {
      $("#doneTitle").textContent = "Analyse interrompue";
      $("#doneText").textContent = st.error;
      toast("Analyse interrompue : " + st.error, true);
    } else {
      const res = st.result || {};
      const failed = res.failed_roots || [];
      $("#doneTitle").textContent = res.cancelled
        ? "Analyse arrêtée"
        : (res.files ? "Analyse terminée" : "Aucun document indexé");
      let html;
      if (res.cancelled) {
        html = `${fmtInt(res.files || 0)} documents dans l'index. Vous pourrez relancer l'analyse plus tard.`;
      } else {
        html = `${fmtInt(res.files || 0)} documents · ${fmtInt(res.dirs || 0)} dossiers · ${res.elapsed || 0} s`;
        if (res.mode === "rapide") {
          html += ` · révision rapide : ${fmtInt(res.unchanged || 0)} dossiers vérifiés, ${fmtInt(res.listed || 0)} relus`;
        } else {
          html += ` · ${fmtInt(res.visited || 0)} fichiers examinés`;
        }
        if (res.ignored) html += ` · ${fmtInt(res.ignored)} ignorés par vos filtres`;
        if (failed.length) {
          html += `<br>Dossiers inaccessibles : ${failed.map(esc).join(", ")}.`;
        }
        if (res.purged === false) {
          html += "<br><strong>Index conservé tel quel :</strong> un dossier demandé n'a pas pu être lu.";
        }
        if (!res.files) {
          html += `<br>L'index est écrit dans <code>${esc(S.boot?.data?.path || "")}</code>.`;
        }
      }
      $("#doneText").innerHTML = html;
      $("#btnScanLog").hidden = !res.errors;
      toast(res.cancelled ? "Analyse arrêtée"
                          : (res.files ? "Index à jour" : "Aucun document indexé"),
            !res.files && !res.cancelled);
      await refreshBoot();
    }
  }
}

async function cancelScan() {
  await Bridge.call("cancel_scan");
  $("#scanCurrent").textContent = "Arrêt en cours…";
}

async function refreshCache() {
  const info = await Bridge.call("cache_info");
  $("#cacheText").textContent = `${info.human} utilisés par les aperçus déjà vus. Le cache se remplit au survol.`;
}

async function refreshBoot() {
  S.boot = await Bridge.call("bootstrap");
  S.cfg = S.boot.config || S.cfg;
  renderChip();
  renderHead();
  renderRecent();
  renderRoots();
  renderIndex();
  renderData();
}

function renderData() {
  const data = S.boot?.data || {};
  const stats = S.boot?.stats || {};
  const path = data.path || S.boot?.data_dir || "";
  if (path) $("#dataPath").textContent = path;

  const meta = [];
  if (data.has_index) {
    meta.push(`<span class="data-badge ok">${fmtInt(stats.files)} documents</span>`);
    meta.push(`<span class="data-badge">index ${esc(data.index_human || "0 o")}</span>`);
  } else {
    meta.push(`<span class="data-badge warn">aucun index : créé au premier scan</span>`);
  }
  meta.push(`<span class="data-badge">origine : ${esc(data.source || "—")}</span>`);
  if (data.writable === false) {
    meta.push(`<span class="data-badge warn">dossier non inscriptible</span>`);
  }
  if (data.previews_bytes) {
    meta.push(`<span class="data-badge">aperçus ${esc(humanBytes(data.previews_bytes))}</span>`);
  }
  $("#dataMeta").innerHTML = meta.join("");

  const warn = data.warnings || [];
  $("#dataWarn").hidden = !warn.length;
  $("#dataWarn").innerHTML = warn.map((w) => esc(w)).join("<br>");

  const candidates = (data.candidates || []).filter((c) => c.path);
  $("#dataCandidates").innerHTML = candidates.length
    ? candidates.map((c) => `
        <div class="data-candidate${c.path === path ? " current" : ""}">
          <span class="data-candidate-label">${esc(c.label)}</span>
          <code>${esc(c.path)}</code>
          <span class="data-candidate-state">${c.has_index ? "index " + esc(humanBytes(c.bytes)) : "pas d'index"}</span>
        </div>`).join("")
    : `<p class="adv-hint">Aucun autre emplacement.</p>`;

  renderDataAlert();
}

function humanBytes(bytes) {
  const units = ["o", "Ko", "Mo", "Go"];
  let value = Number(bytes) || 0;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

function renderDataAlert() {
  const box = $("#dataAlert");
  if (!box) return;
  const data = S.boot?.data || {};
  const stats = S.boot?.stats || {};
  let message = "";
  if (S.boot?.stats_error) {
    message = `<strong>L'index n'a pas pu être ouvert.</strong> ${esc(S.boot.stats_error)}`
      + `<br>Dossier utilisé : <code>${esc(data.path || "?")}</code>`;
  } else if (!data.has_index) {
    message = `<strong>Aucun index dans le dossier de données.</strong> Il sera créé au premier scan ici : <code>${esc(data.path || "?")}</code>`;
  } else if ((data.warnings || []).length) {
    message = (data.warnings || []).map((w) => esc(w)).join("<br>");
  } else if (!stats.files && (S.cfg.roots || []).length) {
    message = `<strong>L'index est vide.</strong> Lancez « Analyser maintenant » : l'index sera écrit dans <code>${esc(data.path || "?")}</code>`;
  }
  box.hidden = !message;
  $("#dataAlertText").innerHTML = message;
}

function renderAbout() {
  $("#about").textContent =
    `Abionic DocSearch ${S.boot?.version || ""} — index local, aucune donnée envoyée.`;
}

/* -------------------------------------------------------------- clavier */

function onKey(event) {
  const input = $("#q");
  const inInput = document.activeElement === input;

  if (event.altKey && event.key === "ArrowLeft") {
    event.preventDefault();
    goHistory(-1);
    return;
  }
  if (event.altKey && event.key === "ArrowRight") {
    event.preventDefault();
    goHistory(1);
    return;
  }
  if (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    goPage(S.page + (event.key === "ArrowDown" ? 1 : -1));
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    nav("search");
    input.focus();
    input.select();
    return;
  }
  if (event.key === "Escape") {
    if (inInput && input.value) {
      setQuery("");
      runSearch();
    } else if (S.scope) {
      clearScope();
    } else if (S.browse) {
      enterFolder(parentPath(S.browse));
    } else {
      nav("search");
    }
    return;
  }
  if (S.view !== "search") return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!S.results.length) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = Math.max(0, Math.min(S.results.length - 1, S.selected + delta));
    select(next, false, false, 0);
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c"
      && S.selected >= 0 && !inInput && !window.getSelection().toString()) {
    const item = S.results[S.selected];
    Bridge.call("copy_path", item.path).then((r) => toast(r.ok ? "Chemin copié" : "Copie impossible", !r.ok));
  }
}

document.addEventListener("DOMContentLoaded", init);
