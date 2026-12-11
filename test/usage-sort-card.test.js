// Testes do usage-sort-card. Rode com:  node --test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadCard, fakeHass, visibleOrder, sleep, DAY } = require("./ha-mock.js");

const KEY = "usage_sort_card";
const tile = (entity) => ({ type: "tile", entity });
const entry = (s, agoMs = 0, n = s) => ({ s, t: Date.now() - agoMs, n });

// ---------- carregamento e configuração ----------

test("carregar o arquivo duas vezes não dá erro e registra o card uma vez só", () => {
  const { defines } = loadCard({ times: 2 });
  assert.equal(defines(), 1);
});

test("a configuração inicial do seletor de cards é válida", () => {
  const { Card } = loadCard();
  assert.doesNotThrow(() => new Card().setConfig(Card.getStubConfig()));
});

test("configurações inválidas mostram erro", () => {
  const { Card } = loadCard();
  const bad = [
    {},
    { cards: [] },
    { layout: "diagonal", cards: [tile("a.x")] },
    { reorder: "abc", cards: [tile("a.x")] },
    { reorder: -1, cards: [tile("a.x")] },
    { reorder: "", cards: [tile("a.x")] },
    { storage: "nuvem", cards: [tile("a.x")] },
    { count_on: "hover", cards: [tile("a.x")] },
  ];
  for (const cfg of bad) {
    assert.throws(() => new Card().setConfig(cfg), /usage-sort-card/, JSON.stringify(cfg));
  }
});

test('reorder aceita número entre aspas ("30")', () => {
  const { Card } = loadCard();
  const c = new Card();
  c.setConfig({ reorder: "30", cards: [tile("a.x")] });
  assert.equal(c._config.reorder, 30);
});

// ---------- ordem e fixação ----------

test("fixados no início e no fim; soltos ordenados pelo uso", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "a.z": entry(3), "a.y": entry(1), "a.end": entry(99) } });
  const card = await create({
    cards: [
      { pin: "end", card: tile("a.end") },
      tile("a.x"),
      tile("a.y"),
      { pin: "start", card: tile("a.start") },
      tile("a.z"),
    ],
  }, hass);
  assert.deepEqual(visibleOrder(card), ["a.start", "a.z", "a.y", "a.x", "a.end"]);
});

test("vários fixados do mesmo lado ficam na ordem do YAML, mesmo com cliques", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "p.2": entry(50), "q.2": entry(50) } });
  const card = await create({
    cards: [
      { pin: "start", card: tile("p.1") },
      { pin: "start", card: tile("p.2") },
      tile("a.x"),
      { pin: "end", card: tile("q.1") },
      { pin: "end", card: tile("q.2") },
    ],
  }, hass);
  assert.deepEqual(visibleOrder(card), ["p.1", "p.2", "a.x", "q.1", "q.2"]);
});

test("pin escrito direto no card (sem card:) é ignorado", () => {
  const { Card } = loadCard();
  const c = new Card();
  c.setConfig({ cards: [{ ...tile("a.x"), pin: "start" }] });
  assert.equal(c._items[0].pin, null);
});

test("empate: desempata pelo uso mais recente e depois pela ordem do YAML", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "a.b": entry(2, 0), "a.c": entry(2, 5000) } });
  const card = await create({
    half_life_days: 0,
    cards: [tile("a.a"), tile("a.c"), tile("a.b"), tile("a.d")],
  }, hass);
  assert.deepEqual(visibleOrder(card), ["a.b", "a.c", "a.a", "a.d"]);
});

test("meia-vida: cliques antigos valem menos; half_life_days 0 desliga", () => {
  const { Card } = loadCard();
  const c = new Card();
  c.setConfig({ half_life_days: 14, cards: [tile("a.x")] });
  c._stats = { "a.x": entry(6, 28 * DAY) };
  assert.ok(Math.abs(c._score("a.x") - 1.5) < 1e-6);

  c.setConfig({ half_life_days: 0, cards: [tile("a.x")] });
  c._stats = { "a.x": entry(6, 28 * DAY) };
  assert.equal(c._score("a.x"), 6);
});

