# n8n-incident-notifier

Automação em **n8n** para monitorar abertura, triagem e encerramento de incidentes críticos e rotear notificações enriquecidas (Microsoft Teams **Adaptive Cards v1.4** com menções dinâmicas `<at>`) entre canais de equipe e chats privados.

Este repositório documenta a **evolução arquitetural** da mesma solução em duas versões:

| Versão | Origem | Padrão Arquitetural | Arquivo |
| :--- | :--- | :--- | :--- |
| **v1** | Azure DevOps | **Event-Driven (Push via Webhook)** | `workflows/v1-azure-devops-webhook.json` |
| **v2** | Linear | **Stateful Polling (GraphQL + Memória Estática)** | `workflows/v2-linear-graphql-polling.json` |

---

## Problema resolvido

Em operações de suporte técnico e engenharia de produto, incidentes abertos ou encerrados em ferramentas de backlog frequentemente passam despercebidos ou geram excesso de ruído quando todas as atualizações disparam alertas genéricos.

O `n8n-incident-notifier` resolve esse gargalo com roteamento inteligente:

* **Abertura / Triagem crítica:** envia um Adaptive Card no canal principal de incidentes mencionando automaticamente os responsáveis técnicos do produto afetado.
* **Encerramento (`Closed`/`Done`, `Removed`/`Canceled`, `Duplicate`):** notifica diretamente no **chat privado do criador** com menção `<at>` (ou direciona para um canal de fallback caso o criador não tenha webhook privado mapeado e o incidente possua a label de triagem).
* **Filtragem de ruído:** descarta atualizações intermediárias irrelevantes (ex.: mudanças de coluna de QA ou edições de descrição) antes mesmo de renderizar o payload do card.

---

## Arquitetura dos Fluxos

### v1 — Azure DevOps (Event-Driven Webhook)

```mermaid
flowchart LR
    A[Azure DevOps Service Hook] -->|POST JSON| B[Webhook - Azure DevOps]
    B --> C[Processar Evento e Montar Card]
    C --> D{Roteador - Canal vs Privado}
    D -->|route = grupo| E[Enviar - Canal de Incidentes]
    D -->|route = privado| F[Enviar - Chat Privado]
    D -->|fallback / ignorar| G[Ignorar Evento]
```

### v2 — Linear (GraphQL Stateful Polling)

```mermaid
flowchart LR
    A[Schedule Trigger - 5 min] --> B[Config - Filtros de Consulta]
    B --> C[Linear - Buscar Incidentes GraphQL]
    C --> D[Linear - Validar Resposta GraphQL]
    D --> E[Detectar Mudanças e Montar Cards]
    E -.->|Leitura e Escrita| M[(Workflow Static Data)]
    E --> F{Roteador - Canal vs Privado}
    F -->|route = grupo| G[Enviar - Canal de Incidentes]
    F -->|route = privado| H[Enviar - Chat Privado]
    F -->|fallback| I[Ignorar Evento]
```

---

## Stack

* **Orquestração:** n8n (Nodes nativos: `Webhook`, `Schedule Trigger`, `Set`, `HTTP Request`, `Code`, `Switch`, `NoOp`)
* **Lógica e transformação:** JavaScript (ES2022)
* **Integrações de origem:** Azure DevOps Service Hooks (v1) e Linear GraphQL API (v2)
* **Notificações:** Microsoft Teams Adaptive Cards v1.4 via Power Automate / Incoming Webhooks

---

## Estrutura do repositório e Code Nodes

Para facilitar a revisão de código e a leitura da lógica de negócio, os **Code Nodes** embutidos nos workflows foram extraídos para a pasta `scripts/` com formatação limpa:

```text
n8n-incident-notifier/
├── workflows/
│   ├── v1-azure-devops-webhook.json       # Fluxo importável da v1 (Azure DevOps)
│   └── v2-linear-graphql-polling.json     # Fluxo importável da v2 (Linear)
├── scripts/
│   ├── v1-azure-devops/
│   │   └── process_events_and_build_cards.js
│   └── v2-linear/
│       ├── validate_graphql_response.js
│       └── detect_changes_and_build_cards.js
├── .env.example
└── README.md
```

