/**
 * Workflow: v1 - Azure DevOps Webhook
 * Node: Processar Evento e Montar Card (Code Node)
 * Descrição: Processa eventos de Webhook do Azure DevOps (Work Items),
 * aplica regras de roteamento (canal vs chat privado) e monta Adaptive Card v1.4.
 */

const parseEnvJson = (raw, fallback) => {
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
};

let env = {};
try { env = $env || {}; } catch { env = {}; }

// Proteção contra payloads vazios (ex.: ping de verificação do Service Hook)
const body = $input.first().json.body || {};
const resource = body.resource || {};

if (!resource.id && !resource.workItemId) {
    return { route: "ignorar", webhookUrl: null, card: null };
}

const eventType = body.eventType || (resource.revision ? "workitem.updated" : "workitem.created");
const isCreated = eventType === "workitem.created";
const isUpdated = eventType === "workitem.updated";

const fields = isUpdated ? resource.revision?.fields || {} : resource.fields || {};
const changes = isUpdated ? resource.fields || {} : null;

const id = isUpdated ? resource.workItemId : resource.id;

// Truncamento defensivo para evitar erro 413 (Request Entity Too Large) no Teams/Power Automate
const tituloBruto = fields["System.Title"] || "Sem título";
const titulo = (tituloBruto.length > 120 ? tituloBruto.substring(0, 120) + "..." : tituloBruto)
    .replace(/\[/g, "(")
    .replace(/\]/g, ")");

const areaPath = fields["System.AreaPath"] || "";
const statusAtual = fields["System.State"] || "N/A";
const mudouEstado = isUpdated && !!changes?.["System.State"];
const statusAntigo = changes?.["System.State"]?.oldValue || "N/A";
const statusNovo = mudouEstado ? changes["System.State"].newValue : statusAtual;
const autor = isCreated ? fields["System.CreatedBy"] : fields["System.ChangedBy"];

// ── DETECÇÃO DA TAG DE TRIAGEM (ex.: Triagem) ───────────────────────
const TAG_TRIAGEM = (env.TRIAGE_LABEL || "Triagem").toLowerCase();
const tagsAntigas = changes?.["System.Tags"]?.oldValue || "";
const tagsNovas = changes?.["System.Tags"]?.newValue || "";

// Tags do Azure DevOps chegam separadas por ";" -> comparação exata evita falsos positivos (ex.: "Triagem2")
const parseTags = s => (s || "").split(";").map(t => t.trim().toLowerCase()).filter(Boolean);
const tagTriagemAdicionada = isUpdated
    && parseTags(tagsNovas).includes(TAG_TRIAGEM)
    && !parseTags(tagsAntigas).includes(TAG_TRIAGEM);
const temTagTriagem = parseTags(changes?.["System.Tags"] ? tagsNovas : fields["System.Tags"]).includes(TAG_TRIAGEM);

// ── STATUS DE ENCERRAMENTO ─────────────────────────────────────
const STATUS_FINALIZADO = "Closed";
const STATUS_REMOVIDO = "Removed";

// ── CONFIGURAÇÃO VIA VARIÁVEIS DE AMBIENTE (COM MOCKS DIDÁTICOS) ──
const AZURE_ORG_URL = (env.AZURE_DEVOPS_ORG_URL || "https://dev.azure.com/exemplo-org").replace(/\/+$/, "");

const WEBHOOK_CANAL_INCIDENTES = env.TEAMS_WEBHOOK_INCIDENTS_CHANNEL || "https://api.exemplo.com/webhooks/teams-incidents-channel";
const WEBHOOK_CANAL_FALLBACK = env.TEAMS_WEBHOOK_FALLBACK_CHANNEL || "https://api.exemplo.com/webhooks/teams-fallback-channel";

const mapUsuarios = parseEnvJson(env.TEAMS_USERS_JSON, {
    "Ana Silva": "00000000-0000-4000-8000-000000000001",
    "Bruno Costa": "00000000-0000-4000-8000-000000000002",
    "Carla Dias": "00000000-0000-4000-8000-000000000003",
    "Diego Lima": "00000000-0000-4000-8000-000000000004",
    "Elena Rocha": "00000000-0000-4000-8000-000000000005"
});

const mapWebhooksPrivados = parseEnvJson(env.TEAMS_PRIVATE_WEBHOOKS_JSON, {
    "Ana Silva": "https://api.exemplo.com/webhooks/teams-private-ana",
    "Bruno Costa": "https://api.exemplo.com/webhooks/teams-private-bruno"
});