// ---------- ids ----------

test("id: usa a entidade, ou o id informado, ou um hash", () => {
  const { Card } = loadCard();
  const c = new Card();
  c.setConfig({ cards: [tile("a.x"), { id: "meu", card: tile("a.y") }, { type: "markdown", content: "oi" }] });
  const ids = c._items.map((i) => i.id);
  assert.equal(ids[0], "a.x");
  assert.equal(ids[1], "meu");
  assert.match(ids[2], /^h/);
});

test("id: mesma entidade em dois cards não depende da posição no YAML", () => {
  const { Card } = loadCard();
  const A = tile("light.a");
  const B = { type: "history-graph", entity: "light.a" };
  const ids = (cards) => { const c = new Card(); c.setConfig({ cards }); return c._items.map((i) => i.id); };
  const [a1, b1] = ids([A, B]);
  const [b2, a2] = ids([B, A]);
  assert.notEqual(a1, b1);
  assert.equal(a1, a2);
  assert.equal(b1, b2);
});

// ---------- contagem de uso ----------

test("um toque conta e é salvo no servidor; toque duplo rápido conta uma vez", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, hass);
  card._items[1].wrap.dispatch("click");
  card._items[1].wrap.dispatch("click");
  await card._saveChain;
  assert.equal(hass.data[KEY]["a.y"].n, 1);
});

// Toque no celular: o HA chama preventDefault() no touchend e não há "click".
const touchTap = (wrap, { dx = 0, dy = 0, id = 1 } = {}) => {
  wrap.dispatch("pointerdown", { pointerId: id, pointerType: "touch", isPrimary: true, button: 0, clientX: 100, clientY: 100 });
  wrap.dispatch("pointerup", { pointerId: id, pointerType: "touch", isPrimary: true, button: 0, clientX: 100 + dx, clientY: 100 + dy });
};

test("toque no celular (sem click) conta", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, hass);
  touchTap(card._items[1].wrap);
  await card._saveChain;
  assert.equal(hass.data[KEY]["a.y"].n, 1);
});

test("toque que dispara pointerup, click e hass-action conta uma vez", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  const w = card._items[0].wrap;
  touchTap(w);
  w.dispatch("hass-action");
  w.dispatch("click");
  assert.equal(card._stats["a.x"].n, 1);
});

test("arrastar o dedo ou rolar a tela não conta", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  const w = card._items[0].wrap;
  touchTap(w, { dy: 40 }); // arrastou
  w.dispatch("pointerdown", { pointerId: 2, pointerType: "touch", isPrimary: true, button: 0, clientX: 0, clientY: 0 });
  w.dispatch("pointercancel", { pointerId: 2 }); // o navegador assumiu a rolagem
  w.dispatch("pointerup", { pointerId: 2, pointerType: "touch", clientX: 0, clientY: 0 });
  assert.equal(card._stats["a.x"], undefined);
});

test("botão direito do mouse não conta", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  const w = card._items[0].wrap;
  w.dispatch("pointerdown", { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 2, clientX: 0, clientY: 0 });
  w.dispatch("pointerup", { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 2, clientX: 0, clientY: 0 });
  assert.equal(card._stats["a.x"], undefined);
});

test("só hass-action (ação pelo teclado, por exemplo) também conta", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  card._items[0].wrap.dispatch("hass-action");
  assert.equal(card._stats["a.x"].n, 1);
});

test("toque no celular com reorder: immediate reordena", async () => {
  const { create } = loadCard();
  const card = await create({ reorder: "immediate", cards: [tile("a.x"), tile("a.y")] }, fakeHass());
  touchTap(card._items[1].wrap);
  await sleep(400);
  assert.deepEqual(visibleOrder(card), ["a.y", "a.x"]);
});

