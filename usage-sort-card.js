/*
 * usage-sort-card — card de stack para o Home Assistant que ordena os cards
 * filhos pelo uso (mais usados primeiro), com layout horizontal ou vertical
 * e cards fixados no início ou no fim.
 */
const USC_VERSION = "1.3.0";

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

const isEntry = (v) => v && typeof v === "object" && typeof v.s === "number" && typeof v.t === "number";

const DEFAULTS = {
  layout: "vertical",
  reorder: "load",          // load | immediate | <segundos>
  half_life_days: 14,       // 0 = sem esquecimento
  storage: "user",          // user (servidor, por usuário) | local (navegador)
  storage_key: "usage_sort_card",
  count_on: "click",        // click (qualquer toque) | action (só hass-action)
  scroll: false,
  card_width: "160px",
  show_counts: false,
};

// Um item de "cards" pode ser um card normal ou { card, pin, id }.
const entryParts = (entry) => {
  const wrapped = !!(entry && entry.card && typeof entry.card === "object");
  return {
    card: wrapped ? entry.card : entry,
    pin: wrapped && ["start", "end"].includes(entry.pin) ? entry.pin : null,
    id: (wrapped && entry.id) || null,
  };
};

const makeEntry = (card, pin, id) =>
  !pin && !id ? card : { ...(pin ? { pin } : {}), ...(id ? { id } : {}), card };

// id de cada card: o "id" informado; a entidade, se só um card a usa; senão um
// hash da configuração (com a entidade na frente, se houver).
const computeIds = (cards) => {
  const parts = (cards || []).map(entryParts);
  const entityCount = {};
  for (const p of parts) {
    const ent = p.card && p.card.entity;
    if (ent) entityCount[ent] = (entityCount[ent] || 0) + 1;
  }
  const seen = new Set();
  return parts.map((p) => {
    const ent = p.card && p.card.entity;
    let id = p.id ||
      (ent && entityCount[ent] === 1 ? ent : null) ||
      (ent ? ent + "|" : "h") + hash(JSON.stringify(p.card));
    while (seen.has(id)) id += "_";
    seen.add(id);
    return id;
  });
};

// Carrega o editor de card e o seletor de card do HA (peças internas, usadas
// também pelo editor do vertical-stack).
const loadHaEditors = async () => {
  if (customElements.get("hui-card-element-editor") && customElements.get("hui-card-picker")) return;
  try {
    const helpers = await window.loadCardHelpers();
    const stack = await helpers.createCardElement({ type: "vertical-stack", cards: [] });
    if (stack && stack.constructor && stack.constructor.getConfigElement) {
      await stack.constructor.getConfigElement();
    }
  } catch (e) {
    console.warn("usage-sort-card: não consegui carregar o editor de cards do HA", e);
  }
};

class UsageSortCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._stats = {};
    this._items = [];
    this._loaded = false;
    this._pending = false;
    this._preview = false;
    this._editMode = false;
    this._saveChain = Promise.resolve();
    this._onVisible = () => {
      if (document.visibilityState === "visible") this._reload();
    };
  }

  static async getConfigElement() {
    await loadHaEditors();
    return document.createElement("usage-sort-card-editor");
  }

  static getStubConfig() {
    return {
      layout: "vertical",
      cards: [{ type: "markdown", content: "Adicione seus cards na lista `cards:`." }],
    };
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.cards) || !config.cards.length) {
      throw new Error('usage-sort-card: defina "cards" com pelo menos um card');
    }
    const c = { ...DEFAULTS, ...config };
    if (!["horizontal", "vertical"].includes(c.layout)) {
      throw new Error('usage-sort-card: layout deve ser "horizontal" ou "vertical"');
    }
    if (c.reorder !== "load" && c.reorder !== "immediate") {
      const n = Number(c.reorder);
      if (c.reorder === "" || c.reorder === null || !Number.isFinite(n) || n < 0) {
        throw new Error('usage-sort-card: reorder deve ser "load", "immediate" ou um número de segundos');
      }
      c.reorder = n;
    }
    if (!["user", "local"].includes(c.storage)) {
      throw new Error('usage-sort-card: storage deve ser "user" ou "local"');
    }
    if (!["click", "action"].includes(c.count_on)) {
      throw new Error('usage-sort-card: count_on deve ser "click" ou "action"');
    }
    this._config = c;

    const ids = computeIds(config.cards);
    this._items = config.cards.map((entry, idx) => {
      const { card, pin } = entryParts(entry);
      return { id: ids[idx], pin, idx, config: card, el: null, wrap: null };
    });

    // As contagens em memória têm um "dono" (tipo de storage + chave + usuário).
    // Com storage no servidor, a cópia local do usuário permite já desenhar na
    // ordem certa, sem esperar a resposta do servidor.
    let uid = this._userId();
    if (c.storage === "user") {
      this._removeLocal(`${c.storage_key}__cache`); // cópia da v1.1, sem usuário
      if (!uid) uid = this._getLocalRaw(this._lastUserKey());
    }
    this._switchOwner(uid);

    this._ready = this._build();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    for (const it of this._items) if (it.el) it.el.hass = hass;
    let switched = false;
    if (this._config && this._config.storage === "user") {
      const uid = this._userId();
      if (uid) {
        switched = this._switchOwner(uid);
        if (first || switched) this._setLocalRaw(this._lastUserKey(), uid);
      }
    }
    if (switched) this._apply(false); // outro usuário: some a ordem do anterior
    if (first || switched) this._reload();
  }

  get hass() {
    return this._hass;
  }

  // Repassa o modo de edição/preview para os cards filhos, como os stacks nativos.
  set preview(v) {
    this._preview = !!v;
    for (const it of this._items) if (it.el) it.el.preview = this._preview;
  }

  get preview() {
    return this._preview;
  }

  set editMode(v) {
    this._editMode = !!v;
    for (const it of this._items) if (it.el) it.el.editMode = this._editMode;
  }

  get editMode() {
    return this._editMode;
  }

  connectedCallback() {
    document.addEventListener("visibilitychange", this._onVisible);
    // Voltar para a aba/view do dashboard também reaplica a ordem
    if (this._loaded) this._reload();
  }

  disconnectedCallback() {
    document.removeEventListener("visibilitychange", this._onVisible);
    clearTimeout(this._timer);
  }

  _createChild(helpers, it) {
    let el;
    if (customElements.get("hui-card")) {
      // Igual aos stacks nativos: o <hui-card> do HA cria o card, trata
      // "visibility:" e cards condicionais, e se reconstrói sozinho (ll-rebuild).
      el = document.createElement("hui-card");
      if (this._hass) el.hass = this._hass;
      el.preview = this._preview;
      el.editMode = this._editMode;
      el.config = it.config;
      el.load();
    } else {
      // Versões antigas do HA, sem <hui-card>
      el = helpers.createCardElement(it.config);
      if (this._hass) el.hass = this._hass;
      el.preview = this._preview;
      el.editMode = this._editMode;
      el.addEventListener("ll-rebuild", (ev) => {
        ev.stopPropagation();
        const fresh = this._createChild(helpers, it);
        it.wrap.replaceChild(fresh, it.el);
        it.el = fresh;
        this._syncHidden(it);
      });
    }
    this._watchHidden(it, el);
    return el;
  }

  // Quando o card filho some (condição falsa), esconde também a caixa em volta
  // dele, para não sobrar o espaçamento (gap) do flex.
  _watchHidden(it, el) {
    if (it.observer) it.observer.disconnect();
    if (typeof MutationObserver === "function") {
      it.observer = new MutationObserver(() => this._syncHidden(it));
      it.observer.observe(el, { attributes: true, attributeFilter: ["hidden", "style"] });
    }
    el.addEventListener("card-visibility-changed", () => this._syncHidden(it));
  }

  _syncHidden(it) {
    const el = it.el;
    if (!it.wrap || !el) return;
    const hidden = !!(el.hidden || (el.hasAttribute && el.hasAttribute("hidden")) ||
      (el.style && el.style.display === "none"));
    if (it.wrap.hidden !== hidden) it.wrap.hidden = hidden;
  }

  async _build() {
    const token = (this._buildToken = {});
    const helpers = await window.loadCardHelpers();
    if (token !== this._buildToken) return; // setConfig chamado de novo no meio
    const c = this._config;
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>
        :host { display: block; }
        .wrap { display: flex; gap: var(--stack-card-gap, 8px); }
        .wrap.vertical { flex-direction: column; }
        .wrap.horizontal > .item { flex: 1 1 0; min-width: 0; }
        .wrap.horizontal.scroll { overflow-x: auto; scroll-snap-type: x mandatory; padding-bottom: 4px; }
        .wrap.horizontal.scroll > .item { flex: 0 0 ${c.card_width}; scroll-snap-align: start; }
        .item { position: relative; }
        .item[hidden] { display: none !important; }
        .item > :not(.badge):not([hidden]) { display: block; height: 100%; }
        .badge { position: absolute; top: 4px; left: 4px; z-index: 1; pointer-events: none;
          font: 600 11px/1 var(--ha-font-family-body, sans-serif); padding: 3px 6px; border-radius: 8px;
          background: var(--primary-color); color: var(--text-primary-color, #fff); }
      </style>
      <div class="wrap ${c.layout}${c.scroll ? " scroll" : ""}"></div>`;
    this._wrapEl = root.querySelector(".wrap");
    this._sig = null;

    for (const it of this._items) {
      const wrap = document.createElement("div");
      wrap.className = "item";
      it.wrap = wrap;
      it.el = this._createChild(helpers, it);
      wrap.appendChild(it.el);
      this._syncHidden(it);
      this._listenUse(wrap, it);
      // Os cards entram no DOM uma única vez; a ordem é feita só com CSS "order".
      this._wrapEl.appendChild(wrap);
    }
    this._apply(false);
  }

  // Liga os eventos que contam um uso do card.
  // No celular, o tratador de toque do HA chama preventDefault() no touchend e o
  // navegador não gera "click"; por isso o toque é detectado pelos eventos de
  // ponteiro. "click" (mouse, teclado) e "hass-action" também contam; um mesmo
  // toque que dispara vários deles conta uma vez só (_use ignora repetições).
  _listenUse(wrap, it) {
    const use = () => this._use(it);
    const opt = { capture: true, passive: true };
    wrap.addEventListener("hass-action", use, opt);
    if (this._config.count_on === "action") return;

    let down = null;
    wrap.addEventListener("pointerdown", (ev) => {
      down = ev.isPrimary === false || (ev.pointerType === "mouse" && ev.button !== 0)
        ? null
        : { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
    }, opt);
    wrap.addEventListener("pointerup", (ev) => {
      const d = down;
      down = null;
      if (!d || ev.pointerId !== d.id) return;
      if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 10) return; // arrastou: não é toque
      use();
    }, opt);
    // rolar a tela no celular cancela o ponteiro: não conta
    wrap.addEventListener("pointercancel", () => { down = null; }, opt);
    wrap.addEventListener("click", use, opt);
  }

  // ---------- pontuação ----------
  _score(id, now = Date.now()) {
    const s = this._stats[id];
    if (!s) return 0;
    const hl = Number(this._config.half_life_days) || 0;
    if (!hl) return s.s;
    return s.s * Math.pow(0.5, (now - s.t) / (hl * 864e5));
  }

  _order() {
    const now = Date.now();
    const sc = new Map(this._items.map((i) => [i.id, this._score(i.id, now)]));
    const last = (i) => (this._stats[i.id] && this._stats[i.id].t) || 0;
    const start = this._items.filter((i) => i.pin === "start");
    const end = this._items.filter((i) => i.pin === "end");
    const free = this._items
      .filter((i) => !i.pin)
      .sort((a, b) => sc.get(b.id) - sc.get(a.id) || last(b) - last(a) || a.idx - b.idx);
    return [...start, ...free, ...end];
  }

  // ---------- desenho ----------
  _apply(animate = true) {
    if (!this._wrapEl) return;
    this._badges();
    const order = this._order();
    const sig = order.map((i) => i.id).join("\n");
    if (sig === this._sig) return; // nada mudou: não mexe em nada
    this._sig = sig;

    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const doAnim = animate && !reduce && this.isConnected;
    const before = new Map();
    if (doAnim) for (const it of order) before.set(it, it.wrap.getBoundingClientRect());

    order.forEach((it, i) => { it.wrap.style.order = String(i); });

    for (const [it, r] of before) {
      const n = it.wrap.getBoundingClientRect();
      const dx = r.left - n.left, dy = r.top - n.top;
      if (dx || dy) {
        it.wrap.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }],
          { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
    }
  }

  _badges() {
    for (const it of this._items) {
      if (!it.wrap) continue;
      let b = it.wrap.querySelector(":scope > .badge");
      if (!this._config.show_counts) { if (b) b.remove(); continue; }
      if (!b) { b = document.createElement("span"); b.className = "badge"; it.wrap.prepend(b); }
      const n = (this._stats[it.id] && this._stats[it.id].n) || 0;
      b.textContent = (it.pin ? (it.pin === "start" ? "⇤ " : "⇥ ") : "") + `${n} · ${this._score(it.id).toFixed(1)}`;
    }
  }

  // ---------- uso ----------
  _use(it) {
    if (this._preview || this._editMode) return;
    const now = Date.now();
    const prev = this._stats[it.id];
    if (prev && now - prev.t < 600) return; // ignora duplo toque / clique repetido
    this._stats[it.id] = { s: this._score(it.id, now) + 1, t: now, n: ((prev && prev.n) || 0) + 1 };
    this._save();
    this._badges();

    const r = this._config.reorder;
    clearTimeout(this._timer);
    if (r === "immediate") this._timer = setTimeout(() => this._apply(), 350);
    else if (typeof r === "number") this._timer = setTimeout(() => this._apply(), r * 1000);
    // "load": só reordena ao abrir/voltar para o dashboard
  }

  // ---------- armazenamento ----------
  _userId() {
    return (this._hass && this._hass.user && this._hass.user.id) || null;
  }

  _owner(uid) {
    const c = this._config;
    return c.storage === "local" ? `local|${c.storage_key}` : `user|${c.storage_key}|${uid || ""}`;
  }

  // Troca o dono das contagens em memória. Se mudou (outro usuário, outra
  // chave, outro storage), descarta tudo o que estava na memória, para nunca
  // gravar as contagens de uma pessoa nos dados de outra.
  _switchOwner(uid) {
    const owner = this._owner(uid);
    if (owner === this._statsOwner) return false;
    this._statsOwner = owner;
    this._stats = {};
    this._pending = false;
    this._loaded = false;
    this._hadCache = false;
    clearTimeout(this._timer);
    if (this._config.storage === "user" && uid) {
      const cached = this._readLocal(this._cacheKey(uid));
      if (Object.keys(cached).length) {
        this._merge(cached);
        this._hadCache = true;
      }
    }
    return true;
  }

  _cacheKey(uid) {
    return `${this._config.storage_key}__cache__${uid}`;
  }

  _lastUserKey() {
    return `${this._config.storage_key}__last_user`;
  }

  // Grava a cópia local só se ela é do usuário logado agora.
  _writeCache(data) {
    if (this._config.storage !== "user") return;
    const uid = this._userId();
    if (!uid || this._owner(uid) !== this._statsOwner) return;
    this._writeLocal(this._cacheKey(uid), data);
  }

  _getLocalRaw(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  _setLocalRaw(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* cheio ou bloqueado */ }
  }

  _removeLocal(key) {
    try { localStorage.removeItem(key); } catch (e) { /* bloqueado */ }
  }

  _readLocal(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v && typeof v === "object" ? v : {};
    } catch (e) {
      return {};
    }
  }

  _writeLocal(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* cheio ou bloqueado */ }
  }

  // Devolve os dados salvos, ou null se não deu para ler (nunca confundir
  // "falhou" com "vazio", senão um save apagaria tudo).
  async _read() {
    const key = this._config.storage_key;
    if (this._config.storage === "local") return this._readLocal(key);
    if (!this._hass) return null;
    try {
      const r = await this._hass.callWS({ type: "frontend/get_user_data", key });
      const v = r && r.value;
      return v && typeof v === "object" ? v : {};
    } catch (e) {
      console.warn("usage-sort-card: não consegui ler os dados", e);
      return null;
    }
  }

  // Junta "src" em "dst" mantendo, por card, a entrada mais recente.
  static _mergeInto(dst, src) {
    for (const [k, v] of Object.entries(src || {})) {
      if (!isEntry(v)) continue;
      const cur = dst[k];
      if (!isEntry(cur) || v.t > cur.t) dst[k] = v;
    }
    return dst;
  }

  _merge(remote) {
    UsageSortCard._mergeInto(this._stats, remote);
  }

  async _reload() {
    const owner = this._statsOwner;
    const data = await this._read();
    if (data === null || owner !== this._statsOwner) return; // falhou ou trocou de usuário
    this._merge(data);
    this._writeCache(this._stats);
    const animate = this._loaded || this._hadCache;
    this._loaded = true;
    await this._ready;
    this._apply(animate);
    if (this._pending) this._save(); // um save anterior falhou: tenta de novo
  }

  _save() {
    // fila: um save por vez; lê o que está salvo, junta com tudo o que temos
    // em memória (o mais recente de cada card vence) e grava.
    const owner = this._statsOwner;
    this._saveChain = this._saveChain.then(async () => {
      if (owner !== this._statsOwner) return; // trocou de usuário: descarta
      const key = this._config.storage_key;
      const cur = await this._read();
      if (owner !== this._statsOwner) return;
      if (cur === null) {
        this._pending = true; // não grava às cegas; tenta no próximo save/reload
        return;
      }
      UsageSortCard._mergeInto(cur, this._stats);
      this._merge(cur);
      if (this._config.storage === "local") {
        this._writeLocal(key, cur);
        this._pending = false;
        return;
      }
      this._writeCache(cur);
      try {
        await this._hass.callWS({ type: "frontend/set_user_data", key, value: cur });
        this._pending = false;
      } catch (e) {
        this._pending = true;
        console.warn("usage-sort-card: não consegui salvar", e);
      }
    });
  }

  // ---------- tamanho ----------
  async getCardSize() {
    await this._ready;
    const sizes = await Promise.all(
      this._items.map((i) => (i.el && typeof i.el.getCardSize === "function" ? i.el.getCardSize() : 1))
    );
    return this._config.layout === "vertical"
      ? sizes.reduce((a, b) => a + b, 0)
      : Math.max(...sizes, 1);
  }

  // Tamanho padrão na view de seções (pode ser mudado em grid_options)
  getGridOptions() {
    return {
      columns: this._config && this._config.layout === "horizontal" ? 12 : 6,
      rows: "auto",
      min_columns: 3,
    };
  }
}

// ======================================================================
// Editor visual
// ======================================================================

const ICONS = {
  plus: "M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z",
  left: "M20,11V13H8L13.5,18.5L12.08,19.92L4.16,12L12.08,4.08L13.5,5.5L8,11H20Z",
  right: "M4,11V13H16L10.5,18.5L11.92,19.92L19.84,12L11.92,4.08L10.5,5.5L16,11H4Z",
  delete: "M19,4H15.5L14.5,3H9.5L8.5,4H5V6H19M6,19A2,2 0 0,0 8,21H16A2,2 0 0,0 18,19V7H6V19Z",
  code: "M8,3A2,2 0 0,0 6,5V9A2,2 0 0,1 4,11H3V13H4A2,2 0 0,1 6,15V19A2,2 0 0,0 8,21H10V19H8V14A2,2 0 0,0 6,12A2,2 0 0,0 8,10V5H10V3M16,3A2,2 0 0,1 18,5V9A2,2 0 0,0 20,11H21V13H20A2,2 0 0,0 18,15V19A2,2 0 0,1 16,21H14V19H16V14A2,2 0 0,1 18,12A2,2 0 0,1 16,10V5H14V3H16Z",
  visual: "M20.71,7.04C21.1,6.65 21.1,6 20.71,5.63L18.37,3.29C18,2.9 17.35,2.9 16.96,3.29L15.12,5.12L18.87,8.87M3,17.25V21H6.75L17.81,9.93L14.06,6.18L3,17.25Z",
};

const EDITOR_TEXT = {
  pt: {
    opt_layout: "Layout",
    opt_reorder_mode: "Quando reordenar",
    opt_reorder_seconds: "Segundos sem toques até reordenar",
    opt_half_life_days: "Meia-vida dos cliques, em dias (0 = nunca esquece)",
    opt_count_on: "O que conta como uso",
    opt_storage: "Onde salvar as contagens",
    opt_storage_key: "Chave das contagens",
    opt_scroll: "Rolar de lado em vez de dividir a largura",
    opt_card_width: "Largura de cada card ao rolar",
    opt_show_counts: "Mostrar contagens (para testar)",
    vertical: "Vertical",
    horizontal: "Horizontal",
    reorder_load: "Ao abrir o dashboard",
    reorder_immediate: "Logo após o toque",
    reorder_delay: "Depois de alguns segundos",
    count_click: "Qualquer toque",
    count_action: "Só ações do HA (tap/hold)",
    storage_user: "No servidor, por usuário",
    storage_local: "Só neste navegador",
    cards: "Cards",
    add: "Adicionar card",
    move_before: "Mover para antes",
    move_after: "Mover para depois",
    delete: "Remover card",
    show_code: "Editor de código",
    show_visual: "Editor visual",
    opt_pin: "Fixar",
    opt_id: "id (identifica as contagens)",
    id_helper: "Vazio: usa",
    pin_none: "Não (ordena pelo uso)",
    pin_start: "No início",
    pin_end: "No fim",
    pinned_start: "fixado no início",
    pinned_end: "fixado no fim",
    no_card_editor: "O editor de cards do Home Assistant não carregou. Edite este card pelo editor de código do card inteiro.",
  },
  en: {
    opt_layout: "Layout",
    opt_reorder_mode: "When to reorder",
    opt_reorder_seconds: "Seconds without taps before reordering",
    opt_half_life_days: "Click half-life, in days (0 = never forget)",
    opt_count_on: "What counts as use",
    opt_storage: "Where to save the counts",
    opt_storage_key: "Counts key",
    opt_scroll: "Scroll sideways instead of splitting the width",
    opt_card_width: "Width of each card when scrolling",
    opt_show_counts: "Show counts (for testing)",
    vertical: "Vertical",
    horizontal: "Horizontal",
    reorder_load: "When the dashboard opens",
    reorder_immediate: "Right after the tap",
    reorder_delay: "After a few seconds",
    count_click: "Any tap",
    count_action: "Only HA actions (tap/hold)",
    storage_user: "On the server, per user",
    storage_local: "Only in this browser",
    cards: "Cards",
    add: "Add card",
    move_before: "Move before",
    move_after: "Move after",
    delete: "Remove card",
    show_code: "Code editor",
    show_visual: "Visual editor",
    opt_pin: "Pin",
    opt_id: "id (identifies the counts)",
    id_helper: "Empty: uses",
    pin_none: "No (sorted by use)",
    pin_start: "At the start",
    pin_end: "At the end",
    pinned_start: "pinned at the start",
    pinned_end: "pinned at the end",
    no_card_editor: "Home Assistant's card editor did not load. Edit this card in the code editor of the whole card.",
  },
};

const OPTION_KEYS = Object.keys(DEFAULTS);

class UsageSortCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._selected = 0;
    this._guiMode = true;
    this._guiModeAvailable = true;
    this._areaKey = null;
  }

  // ---------- lógica pura (testada) ----------

  // Configuração -> dados do formulário de opções
  static toFormData(config) {
    const c = { ...DEFAULTS, ...config };
    const r = c.reorder;
    const isNum = r !== "load" && r !== "immediate";
    const data = {
      layout: c.layout,
      reorder_mode: isNum ? "delay" : r,
      reorder_seconds: isNum && Number.isFinite(Number(r)) ? Number(r) : 30,
      half_life_days: Number(c.half_life_days),
      count_on: c.count_on,
      storage: c.storage,
      storage_key: c.storage_key,
      show_counts: !!c.show_counts,
    };
    if (c.layout === "horizontal") {
      data.scroll = !!c.scroll;
      if (c.scroll) data.card_width = c.card_width;
    }
    return data;
  }

  // Dados do formulário -> configuração. Opções iguais ao padrão saem do YAML;
  // chaves desconhecidas (grid_options, card_mod, visibility...) são mantidas.
  static fromFormData(config, data) {
    const opts = {
      layout: data.layout,
      reorder: data.reorder_mode === "delay"
        ? Math.max(0, Number(data.reorder_seconds ?? 30) || 0)
        : data.reorder_mode,
      half_life_days: data.half_life_days === undefined || data.half_life_days === ""
        ? DEFAULTS.half_life_days : Number(data.half_life_days),
      count_on: data.count_on,
      storage: data.storage,
      storage_key: (data.storage_key || "").trim() || DEFAULTS.storage_key,
      show_counts: !!data.show_counts,
    };
    if (data.layout === "horizontal") {
      opts.scroll = !!data.scroll;
      if (data.scroll) opts.card_width = (data.card_width || "").trim() || DEFAULTS.card_width;
    }
    const out = { type: config.type };
    for (const k of OPTION_KEYS) {
      const v = k in opts ? opts[k] : config[k];
      if (v !== undefined && v !== DEFAULTS[k]) out[k] = v;
    }
    for (const [k, v] of Object.entries(config)) {
      if (k !== "type" && k !== "cards" && !OPTION_KEYS.includes(k)) out[k] = v;
    }
    out.cards = config.cards || [];
    return out;
  }

  // Aplica uma ação da tela à configuração. Devolve { config, selected }.
  // Cards que já existiam e cujo id mudaria por causa da ação (editar um card
  // sem entidade muda o hash) ganham o id antigo fixado, para não perder as
  // contagens.
  static applyAction(config, action) {
    if (action.type === "options") return { config: UsageSortCardEditor.fromFormData(config, action.data) };
    const before = config.cards || [];
    const cards = before.slice();
    const map = cards.map((_, i) => i); // índice novo -> índice antigo (null = card novo)
    const i = action.index;
    let selected;
    let keepAsIs = -1; // card cujo id o usuário acabou de definir

    switch (action.type) {
      case "edit": {
        const p = entryParts(cards[i]);
        cards[i] = makeEntry(action.card, p.pin, p.id);
        break;
      }
      case "pin": {
        const p = entryParts(cards[i]);
        const pin = ["start", "end"].includes(action.pin) ? action.pin : null;
        const id = typeof action.id === "string" ? action.id.trim() || null : p.id;
        cards[i] = makeEntry(p.card, pin, id);
        keepAsIs = i;
        break;
      }
      case "move": {
        const j = i + action.delta;
        if (j < 0 || j >= cards.length) return { config, selected: i };
        [cards[i], cards[j]] = [cards[j], cards[i]];
        [map[i], map[j]] = [map[j], map[i]];
        selected = j;
        break;
      }
      case "delete":
        cards.splice(i, 1);
        map.splice(i, 1);
        selected = Math.max(0, i - 1);
        break;
      case "add":
        cards.push(action.card);
        map.push(null);
        selected = cards.length - 1;
        break;
      default:
        return { config };
    }

    const oldIds = computeIds(before);
    const newIds = computeIds(cards);
    cards.forEach((entry, n) => {
      const o = map[n];
      if (o === null || n === keepAsIs) return;
      const p = entryParts(entry);
      if (p.id || newIds[n] === oldIds[o]) return;
      const oldCard = entryParts(before[o]).card || {};
      // trocou a entidade: é outro card, começa do zero
      if ((oldCard.entity || null) !== ((p.card && p.card.entity) || null)) return;
      cards[n] = makeEntry(p.card, p.pin, oldIds[o]);
    });
    return { config: { ...config, cards }, selected };
  }

  // ---------- elemento ----------

  setConfig(config) {
    this._config = { ...config, cards: Array.isArray(config.cards) ? config.cards : [] };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    for (const el of [this._optsForm, this._pinForm, this._cardEditor, this._picker]) {
      if (el) el.hass = hass;
    }
    if (!this._rendered) this._render();
  }

  set lovelace(lovelace) {
    this._lovelace = lovelace;
    for (const el of [this._cardEditor, this._picker]) if (el) el.lovelace = lovelace;
  }

  _t(key) {
    const lang = (this._hass && this._hass.language) || "en";
    const dict = lang.startsWith("pt") ? EDITOR_TEXT.pt : EDITOR_TEXT.en;
    return dict[key] || EDITOR_TEXT.en[key] || key;
  }

  _do(action) {
    const r = UsageSortCardEditor.applyAction(this._config, action);
    if (r.selected !== undefined) this._selected = r.selected;
    if (JSON.stringify(r.config) === JSON.stringify(this._config)) { this._render(); return; }
    this._config = r.config;
    this.dispatchEvent(new CustomEvent("config-changed", {
      detail: { config: r.config }, bubbles: true, composed: true,
    }));
    this._render();
  }

  // Só troca o schema do formulário quando ele muda de verdade: um schema novo a
  // cada letra digitada pode fazer o campo perder o foco.
  _setSchema(form, schema) {
    const key = JSON.stringify(schema);
    if (form._uscSchemaKey !== key) {
      form._uscSchemaKey = key;
      form.schema = schema;
    }
  }

  _iconButton(path, label, onClick) {
    const b = document.createElement("ha-icon-button");
    b.path = path;
    b.label = label;
    b.addEventListener("click", onClick);
    return b;
  }

  _build() {
    this.shadowRoot.innerHTML = `
      <style>
        .toolbar { display: flex; align-items: center; gap: 4px; margin-top: 16px;
          border-bottom: 1px solid var(--divider-color); }
        .tabs { display: flex; flex: 1; overflow-x: auto; }
        .tab { background: none; border: none; border-bottom: 2px solid transparent; margin-bottom: -1px;
          padding: 8px 14px; font: inherit; color: var(--secondary-text-color); cursor: pointer; white-space: nowrap; }
        .tab.active { color: var(--primary-color); border-bottom-color: var(--primary-color); }
        #editor { border: 1px solid var(--divider-color); border-top: none; padding: 12px; }
        .card-options { display: flex; align-items: center; justify-content: flex-end; }
        .card-options .title { flex: 1; color: var(--secondary-text-color); font-size: 14px; }
        .pin-form { display: block; margin-bottom: 12px; }
        .notice { color: var(--secondary-text-color); padding: 8px 0; }
      </style>
      <div class="opts"></div>
      <div class="toolbar"><div class="tabs"></div></div>
      <div id="editor"></div>`;
    this._optsForm = document.createElement("ha-form");
    this._optsForm.computeLabel = (s) => this._t("opt_" + s.name);
    this._optsForm.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      this._do({ type: "options", data: ev.detail.value });
    });
    this.shadowRoot.querySelector(".opts").appendChild(this._optsForm);
    this._tabsEl = this.shadowRoot.querySelector(".tabs");
    this._addBtn = this._iconButton(ICONS.plus, "", () => {
      this._selected = this._config.cards.length;
      this._render();
    });
    this.shadowRoot.querySelector(".toolbar").appendChild(this._addBtn);
    this._area = this.shadowRoot.querySelector("#editor");
  }

  _optionsSchema(data) {
    const sel = (opts) => ({ select: { mode: "dropdown", options: opts.map((v) => ({ value: v[0], label: this._t(v[1]) })) } });
    const schema = [
      { name: "layout", selector: sel([["vertical", "vertical"], ["horizontal", "horizontal"]]) },
      { name: "reorder_mode", selector: sel([["load", "reorder_load"], ["immediate", "reorder_immediate"], ["delay", "reorder_delay"]]) },
    ];
    if (data.reorder_mode === "delay") {
      schema.push({ name: "reorder_seconds", selector: { number: { min: 0, max: 3600, step: 1, mode: "box", unit_of_measurement: "s" } } });
    }
    schema.push(
      { name: "half_life_days", selector: { number: { min: 0, max: 365, step: 1, mode: "box" } } },
      { name: "count_on", selector: sel([["click", "count_click"], ["action", "count_action"]]) },
      { name: "storage", selector: sel([["user", "storage_user"], ["local", "storage_local"]]) },
      { name: "storage_key", selector: { text: {} } },
    );
    if (data.layout === "horizontal") {
      schema.push({ name: "scroll", selector: { boolean: {} } });
      if (data.scroll) schema.push({ name: "card_width", selector: { text: {} } });
    }
    schema.push({ name: "show_counts", selector: { boolean: {} } });
    return schema;
  }

  _pinSchema(currentId) {
    return [
      { name: "pin", selector: { select: { mode: "dropdown", options: [
        { value: "none", label: this._t("pin_none") },
        { value: "start", label: this._t("pin_start") },
        { value: "end", label: this._t("pin_end") },
      ] } } },
      { name: "id", selector: { text: {} }, helper: `${this._t("id_helper")} ${currentId}` },
    ];
  }

  _render() {
    if (!this._config) return;
    if (!this._area) this._build();
    this._rendered = !!this._hass;
    const cards = this._config.cards;
    const n = cards.length;
    if (this._selected > n) this._selected = n;

    // opções gerais
    const data = UsageSortCardEditor.toFormData(this._config);
    this._optsForm.hass = this._hass;
    this._setSchema(this._optsForm, this._optionsSchema(data));
    this._optsForm.data = data;
    this._addBtn.label = this._t("add");

    // abas
    this._tabsEl.innerHTML = "";
    cards.forEach((entry, i) => {
      const { card, pin } = entryParts(entry);
      const b = document.createElement("button");
      b.className = "tab" + (i === this._selected ? " active" : "");
      b.textContent = `${i + 1}${pin === "start" ? " ⇤" : pin === "end" ? " ⇥" : ""}`;
      b.title = ((card && card.type) || "") + (pin ? ` (${this._t("pinned_" + pin)})` : "");
      b.addEventListener("click", () => {
        this._selected = i;
        this._guiMode = true;
        this._render();
      });
      this._tabsEl.appendChild(b);
    });

    // área de edição: só é recriada quando muda de aba ou de quantidade
    const key = this._selected < n ? `card:${this._selected}:${n}` : `add:${n}`;
    if (key !== this._areaKey) {
      this._areaKey = key;
      this._buildArea();
    }
    this._updateArea();
  }

  _buildArea() {
    const area = this._area;
    area.innerHTML = "";
    this._cardEditor = this._pinForm = this._picker = null;
    const cards = this._config.cards;
    const i = this._selected;

    if (i >= cards.length) {
      if (!customElements.get("hui-card-picker")) {
        const note = document.createElement("div");
        note.className = "notice";
        note.textContent = this._t("no_card_editor");
        area.appendChild(note);
        return;
      }
      const picker = document.createElement("hui-card-picker");
      picker.hass = this._hass;
      picker.lovelace = this._lovelace;
      picker.addEventListener("config-changed", (ev) => {
        ev.stopPropagation();
        if (ev.detail && ev.detail.config) this._do({ type: "add", card: ev.detail.config });
      });
      this._picker = picker;
      area.appendChild(picker);
      return;
    }

    const bar = document.createElement("div");
    bar.className = "card-options";
    const title = document.createElement("span");
    title.className = "title";
    bar.appendChild(title);
    this._toggleBtn = this._iconButton(ICONS.code, "", () => {
      if (this._cardEditor && this._cardEditor.toggleMode) this._cardEditor.toggleMode();
    });
    this._leftBtn = this._iconButton(ICONS.left, this._t("move_before"), () => this._do({ type: "move", index: i, delta: -1 }));
    this._rightBtn = this._iconButton(ICONS.right, this._t("move_after"), () => this._do({ type: "move", index: i, delta: 1 }));
    const del = this._iconButton(ICONS.delete, this._t("delete"), () => this._do({ type: "delete", index: i }));
    bar.append(this._toggleBtn, this._leftBtn, this._rightBtn, del);
    this._cardTitle = title;
    area.appendChild(bar);

    const pinForm = document.createElement("ha-form");
    pinForm.className = "pin-form";
    pinForm.computeLabel = (s) => this._t("opt_" + s.name);
    pinForm.computeHelper = (s) => s.helper;
    pinForm.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      const v = ev.detail.value || {};
      this._do({ type: "pin", index: i, pin: v.pin, id: v.id || "" });
    });
    this._pinForm = pinForm;
    area.appendChild(pinForm);

    if (!customElements.get("hui-card-element-editor")) {
      const note = document.createElement("div");
      note.className = "notice";
      note.textContent = this._t("no_card_editor");
      area.appendChild(note);
      return;
    }
    const ed = document.createElement("hui-card-element-editor");
    ed.hass = this._hass;
    ed.lovelace = this._lovelace;
    ed.value = entryParts(cards[i]).card;
    ed.addEventListener("config-changed", (ev) => {
      ev.stopPropagation();
      const c = ev.detail && ev.detail.config;
      if (!c) return;
      if (ev.detail.guiModeAvailable !== undefined) this._guiModeAvailable = ev.detail.guiModeAvailable;
      this._do({ type: "edit", index: i, card: c });
    });
    ed.addEventListener("GUImode-changed", (ev) => {
      ev.stopPropagation();
      this._guiMode = ev.detail.guiMode;
      this._guiModeAvailable = ev.detail.guiModeAvailable;
      this._updateArea();
    });
    this._guiMode = true;
    this._guiModeAvailable = true;
    this._cardEditor = ed;
    area.appendChild(ed);
  }

  _updateArea() {
    const cards = this._config.cards;
    const i = this._selected;
    if (this._picker) {
      this._picker.hass = this._hass;
      this._picker.lovelace = this._lovelace;
      return;
    }
    if (i >= cards.length || !this._pinForm) return;
    const p = entryParts(cards[i]);
    const ids = computeIds(cards);
    this._cardTitle.textContent = (p.card && p.card.type) || "";
    this._leftBtn.disabled = i === 0;
    this._rightBtn.disabled = i === cards.length - 1;
    this._toggleBtn.path = this._guiMode ? ICONS.code : ICONS.visual;
    this._toggleBtn.label = this._t(this._guiMode ? "show_code" : "show_visual");
    this._toggleBtn.disabled = !this._guiModeAvailable;
    this._pinForm.hass = this._hass;
    this._setSchema(this._pinForm, this._pinSchema(p.id ? p.id : ids[i]));
    this._pinForm.data = { pin: p.pin || "none", id: p.id || "" };
    if (this._cardEditor) {
      this._cardEditor.hass = this._hass;
      this._cardEditor.value = p.card;
    }
  }
}

if (!customElements.get("usage-sort-card")) {
  customElements.define("usage-sort-card", UsageSortCard);
  if (!customElements.get("usage-sort-card-editor")) {
    customElements.define("usage-sort-card-editor", UsageSortCardEditor);
  }
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "usage-sort-card",
    name: "Usage sort card",
    description: "Stack que ordena os cards pelo uso, com fixação no início/fim.",
    preview: false,
    documentationURL: "https://github.com/diogocaseca/ha-usage-sort-card",
  });
  console.info(`%c USAGE-SORT-CARD %c v${USC_VERSION} `, "background:#c8371e;color:#fff", "");
}