| Versão | Nó no n8n | Script de referência | Responsabilidade |
| :--- | :--- | :--- | :--- |
| **v1** | `Processar Evento e Montar Card` | [`process_events_and_build_cards.js`](scripts/v1-azure-devops/process_events_and_build_cards.js) | Trata payloads do webhook do Azure DevOps, aplica regras de roteamento e monta o Adaptive Card v1.4 |
| **v2** | `Linear - Validar Resposta GraphQL` | [`validate_graphql_response.js`](scripts/v2-linear/validate_graphql_response.js) | Detecta erros GraphQL retornados sobre HTTP 200 e valida `data.abertas` e `data.encerradas` |
| **v2** | `Detectar Mudanças e Montar Cards` | [`detect_changes_and_build_cards.js`](scripts/v2-linear/detect_changes_and_build_cards.js) | Gerencia estado via `$getWorkflowStaticData`, detecta aberturas/encerramentos e monta os cards |

> **Nota:** os arquivos em `scripts/` são **espelhos documentais** do código já embutido nos arquivos `.json` da pasta `workflows/`. Eles utilizam APIs internas do runtime do n8n (`$input`, `$env`, `$()`, `$getWorkflowStaticData`) e não devem ser executados isoladamente via Node.js. Para rodar a automação, importe apenas os arquivos de `workflows/`.

---

## Como importar e configurar no n8n

### 1. Variáveis de ambiente

Copie `.env.example` para o arquivo `.env` da sua instância n8n (ou configure no `docker-compose.yml`).

> **Importante:** para que os nós `Code` e `Set` possam ler `$env`, defina `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` na instância n8n.

Principais variáveis:

| Variável | Uso | Descrição |
| :--- | :--- | :--- |
| `TEAMS_WEBHOOK_INCIDENTS_CHANNEL` | v1 e v2 | Webhook do canal principal de incidentes |
| `TEAMS_WEBHOOK_FALLBACK_CHANNEL` | v1 e v2 | Webhook do canal de fallback para encerramentos |
| `TEAMS_PRIVATE_WEBHOOKS_JSON` | v1 e v2 | JSON mapeando `{"Nome": "https://webhook..."}` |
| `TEAMS_USERS_JSON` | v1 e v2 | JSON mapeando `{"Nome": "entra-object-uuid"}` |
| `AZURE_DEVOPS_ORG_URL` | v1 | URL base da organização no Azure DevOps |
| `INCIDENT_LABEL` / `TRIAGE_LABEL` | v1 e v2 | Nomes das labels/tags de incidente e triagem |
| `CLOSED_WINDOW_HOURS` | v2 | Janela retroativa (em horas) para buscar encerramentos |
| `RETENTION_DAYS` | v2 | Dias de retenção de incidentes fechados na memória |
| `NOTIFY_ON_FIRST_RUN` | v2 | `false` cria baseline silencioso na 1ª execução |

### 2. Importação dos workflows

1. No painel do n8n, abra **Workflows → Add workflow → Import from File**.
2. Importe `workflows/v1-azure-devops-webhook.json` e/ou `workflows/v2-linear-graphql-polling.json`.
3. **Na v1 (Azure DevOps):**
   * Ative o workflow para gerar a URL de produção do nó `Webhook - Azure DevOps`.
   * Configure os Service Hooks no Azure DevOps (`Work item created` e `Work item updated`) apontando para essa URL.
4. **Na v2 (Linear):**
   * Crie uma credencial **Header Auth** no n8n:
     * **Name:** `Authorization`
     * **Value:** sua API Key pessoal/workspace do Linear (sem prefixo `Bearer`).
   * Vincule essa credencial no nó `Linear - Buscar Incidentes (GraphQL)`.
   * **Ative o workflow:** no n8n, `$getWorkflowStaticData('global')` só persiste estado em execuções disparadas pelo gatilho ativo (não em testes manuais).

---

## Exemplos de Payload Fictício e Saída Esperada

### Entrada fictícia — v1 (Webhook `workitem.created` do Azure DevOps)

```json
{
  "eventType": "workitem.created",
  "resource": {
    "id": 4021,
    "fields": {
      "System.Title": "Timeout intermitente no checkout [API v2]",
      "System.AreaPath": "Billing Suite\\Payments",
      "System.State": "New",
      "System.CreatedBy": "Ana Silva <ana.silva@exemplo.com>",
      "System.AssignedTo": "Diego Lima <diego.lima@exemplo.com>",
      "Microsoft.VSTS.Common.Risk": "1 - High",
      "System.Tags": "Triagem; Checkout"
    }
  }
}
```

### Entrada fictícia — v2 (Resposta GraphQL do Linear)