test('count_on: action conta só "hass-action", não cliques', async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ count_on: "action", cards: [tile("a.x")] }, hass);
  card._items[0].wrap.dispatch("click");
  touchTap(card._items[0].wrap);
  assert.equal(card._stats["a.x"], undefined);
  card._items[0].wrap.dispatch("hass-action");
  assert.equal(card._stats["a.x"].n, 1);
});

test("no editor (preview) e no modo de edição os toques não contam", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  card.preview = true;
  card._items[0].wrap.dispatch("click");
  card.preview = false;
  card.editMode = true;
  card._items[0].wrap.dispatch("click");
  assert.equal(card._stats["a.x"], undefined);
});

test("preview e editMode são repassados aos cards filhos, inclusive após ll-rebuild", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, fakeHass());
  card.preview = true;
  card.editMode = true;
  assert.ok(card._items.every((i) => i.el.preview === true && i.el.editMode === true));

  const old = card._items[0].el;
  old.dispatch("ll-rebuild");
  const fresh = card._items[0].el;
  assert.notEqual(fresh, old);
  assert.equal(fresh.preview, true);
  assert.equal(card._items[0].wrap.children.includes(fresh), true);
});

// ---------- cards que somem (condicionais / visibility) ----------

test("com <hui-card> disponível, usa ele como os stacks nativos", async () => {
  const { create } = loadCard({ huiCard: true });
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  const el = card._items[0].el;
  assert.equal(el.tag, "hui-card");
  assert.equal(el.loaded, 1);
  assert.deepEqual(el.config, tile("a.x"));
  card.preview = true;
  assert.equal(el.preview, true);
});

for (const huiCard of [true, false]) {
  test(`card escondido não deixa espaço sobrando (${huiCard ? "hui-card" : "sem hui-card"})`, async () => {
    const { create } = loadCard({ huiCard });
    const card = await create({ cards: [tile("a.x"), { type: "conditional", conditions: [], card: tile("a.y") }] }, fakeHass());
    const it = card._items[1];
    assert.equal(it.wrap.hidden, false);
    it.el.setVisible(false);
    assert.equal(it.wrap.hidden, true);
    it.el.setVisible(true);
    assert.equal(it.wrap.hidden, false);
  });
}

test("card que já nasce escondido também esconde a caixa", async () => {
  const { Card, env } = loadCard({ huiCard: true });
  const origLoad = env.customElements.get("hui-card").prototype.load;
  env.customElements.get("hui-card").prototype.load = function () {
    origLoad.call(this);
    this.style.display = "none";
    this.attrs.hidden = ""; // sem disparar observer: já estava assim ao entrar
  };
  const card = new Card();
  card.setConfig({ cards: [tile("a.x")] });
  await card._ready;
  assert.equal(card._items[0].wrap.hidden, true);
});

test("só o evento card-visibility-changed já basta para atualizar", async () => {
  const { create } = loadCard({ huiCard: true });
  const card = await create({ cards: [tile("a.x")] }, fakeHass());
  const it = card._items[0];
  it.el.observers = []; // sem MutationObserver
  it.el.style.display = "none";
  it.el.dispatch("card-visibility-changed");
  assert.equal(it.wrap.hidden, true);
});

// ---------- quando a ordem muda ----------

test("reorder: load só muda a ordem ao recarregar", async () => {
  const { create } = loadCard();
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, fakeHass());
  card._items[1].wrap.dispatch("click");
  await card._saveChain;
  await sleep(400);
  assert.deepEqual(visibleOrder(card), ["a.x", "a.y"]);
  await card._reload();
  assert.deepEqual(visibleOrder(card), ["a.y", "a.x"]);
});

test("reorder: immediate muda a ordem logo após o toque", async () => {
  const { create } = loadCard();
  const card = await create({ reorder: "immediate", cards: [tile("a.x"), tile("a.y")] }, fakeHass());
  card._items[1].wrap.dispatch("click");
  await sleep(400);
  assert.deepEqual(visibleOrder(card), ["a.y", "a.x"]);
});

