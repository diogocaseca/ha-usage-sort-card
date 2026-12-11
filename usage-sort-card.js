/*
 * usage-sort-card — card de stack para o Home Assistant que ordena os cards
 * filhos pelo uso (mais usados primeiro), com layout horizontal ou vertical
 * e cards fixados no início ou no fim.
 */
const USC_VERSION = "1.2.2";

const hash = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

const isEntry = (v) => v && typeof v === "object" && typeof v.s === "number" && typeof v.t === "number";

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
    const c = {
      layout: "vertical",
      reorder: "load",          // load | immediate | <segundos>
      half_life_days: 14,       // 0 = sem esquecimento
      storage: "user",          // user (servidor, por usuário) | local (navegador)
      storage_key: "usage_sort_card",
      count_on: "click",        // click (qualquer toque) | action (só hass-action)
      scroll: false,
      card_width: "160px",
      show_counts: false,
      ...config,
    };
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

    const entries = config.cards.map((entry) => {
      const wrapped = entry && entry.card && typeof entry.card === "object";
      return { entry, wrapped, cardConfig: wrapped ? entry.card : entry };
    });
    // Entidades que aparecem em mais de um card recebem um id com hash da
    // configuração, para não depender da posição no YAML.
    const entityCount = {};
    for (const e of entries) {
      const ent = e.cardConfig && e.cardConfig.entity;
      if (ent) entityCount[ent] = (entityCount[ent] || 0) + 1;
    }
    const seen = new Set();
    this._items = entries.map(({ entry, wrapped, cardConfig }, idx) => {
      const ent = cardConfig && cardConfig.entity;
      let id = (wrapped && entry.id) ||
        (ent && entityCount[ent] === 1 ? ent : null) ||
        (ent ? ent + "|" : "h") + hash(JSON.stringify(cardConfig));
      while (seen.has(id)) id += "_";
      seen.add(id);
      const pin = wrapped && ["start", "end"].includes(entry.pin) ? entry.pin : null;
      return { id, pin, idx, config: cardConfig, el: null, wrap: null };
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

if (!customElements.get("usage-sort-card")) {
  customElements.define("usage-sort-card", UsageSortCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "usage-sort-card",
    name: "Usage sort card",
    description: "Stack que ordena os cards pelo uso, com fixação no início/fim.",
  });
  console.info(`%c USAGE-SORT-CARD %c v${USC_VERSION} `, "background:#c8371e;color:#fff", "");
}