```json
{
  "data": {
    "abertas": {
      "nodes": [
        {
          "id": "issue-uuid-001",
          "identifier": "BILL-104",
          "title": "Timeout intermitente no checkout [API v2]",
          "url": "https://linear.app/exemplo-org/issue/BILL-104",
          "priority": 1,
          "createdAt": "2026-10-15T13:10:00.000Z",
          "updatedAt": "2026-10-15T13:10:00.000Z",
          "assignee": { "name": "Diego Lima", "displayName": "Diego Lima" },
          "creator": { "name": "Ana Silva", "displayName": "Ana Silva" },
          "state": { "name": "In Progress", "type": "started" },
          "labels": {
            "nodes": [
              { "name": "Incident" },
              { "name": "Triagem" },
              { "name": "Billing Suite" }
            ]
          }
        }
      ]
    },
    "encerradas": {
      "nodes": []
    }
  }
}
```

### Resultado esperado (Adaptive Card v1.4 roteado para `route: "grupo"`)

```json
{
  "route": "grupo",
  "webhookUrl": "https://api.exemplo.com/webhooks/teams-incidents-channel",
  "card": {
    "type": "AdaptiveCard",
    "version": "1.4",
    "body": [
      {
        "type": "ColumnSet",
        "columns": [
          { "type": "Column", "width": "6px", "style": "attention", "items": [] },
          {
            "type": "Column",
            "width": "stretch",
            "items": [
              { "type": "TextBlock", "text": "✦ NOVO", "size": "Small", "weight": "Bolder", "color": "Attention", "spacing": "None" },
              { "type": "TextBlock", "text": "⚠️ Incidente Criado", "size": "Medium", "weight": "Bolder", "color": "Attention" },
              { "type": "TextBlock", "text": "[#BILL-104 - Timeout intermitente no checkout (API v2)](https://linear.app/exemplo-org/issue/BILL-104)", "wrap": true, "weight": "Bolder", "size": "Large", "spacing": "Small" },
              { "type": "TextBlock", "text": "**Responsável(is) do produto:** <at>Carla Dias</at> e <at>Diego Lima</at>", "wrap": true, "spacing": "Small" },
              {
                "type": "FactSet",
                "spacing": "Medium",
                "facts": [
                  { "title": "Produto:", "value": "🟢 Billing Suite" },
                  { "title": "Responsável:", "value": "Diego Lima" },
                  { "title": "Prioridade:", "value": "Urgente" },
                  { "title": "Criado por:", "value": "Ana Silva" }
                ]
              }
            ]
          }
        ]
      }
    ],
    "actions": [
      { "type": "Action.OpenUrl", "title": "Abrir no Linear", "url": "https://linear.app/exemplo-org/issue/BILL-104" }
    ],
    "msteams": {
      "entities": [
        { "type": "mention", "text": "<at>Carla Dias</at>", "mentioned": { "id": "00000000-0000-4000-8000-000000000003", "name": "Carla Dias" } },
        { "type": "mention", "text": "<at>Diego Lima</at>", "mentioned": { "id": "00000000-0000-4000-8000-000000000004", "name": "Diego Lima" } }
      ]
    }
  }
}
```

---

## Decisões de design

* **1 única requisição GraphQL com aliases (v2):** em vez de duas chamadas HTTP por ciclo, a consulta busca `abertas` e `encerradas` juntas, reduzindo latência e consumo de quota na API do Linear.
* **Validação explícita de erros GraphQL sobre HTTP 200 (v2):** como APIs GraphQL retornam `200 OK` mesmo quando há erro de autenticação ou schema, o nó `Linear - Validar Resposta GraphQL` interrompe a execução com erro visível para evitar falhas silenciosas.
* **Proteção de baseline e Garbage Collection na memória (v2):** na primeira execução, o fluxo apenas memoriza os incidentes existentes para evitar uma enxurrada de notificações antigas; além disso, incidentes encerrados são expurgados após `RETENTION_DAYS` para impedir crescimento indefinido do JSON de estado.
* **Detecção de reabertura (v2):** se um incidente anteriormente encerrado reaparecer na consulta `abertas`, a flag `fechadoNotificado` é resetada para garantir nova notificação no próximo fechamento.
* **Precedência de resolução de produto (v2):** produtos identificados exclusivamente por label têm prioridade sobre o fallback por prefixo da issue (`STAR-101` → `STAR`), permitindo compartilhar um mesmo time/prefixo para múltiplos subprodutos.
* **Resolução de conflitos na mesma revisão e Early Return (v1):** se um Work Item recebe a tag de triagem e é encerrado na mesma revisão, o evento de encerramento prevalece; eventos fora dos critérios retornam imediatamente sem montar o Adaptive Card.
* **Compatibilidade com Power Automate / Teams:** menções `<at>` são colocadas em `TextBlock` próprio (fora do `FactSet`) para evitar o erro `attachments is null` no conector do Power Automate; títulos são truncados em 120 caracteres e colchetes `[` `]` são sanitizados para não quebrar links Markdown no card.
* **Resiliência de entrega:** todos os nós `HTTP Request` possuem `retryOnFail` habilitado.

