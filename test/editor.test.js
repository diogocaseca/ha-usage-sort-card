// Testes do editor visual. Rode com:  node --test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadCard, fakeHass } = require("./ha-mock.js");

// Objetos criados dentro da simulação têm outro Object.prototype: normaliza.
const plain = (o) => JSON.parse(JSON.stringify(o));
const tile = (entity) => ({ type: "tile", entity });
const glance = (title) => ({ type: "picture-glance", title, entities: [], image: "/local/x.jpg" });
const base = (cards, extra = {}) => ({ type: "custom:usage-sort-card", ...extra, cards });

// ---------- formulário de opções ----------

test("toFormData: padrões e reorder em segundos", () => {
  const { Editor } = loadCard();
  assert.deepEqual(plain(Editor.toFormData(base([tile("a.x")]))), {
    layout: "vertical", reorder_mode: "load", reorder_seconds: 30, half_life_days: 14,
    count_on: "click", storage: "user", storage_key: "usage_sort_card", show_counts: false,
  });
  const d = Editor.toFormData(base([], { reorder: 45, layout: "horizontal", scroll: true }));
  assert.equal(d.reorder_mode, "delay");
  assert.equal(d.reorder_seconds, 45);
  assert.equal(d.scroll, true);
  assert.equal(d.card_width, "160px");
});

test("fromFormData: tira opções iguais ao padrão e mantém chaves desconhecidas", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x")], { grid_options: { columns: 12 }, visibility: [{ condition: "user", users: ["x"] }] });
  const data = { ...Editor.toFormData(cfg), layout: "horizontal", reorder_mode: "delay", reorder_seconds: 20 };
  const out = plain(Editor.fromFormData(cfg, data));
  assert.deepEqual(out, {
    type: "custom:usage-sort-card",
    layout: "horizontal",
    reorder: 20,
    grid_options: { columns: 12 },
    visibility: [{ condition: "user", users: ["x"] }],
    cards: [tile("a.x")],
  });
  assert.deepEqual(Object.keys(out).at(-1), "cards");
});

test("fromFormData: volta ao padrão remove a chave; storage_key vazia vira o padrão", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x")], { reorder: "immediate", storage_key: "outra" });
  const out = Editor.fromFormData(cfg, { ...Editor.toFormData(cfg), reorder_mode: "load", storage_key: "  " });
  assert.equal("reorder" in out, false);
  assert.equal("storage_key" in out, false);
});

test("ida e volta pelo formulário não muda uma configuração completa", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x")], {
    layout: "horizontal", reorder: 10, half_life_days: 0, storage: "local", storage_key: "k",
    count_on: "action", scroll: true, card_width: "200px", show_counts: true,
  });
  assert.deepEqual(plain(Editor.fromFormData(cfg, Editor.toFormData(cfg))), cfg);
});

// ---------- ações nos cards ----------

test("fixar e desafixar: embrulha e desembrulha o card", () => {
  const { Editor } = loadCard();
  let cfg = base([tile("a.x")]);
  cfg = Editor.applyAction(cfg, { type: "pin", index: 0, pin: "start", id: "" }).config;
  assert.deepEqual(plain(cfg.cards[0]), { pin: "start", card: tile("a.x") });
  cfg = Editor.applyAction(cfg, { type: "pin", index: 0, pin: "none", id: "" }).config;
  assert.deepEqual(plain(cfg.cards[0]), tile("a.x"));
});

test("id definido pelo usuário é mantido; apagar o id não é desfeito", () => {
  const { Editor } = loadCard();
  let cfg = base([glance("Sala")]);
  cfg = Editor.applyAction(cfg, { type: "pin", index: 0, pin: "none", id: " sala " }).config;
  assert.deepEqual(plain(cfg.cards[0]), { id: "sala", card: glance("Sala") });
  cfg = Editor.applyAction(cfg, { type: "pin", index: 0, pin: "none", id: "" }).config;
  assert.deepEqual(plain(cfg.cards[0]), glance("Sala"));
});

test("editar card sem entidade fixa o id antigo, para não zerar a contagem", () => {
  const { Card, Editor } = loadCard();
  const cfg = base([glance("Sala"), tile("a.x")]);
  const c = new Card();
  c.setConfig(cfg);
  const oldId = c._items[0].id;

  const out = Editor.applyAction(cfg, { type: "edit", index: 0, card: { ...glance("Sala"), aspect_ratio: "60%" } }).config;
  assert.equal(out.cards[0].id, oldId);
  assert.equal(out.cards[0].card.aspect_ratio, "60%");
  c.setConfig(out);
  assert.equal(c._items[0].id, oldId);
  assert.deepEqual(plain(out.cards[1]), tile("a.x")); // o outro card não muda
});

test("editar card com entidade não precisa fixar id; trocar a entidade recomeça", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x")]);
  let out = Editor.applyAction(cfg, { type: "edit", index: 0, card: { ...tile("a.x"), name: "X" } }).config;
  assert.deepEqual(plain(out.cards[0]), { ...tile("a.x"), name: "X" });
  out = Editor.applyAction(cfg, { type: "edit", index: 0, card: tile("a.y") }).config;
  assert.deepEqual(plain(out.cards[0]), tile("a.y"));
});

test("editar mantém o pin e o id do card", () => {
  const { Editor } = loadCard();
  const cfg = base([{ pin: "end", id: "cenas", card: glance("Cenas") }]);
  const out = Editor.applyAction(cfg, { type: "edit", index: 0, card: glance("Cenas 2") }).config;
  assert.deepEqual(plain(out.cards[0]), { pin: "end", id: "cenas", card: glance("Cenas 2") });
});

