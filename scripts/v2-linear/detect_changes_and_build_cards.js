/**
 * Workflow: v2 - Linear GraphQL Stateful Polling
 * Node: Detectar Mudanças e Montar Cards (Code Node)
 * Descrição: Detecta mudanças nos incidentes (abertos/encerrados) e monta Adaptive Cards v1.4 para envio ao Teams.
 */

// ─────────────────────────────────────────────────────────────────────────────
//
// Funcionamento: a cada ciclo o Linear retorna em 1 consulta GraphQL:
//   - "abertas":    issues abertas com labels Incident + Triagem
//   - "encerradas": issues (label Incident) encerradas dentro da janela configurada
// O nó compara o snapshot atual com o estado persistido em $getWorkflowStaticData:
//   • Incidente Criado            : aberta com Incident + Triagem + produto, ainda não avisada
//   • Fechado/Cancelado/Duplicado : encerrada, ainda não avisada
//
// PRIMEIRA EXECUÇÃO (baseline): memoriza o estado atual sem enviar spam.
// A memória só persiste em execuções do agendamento (workflow ATIVO), não em testes manuais.
// ─────────────────────────────────────────────────────────────────────────────

const parseEnvJson = (raw, fallback) => {
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
};

let env = {};
try { env = $env || {}; } catch { env = {}; }

const filtros = $("Config - Filtros de Consulta").first().json || {};

// ── CONFIGURAÇÃO ───────────────────────────────────────────────
const LABEL_INCIDENT = filtros.labelIncidente || env.INCIDENT_LABEL || "Incident";
const LABEL_TRIAGEM = filtros.labelTriagem || env.TRIAGE_LABEL || "Triagem";
const ENVIAR_NA_PRIMEIRA_EXECUCAO = String(env.NOTIFY_ON_FIRST_RUN || "false").toLowerCase() === "true";
const RETENCAO_DIAS = Number(env.RETENTION_DAYS || 14);

// Fluxo genérico de estados (ex.: Backlog > In Progress > QA > Done; Canceled/Duplicate encerram de qualquer etapa)
const ESTADOS_DONE = ["Done"];
const ESTADOS_CANCELADOS = ["Canceled", "Cancelled", "Duplicate"];

// Catálogo fictício de produtos:
// - Produtos sem prefixo (ex.: Analytics Hub) têm precedência quando resolvidos via label.
// - Caso não haja label de produto, tenta identificar pelo prefixo do identifier (ex.: STAR-101 -> STAR).
const PRODUTOS = [
    { match: ["Star Platform", "Star"],      prefixos: ["STAR"], nome: "Star Platform",   cor: "accent",    emoji: "🔵", responsaveis: ["Carla Dias"] },
    { match: ["Billing Suite", "Billing"],   prefixos: ["BILL"], nome: "Billing Suite",   cor: "good",      emoji: "🟢", responsaveis: ["Carla Dias", "Diego Lima"] },
    { match: ["Customer Portal", "Portal"],  prefixos: ["PORT"], nome: "Customer Portal", cor: "attention", emoji: "🟠", responsaveis: ["Diego Lima", "Elena Rocha"] },
    { match: ["Analytics Hub", "Analytics"],                     nome: "Analytics Hub",   cor: "emphasis",  emoji: "🟣", responsaveis: ["Elena Rocha"] }
];

// ── USUÁRIOS E WEBHOOKS VIA VARIÁVEIS DE AMBIENTE (COM MOCKS) ──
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

const WEBHOOK_CANAL_INCIDENTES = env.TEAMS_WEBHOOK_INCIDENTS_CHANNEL || "https://api.exemplo.com/webhooks/teams-incidents-channel";
const WEBHOOK_CANAL_FALLBACK = env.TEAMS_WEBHOOK_FALLBACK_CHANNEL || "https://api.exemplo.com/webhooks/teams-fallback-channel";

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