---

## Limitações e simplificações

* **Catálogo de produtos e usuários mockado:** os produtos (`Star Platform`, `Billing Suite`, `Customer Portal`, `Analytics Hub`) e os UUIDs de usuários são fictícios para fins de portfólio; em produção, devem ser preenchidos via variáveis de ambiente ou consultados de uma tabela/API de diretório.
* **Limites de paginação no GraphQL (v2):** a consulta atual busca até `first: 250` issues abertas e `first: 100` encerradas na janela configurada, sem paginação por cursor (`pageInfo.endCursor`). Para workspaces com volume acima desses limites, recomenda-se implementar loop paginado.
* **Persistência local do n8n (v2):** `$getWorkflowStaticData('global')` atende bem instâncias single-node, mas em arquiteturas *queue mode* com múltiplos workers concorrentes o ideal é migrar o controle de estado para Redis ou PostgreSQL.
* **Segurança de entrada do Webhook (v1):** o nó `Webhook` está sem autenticação no template genérico; em produção, recomenda-se habilitar validação de cabeçalho secreto (*Header Auth* ou *Basic Auth*) no Service Hook do Azure DevOps.
* **Fuso horário e janela cron:** o agendamento da v2 foi padronizado para `UTC` (`*/5 9-18 * * 1-5`) e deve ser ajustado ao fuso operacional da equipe.

## Privacidade e proteção de dados (LGPD)

Este repositório **não contém dados pessoais reais**: nomes, e-mails, Object IDs do Entra ID, URLs de webhook e nomes de produtos nos exemplos e nos mocks são fictícios. Ao adaptar a automação para um ambiente real, a organização que a operar atua como controladora dos dados tratados e deve avaliar a base legal e as medidas abaixo com seu encarregado (DPO) ou jurídico.

* **Dados reais fora do repositório:** nomes, Object IDs e webhooks reais devem ser informados apenas por variáveis de ambiente (`TEAMS_USERS_JSON`, `TEAMS_PRIVATE_WEBHOOKS_JSON`, `TEAMS_WEBHOOK_*`), nunca commitados. O `.gitignore` já ignora `.env`, exports brutos do n8n (`*raw*.json`, `*prod*.json`, `exports/`) e backups. Antes de exportar um workflow do n8n, confirme que ele não contém `pinData`, `staticData` ou IDs de credenciais.
* **Webhooks são segredos:** as URLs do Power Automate / Teams incluem assinatura de acesso. Quem as obtém pode postar no canal ou no chat privado. Armazene-as como segredo e rotacione-as em caso de exposição.
* **Minimização (LGPD, art. 6º, III):** os cards trazem apenas o necessário para triagem: identificador, título, produto, responsável, criador, prioridade ou risco e status. Títulos de incidentes são texto livre e podem conter dados pessoais de clientes. Oriente as equipes a não inserir esses dados nos títulos, ou implemente uma etapa de mascaramento antes do envio ao Teams.
* **Estado persistido (v2):** a memória estática do workflow guarda somente o identificador do incidente, estado, data da última leitura e flags de notificação. Não guarda nomes, e-mails nem conteúdo dos incidentes, e os encerrados são expurgados após `RETENTION_DAYS`.
* **Histórico de execuções do n8n:** o n8n registra os payloads de cada execução (incluindo nomes e títulos). Defina uma política de retenção, por exemplo `EXECUTIONS_DATA_PRUNE=true` e `EXECUTIONS_DATA_MAX_AGE`, e restrinja o acesso ao painel e aos logs.
* **Acesso às variáveis de ambiente:** `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` permite que qualquer nó `Code` leia todas as variáveis da instância, inclusive segredos. Restrinja quem pode editar workflows e use uma instância dedicada a esta automação.
* **Entrada do Webhook (v1):** sem autenticação, qualquer pessoa que descubra a URL pode injetar eventos falsos. Habilite *Header Auth* ou *Basic Auth* e mantenha a URL de produção sob sigilo.
* **Menções no Teams:** os Object IDs usados nas menções `<at>` identificam pessoas. Trate o mapeamento nome → ID como dado pessoal e restrinja seu acesso.