test("reordenar usa CSS order e não tira os cards da página", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ cards: [tile("a.x"), tile("a.y"), tile("a.z")] }, hass);
  const connectsBefore = card._items.map((i) => i.wrap.connects);
  card._stats["a.z"] = entry(10);
  card._apply(true);
  assert.deepEqual(visibleOrder(card), ["a.z", "a.x", "a.y"]);
  assert.deepEqual(card._items.map((i) => i.wrap.connects), connectsBefore);
  assert.deepEqual(card.shadowRoot.wrap.children.length, 3);
});

// ---------- armazenamento ----------

test("se a leitura do servidor falha, nada é gravado e tenta de novo depois", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "a.x": entry(5, 5000), "outro.card": entry(2, 9000) } });
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, hass);

  hass.failRead = true;
  card._items[1].wrap.dispatch("click");
  await card._saveChain;
  assert.equal(hass.writes, 0);
  assert.equal(card._pending, true);

  hass.failRead = false;
  await card._reload();
  await card._saveChain;
  assert.deepEqual(Object.keys(hass.data[KEY]).sort(), ["a.x", "a.y", "outro.card"]);
  assert.equal(card._pending, false);
});

test("se a gravação falha, tenta de novo no próximo reload", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ cards: [tile("a.x")] }, hass);
  hass.failWrite = true;
  card._items[0].wrap.dispatch("click");
  await card._saveChain;
  assert.equal(card._pending, true);

  hass.failWrite = false;
  await card._reload();
  await card._saveChain;
  assert.equal(hass.data[KEY]["a.x"].n, 1);
  assert.equal(card._pending, false);
});

test("salvar preserva dados de outros aparelhos e fica com o mais recente de cada card", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, hass);
  // outro aparelho grava depois que este card carregou
  hass.data[KEY] = { "a.x": entry(9, 0, 9), "outro.card": entry(1) };
  card._items[1].wrap.dispatch("click");
  await card._saveChain;
  assert.equal(hass.data[KEY]["a.x"].n, 9);
  assert.equal(hass.data[KEY]["a.y"].n, 1);
  assert.ok(hass.data[KEY]["outro.card"]);
  assert.equal(card._stats["a.x"].n, 9);
});

test("dados corrompidos no servidor são ignorados", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "a.x": null, "a.y": "lixo", "a.z": entry(3) } });
  const card = await create({ cards: [tile("a.x"), tile("a.y"), tile("a.z")] }, hass);
  assert.deepEqual(visibleOrder(card), ["a.z", "a.x", "a.y"]);
  assert.equal(card._stats["a.x"], undefined);
});

test("com storage user, abre na última ordem conhecida antes de o servidor responder", async () => {
  const { create, env } = loadCard();
  const cards = [tile("a.x"), tile("a.y")];
  await create({ cards }, fakeHass({ [KEY]: { "a.y": entry(4) } }));
  assert.ok(env.localStorage.getItem(KEY + "__cache__u1"));

  const offline = await create({ cards }); // sem hass: só a cópia local
  assert.equal(offline._hadCache, true);
  assert.deepEqual(visibleOrder(offline), ["a.y", "a.x"]);
});

test("dois usuários no mesmo navegador: um não herda as contagens do outro", async () => {
  const { create, env } = loadCard();
  const cards = [tile("a.x"), tile("a.y")];
  const ana = fakeHass({ [KEY]: { "a.y": entry(4) } }, "ana");
  const beto = fakeHass({}, "beto");

  const cardAna = await create({ cards }, ana);
  assert.deepEqual(visibleOrder(cardAna), ["a.y", "a.x"]);

  const cardBeto = await create({ cards }, beto);
  assert.deepEqual(visibleOrder(cardBeto), ["a.x", "a.y"]);
  cardBeto._items[0].wrap.dispatch("click");
  await cardBeto._saveChain;
  assert.deepEqual(Object.keys(beto.data[KEY]), ["a.x"]);
  assert.equal(JSON.parse(env.localStorage.getItem(KEY + "__cache__ana"))["a.y"].n, 4);
  assert.equal(JSON.parse(env.localStorage.getItem(KEY + "__cache__beto"))["a.y"], undefined);
});

