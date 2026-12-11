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
  }
  appendChild(c) { this.children.push(c); c.connects++; return c; }
  prepend(c) { this.children.unshift(c); }
  replaceChild(n, o) { this.children[this.children.indexOf(o)] = n; }
  addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
  dispatch(name) { for (const fn of this.listeners[name] || []) fn({ stopPropagation() {} }); }
  querySelector() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
  animate() { this.animations++; }
}

// Servidor falso para frontend/get_user_data e frontend/set_user_data.
function fakeHass(initial = {}) {
  const hass = {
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

function loadCard({ times = 1, localData = {} } = {}) {
  let Cls;
  let defines = 0;
  const env = {
    console: { ...console, info() {}, warn() {} },
    Promise, Date, Math, JSON, Map, Set, Object, Array, Number, String, Error,
    setTimeout, clearTimeout,
    HTMLElement: class {
      attachShadow() {
        const wrap = new FakeElement("div");
        this.shadowRoot = { set innerHTML(_v) {}, querySelector: () => wrap, wrap };
      }
    },
    customElements: {
      get: () => Cls,
      define: (_name, c) => { defines++; Cls = c; },
    },
    document: {
      visibilityState: "visible",
      addEventListener() {},
      removeEventListener() {},
      createElement: (tag) => new FakeElement(tag),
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
  return { Card: Cls, env, defines: () => defines, create };
}

// Ordem visível (pela propriedade CSS "order") como lista de ids.
const visibleOrder = (card) =>
  [...card._items].sort((a, b) => Number(a.wrap.style.order) - Number(b.wrap.style.order)).map((i) => i.id);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 864e5;

module.exports = { loadCard, fakeHass, visibleOrder, sleep, DAY };
