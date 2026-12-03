/**
 * Testa a biblioteca de 32+ modelos autônomos de negócios locais, instanciação,
 * roteamento inteligente, ativação/pausa e execução autônoma de ações.
 *   NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 node scripts/test-agent-templates-autonomy.mjs
 */
import assert from 'node:assert/strict';

if (process.env.NODE_ENV !== 'test' || process.env.ZAPFLOW_TEST_MEMORY !== '1') {
  throw new Error('Execute com NODE_ENV=test ZAPFLOW_TEST_MEMORY=1 para usar o banco isolado em memória.');
}

const { AGENT_TEMPLATES, AGENT_TEMPLATE_CATEGORIES, getAgentTemplate } = await import('../server/agent-templates.mjs');
const { AGENT_SKILL_INSTRUCTIONS } = await import('../server/agent-skills.mjs');
const { selectAgentForMessage, extractActionsFromReply } = await import('../server/ai.mjs');
const { startTestServer } = await import('./lib/servidor-de-teste.mjs');

// 1. Cobertura e integridade dos 32+ modelos
assert.ok(AGENT_TEMPLATES.length >= 30, `Esperado >= 30 modelos, encontrado ${AGENT_TEMPLATES.length}`);
const ids = new Set();
for (const tpl of AGENT_TEMPLATES) {
  assert.ok(tpl.id && !ids.has(tpl.id), `ID único inválido: ${tpl.id}`);
  ids.add(tpl.id);
  assert.ok(AGENT_TEMPLATE_CATEGORIES.includes(tpl.category), `Categoria desconhecida em ${tpl.id}: ${tpl.category}`);
  assert.ok(tpl.subArea && tpl.tagline && tpl.system_prompt.length > 150, `Conteúdo incompleto em ${tpl.id}`);
  assert.ok(Array.isArray(tpl.triggers) && tpl.triggers.length >= 5, `Poucos gatilhos em ${tpl.id}`);
  assert.ok(Array.isArray(tpl.skills) && tpl.skills.length >= 3, `Poucas skills em ${tpl.id}`);
  for (const sk of tpl.skills) {
    assert.ok(AGENT_SKILL_INSTRUCTIONS[sk], `Skill ${sk} referenciada em ${tpl.id} não existe em AGENT_SKILL_INSTRUCTIONS`);
  }
}
assert.ok(getAgentTemplate('tpl_adv_trabalhista'), 'Modelo trabalhista existe');
assert.ok(getAgentTemplate('tpl_saude_odonto'), 'Modelo odontologia existe');
assert.ok(getAgentTemplate('tpl_del_pizzaria'), 'Modelo pizzaria existe');

// 2. Extração e limpeza de ações autônomas (<actions>...</actions>)
const rawWithActions = `Perfeito! Anotei seu pedido de Pizza Grande de Calabresa.
<actions>[{"type":"create_order","item_name":"Pizza Grande Calabresa","quantity":1,"total_amount":68}]</actions>`;
const parsed = extractActionsFromReply(rawWithActions);
assert.equal(parsed.cleanText, 'Perfeito! Anotei seu pedido de Pizza Grande de Calabresa.');
assert.equal(parsed.actions.length, 1);
assert.equal(parsed.actions[0].type, 'create_order');

const truncated = extractActionsFromReply('Olá! Vou verificar.\n<actions>[{"type":"update_dossier"');
assert.equal(truncated.cleanText, 'Olá! Vou verificar.');
assert.equal(truncated.actions.length, 0);

// 3. API de templates, instanciação, toggle active, config e roteamento
const { api, stop } = await startTestServer();
try {
  let r = await api('/api/agent-templates');
  assert.equal(r.status, 200);
  assert.equal(r.json.templates.length, AGENT_TEMPLATES.length);

  r = await api('/api/bootstrap');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.agentTemplates) && r.json.agentTemplates.length >= 30);

  // Instancia 3 modelos de áreas distintas
  const instTrab = await api('/api/agent-templates/tpl_adv_trabalhista/instantiate', { method: 'POST', body: {} });
  assert.equal(instTrab.status, 200);
  assert.equal(instTrab.json.alreadyExists, false);
  assert.equal(instTrab.json.agent.config.templateId, 'tpl_adv_trabalhista');

  const instOdonto = await api('/api/agent-templates/tpl_saude_odonto/instantiate', { method: 'POST', body: {} });
  assert.equal(instOdonto.status, 200);

  const instPizza = await api('/api/agent-templates/tpl_del_pizzaria/instantiate', { method: 'POST', body: {} });
  assert.equal(instPizza.status, 200);

  // Duplicação evitada quando já existe
  const dup = await api('/api/agent-templates/tpl_adv_trabalhista/instantiate', { method: 'POST', body: {} });
  assert.equal(dup.json.alreadyExists, true);

  // Toggle pausar / reativar
  const agId = instOdonto.json.agent.id;
  const paused = await api(`/api/agents/${agId}`, { method: 'PUT', body: { active: false } });
  assert.equal(paused.status, 200);
  assert.equal(paused.json.active, 0);

  const reactivated = await api('/api/agent-templates/tpl_saude_odonto/instantiate', { method: 'POST', body: {} });
  assert.equal(reactivated.json.reactivated, true);
  assert.equal(reactivated.json.agent.active, 1);

  // Roteamento inteligente por sub-área
  const activeAgents = (await api('/api/bootstrap')).json.agents.filter((a) => a.active);
  const rawDbRows = activeAgents.map((a) => ({
    ...a,
    tools_json: JSON.stringify(a.tools || []),
    skills_json: JSON.stringify(a.skills || []),
    config_json: JSON.stringify(a.config || {}),
  }));

  const routeTrab = selectAgentForMessage(rawDbRows, { niche: 'geral' }, {}, 'Fui demitido sem justa causa e não recebi meu FGTS');
  assert.equal(routeTrab.chosenAgent.niche, 'advocacia-trabalhista');

  const routeOdonto = selectAgentForMessage(rawDbRows, { niche: 'geral' }, {}, 'Estou com dor de dente e quero fazer implante');
  assert.equal(routeOdonto.chosenAgent.niche, 'saude-odontologia');

  const routePizza = selectAgentForMessage(rawDbRows, { niche: 'geral' }, {}, 'Quero uma pizza grande meio calabresa com borda de catupiry');
  assert.equal(routePizza.chosenAgent.niche, 'delivery-pizzaria');

  // Simulador sandbox
  const sim = await api(`/api/agents/${instPizza.json.agent.id}/simulate`, {
    method: 'POST',
    body: { text: 'Quero uma pizza grande de calabresa' },
  });
  assert.equal(sim.status, 200);
  assert.equal(sim.json.ok, true);
  assert.ok(sim.json.replyText.length > 10);

  console.log(`✅ ${AGENT_TEMPLATES.length} modelos locais, roteamento, autonomia, skills e simulador verificados.`);
} finally {
  stop();
}