// ── AUXILIARES ─────────────────────────────────────────────────
const slug = s => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const limpar = s => (s || "").replace(/"/g, "").trim();
const PRIORIDADES = { 0: "Sem prioridade", 1: "Urgente", 2: "Alto", 3: "Médio", 4: "Baixo" };

const produtoDaLabel = nomeLabel => PRODUTOS.find(p => p.match.some(m => slug(m) === slug(nomeLabel)));

function produtoDe(inc) {
    const nomes = (inc.labels?.nodes || []).map(l => l.name);
    const dasLabels = [...new Set(nomes.map(produtoDaLabel).filter(Boolean))];
    const porLabel = dasLabels.find(p => !(p.prefixos || []).length) || dasLabels[0] || null;
    if (porLabel) return porLabel;
    const prefixo = String((inc.identifier || "").split("-")[0]).toUpperCase();
    return PRODUTOS.find(p => (p.prefixos || []).some(x => x.toUpperCase() === prefixo)) || null;
}

const temLabel = (inc, nome) => (inc.labels?.nodes || []).some(l => slug(l.name) === slug(nome));

function textoTitulo(inc) {
    const t = inc.title || "Sem título";
    return (t.length > 120 ? t.substring(0, 120) + "..." : t).replace(/\[/g, "(").replace(/\]/g, ")");
}

function montarCard(faixa, colItems, entities, link) {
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
        actions: [{ type: "Action.OpenUrl", title: "Abrir no Linear", url: link }]
    };
    if (entities.length) {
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

const SEM_PRODUTO = { nome: "Sem produto", cor: "default", emoji: "📦", responsaveis: [] };

// ── CARD: INCIDENTE CRIADO ─────────────────────────────────────
function cardCriacao(inc, produto) {
    const resp = buscarResponsaveisProduto(produto.responsaveis);
    const prioridade = PRIORIDADES[inc.priority] ?? "N/A";
    const colItems = [
        { type: "TextBlock", text: "✦ NOVO", size: "Small", weight: "Bolder", color: "Attention", spacing: "None" },
        { type: "TextBlock", text: "⚠️ Incidente Criado", size: "Medium", weight: "Bolder", color: "Attention" },
        { type: "TextBlock", text: `[#${inc.identifier} - ${textoTitulo(inc)}](${inc.url})`, wrap: true, weight: "Bolder", size: "Large", spacing: "Small" }
    ];
    // Menções fora do FactSet (evita erro "attachments is null" no Power Automate)
    if (resp.length > 0) {
        colItems.push({
            type: "TextBlock",
            text: `**Responsável(is) do produto:** ${resp.map(r => `<at>${r.nomeMap}</at>`).join(" e ")}`,
            wrap: true,
            spacing: "Small"
        });
    }
    colItems.push({
        type: "FactSet",
        spacing: "Medium",
        facts: [
            { title: "Produto:", value: `${produto.emoji}${produto.nome}` },
            { title: "Responsável:", value: limpar(inc.assignee?.name) || "Não atribuído" },
            { title: "Prioridade:", value: prioridade },
            { title: "Criado por:", value: limpar(inc.creator?.name) || "N/A" }
        ]
    });
    return montarCard("attention", colItems, resp.map(r => ({ nome: r.nomeMap, id: r.id })), inc.url);
}

// ── CARD: INCIDENTE ENCERRADO (Fechado / Cancelado / Duplicado) ──
function cardEncerramento(inc, produto, tipo, statusAnterior, mencao) {
    const cfg = {
        done:      { titulo: "✅ Incidente Fechado",   cor: "Good",      faixa: "good" },
        cancelado: { titulo: "🚫 Incidente Cancelado", cor: "Attention", faixa: "attention" },
        duplicado: { titulo: "🔁 Incidente Duplicado", cor: "Attention", faixa: "attention" }
    }[tipo];
    const colItems = [
        { type: "TextBlock", text: cfg.titulo, size: "Medium", weight: "Bolder", color: cfg.cor },
        { type: "TextBlock", text: `[#${inc.identifier} - ${textoTitulo(inc)}](${inc.url})`, wrap: true, weight: "Bolder", size: "Large", spacing: "Small" }
    ];
    if (mencao) {
        colItems.push({
            type: "TextBlock",
            text: `**Criador:** <at>${mencao.nome}</at>`,
            wrap: true,
            spacing: "Small"
        });
    }
    colItems.push({
        type: "FactSet",
        spacing: "Medium",
        facts: [
            { title: "Produto:", value: `${produto.emoji}${produto.nome}` },
            { title: "Responsável:", value: limpar(inc.assignee?.name) || "Não atribuído" },
            { title: "Status anterior:", value: statusAnterior || "N/A" },
            { title: "Novo status:", value: `**${inc.state?.name || "N/A"}**` }
        ]
    });
    return montarCard(cfg.faixa, colItems, mencao ? [mencao] : [], inc.url);
}

// ── MEMÓRIA ESTÁTICA DO WORKFLOW ───────────────────────────────
const estatico = $getWorkflowStaticData("global");
estatico.incidentes = estatico.incidentes || {};
const memoria = estatico.incidentes; // { "STAR-101": { notificado, fechadoNotificado, estado, visto } }
const baseline = !estatico.inicializado && !ENVIAR_NA_PRIMEIRA_EXECUCAO;
const agora = new Date().toISOString();

const resposta = $input.first().json.data || {};
const abertas = resposta.abertas?.nodes || [];
const encerradas = resposta.encerradas?.nodes || [];
const saidas = [];

// ── 1) ABERTAS: incidente novo com Incident + Triagem + produto ─────
for (const inc of abertas) {
    const chave = inc.identifier;
    const antes = memoria[chave];
    const produto = produtoDe(inc);
    const qualifica = temLabel(inc, LABEL_INCIDENT) && temLabel(inc, LABEL_TRIAGEM) && !!produto;

    if (qualifica && !(antes && antes.notificado) && !baseline) {
        saidas.push({
            json: {
                route: "grupo",
                webhookUrl: WEBHOOK_CANAL_INCIDENTES,
                card: cardCriacao(inc, produto)
            }
        });
    }
    // Se estava encerrado e foi reaberto, volta a permitir aviso de novo encerramento
    memoria[chave] = {
        notificado: !!(antes && antes.notificado) || qualifica,
        fechadoNotificado: false,
        estado: inc.state?.name || null,
        visto: agora
    };
}

// ── 2) ENCERRADAS: Done / Canceled / Duplicate ainda não avisadas ──
for (const inc of encerradas) {
    const chave = inc.identifier;
    const antes = memoria[chave];
    if (antes && antes.fechadoNotificado) {
        antes.visto = agora;
        continue;
    }

    const nomeEstado = slug(inc.state?.name);
    const tipoEstado = inc.state?.type;
    const ehDone = tipoEstado === "completed" || ESTADOS_DONE.some(n => slug(n) === nomeEstado);
    const ehCancel = tipoEstado === "canceled" || ESTADOS_CANCELADOS.some(n => slug(n) === nomeEstado);
    if (!ehDone && !ehCancel) continue;

    if (!baseline) {
        const produto = produtoDe(inc) || SEM_PRODUTO;
        const tipo = ehDone && !ehCancel ? "done" : (nomeEstado === "duplicate" ? "duplicado" : "cancelado");
        const criadorNome = limpar(inc.creator?.name);
        const destino = buscarIdTeams(criadorNome);

        let rota = null, url = null, mencao = null;
        if (destino && mapWebhooksPrivados[destino.nomeMap]) {
            rota = "privado";
            url = mapWebhooksPrivados[destino.nomeMap];
            mencao = { nome: destino.nomeMap, id: destino.id };
        } else if (temLabel(inc, LABEL_TRIAGEM)) {
            rota = "grupo";
            url = WEBHOOK_CANAL_FALLBACK;
        }
        if (rota) {
            saidas.push({
                json: {
                    route: rota,
                    webhookUrl: url,
                    card: cardEncerramento(inc, produto, tipo, antes?.estado, mencao)
                }
            });
        }
    }
    memoria[chave] = {
        notificado: !!(antes && antes.notificado),
        fechadoNotificado: true,
        estado: inc.state?.name || null,
        visto: agora
    };
}

// ── 3) GARBAGE COLLECTION: limpa incidentes encerrados antigos ──
const limite = Date.now() - RETENCAO_DIAS * 24 * 3600 * 1000;
for (const [chave, v] of Object.entries(memoria)) {
    if (v.fechadoNotificado && Date.parse(v.visto) < limite) {
        delete memoria[chave];
    }
}
estatico.inicializado = true;

return saidas;
