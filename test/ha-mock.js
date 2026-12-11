// Simulação mínima do navegador e do Home Assistant para testar o card no Node.
// Cada chamada de loadCard() cria um ambiente novo e isolado.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CARD_FILE = path.join(__dirname, "..", "usage-sort-card.js");

class FakeElement {
  constructor(tag) {
    this.tag = tag;
    this.style = {};
    this.children = [];
    this.listeners = {};
    this.connects = 0; // quantas vezes entrou no DOM
    this.animations = 0;
    this.attrs = {};
    this.observers = [];
  }
  get hidden() { return "hidden" in this.attrs; }
  set hidden(v) { this.toggleAttribute("hidden", !!v); }
  hasAttribute(n) { return n in this.attrs; }
  toggleAttribute(n, force) {
    const on = force === undefined ? !(n in this.attrs) : !!force;
    if (on) this.attrs[n] = ""; else delete this.attrs[n];
    this._mutated(n);
    return on;
  }
  // Simula o HA escondendo/mostrando um card: atributo hidden + display inline.
  setVisible(visible) {
    this.style.display = visible ? "" : "none";
    this.toggleAttribute("hidden", !visible);
    this.dispatch("card-visibility-changed");
  }
  _mutated(attributeName) {
    for (const o of this.observers) if (o.filter.includes(attributeName)) o.cb([{ attributeName }]);
  }
  appendChild(c) { this.children.push(c); c.connects++; return c; }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  prepend(c) { this.children.unshift(c); }
  replaceChild(n, o) { this.children[this.children.indexOf(o)] = n; }
  addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
  dispatch(name, props = {}) {
    for (const fn of this.listeners[name] || []) fn({ type: name, stopPropagation() {}, ...props });
  }
  querySelector() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
  animate() { this.animations++; }
}

// Servidor falso para frontend/get_user_data e frontend/set_user_data.
// Cada fakeHass é um usuário logado, com os próprios dados no servidor.
function fakeHass(initial = {}, userId = "u1") {
  const hass = {
    user: { id: userId },
    data: JSON.parse(JSON.stringify(initial)),
    failRead: false,
    failWrite: false,
    reads: 0,
    writes: 0,
    async callWS(msg) {
      if (msg.type === "frontend/get_user_data") {
        hass.reads++;
        if (hass.failRead) throw new Error("falha de rede simulada");
        return { value: hass.data[msg.key] };
      }
      if (msg.type === "frontend/set_user_data") {
        if (hass.failWrite) throw new Error("falha de rede simulada");
        hass.writes++;
        hass.data[msg.key] = JSON.parse(JSON.stringify(msg.value));
        return null;
      }
      throw new Error("mensagem inesperada: " + msg.type);
    },
  };
  return hass;
}

// Imita o <hui-card> do Home Assistant (cria o card de verdade no load()).
class FakeHuiCard extends FakeElement {
  constructor() { super("hui-card"); this.loaded = 0; }
  load() { this.loaded++; this.card = new FakeElement("card"); this.card.cfg = this.config; }
}

// Imitam as peças internas do editor do HA.
class FakeCardElementEditor extends FakeElement {
  constructor() { super("hui-card-element-editor"); this.toggled = 0; }
  toggleMode() { this.toggled++; }
}
class FakeCardPicker extends FakeElement { constructor() { super("hui-card-picker"); } }

function loadCard({ times = 1, localData = {}, huiCard = false, haEditors = false } = {}) {
  let Cls;
  let defines = 0;
  const registry = huiCard ? { "hui-card": FakeHuiCard } : {};
  if (haEditors) {
    registry["hui-card-element-editor"] = FakeCardElementEditor;
    registry["hui-card-picker"] = FakeCardPicker;
  }
  const env = {
    console: { ...console, info() {}, warn() {} },
    Promise, Date, Math, JSON, Map, Set, Object, Array, Number, String, Error,
    setTimeout, clearTimeout,
    CustomEvent: class {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; this.bubbles = init.bubbles; this.composed = init.composed; }
    },
    HTMLElement: class {
      dispatchEvent(ev) { (this.firedEvents = this.firedEvents || []).push(ev); return true; }
      attachShadow() {
        const wrap = new FakeElement("div");
        this.shadowRoot = { set innerHTML(_v) {}, querySelector: () => wrap, wrap };
      }
    },
    customElements: {
      get: (name) => registry[name],
      define: (name, c) => {
        if (registry[name]) throw new Error(`"${name}" já foi definido`);
        registry[name] = c;
        if (name === "usage-sort-card") { defines++; Cls = c; }
      },
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.targets = []; }
      observe(el, opts) { this.filter = opts.attributeFilter || []; el.observers.push(this); this.targets.push(el); }
      disconnect() { for (const el of this.targets) el.observers = el.observers.filter((o) => o !== this); this.targets = []; }
    },
    document: {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
      createElement: (tag) => (registry[tag] ? new registry[tag]() : new FakeElement(tag)),
    },
    localStorage: {
      d: { ...localData },
      getItem(k) { return k in this.d ? this.d[k] : null; },
      setItem(k, v) { this.d[k] = String(v); },
      removeItem(k) { delete this.d[k]; },
    },
    matchMedia: () => ({ matches: false }),
    loadCardHelpers: async () => ({
      createCardElement: (cfg) => Object.assign(new FakeElement("card"), { cfg }),
    }),
  };
  env.window = env;
  vm.createContext(env);
  // No navegador o arquivo é um módulo, com escopo próprio: o bloco simula isso.
  const src = "{" + fs.readFileSync(CARD_FILE, "utf8") + "\n}";
  for (let i = 0; i < times; i++) vm.runInContext(src, env);

  const create = async (config, hass) => {
    const card = new Cls();
    card.setConfig(config);
    if (hass) card.hass = hass;
    await card._ready;
    await new Promise((r) => setTimeout(r, 0)); // deixa o primeiro _reload terminar
    await card._saveChain;
    return card;
  };
  return { Card: Cls, Editor: registry["usage-sort-card-editor"], env, defines: () => defines, create };
}

// Ordem visível (pela propriedade CSS "order") como lista de ids.
const visibleOrder = (card) =>
  [...card._items].sort((a, b) => Number(a.wrap.style.order) - Number(b.wrap.style.order)).map((i) => i.id);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 864e5;

module.exports = { loadCard, fakeHass, visibleOrder, sleep, DAY };