// Catálogo fictício de produtos para roteamento e menções
const PRODUTOS = [
    { area: "Star Platform",   projetoUrl: "Star%20Platform",   nome: "Star Platform",   cor: "accent",    emoji: "🔵", responsaveis: ["Carla Dias"] },
    { area: "Billing Suite",   projetoUrl: "Billing%20Suite",   nome: "Billing Suite",   cor: "good",      emoji: "🟢", responsaveis: ["Carla Dias", "Diego Lima"] },
    { area: "Customer Portal", projetoUrl: "Customer%20Portal", nome: "Customer Portal", cor: "attention", emoji: "🟠", responsaveis: ["Diego Lima", "Elena Rocha"] },
    { area: "Analytics Hub",   projetoUrl: "Analytics%20Hub",   nome: "Analytics Hub",   cor: "emphasis",  emoji: "🟣", responsaveis: ["Elena Rocha"] }
];

function extrairNome(campoBruto) {
    if (!campoBruto) return "";
    const limpo = campoBruto.includes("<") ? campoBruto.split("<")[0].trim() : campoBruto;
    return limpo.replace(/"/g, "").trim();
}

function buscarIdTeams(nome) {
    if (!nome) return null;
    for (const [nomeMap, idMap] of Object.entries(mapUsuarios)) {
        if (nome.includes(nomeMap)) return { nomeMap, id: idMap };
    }
    return null;
}

function buscarResponsaveisProduto(nomes) {
    return (nomes || [])
        .map(n => mapUsuarios[n] ? { nomeMap: n, id: mapUsuarios[n] } : null)
        .filter(Boolean);
}

const criadorNome = extrairNome(fields["System.CreatedBy"]);
const responsavelNome = extrairNome(fields["System.AssignedTo"]) || "Não atribuído";
const autorNome = extrairNome(autor) || "N/A";

const riskMap = { "1 - High": "Alto", "2 - Medium": "Médio", "3 - Low": "Baixo" };
const risco = riskMap[fields["Microsoft.VSTS.Common.Risk"]] || fields["Microsoft.VSTS.Common.Risk"] || "N/A";

const produto = PRODUTOS.find(p => areaPath.startsWith(p.area)) || {
    nome: areaPath || "Sem produto",
    cor: "default",
    emoji: "📦",
    responsaveis: [],
    projetoUrl: ""
};

const link = produto.projetoUrl
    ? `${AZURE_ORG_URL}/${produto.projetoUrl}/_workitems/edit/${id}`
    : `${AZURE_ORG_URL}/_workitems/edit/${id}`;

const responsaveisProdutoMencao = (isCreated || tagTriagemAdicionada)
    ? buscarResponsaveisProduto(produto.responsaveis)
    : [];

// ── DECISÃO DE ROTA E EARLY RETURN ─────────────────────────────
let route = "ignorar";
let webhookUrl = null;
let mencaoTeams = null;

if (isCreated) {
    route = "grupo";
    webhookUrl = WEBHOOK_CANAL_INCIDENTES;
} else if (mudouEstado && (statusNovo === STATUS_FINALIZADO || statusNovo === STATUS_REMOVIDO)) {
    // PRIORIDADE 1: encerramento/remoção -> chat privado do criador (prevalece sobre adição de tag na mesma revisão)
    const destino = buscarIdTeams(criadorNome);
    if (destino && mapWebhooksPrivados[destino.nomeMap]) {
        route = "privado";
        webhookUrl = mapWebhooksPrivados[destino.nomeMap];
        mencaoTeams = { nome: destino.nomeMap, id: destino.id };
    } else if (temTagTriagem) {
        route = "grupo";
        webhookUrl = WEBHOOK_CANAL_FALLBACK;
    }
} else if (tagTriagemAdicionada) {
    // PRIORIDADE 2: tag de triagem adicionada -> mesmo canal da criação de incidentes
    route = "grupo";
    webhookUrl = WEBHOOK_CANAL_INCIDENTES;
}

if (route === "ignorar") {
    return { route, webhookUrl: null, card: null };
}

// ── MONTAGEM DO ADAPTIVE CARD v1.4 ─────────────────────────────
function montarFatos(extra) {
    return [{ title: "Produto:", value: `${produto.emoji} ${produto.nome}` }, ...extra];
}

function montarCard(faixa, colItems, entities) {
    const card = {
        type: "AdaptiveCard",
        version: "1.4",
        body: [{
            type: "ColumnSet",
            columns: [
                { type: "Column", width: "6px", style: faixa, items: [] },
                { type: "Column", width: "stretch", items: colItems }
            ]
        }],
        actions: [{ type: "Action.OpenUrl", title: "Abrir no Azure DevOps", url: link }]
    };
    if (entities.length > 0) {
        card.msteams = {
            entities: entities.map(e => ({
                type: "mention",
                text: `<at>${e.nome}</at>`,
                mentioned: { id: e.id, name: e.nome }
            }))
        };
    }
    return card;
}

let card;

if (isCreated) {
    const colItems = [
        { type: "TextBlock", text: "✦ NOVO", size: "Small", weight: "Bolder", color: "Attention", spacing: "None" },
        { type: "TextBlock", text: "⚠️ Incidente Criado", size: "Medium", weight: "Bolder", color: "Attention" },
        { type: "TextBlock", text: `[#${id} - ${titulo}](${link})`, wrap: true, weight: "Bolder", size: "Large", spacing: "Small" }
    ];

    // Menções fora do FactSet evitam falha "attachments is null" no Power Automate
    if (responsaveisProdutoMencao.length > 0) {
        const textoMencoes = responsaveisProdutoMencao.map(r => `<at>${r.nomeMap}</at>`).join(" e ");
        colItems.push({
            type: "TextBlock",
            text: `**Responsável(is) do produto:** ${textoMencoes}`,
            wrap: true,
            spacing: "Small"
        });
    }

    colItems.push({
        type: "FactSet",
        spacing: "Medium",
        facts: montarFatos([
            { title: "Responsável:", value: responsavelNome },
            { title: "Risco:", value: risco },
            { title: "Criado por:", value: autorNome }
        ])
    });

    card = montarCard(
        "attention",
        colItems,
        responsaveisProdutoMencao.map(r => ({ nome: r.nomeMap, id: r.id }))
    );
} else {
    const isClosed = mudouEstado && statusNovo === STATUS_FINALIZADO;
    const isRemoved = mudouEstado && statusNovo === STATUS_REMOVIDO;
    const mostrarTag = tagTriagemAdicionada && !isClosed && !isRemoved;

    let tituloCard = "📢 Incidente Atualizado";
    let corTitulo = "Accent";
    let corFaixaCard = produto.cor;

    if (isClosed) {
        tituloCard = "✅ Incidente Fechado"; corTitulo = "Good"; corFaixaCard = "good";
    } else if (isRemoved) {
        tituloCard = "🗑️ Incidente Removido"; corTitulo = "Attention"; corFaixaCard = "attention";
    } else if (mostrarTag) {
        tituloCard = `🏷️ Tag ${TAG_TRIAGEM.toUpperCase()} Adicionada`; corTitulo = "Attention"; corFaixaCard = "attention";
    }

    const fatosAtualizados = mostrarTag ? montarFatos([
        { title: "Responsável:", value: responsavelNome },
        { title: "Risco:", value: risco },
        { title: "Criado por:", value: criadorNome || "N/A" },
        { title: "Tags:", value: tagsNovas || fields["System.Tags"] || "N/A" }
    ]) : montarFatos([
        { title: "Alterado por:", value: autorNome },
        { title: "Status anterior:", value: statusAntigo },
        { title: "Novo status:", value: `**${statusNovo}**` }
    ]);

    const colItems = [
        { type: "TextBlock", text: tituloCard, size: "Medium", weight: "Bolder", color: corTitulo },
        { type: "TextBlock", text: `[#${id} - ${titulo}](${link})`, wrap: true, weight: "Bolder", size: "Large", spacing: "Small" }
    ];

    let entities = [];
    if (mostrarTag && responsaveisProdutoMencao.length > 0) {
        const textoMencoes = responsaveisProdutoMencao.map(r => `<at>${r.nomeMap}</at>`).join(" e ");
        colItems.push({
            type: "TextBlock",
            text: `**Responsável(is) do produto:** ${textoMencoes}`,
            wrap: true,
            spacing: "Small"
        });
        entities = responsaveisProdutoMencao.map(r => ({ nome: r.nomeMap, id: r.id }));
    } else if ((isClosed || isRemoved) && mencaoTeams) {
        colItems.push({
            type: "TextBlock",
            text: `**Criador:** <at>${mencaoTeams.nome}</at>`,
            wrap: true,
            spacing: "Small"
        });
        entities = [mencaoTeams];
    }

    colItems.push({ type: "FactSet", spacing: "Medium", facts: fatosAtualizados });
    card = montarCard(corFaixaCard, colItems, entities);
}

return { route, webhookUrl, card };
