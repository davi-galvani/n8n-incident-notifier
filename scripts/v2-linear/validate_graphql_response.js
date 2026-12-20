/**
 * Workflow: v2 - Linear GraphQL Stateful Polling
 * Node: Linear - Validar Resposta GraphQL (Code Node)
 * Descrição: Valida a resposta do GraphQL do Linear, lançando erro caso haja problemas.
 */

// Falha de forma explícita se o Linear retornar erro (GraphQL responde HTTP 200 mesmo com erro).
// Evita silenciar problemas de API Key, rate limit ou mudança de schema.
const r = $input.first().json;
if (r.errors?.length) {
    throw new Error("Linear GraphQL retornou erro: " + JSON.stringify(r.errors).slice(0, 500));
}
if (!r.data?.abertas || !r.data?.encerradas) {
    throw new Error("Resposta inesperada do Linear (campos data.abertas / data.encerradas ausentes)");
}
return [{ json: r }];