test("adicionar card com a mesma entidade fixa o id do card que já existia", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("light.a")]);
  const r = Editor.applyAction(cfg, { type: "add", card: { type: "history-graph", entity: "light.a" } });
  assert.deepEqual(plain(r.config.cards[0]), { id: "light.a", card: tile("light.a") });
  assert.equal(r.config.cards.length, 2);
  assert.equal(r.selected, 1);
});

test("mover troca de lugar e acompanha a aba; fora dos limites não faz nada", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x"), tile("a.y")]);
  const r = Editor.applyAction(cfg, { type: "move", index: 0, delta: 1 });
  assert.deepEqual(plain(r.config.cards), [tile("a.y"), tile("a.x")]);
  assert.equal(r.selected, 1);
  const same = Editor.applyAction(cfg, { type: "move", index: 0, delta: -1 });
  assert.equal(same.config, cfg);
});

test("mover cards idênticos não troca as contagens entre eles", () => {
  const { Card, Editor } = loadCard();
  const cfg = base([glance("A"), glance("A")]);
  const c = new Card();
  c.setConfig(cfg);
  const [id0, id1] = c._items.map((i) => i.id);
  const out = Editor.applyAction(cfg, { type: "move", index: 0, delta: 1 }).config;
  c.setConfig(out);
  // o card que estava em 0 (id0) agora está em 1 e continua com id0
  assert.equal(c._items[1].id, id0);
  assert.equal(c._items[0].id, id1);
});

test("remover seleciona a aba anterior", () => {
  const { Editor } = loadCard();
  const cfg = base([tile("a.x"), tile("a.y"), tile("a.z")]);
  const r = Editor.applyAction(cfg, { type: "delete", index: 2 });
  assert.deepEqual(plain(r.config.cards), [tile("a.x"), tile("a.y")]);
  assert.equal(r.selected, 1);
  assert.equal(Editor.applyAction(cfg, { type: "delete", index: 0 }).selected, 0);
});

// ---------- elemento do editor ----------

test("getConfigElement devolve o editor do card", async () => {
  const { Card } = loadCard();
  const el = await Card.getConfigElement();
  assert.equal(typeof el.setConfig, "function");
});

const openEditor = (cfg) => {
  const { Editor, env } = loadCard({ haEditors: true });
  const ed = new Editor();
  const hass = fakeHass();
  hass.language = "pt-BR";
  ed.hass = hass;
  ed.setConfig(cfg);
  const last = () => ed.firedEvents && ed.firedEvents.at(-1).detail.config;
  return { ed, env, last };
};

test("editor: mudar opções gera config-changed", () => {
  const { ed, last } = openEditor(base([tile("a.x")]));
  ed._optsForm.dispatch("value-changed", { detail: { value: { ...ed._optsForm.data, layout: "horizontal" } } });
  assert.equal(last().layout, "horizontal");
  assert.equal(ed.firedEvents.at(-1).bubbles, true);
});

test("editor: fixar pelo formulário da aba", () => {
  const { ed, last } = openEditor(base([tile("a.x"), tile("a.y")]));
  ed._pinForm.dispatch("value-changed", { detail: { value: { pin: "end", id: "" } } });
  assert.deepEqual(plain(last().cards[0]), { pin: "end", card: tile("a.x") });
});

test("editor: editar no editor de card do HA fixa o id e mantém o editor aberto", () => {
  const { ed, last } = openEditor(base([glance("Sala")]));
  const cardEditor = ed._cardEditor;
  cardEditor.dispatch("config-changed", { detail: { config: { ...glance("Sala"), title: "Sala!" } } });
  assert.match(last().cards[0].id, /^h/);
  assert.equal(last().cards[0].card.title, "Sala!");
  assert.equal(ed._cardEditor, cardEditor); // não recriou (não perde o foco)
});

test("editor: config-changed igual ao atual não dispara nada", () => {
  const { ed } = openEditor(base([tile("a.x")]));
  ed._cardEditor.dispatch("config-changed", { detail: { config: tile("a.x") } });
  assert.equal(ed.firedEvents, undefined);
});

test("editor: adicionar pelo seletor de card do HA", () => {
  const { ed, last } = openEditor(base([tile("a.x")]));
  ed._addBtn.dispatch("click");
  assert.ok(ed._picker);
  ed._picker.dispatch("config-changed", { detail: { config: tile("a.new") } });
  assert.deepEqual(plain(last().cards), [tile("a.x"), tile("a.new")]);
  assert.equal(ed._selected, 1);
  assert.ok(ed._cardEditor);
});

test("editor: alternar para o editor de código", () => {
  const { ed } = openEditor(base([tile("a.x")]));
  ed._toggleBtn.dispatch("click");
  assert.equal(ed._cardEditor.toggled, 1);
});

test("editor: sem as peças do HA mostra um aviso em vez de quebrar", () => {
  const { Editor } = loadCard();
  const ed = new Editor();
  ed.hass = fakeHass();
  assert.doesNotThrow(() => ed.setConfig(base([tile("a.x")])));
  assert.equal(ed._cardEditor, null);
});

test("textos em português e inglês têm as mesmas chaves", () => {
  const fs = require("node:fs");
  const src = fs.readFileSync(require("node:path").join(__dirname, "..", "usage-sort-card.js"), "utf8");
  const block = (lang) => {
    const m = src.match(new RegExp(`\\n  ${lang}: \\{([\\s\\S]*?)\\n  \\},`));
    return [...m[1].matchAll(/^\s+(\w+):/gm)].map((x) => x[1]).sort();
  };
  assert.deepEqual(block("pt"), block("en"));
});