test("trocar de usuário com o card aberto descarta as contagens do anterior", async () => {
  const { create } = loadCard();
  const ana = fakeHass({ [KEY]: { "a.y": entry(4) } }, "ana");
  const beto = fakeHass({}, "beto");
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, ana);
  assert.deepEqual(visibleOrder(card), ["a.y", "a.x"]);

  card.hass = beto;
  await sleep(0);
  assert.deepEqual(visibleOrder(card), ["a.x", "a.y"]);
  card._items[0].wrap.dispatch("click");
  await card._saveChain;
  assert.deepEqual(Object.keys(beto.data[KEY]), ["a.x"]);
  assert.deepEqual(Object.keys(ana.data[KEY]), ["a.y"]);
});

test("um save na fila de um usuário não é gravado para o próximo", async () => {
  const { create } = loadCard();
  const ana = fakeHass({}, "ana");
  const beto = fakeHass({}, "beto");
  const card = await create({ cards: [tile("a.x")] }, ana);
  card._items[0].wrap.dispatch("click"); // save da Ana entra na fila
  card.hass = beto;                       // troca antes de o save rodar
  await card._saveChain;
  assert.equal(beto.data[KEY], undefined);
});

test("apaga a cópia local antiga, sem usuário (v1.1)", async () => {
  const old = JSON.stringify({ "a.y": entry(9) });
  const { create, env } = loadCard({ localData: { [KEY + "__cache"]: old } });
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, fakeHass({}, "beto"));
  assert.equal(env.localStorage.getItem(KEY + "__cache"), null);
  assert.deepEqual(visibleOrder(card), ["a.x", "a.y"]);
});

test("mudar a storage_key do mesmo card não mistura as contagens", async () => {
  const { create } = loadCard();
  const hass = fakeHass({ [KEY]: { "a.y": entry(4) } });
  const card = await create({ cards: [tile("a.x"), tile("a.y")] }, hass);
  card.setConfig({ storage_key: "nova", cards: [tile("a.x"), tile("a.y")] });
  assert.equal(Object.keys(card._stats).length, 0);
});

test("storage: local guarda no navegador e não usa o servidor", async () => {
  const { create, env } = loadCard();
  const hass = fakeHass();
  const cards = [tile("a.x"), tile("a.y")];
  const card = await create({ storage: "local", cards }, hass);
  card._items[1].wrap.dispatch("click");
  await card._saveChain;
  assert.equal(hass.reads + hass.writes, 0);
  assert.equal(JSON.parse(env.localStorage.getItem(KEY))["a.y"].n, 1);

  const again = await create({ storage: "local", cards }, hass);
  assert.deepEqual(visibleOrder(again), ["a.y", "a.x"]);
});

test("storage_key diferente separa as contagens", async () => {
  const { create } = loadCard();
  const hass = fakeHass();
  const card = await create({ storage_key: "outra", cards: [tile("a.x")] }, hass);
  card._items[0].wrap.dispatch("click");
  await card._saveChain;
  assert.ok(hass.data.outra["a.x"]);
  assert.equal(hass.data[KEY], undefined);
});

// ---------- tamanho ----------

test("getCardSize soma no vertical e pega o maior no horizontal", async () => {
  const { create } = loadCard();
  const cards = [tile("a.x"), tile("a.y"), tile("a.z")];
  assert.equal(await (await create({ layout: "vertical", cards })).getCardSize(), 3);
  assert.equal(await (await create({ layout: "horizontal", cards })).getCardSize(), 1);
});

test("getGridOptions: 12 colunas no horizontal, 6 no vertical", async () => {
  const { create } = loadCard();
  const cards = [tile("a.x")];
  assert.equal((await create({ layout: "horizontal", cards })).getGridOptions().columns, 12);
  assert.equal((await create({ layout: "vertical", cards })).getGridOptions().columns, 6);
});
