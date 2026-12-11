# usage-sort-card

Card para o Home Assistant que funciona como um `horizontal-stack` / `vertical-stack`, mas **ordena os cards pelo uso**: quanto mais você toca num card, mais perto do início ele fica. Também dá para **fixar** cards no início ou no fim.

## Instalação

### Pelo Marketplace (Home Assistant 2026.11 ou mais novo, recomendado)

A partir do Home Assistant 2026.11, o HACS faz parte do Home Assistant com o nome **Marketplace**. O Marketplace só aparece para administradores.

[![Abrir no Marketplace](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=diogocaseca&repository=ha-usage-sort-card&category=plugin)

Ou, passo a passo:

1. Vá em **Configurações → Marketplace**.
2. No canto superior direito, clique em **Adicionar por link** (*Add from link*).
3. Em **Link do GitHub**, cole `https://github.com/diogocaseca/ha-usage-sort-card` (ou só `diogocaseca/ha-usage-sort-card`) e clique em **Adicionar**.
   - Na primeira vez, o Marketplace pede para conectar uma conta do GitHub. É preciso para adicionar repositórios que não estão no catálogo.
   - O tipo é detectado sozinho. Se ele perguntar, escolha **Dashboard** (Painel).
4. Abra **Usage Sort Card** e instale.
5. Recarregue o navegador (Ctrl+F5).

O Marketplace adiciona o recurso do painel sozinho (`/local/community/ha-usage-sort-card/usage-sort-card.js`) e avisa quando houver atualização. Se os seus recursos de painel são configurados em YAML, ele não consegue adicionar sozinho: a tela de instalação mostra o recurso para você copiar para o YAML.

### Pelo HACS (Home Assistant 2026.10 ou mais antigo)

1. Abra o **HACS** e clique em **⋮ → Repositórios personalizados**.
2. Em **Repositório**, cole `https://github.com/diogocaseca/ha-usage-sort-card` e, em **Tipo**, escolha **Painel** (Dashboard).
3. Procure **Usage Sort Card** no HACS e clique em **Baixar**.
4. Recarregue o navegador (Ctrl+F5).

O HACS adiciona o recurso sozinho (`/hacsfiles/ha-usage-sort-card/usage-sort-card.js`). Ao atualizar para o Home Assistant 2026.11, a instalação passa para o Marketplace automaticamente e o caminho `/hacsfiles/` continua funcionando.

### Manual

1. Copie `usage-sort-card.js` para `/config/www/usage-sort-card.js`.
2. Em **Configurações → Painéis → ⋮ → Recursos**, adicione o recurso abaixo. Se o menu **Recursos** não aparecer, ligue o **Modo avançado** no seu perfil de usuário.
   - URL: `/local/usage-sort-card.js?v=1`
   - Tipo: **Módulo JavaScript**
3. Recarregue o navegador (Ctrl+F5). No console deve aparecer `USAGE-SORT-CARD v1.3.0`.

Ao atualizar o arquivo, aumente o `?v=` do recurso para evitar cache. Carregar o arquivo duas vezes (por exemplo, com dois `?v=` diferentes) não quebra nada: a segunda cópia é ignorada. Se você mudar da instalação manual para o Marketplace ou o HACS, apague o recurso `/local/usage-sort-card.js` antigo.

## Exemplo

```yaml
type: custom:usage-sort-card
layout: horizontal        # horizontal | vertical
reorder: load             # load | immediate | número de segundos
half_life_days: 14
cards:
  # Card fixado no início (formato com "card:")
  - pin: start
    card:
      type: tile
      entity: alarm_control_panel.casa

  # Cards soltos: escreva normalmente, como num stack comum
  - type: tile
    entity: light.sala
  - type: tile
    entity: light.quarto
  - type: tile
    entity: climate.ar_quarto

  # Card fixado no fim, com id próprio
  - pin: end
    id: cenas
    card:
      type: button
      name: Cenas
      tap_action:
        action: navigate
        navigation_path: /dashboard-casa/cenas
```

Para rolar na horizontal em vez de espremer os cards:

```yaml
layout: horizontal
scroll: true
card_width: 170px
```

## Editor visual

O card pode ser configurado pela tela de edição do dashboard, sem escrever YAML:

- **Opções gerais** no topo: layout, quando reordenar, meia-vida, o que conta como uso, onde salvar, chave das contagens, rolagem lateral e mostrar contagens.
- **Uma aba por card**, como no `vertical-stack`. Abas marcadas com ⇤ estão fixadas no início e com ⇥ no fim. Em cada aba:
  - **Fixar**: não (ordena pelo uso), no início ou no fim;
  - **id**: identificador das contagens. Vazio usa o id automático, mostrado logo abaixo do campo;
  - o **editor do próprio card**, visual ou de código (botão `{ }`);
  - botões para **mover** o card na lista e **remover**.
- O **+** abre o seletor de cards do Home Assistant para adicionar um card novo.

Editar um card sem `entity` (como `picture-glance`) mudaria o id automático dele e zeraria a contagem. Para evitar isso, o editor grava o id que ele já tinha no campo `id` antes de salvar a mudança.

A lista de cards usa o editor de cards e o seletor de cards do próprio Home Assistant, que não são uma API oficial para cards personalizados. Se uma atualização do Home Assistant mudar essas peças, a aba mostra um aviso e o card continua funcionando: edite pelo editor de código do card inteiro.

## Opções

| Opção | Padrão | O que faz |
|---|---|---|
| `layout` | `vertical` | `horizontal` ou `vertical` |
| `reorder` | `load` | Quando a nova ordem é aplicada. `load`: ao abrir o dashboard ou voltar para ele. `immediate`: logo após o toque. Número (ex.: `30` ou `"30"`): depois de N segundos sem toques. Outro valor dá erro |
| `half_life_days` | `14` | Meia-vida dos cliques. Um clique de 14 dias atrás vale metade de um de hoje. `0` desliga (conta tudo para sempre) |
| `storage` | `user` | `user`: salva no servidor do HA, **separado por usuário** do HA. A ordem segue a pessoa no celular, no tablet e no computador. `local`: salva só neste navegador, **compartilhado** por todos os usuários que entrarem nele |
| `storage_key` | `usage_sort_card` | Chave onde os dados ficam. Todos os cards com a mesma chave **compartilham as contagens**: a mesma luz em dois dashboards soma os cliques dos dois. Use chaves diferentes para ter contagens separadas |
| `count_on` | `click` | `click`: qualquer toque no card, com mouse, dedo ou teclado. Arrastar o dedo ou rolar a tela não conta. `action`: só quando o card dispara uma ação do HA (`hass-action`, como tap ou hold). Cards personalizados que navegam por conta própria podem não disparar essa ação; nesse caso, use `click` |
| `scroll` | `false` | No horizontal, rola de lado em vez de dividir a largura |
| `card_width` | `160px` | Largura de cada card com `scroll: true` |
| `show_counts` | `false` | Mostra um selo com cliques e pontuação (bom para testar) |

Cada item de `cards` pode ser um card normal ou `{ card, pin, id }`:

- `pin`: `start` ou `end`. Os fixados ficam na ordem em que estão no YAML.
- `id`: identificador estável da contagem. Se omitido:
  - card com `entity` única na lista: usa o `entity`;
  - mesma `entity` em mais de um card (ex.: um `tile` e um `history-graph` da mesma luz): `entity` + hash da configuração;
  - card sem entidade: hash da configuração.

  O hash muda quando você edita o card, e isso zera a contagem dele. Use `id` nos cards que você costuma editar.

### Cards que aparecem só às vezes

Cards `conditional` e cards com `visibility:` funcionam como num stack comum. Quando um card fica escondido, ele não ocupa espaço nenhum: nem o card nem o espaçamento entre os cards. Ele continua no mesmo lugar da ordem e volta para lá quando aparecer de novo.

```yaml
cards:
  - type: tile
    entity: light.sala
  - type: tile
    entity: media_player.tv
    visibility:
      - condition: state
        entity: media_player.tv
        state_not: "off"
```

## Como a ordem é calculada

```
início = cards com pin: start, na ordem do YAML
soltos = demais cards, por pontuação ↓, depois último uso ↓, depois ordem do YAML
fim    = cards com pin: end, na ordem do YAML
```

Pontuação a cada toque: `pontuação_atual × 0,5^(dias_desde_último_uso / half_life_days) + 1`.

A ordem é aplicada com a propriedade CSS `order`: os cards nunca são removidos e recolocados na página, então câmeras ao vivo e iframes não reiniciam. A ordem de navegação pelo teclado (Tab) continua sendo a do YAML.

Com `storage: user`, o card guarda no navegador uma cópia das contagens de cada usuário e já abre na última ordem conhecida, sem esperar o servidor. A cópia de um usuário nunca é usada para outro: num tablet em que várias pessoas trocam de usuário, cada uma vê e grava só as próprias contagens. Se a leitura ou a gravação no servidor falhar, nada é sobrescrito: o card tenta de novo no próximo toque ou ao reabrir o dashboard.

## View de seções

O card ocupa a largura inteira (12 colunas) no layout `horizontal` e meia largura (6 colunas) no `vertical`. Para mudar, use `grid_options`:

```yaml
grid_options:
  columns: 12
```

No modo de edição do dashboard e no editor de cards, os toques não são contados.

## Zerar as contagens

O jeito mais simples é mudar o `storage_key`.

Para zerar a chave atual do usuário logado, rode no console do navegador (F12) com o HA aberto:

```js
Object.keys(localStorage)
  .filter((k) => k.startsWith("usage_sort_card__"))
  .forEach((k) => localStorage.removeItem(k));
document.querySelector("home-assistant").hass.callWS({
  type: "frontend/set_user_data", key: "usage_sort_card", value: {}
}).then(() => location.reload());
```

Faça isso com o dashboard fechado nos outros aparelhos, ou recarregue-os em seguida. Um aparelho com o dashboard aberto ainda tem as contagens antigas na memória e as grava de volta no próximo toque. Nos outros navegadores em que esse usuário entra, a cópia local antiga também é reenviada: rode as três primeiras linhas (as do `localStorage`) neles também.

## Testes

Os testes ficam em `test/` e não fazem parte do card: só o `usage-sort-card.js` vai para o Home Assistant. Eles simulam o navegador e o Home Assistant (`test/ha-mock.js`) e rodam com o executor de testes do próprio Node (versão 18 ou mais nova), sem instalar nada:

```bash
node --test
```

No GitHub, os testes e a validação do HACS/Marketplace (`hacs/action`) rodam a cada push (`.github/workflows/`).

O que é coberto: validação da configuração, ordem com cards fixados, meia-vida, ids, contagem de toques (incluindo preview e modo de edição), quando a ordem é aplicada, falhas de leitura e gravação no servidor, cópia local e tamanhos. A parte visual (animação, larguras) não é testada: confira num Home Assistant de verdade.

## Lançar uma versão nova

1. Mude `USC_VERSION` no `usage-sort-card.js` (e a versão citada na seção de instalação do README), faça o commit e o push.
2. Crie uma tag anotada com as notas da versão e envie:

   ```bash
   git tag -a --cleanup=verbatim v1.3.0 -m "v1.3.0" -m "- O que mudou nesta versão"
   git push origin v1.3.0
   ```

O `--cleanup=verbatim` mantém as linhas que começam com `#` (títulos em Markdown); sem ele, o git as apaga da mensagem.

O workflow `.github/workflows/release.yml` roda os testes, confere se a tag bate com o `USC_VERSION` e cria a release no GitHub usando a mensagem da tag como notas. O Marketplace e o HACS passam a mostrar a versão nova e avisam quem tem o card instalado.

## Licença

[MIT](LICENSE)
