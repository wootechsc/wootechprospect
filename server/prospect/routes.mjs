/**
 * API de prospecção do WooTech Prospect — /api/prospect/*
 *
 * Autenticada pelo middleware global (server/index.mjs registra depois de
 * requireAuthMiddleware) e escopada ao tenant resolvido por
 * resolveAuthorizedTenant (nunca confia em tenant_id do cliente sem validar
 * vínculo). Todos os números são calculados do banco: sem mock, sem seed.
 *
 * Envio de campanha usa o dispatcher WhatsApp existente, somente com
 * instância CONNECTED do próprio tenant; sem instância a campanha fica
 * 'aguardando_instancia' e nenhum envio é fingido. Guardrails: opt-out,
 * telefone válido e limite diário por campanha.
 */
import { localDate } from '../db.mjs';
import { resolveAuthorizedTenant } from '../saas/tenancy.mjs';
import {
  LEAD_STATUSES,
  FUNIL_ETAPAS,
  parseProspectCsv,
  personalizarMensagem,
  avaliarInicioCampanha,
  proximoEnvio,
  somenteDigitos,
} from './helpers.mjs';
import { prospectQuery, prospectOne, prospectUid, agoraIso, registrarAtividade, instanciaConectada } from './store.mjs';
import { criarBuscadorOsm, resolverSegmentoOsm, enriquecerMinhaReceita, normalizarTexto } from './busca-osm.mjs';
import { criarBuscadorEmpresas } from './busca-places.mjs';
import { criarValidadorWhatsApp } from './whatsapp-validacao.mjs';
import { telefoneCanonicoBR } from './places-core.mjs';

const texto = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const inteiro = (v, padrao, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : padrao;
};
const iso = (v) => (v ? new Date(v).toISOString() : null);
const parseExtras = (v) => {
  if (v && typeof v === 'object') return v;
  try {
    return JSON.parse(v || '{}');
  } catch {
    return {};
  }
};

function mapLista(row, totalLeads = undefined) {
  if (!row) return null;
  return {
    id: row.id,
    nome: row.nome,
    descricao: row.descricao || '',
    origem: row.origem || 'manual',
    ...(totalLeads !== undefined ? { totalLeads: Number(totalLeads) || 0 } : {}),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapLead(row) {
  if (!row) return null;
  return {
    id: row.id,
    nome: row.nome || '',
    empresa: row.empresa || '',
    telefone: row.telefone || '',
    email: row.email || '',
    cidade: row.cidade || '',
    segmento: row.segmento || '',
    origem: row.origem || 'manual',
    status: row.status || 'novo',
    listaId: row.lista_id || null,
    lista_id: row.lista_id || null,
    optOut: Boolean(Number(row.opt_out) || row.status === 'opt_out'),
    extras: parseExtras(row.extras),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapStep(row) {
  return {
    id: row.id,
    ordem: Number(row.ordem),
    atrasoHoras: Number(row.atraso_horas) || 0,
    atraso_horas: Number(row.atraso_horas) || 0,
    mensagem: row.mensagem,
  };
}

function mapCampanha(row, { steps = [], contagens = {} } = {}) {
  if (!row) return null;
  const totalLeads = Number(contagens.total || 0);
  const enviados = Number(contagens.enviados || 0);
  return {
    id: row.id,
    nome: row.nome,
    listaId: row.lista_id || null,
    lista_id: row.lista_id || null,
    sequenceId: row.sequence_id || null,
    status: row.status,
    estado: row.status,
    limiteDiario: Number(row.limite_diario) || 50,
    limite_diario: Number(row.limite_diario) || 50,
    instanceId: row.instance_id || null,
    totalLeads,
    enviados,
    respondidos: Number(contagens.respondidos || 0),
    pendentes: Number(contagens.pendentes || 0),
    progresso: totalLeads ? Math.round((enviados / totalLeads) * 100) : 0,
    steps: steps.map(mapStep),
    startedAt: iso(row.started_at),
    pausedAt: iso(row.paused_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapAtividade(row) {
  return {
    id: row.id,
    tipo: row.tipo,
    descricao: row.descricao || '',
    leadId: row.lead_id || null,
    campanhaId: row.campaign_id || null,
    campaignId: row.campaign_id || null,
    extras: parseExtras(row.extras),
    createdAt: iso(row.created_at),
  };
}

async function contagensCampanhas(tenantId) {
  const rows = await prospectQuery(
    tenantId,
    `SELECT campaign_id,
            COUNT(*) AS total,
            SUM(CASE WHEN status IN ('enviado','respondido') THEN 1 ELSE 0 END) AS enviados,
            SUM(CASE WHEN status = 'respondido' THEN 1 ELSE 0 END) AS respondidos,
            SUM(CASE WHEN status IN ('pendente','erro') THEN 1 ELSE 0 END) AS pendentes
     FROM prospect_campaign_leads WHERE tenant_id = ? GROUP BY campaign_id`,
    [tenantId]
  );
  return new Map(rows.map((r) => [r.campaign_id, r]));
}

async function stepsDaCampanha(tenantId, campanha) {
  if (!campanha?.sequence_id) return [];
  return prospectQuery(
    tenantId,
    'SELECT * FROM prospect_sequence_steps WHERE tenant_id = ? AND sequence_id = ? ORDER BY ordem ASC',
    [tenantId, campanha.sequence_id]
  );
}

async function campanhaCompleta(tenantId, campanha) {
  const [steps, contagens] = await Promise.all([stepsDaCampanha(tenantId, campanha), contagensCampanhas(tenantId)]);
  return mapCampanha(campanha, { steps, contagens: contagens.get(campanha.id) || {} });
}

async function buscarLista(tenantId, id) {
  return prospectOne(tenantId, 'SELECT * FROM prospect_lists WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}
async function buscarLead(tenantId, id) {
  return prospectOne(tenantId, 'SELECT * FROM prospect_leads WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}
async function buscarCampanha(tenantId, id) {
  return prospectOne(tenantId, 'SELECT * FROM prospect_campaigns WHERE tenant_id = ? AND id = ?', [tenantId, id]);
}

async function inserirLead(tenantId, dados) {
  const agora = agoraIso();
  const id = prospectUid('plead');
  await prospectQuery(
    tenantId,
    `INSERT INTO prospect_leads
       (id, tenant_id, lista_id, nome, empresa, telefone, email, cidade, segmento, origem, status, opt_out, extras, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      dados.listaId || null,
      texto(dados.nome),
      texto(dados.empresa),
      somenteDigitos(dados.telefone),
      texto(dados.email),
      texto(dados.cidade, 120),
      texto(dados.segmento, 120),
      texto(dados.origem || 'manual', 60) || 'manual',
      LEAD_STATUSES.includes(dados.status) ? dados.status : 'novo',
      dados.status === 'opt_out' || dados.optOut ? 1 : 0,
      JSON.stringify(dados.extras || {}),
      agora,
      agora,
    ]
  );
  return buscarLead(tenantId, id);
}

/**
 * Insere leads da busca em lote (multi-values por chunk): inserir um a um
 * via pooler levava ~1 s/lead (206 s numa busca de ~200 empresas).
 * Retorna os ids gerados, na ordem dos dados.
 */
async function inserirLeadsLote(tenantId, listaDados) {
  const agora = agoraIso();
  const ids = listaDados.map(() => prospectUid('plead'));
  const COLUNAS =
    '(id, tenant_id, lista_id, nome, empresa, telefone, email, cidade, segmento, origem, status, opt_out, extras, created_at, updated_at)';
  for (let i = 0; i < listaDados.length; i += 100) {
    const fatia = listaDados.slice(i, i + 100);
    const valores = [];
    const params = [];
    fatia.forEach((dados, j) => {
      const base = j * 15;
      valores.push(`(${Array.from({ length: 15 }, (_, k) => `?`).join(',')})`);
      params.push(
        ids[i + j],
        tenantId,
        dados.listaId || null,
        texto(dados.nome),
        texto(dados.empresa),
        somenteDigitos(dados.telefone),
        texto(dados.email),
        texto(dados.cidade, 120),
        texto(dados.segmento, 120),
        texto(dados.origem || 'manual', 60) || 'manual',
        'novo',
        0,
        JSON.stringify(dados.extras || {}),
        agora,
        agora
      );
    });
    await prospectQuery(
      tenantId,
      `INSERT INTO prospect_leads ${COLUNAS} VALUES ${valores.join(',')}`,
      params
    );
  }
  return ids;
}

/** Inscreve os leads da lista (e os já inscritos) na campanha, sem duplicar. */
async function inscreverLeads(tenantId, campanha, steps) {
  let leads = [];
  if (campanha.lista_id) {
    leads = await prospectQuery(tenantId, 'SELECT * FROM prospect_leads WHERE tenant_id = ? AND lista_id = ?', [
      tenantId,
      campanha.lista_id,
    ]);
  }
  const inscritos = await prospectQuery(
    tenantId,
    `SELECT cl.*, l.nome, l.empresa, l.telefone, l.cidade, l.segmento, l.status AS lead_status, l.opt_out
     FROM prospect_campaign_leads cl JOIN prospect_leads l ON l.id = cl.lead_id AND l.tenant_id = cl.tenant_id
     WHERE cl.tenant_id = ? AND cl.campaign_id = ?`,
    [tenantId, campanha.id]
  );
  const jaInscritos = new Set(inscritos.map((r) => r.lead_id));
  const agora = agoraIso();
  for (const lead of leads) {
    if (jaInscritos.has(lead.id)) continue;
    const status =
      lead.status === 'opt_out' || Number(lead.opt_out)
        ? 'opt_out'
        : somenteDigitos(lead.telefone).length < 10
          ? 'sem_telefone'
          : 'pendente';
    await prospectQuery(
      tenantId,
      `INSERT INTO prospect_campaign_leads
         (id, tenant_id, campaign_id, lead_id, status, step_atual, proximo_envio_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        prospectUid('pcl'),
        tenantId,
        campanha.id,
        lead.id,
        status,
        status === 'pendente' && steps[0] ? proximoEnvio(steps[0], agora) : null,
        agora,
        agora,
      ]
    );
  }
  return prospectQuery(
    tenantId,
    `SELECT cl.*, l.nome, l.empresa, l.telefone, l.cidade, l.segmento, l.status AS lead_status, l.opt_out
     FROM prospect_campaign_leads cl JOIN prospect_leads l ON l.id = cl.lead_id AND l.tenant_id = cl.tenant_id
     WHERE cl.tenant_id = ? AND cl.campaign_id = ? ORDER BY cl.created_at ASC`,
    [tenantId, campanha.id]
  );
}

async function enviadosHoje(tenantId, campaignId) {
  // Meia-noite de São Paulo (UTC-3, sem horário de verão desde 2019).
  // O limite diário é da campanha: conta os envios dela no dia.
  const inicioDia = `${localDate()}T03:00:00.000Z`;
  const row = await prospectOne(
    tenantId,
    `SELECT COUNT(*) AS c FROM prospect_activities
     WHERE tenant_id = ? AND campaign_id = ? AND tipo = 'mensagem_enviada' AND created_at >= ?`,
    [tenantId, campaignId, inicioDia]
  );
  return Number(row?.c) || 0;
}

export function registerProspectRoutes(app, deps = {}) {
  const sender =
    deps.sendWhatsAppText ||
    (async (phone, text, opts) => {
      const dispatcher = await import('../whatsapp-dispatcher.mjs');
      return dispatcher.sendWhatsAppTextUnified(phone, text, opts);
    });
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const buscadorOsm = deps.buscadorOsm || criarBuscadorOsm({ fetchImpl, dormir: deps.dormir });
  const buscadorEmpresas =
    deps.buscadorEmpresas ||
    criarBuscadorEmpresas({ buscadorComplementar: buscadorOsm, timeoutComplementoMs: deps.timeoutComplementoMs });
  const validadorWhatsApp = deps.validadorWhatsApp || criarValidadorWhatsApp({ fetchImpl });

  const attachTenant = async (req, res, next) => {
    try {
      if (deps.resolveTenant) {
        const resolvido = await deps.resolveTenant(req);
        const tenantId = typeof resolvido === 'string' ? resolvido : resolvido?.tenantId || resolvido?.tenant?.id;
        if (!tenantId) return res.status(401).json({ ok: false, error: 'Autenticação necessária.' });
        req.prospectTenantId = tenantId;
        return next();
      }
      const requested = req.headers['x-tenant-id'] || req.query?.tenantId || null;
      const resolved = await resolveAuthorizedTenant(req.authUser, requested);
      if (!resolved.ok) return res.status(resolved.status).json({ ok: false, error: resolved.error, code: resolved.code });
      req.prospectTenantId = resolved.tenant.id;
      req.tenant = resolved.tenant;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  const h = (fn) => (req, res) =>
    Promise.resolve(fn(req, res)).catch((err) => {
      console.error('[prospect]', err?.message || err);
      if (!res.headersSent) {
        res.status(err.status || 500).json({
          ok: false,
          error: err.status ? err.message : 'Erro interno no módulo de prospecção. Consulte o terminal do servidor.',
          ...(err.code ? { code: err.code } : {}),
          ...(err.sugestoes ? { sugestoes: err.sugestoes } : {}),
        });
      }
    });
  const falhar = (status, error) => Object.assign(new Error(error), { status });

  // Campanhas iniciadas neste processo: passos com atraso são processados
  // periodicamente (sem depender do scheduler externo, que ainda é SQLite).
  const campanhasVivas = new Map();
  const schedulerMs = deps.schedulerMs ?? (process.env.NODE_ENV === 'test' ? 0 : 60_000);
  if (schedulerMs > 0) {
    const timer = setInterval(() => {
      for (const { tenantId, campaignId } of [...campanhasVivas.values()]) {
        processarCampanha(tenantId, campaignId).catch((err) =>
          console.error('[prospect] tick de campanha:', err?.message || err)
        );
      }
    }, schedulerMs);
    timer.unref?.();
  }

  async function processarCampanha(tenantId, campaignId) {
    const campanha = await buscarCampanha(tenantId, campaignId);
    if (!campanha) throw falhar(404, 'Campanha não encontrada.');
    const steps = await stepsDaCampanha(tenantId, campanha);
    if (!steps.length) throw falhar(400, 'Campanha sem sequência/mensagem configurada.');
    const inscritos = await inscreverLeads(tenantId, campanha, steps);
    const agora = agoraIso();
    const vencidos = inscritos.filter(
      (cl) =>
        ['pendente', 'erro'].includes(cl.status) &&
        (!cl.proximo_envio_at || new Date(cl.proximo_envio_at).getTime() <= Date.now())
    );
    const excluidosInscricao = {
      optOut: inscritos.filter((cl) => cl.status === 'opt_out').length,
      semTelefone: inscritos.filter((cl) => cl.status === 'sem_telefone').length,
    };
    const instancia = await instanciaConectada(tenantId, campanha.instance_id);
    const avaliacao = avaliarInicioCampanha({
      campanha,
      leads: vencidos.map((cl) => ({ ...cl, id: cl.lead_id, inscricaoId: cl.id, status: cl.lead_status })),
      enviadosHoje: await enviadosHoje(tenantId, campaignId),
      instanciaConectada: Boolean(instancia),
    });

    avaliacao.excluidos = {
      optOut: avaliacao.excluidos.optOut + excluidosInscricao.optOut,
      semTelefone: avaliacao.excluidos.semTelefone + excluidosInscricao.semTelefone,
    };

    if (avaliacao.estado === 'aguardando_instancia') {
      await prospectQuery(
        tenantId,
        `UPDATE prospect_campaigns SET status = 'aguardando_instancia', updated_at = ? WHERE tenant_id = ? AND id = ?`,
        [agora, tenantId, campaignId]
      );
      await registrarAtividade(tenantId, {
        campaignId,
        tipo: 'campanha_aguardando_instancia',
        descricao: avaliacao.motivo,
      });
      campanhasVivas.set(`${tenantId}:${campaignId}`, { tenantId, campaignId });
      return {
        estado: 'aguardando_instancia',
        motivo: avaliacao.motivo,
        enviados: 0,
        agendados: inscritos.filter((cl) => cl.status === 'pendente').length,
        excluidos: avaliacao.excluidos,
        campanha: await campanhaCompleta(tenantId, await buscarCampanha(tenantId, campaignId)),
      };
    }

    await prospectQuery(
      tenantId,
      `UPDATE prospect_campaigns SET status = 'ativa', instance_id = ?, started_at = COALESCE(started_at, ?), updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [instancia.id, agora, agora, tenantId, campaignId]
    );
    campanhasVivas.set(`${tenantId}:${campaignId}`, { tenantId, campaignId });

    if (avaliacao.estado === 'limite_diario') {
      return {
        estado: 'limite_diario',
        motivo: avaliacao.motivo,
        enviados: 0,
        agendados: vencidos.length,
        excluidos: avaliacao.excluidos,
        campanha: await campanhaCompleta(tenantId, await buscarCampanha(tenantId, campaignId)),
      };
    }

    const porLead = new Map(vencidos.map((cl) => [cl.lead_id, cl]));
    let enviados = 0;
    let erros = 0;
    for (const lead of avaliacao.elegiveis) {
      const inscricao = porLead.get(lead.id);
      const step = steps[Number(inscricao.step_atual) || 0];
      if (!step) continue;
      const mensagem = personalizarMensagem(step.mensagem, lead);
      let resultado;
      try {
        resultado = await sender(somenteDigitos(lead.telefone), mensagem, { instanceId: instancia.id });
      } catch (err) {
        resultado = { sent: false, reason: err?.message || 'Erro ao enviar.' };
      }
      const instante = agoraIso();
      if (resultado?.sent) {
        enviados += 1;
        const proximoStep = steps[(Number(inscricao.step_atual) || 0) + 1];
        await prospectQuery(
          tenantId,
          `UPDATE prospect_campaign_leads
           SET status = ?, step_atual = ?, proximo_envio_at = ?, enviado_at = ?, erro = NULL, updated_at = ?
           WHERE tenant_id = ? AND id = ?`,
          [
            proximoStep ? 'pendente' : 'enviado',
            (Number(inscricao.step_atual) || 0) + 1,
            proximoStep ? proximoEnvio(proximoStep, instante) : null,
            instante,
            instante,
            tenantId,
            inscricao.id,
          ]
        );
        if (lead.lead_status === 'novo') {
          await prospectQuery(
            tenantId,
            `UPDATE prospect_leads SET status = 'contatado', updated_at = ? WHERE tenant_id = ? AND id = ?`,
            [instante, tenantId, lead.id]
          );
        }
        await registrarAtividade(tenantId, {
          leadId: lead.id,
          campaignId,
          tipo: 'mensagem_enviada',
          descricao: `Mensagem ${Number(step.ordem)} da campanha enviada para ${lead.nome || lead.empresa || lead.telefone}.`,
          extras: { step: Number(step.ordem), instanceId: instancia.id, waId: resultado.waId || resultado.messageId || null },
        });
      } else {
        erros += 1;
        await prospectQuery(
          tenantId,
          `UPDATE prospect_campaign_leads SET status = 'erro', erro = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`,
          [texto(resultado?.reason || 'Envio não confirmado pelo provedor.', 500), instante, tenantId, inscricao.id]
        );
        await registrarAtividade(tenantId, {
          leadId: lead.id,
          campaignId,
          tipo: 'mensagem_erro',
          descricao: `Falha ao enviar para ${lead.nome || lead.empresa || lead.telefone}: ${texto(resultado?.reason || 'sem detalhe', 200)}`,
        });
        break; // provedor instável: para o lote em vez de martelar os próximos
      }
    }

    const restantes = await prospectOne(
      tenantId,
      `SELECT COUNT(*) AS c FROM prospect_campaign_leads
       WHERE tenant_id = ? AND campaign_id = ? AND status IN ('pendente','erro')`,
      [tenantId, campaignId]
    );
    const agendados = Number(restantes?.c) || 0;
    if (agendados === 0) {
      await prospectQuery(
        tenantId,
        `UPDATE prospect_campaigns SET status = 'concluida', updated_at = ? WHERE tenant_id = ? AND id = ?`,
        [agoraIso(), tenantId, campaignId]
      );
      campanhasVivas.delete(`${tenantId}:${campaignId}`);
      await registrarAtividade(tenantId, { campaignId, tipo: 'campanha_concluida', descricao: 'Campanha concluída.' });
    }
    return {
      estado: agendados === 0 ? 'concluida' : 'ativa',
      enviados,
      erros,
      agendados,
      excluidos: avaliacao.excluidos,
      restanteHoje: Math.max(0, avaliacao.restanteHoje - enviados),
      campanha: await campanhaCompleta(tenantId, await buscarCampanha(tenantId, campaignId)),
    };
  }

  // ---------------------------------------------------------------- dashboard
  app.get(
    '/api/prospect/dashboard',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const [porStatus, negocios, campanhasAtivas, criados, campanhas, leadsRecentes, atividades] = await Promise.all([
        prospectQuery(tenantId, 'SELECT status, COUNT(*) AS c FROM prospect_leads WHERE tenant_id = ? GROUP BY status', [tenantId]),
        prospectOne(tenantId, `SELECT COUNT(*) AS c FROM prospect_leads WHERE tenant_id = ? AND origem IN ('google_places', 'openstreetmap', 'busca_empresas')`, [tenantId]),
        prospectOne(tenantId, `SELECT COUNT(*) AS c FROM prospect_campaigns WHERE tenant_id = ? AND status = 'ativa'`, [tenantId]),
        prospectQuery(tenantId, 'SELECT created_at FROM prospect_leads WHERE tenant_id = ?', [tenantId]),
        prospectQuery(tenantId, 'SELECT * FROM prospect_campaigns WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 5', [tenantId]),
        prospectQuery(tenantId, 'SELECT * FROM prospect_leads WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 5', [tenantId]),
        prospectQuery(tenantId, 'SELECT * FROM prospect_activities WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 10', [tenantId]),
      ]);
      const contagem = new Map(porStatus.map((r) => [r.status, Number(r.c) || 0]));
      const leadsCapturados = [...contagem.values()].reduce((a, b) => a + b, 0);
      const vendas = contagem.get('venda') || 0;

      const evolucao = [];
      for (let i = 13; i >= 0; i -= 1) {
        const data = localDate(new Date(Date.now() - i * 86400_000));
        evolucao.push({ data, leads: 0 });
      }
      const porData = new Map(evolucao.map((e) => [e.data, e]));
      for (const row of criados) {
        const item = porData.get(localDate(new Date(row.created_at)));
        if (item) item.leads += 1;
      }

      const contagens = await contagensCampanhas(tenantId);
      res.json({
        ok: true,
        negociosEncontrados: Number(negocios?.c) || 0,
        leadsCapturados,
        campanhasAtivas: Number(campanhasAtivas?.c) || 0,
        taxaConversao: leadsCapturados ? Math.round((vendas / leadsCapturados) * 1000) / 10 : 0,
        vendas,
        evolucao,
        funil: FUNIL_ETAPAS.map(({ etapa, statuses }) => ({
          etapa,
          total: statuses.reduce((soma, s) => soma + (contagem.get(s) || 0), 0),
        })),
        campanhasRecentes: await Promise.all(
          campanhas.map(async (c) =>
            mapCampanha(c, { steps: await stepsDaCampanha(tenantId, c), contagens: contagens.get(c.id) || {} })
          )
        ),
        leadsRecentes: leadsRecentes.map(mapLead),
        atividadesRecentes: atividades.map(mapAtividade),
      });
    })
  );

  // ------------------------------------------------------------------- listas
  app.get(
    '/api/prospect/lists',
    attachTenant,
    h(async (req, res) => {
      const rows = await prospectQuery(
        req.prospectTenantId,
        `SELECT l.*, (SELECT COUNT(*) FROM prospect_leads p WHERE p.tenant_id = l.tenant_id AND p.lista_id = l.id) AS total_leads
         FROM prospect_lists l WHERE l.tenant_id = ? ORDER BY l.created_at DESC`,
        [req.prospectTenantId]
      );
      const listas = rows.map((r) => mapLista(r, r.total_leads));
      res.json({ ok: true, listas, lists: listas });
    })
  );

  app.post(
    '/api/prospect/lists',
    attachTenant,
    h(async (req, res) => {
      const nome = texto(req.body?.nome || req.body?.name);
      if (!nome) throw falhar(400, 'Informe o nome da lista.');
      const agora = agoraIso();
      const id = prospectUid('plist');
      await prospectQuery(
        req.prospectTenantId,
        `INSERT INTO prospect_lists (id, tenant_id, nome, descricao, origem, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, req.prospectTenantId, nome, texto(req.body?.descricao, 500), texto(req.body?.origem || 'manual', 60), agora, agora]
      );
      const lista = mapLista(await buscarLista(req.prospectTenantId, id), 0);
      await registrarAtividade(req.prospectTenantId, { tipo: 'lista_criada', descricao: `Lista "${nome}" criada.` });
      res.status(201).json({ ok: true, lista, list: lista });
    })
  );

  app.get(
    '/api/prospect/lists/:id',
    attachTenant,
    h(async (req, res) => {
      const lista = await buscarLista(req.prospectTenantId, req.params.id);
      if (!lista) throw falhar(404, 'Lista não encontrada.');
      const leads = await prospectQuery(
        req.prospectTenantId,
        'SELECT * FROM prospect_leads WHERE tenant_id = ? AND lista_id = ? ORDER BY created_at DESC',
        [req.prospectTenantId, lista.id]
      );
      res.json({ ok: true, lista: mapLista(lista, leads.length), leads: leads.map(mapLead) });
    })
  );

  app.delete(
    '/api/prospect/lists/:id',
    attachTenant,
    h(async (req, res) => {
      const lista = await buscarLista(req.prospectTenantId, req.params.id);
      if (!lista) throw falhar(404, 'Lista não encontrada.');
      await prospectQuery(req.prospectTenantId, 'UPDATE prospect_leads SET lista_id = NULL WHERE tenant_id = ? AND lista_id = ?', [
        req.prospectTenantId,
        lista.id,
      ]);
      await prospectQuery(req.prospectTenantId, 'DELETE FROM prospect_lists WHERE tenant_id = ? AND id = ?', [
        req.prospectTenantId,
        lista.id,
      ]);
      res.json({ ok: true, removida: lista.id });
    })
  );

  // -------------------------------------------------------------------- leads
  app.get(
    '/api/prospect/leads',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const condicoes = ['tenant_id = ?'];
      const params = [tenantId];
      const listaId = req.query.lista || req.query.listaId || req.query.lista_id;
      if (listaId) {
        condicoes.push('lista_id = ?');
        params.push(String(listaId));
      }
      if (req.query.status) {
        if (!LEAD_STATUSES.includes(String(req.query.status))) throw falhar(400, 'Status de lead inválido.');
        condicoes.push('status = ?');
        params.push(String(req.query.status));
      }
      if (req.query.busca) {
        const termo = `%${String(req.query.busca).toLowerCase()}%`;
        const digitos = somenteDigitos(req.query.busca);
        // Sem dígitos na busca, telefone não entra no OR (LIKE '%%' casaria tudo).
        const campos = ['LOWER(nome) LIKE ?', 'LOWER(empresa) LIKE ?', 'LOWER(email) LIKE ?', 'LOWER(cidade) LIKE ?'];
        params.push(termo, termo, termo, termo);
        if (digitos.length >= 3) {
          campos.push('telefone LIKE ?');
          params.push(`%${digitos}%`);
        }
        condicoes.push(`(${campos.join(' OR ')})`);
      }
      const limite = inteiro(req.query.limite || req.query.limit, 200, 1, 1000);
      const rows = await prospectQuery(
        tenantId,
        `SELECT * FROM prospect_leads WHERE ${condicoes.join(' AND ')} ORDER BY created_at DESC LIMIT ${limite}`,
        params
      );
      res.json({ ok: true, leads: rows.map(mapLead), total: rows.length });
    })
  );

  app.post(
    '/api/prospect/leads',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const b = req.body || {};
      if (!texto(b.nome) && !texto(b.empresa)) throw falhar(400, 'Informe ao menos o nome ou a empresa do lead.');
      const listaId = b.listaId || b.lista_id || b.lista || null;
      if (listaId && !(await buscarLista(tenantId, listaId))) throw falhar(404, 'Lista não encontrada.');
      if (b.status && !LEAD_STATUSES.includes(b.status)) throw falhar(400, 'Status de lead inválido.');
      const lead = await inserirLead(tenantId, { ...b, listaId, origem: b.origem || 'manual' });
      await registrarAtividade(tenantId, {
        leadId: lead.id,
        tipo: 'lead_capturado',
        descricao: `Lead ${lead.nome || lead.empresa} capturado (manual).`,
      });
      res.status(201).json({ ok: true, lead: mapLead(lead) });
    })
  );

  app.patch(
    '/api/prospect/leads/:id',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const atual = await buscarLead(tenantId, req.params.id);
      if (!atual) throw falhar(404, 'Lead não encontrado.');
      const b = req.body || {};
      if (b.status && !LEAD_STATUSES.includes(b.status)) throw falhar(400, 'Status de lead inválido.');
      const listaId = b.listaId ?? b.lista_id ?? b.lista ?? atual.lista_id;
      if (listaId && listaId !== atual.lista_id && !(await buscarLista(tenantId, listaId))) {
        throw falhar(404, 'Lista não encontrada.');
      }
      const status = b.status || atual.status;
      await prospectQuery(
        tenantId,
        `UPDATE prospect_leads
         SET nome = ?, empresa = ?, telefone = ?, email = ?, cidade = ?, segmento = ?,
             status = ?, lista_id = ?, opt_out = ?, extras = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
        [
          texto(b.nome ?? atual.nome),
          texto(b.empresa ?? atual.empresa),
          somenteDigitos(b.telefone ?? atual.telefone),
          texto(b.email ?? atual.email),
          texto(b.cidade ?? atual.cidade, 120),
          texto(b.segmento ?? atual.segmento, 120),
          status,
          listaId || null,
          status === 'opt_out' || b.optOut === true ? 1 : b.optOut === false || atual.status === 'opt_out' ? 0 : Number(atual.opt_out) || 0,
          JSON.stringify(b.extras && typeof b.extras === 'object' ? b.extras : parseExtras(atual.extras)),
          agoraIso(),
          tenantId,
          atual.id,
        ]
      );
      if (status !== atual.status) {
        await registrarAtividade(tenantId, {
          leadId: atual.id,
          tipo: 'lead_status',
          descricao: `Lead ${atual.nome || atual.empresa} movido para "${status}".`,
        });
        if (['respondeu', 'qualificado', 'reuniao', 'proposta', 'venda'].includes(status)) {
          await prospectQuery(
            tenantId,
            `UPDATE prospect_campaign_leads SET status = 'respondido', respondido_at = ?, updated_at = ?
             WHERE tenant_id = ? AND lead_id = ? AND status IN ('pendente','enviado','erro')`,
            [agoraIso(), agoraIso(), tenantId, atual.id]
          );
        }
        if (status === 'opt_out') {
          await prospectQuery(
            tenantId,
            `UPDATE prospect_campaign_leads SET status = 'opt_out', updated_at = ?
             WHERE tenant_id = ? AND lead_id = ? AND status IN ('pendente','erro')`,
            [agoraIso(), tenantId, atual.id]
          );
        }
      }
      res.json({ ok: true, lead: mapLead(await buscarLead(tenantId, atual.id)) });
    })
  );

  app.delete(
    '/api/prospect/leads/:id',
    attachTenant,
    h(async (req, res) => {
      const lead = await buscarLead(req.prospectTenantId, req.params.id);
      if (!lead) throw falhar(404, 'Lead não encontrado.');
      await prospectQuery(req.prospectTenantId, 'DELETE FROM prospect_campaign_leads WHERE tenant_id = ? AND lead_id = ?', [
        req.prospectTenantId,
        lead.id,
      ]);
      await prospectQuery(req.prospectTenantId, 'DELETE FROM prospect_leads WHERE tenant_id = ? AND id = ?', [
        req.prospectTenantId,
        lead.id,
      ]);
      res.json({ ok: true, removido: lead.id });
    })
  );

  app.post(
    '/api/prospect/leads/import',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const b = req.body || {};
      const csv = typeof b === 'string' ? b : b.csv || b.conteudo || b.texto || '';
      if (!texto(csv, 10_000_000)) throw falhar(400, 'Envie o conteúdo do CSV no campo "csv".');
      let listaId = b.listaId || b.lista_id || b.lista || null;
      if (listaId && !(await buscarLista(tenantId, listaId))) throw falhar(404, 'Lista não encontrada.');
      if (!listaId && texto(b.listaNome || b.nomeLista)) {
        const agora = agoraIso();
        listaId = prospectUid('plist');
        await prospectQuery(
          tenantId,
          `INSERT INTO prospect_lists (id, tenant_id, nome, descricao, origem, created_at, updated_at)
           VALUES (?, ?, ?, '', 'importacao_csv', ?, ?)`,
          [listaId, tenantId, texto(b.listaNome || b.nomeLista), agora, agora]
        );
      }
      const { linhas, ignoradas } = parseProspectCsv(csv);
      const existentes = await prospectQuery(
        tenantId,
        `SELECT telefone FROM prospect_leads WHERE tenant_id = ? AND telefone <> ''`,
        [tenantId]
      );
      const telefones = new Set(existentes.map((r) => somenteDigitos(r.telefone)));
      let importados = 0;
      let duplicados = 0;
      for (const linha of linhas) {
        if (linha.telefone && telefones.has(linha.telefone)) {
          duplicados += 1;
          continue;
        }
        await inserirLead(tenantId, { ...linha, listaId, origem: 'importacao_csv' });
        if (linha.telefone) telefones.add(linha.telefone);
        importados += 1;
      }
      await registrarAtividade(tenantId, {
        tipo: 'leads_importados',
        descricao: `Importação CSV: ${importados} lead(s) importado(s), ${duplicados} duplicado(s), ${ignoradas} linha(s) ignorada(s).`,
      });
      res.status(201).json({ ok: true, importados, duplicados, ignorados: ignoradas, listaId });
    })
  );

  // ---------------------------------------------------------------- campanhas
  app.get(
    '/api/prospect/campaigns',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const rows = await prospectQuery(tenantId, 'SELECT * FROM prospect_campaigns WHERE tenant_id = ? ORDER BY created_at DESC', [
        tenantId,
      ]);
      const contagens = await contagensCampanhas(tenantId);
      const campanhas = await Promise.all(
        rows.map(async (c) =>
          mapCampanha(c, { steps: await stepsDaCampanha(tenantId, c), contagens: contagens.get(c.id) || {} })
        )
      );
      res.json({ ok: true, campanhas, campaigns: campanhas });
    })
  );

  app.post(
    '/api/prospect/campaigns',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const b = req.body || {};
      const nome = texto(b.nome || b.name);
      if (!nome) throw falhar(400, 'Informe o nome da campanha.');
      const listaId = b.listaId || b.lista_id || b.lista || null;
      if (listaId && !(await buscarLista(tenantId, listaId))) throw falhar(404, 'Lista não encontrada.');
      const stepsBrutos = Array.isArray(b.steps) && b.steps.length ? b.steps : b.mensagem ? [{ mensagem: b.mensagem }] : [];
      const steps = stepsBrutos
        .map((s, i) => ({
          ordem: inteiro(s.ordem, i + 1, 1, 50),
          atrasoHoras: inteiro(s.atrasoHoras ?? s.atraso_horas, 0, 0, 24 * 90),
          mensagem: texto(s.mensagem, 4000),
        }))
        .filter((s) => s.mensagem)
        .sort((a, b2) => a.ordem - b2.ordem);
      if (!steps.length) throw falhar(400, 'Informe ao menos uma mensagem (steps ou mensagem) para a campanha.');
      steps.forEach((s, i) => {
        s.ordem = i + 1;
      });

      const agora = agoraIso();
      const sequenceId = prospectUid('pseq');
      await prospectQuery(
        tenantId,
        `INSERT INTO prospect_sequences (id, tenant_id, nome, descricao, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [sequenceId, tenantId, nome, texto(b.descricao, 500), agora, agora]
      );
      for (const step of steps) {
        await prospectQuery(
          tenantId,
          `INSERT INTO prospect_sequence_steps (id, tenant_id, sequence_id, ordem, atraso_horas, mensagem, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [prospectUid('pstep'), tenantId, sequenceId, step.ordem, step.atrasoHoras, step.mensagem, agora, agora]
        );
      }
      const campaignId = prospectUid('pcamp');
      await prospectQuery(
        tenantId,
        `INSERT INTO prospect_campaigns
           (id, tenant_id, nome, lista_id, sequence_id, status, limite_diario, instance_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'rascunho', ?, ?, ?, ?)`,
        [
          campaignId,
          tenantId,
          nome,
          listaId,
          sequenceId,
          inteiro(b.limiteDiario ?? b.limite_diario, 50, 1, 1000),
          texto(b.instanceId || b.instance_id) || null,
          agora,
          agora,
        ]
      );
      // Leads avulsos (sem lista) já entram inscritos.
      if (Array.isArray(b.leadIds) && b.leadIds.length) {
        const campanha = await buscarCampanha(tenantId, campaignId);
        const stepsRows = await stepsDaCampanha(tenantId, campanha);
        for (const leadId of b.leadIds.slice(0, 1000)) {
          const lead = await buscarLead(tenantId, String(leadId));
          if (!lead) continue;
          const status =
            lead.status === 'opt_out' || Number(lead.opt_out)
              ? 'opt_out'
              : somenteDigitos(lead.telefone).length < 10
                ? 'sem_telefone'
                : 'pendente';
          await prospectQuery(
            tenantId,
            `INSERT INTO prospect_campaign_leads
               (id, tenant_id, campaign_id, lead_id, status, step_atual, proximo_envio_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [
              prospectUid('pcl'),
              tenantId,
              campaignId,
              lead.id,
              status,
              status === 'pendente' && stepsRows[0] ? proximoEnvio(stepsRows[0], agora) : null,
              agora,
              agora,
            ]
          );
        }
      }
      await registrarAtividade(tenantId, { campaignId, tipo: 'campanha_criada', descricao: `Campanha "${nome}" criada.` });
      const campanha = await campanhaCompleta(tenantId, await buscarCampanha(tenantId, campaignId));
      res.status(201).json({ ok: true, campanha, campaign: campanha });
    })
  );

  app.get(
    '/api/prospect/campaigns/:id',
    attachTenant,
    h(async (req, res) => {
      const campanha = await buscarCampanha(req.prospectTenantId, req.params.id);
      if (!campanha) throw falhar(404, 'Campanha não encontrada.');
      const completa = await campanhaCompleta(req.prospectTenantId, campanha);
      res.json({ ok: true, campanha: completa, campaign: completa });
    })
  );

  app.post(
    '/api/prospect/campaigns/:id/start',
    attachTenant,
    h(async (req, res) => {
      const resultado = await processarCampanha(req.prospectTenantId, req.params.id);
      res.json({ ok: true, ...resultado });
    })
  );

  app.post(
    '/api/prospect/campaigns/:id/pause',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const campanha = await buscarCampanha(tenantId, req.params.id);
      if (!campanha) throw falhar(404, 'Campanha não encontrada.');
      await prospectQuery(
        tenantId,
        `UPDATE prospect_campaigns SET status = 'pausada', paused_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`,
        [agoraIso(), agoraIso(), tenantId, campanha.id]
      );
      campanhasVivas.delete(`${tenantId}:${campanha.id}`);
      await registrarAtividade(tenantId, {
        campaignId: campanha.id,
        tipo: 'campanha_pausada',
        descricao: `Campanha "${campanha.nome}" pausada.`,
      });
      const completa = await campanhaCompleta(tenantId, await buscarCampanha(tenantId, campanha.id));
      res.json({ ok: true, estado: 'pausada', campanha: completa, campaign: completa });
    })
  );

  // -------------------------------------------------------------------- busca
  // Base de empresas própria + enriquecimento complementar, sem chave e sem
  // nomear fonte alguma na resposta. Provedor pago só opcional atrás de
  // PROSPECT_SEARCH_PROVIDER=google + chave.
  app.post('/api/prospect/search', attachTenant, h(async (req, res) => {
    const tenantId = req.prospectTenantId;
    const segmento = texto(req.body?.segmento, 120);
    const cidade = texto(req.body?.cidade, 120);
    if (!segmento || !cidade) throw falhar(400, 'Informe o segmento e a cidade para buscar negócios.');

    const limite = inteiro(req.body?.limite, 300, 1, 500);
    const confiancaMinima = Math.max(0, Math.min(1, Number(req.body?.confiancaMinima ?? 0.5) || 0));
    const salvar = req.body?.salvar !== false;
    const provedor = (deps.searchProvider ?? process.env.PROSPECT_SEARCH_PROVIDER ?? 'auto').toLowerCase();
    const chave = deps.placesApiKey ?? process.env.GOOGLE_PLACES_API_KEY;

    let resultado = null;
    const avisosExtra = [];

    if (provedor === 'google' && chave) {
      try {
        const resp = await fetchImpl('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': chave,
            'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.rating,places.businessStatus,places.types',
          },
          body: JSON.stringify({ textQuery: `${segmento} em ${cidade}`, languageCode: 'pt-BR', regionCode: 'BR', maxResultCount: Math.min(limite, 20) }),
          signal: AbortSignal.timeout(15000),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error('provedor pago HTTP ' + resp.status);
        resultado = {
          negocios: (data.places || []).map((pl) => ({
            fonteId: 'google:' + pl.id,
            placeId: pl.id,
            nome: pl.displayName?.text || '',
            empresa: pl.displayName?.text || '',
            telefone: somenteDigitos(pl.internationalPhoneNumber || pl.nationalPhoneNumber || ''),
            telefoneTipo: '', email: '', cidade, uf: '', segmento,
            categoria: segmento,
            endereco: pl.formattedAddress || '',
            site: pl.websiteUri || '', instagram: '', horario: '',
            avaliacao: pl.rating ?? null,
            statusNegocio: pl.businessStatus || '',
            tipos: pl.types || [], lat: null, lon: null, confianca: null, score: 0,
          })),
          totalEncontrado: (data.places || []).length,
          filtradosBaixaConfianca: 0,
          cobertura: 'ampla',
          cidadeResolvida: { nome: cidade, uf: '' },
          avisos: [],
        };
      } catch {
        avisosExtra.push('A busca complementar está indisponível; usamos a base de empresas.');
      }
    }

    if (!resultado) {
      resultado = await buscadorEmpresas.buscar(tenantId, { segmento, cidade, limite, confiancaMinima });
    }

    const negocios = resultado.negocios || [];
    const origem = 'busca_empresas';

    if (req.body?.enriquecerCnpj === true) {
      const { cfg } = resolverSegmentoOsm(segmento);
      const enr = await enriquecerMinhaReceita({
        fetchImpl,
        cfg,
        uf: resultado.cidadeResolvida?.uf,
        municipioIbge: texto(req.body?.municipioIbge, 10),
      });
      resultado.enriquecimento = enr;
      if (enr.aviso) avisosExtra.push(enr.aviso);
    }

    const resumoBase = () => ({
      negocios,
      total: negocios.length,
      totalEncontrado: resultado.totalEncontrado ?? negocios.length,
      filtradosBaixaConfianca: resultado.filtradosBaixaConfianca ?? 0,
      comTelefone: negocios.filter((n) => n.telefone).length,
      comSite: negocios.filter((n) => n.site).length,
      cobertura: resultado.cobertura,
      cidadeResolvida: resultado.cidadeResolvida,
      avisos: [...(resultado.avisos || []), ...avisosExtra],
      ...(resultado.enriquecimento ? { enriquecimento: resultado.enriquecimento } : {}),
    });

    if (!salvar || negocios.length === 0) {
      res.json({ ok: true, ...resumoBase(), listaId: null, leadsCriados: 0, duplicados: 0 });
      return;
    }

    let listaId = req.body?.listaId ?? req.body?.lista_id ?? req.body?.lista;
    if (listaId) {
      const lista = await buscarLista(tenantId, listaId);
      if (!lista) throw falhar(404, 'Lista não encontrada.');
    } else {
      const nomeLista = `${segmento} — ${resultado.cidadeResolvida.nome}${resultado.cidadeResolvida.uf ? '/' + resultado.cidadeResolvida.uf : ''}`;
      const existente = await prospectOne(
        tenantId,
        'SELECT id FROM prospect_lists WHERE tenant_id=? AND nome=? ORDER BY created_at DESC LIMIT 1',
        [tenantId, nomeLista]
      );
      if (existente) {
        listaId = existente.id;
      } else {
        const now = agoraIso();
        const id = prospectUid('plist');
        await prospectQuery(
          tenantId,
          'INSERT INTO prospect_lists (id, tenant_id, nome, descricao, origem, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
          [id, tenantId, nomeLista, 'Empresas encontradas pela busca de prospecção.', origem, now, now]
        );
        listaId = id;
      }
    }

    const existentes = await prospectQuery(
      tenantId,
      'SELECT id, nome, empresa, telefone, cidade, extras FROM prospect_leads WHERE tenant_id=?',
      [tenantId]
    );
    const porFonteId = new Map();
    const porTelefone = new Map();
    const porNomeCidade = new Map();
    for (const lead of existentes) {
      const extras = parseExtras(lead.extras);
      if (extras.fonteId) porFonteId.set(extras.fonteId, lead.id);
      if (extras.placeId) {
        porFonteId.set(extras.placeId, lead.id);
        porFonteId.set('google:' + extras.placeId, lead.id);
      }
      const telCanonico = telefoneCanonicoBR(lead.telefone);
      if (telCanonico) porTelefone.set(telCanonico, lead.id);
      porNomeCidade.set(normalizarTexto(lead.empresa || lead.nome) + '|' + normalizarTexto(lead.cidade), lead.id);
    }

    let leadsCriados = 0;
    let duplicados = 0;
    const novos = [];
    for (const neg of negocios) {
      const telCanonico = telefoneCanonicoBR(neg.telefone || '');
      const nCity = normalizarTexto(neg.empresa || neg.nome) + '|' + normalizarTexto(neg.cidade || cidade);
      const existenteId =
        (neg.fonteId && porFonteId.get(neg.fonteId)) ||
        (neg.placeId && (porFonteId.get(neg.placeId) || porFonteId.get('google:' + neg.placeId))) ||
        (telCanonico && porTelefone.get(telCanonico)) ||
        porNomeCidade.get(nCity);
      if (existenteId) {
        neg.leadId = existenteId;
        duplicados += 1;
        continue;
      }
      novos.push({
        neg,
        dados: {
        ...neg,
        cidade: neg.cidade || resultado.cidadeResolvida.nome,
        listaId,
        origem,
        extras: {
          fonteId: neg.fonteId,
          placeId: neg.placeId,
          endereco: neg.endereco,
          cep: neg.cep || '',
          uf: neg.uf || resultado.cidadeResolvida.uf || '',
          categoria: neg.categoria || segmento,
          site: neg.site,
          instagram: neg.instagram,
          horario: neg.horario || '',
          telefoneTipo: neg.telefoneTipo,
          avaliacao: neg.avaliacao,
          statusNegocio: neg.statusNegocio,
          tipos: neg.tipos,
          lat: neg.lat,
          lon: neg.lon,
        },
        },
      });
      // Reserva as chaves já no loop (dedup dentro da própria busca).
      if (neg.fonteId) porFonteId.set(neg.fonteId, 'novo');
      if (telCanonico) porTelefone.set(telCanonico, 'novo');
      porNomeCidade.set(nCity, 'novo');
    }
    if (novos.length) {
      const ids = await inserirLeadsLote(tenantId, novos.map((n) => n.dados));
      novos.forEach((n, i) => {
        n.neg.leadId = ids[i];
      });
      leadsCriados = novos.length;
    }

    await registrarAtividade(tenantId, {
      tipo: 'busca_realizada',
      descricao: `Busca "${segmento}" em ${cidade}: ${negocios.length} empresa(s), ${leadsCriados} lead(s) novo(s).`,
    });

    res.json({ ok: true, ...resumoBase(), leadsCriados, duplicados, listaId });
  }));

  // ------------------------------------------------- validação de WhatsApp
  // Somente consulta ao expandir o card; nenhuma mensagem é enviada.
  app.post('/api/prospect/whatsapp/validar', attachTenant, h(async (req, res) => {
    const telefone = texto(req.body?.telefone, 30);
    if (!telefone) throw falhar(400, 'Informe o telefone para consultar.');
    const r = await validadorWhatsApp.validar(req.prospectTenantId, telefone, {
      forcar: req.body?.forcar === true,
    });
    // Persiste o selo no lead (quando informado) para a lista já abrir com ele.
    const leadId = texto(req.body?.leadId, 80);
    if (leadId && r.status !== 'nao_verificado') {
      const lead = await buscarLead(req.prospectTenantId, leadId);
      if (lead) {
        const extras = {
          ...parseExtras(lead.extras),
          whatsapp: { status: r.status, pushname: r.pushname || '', temFoto: Boolean(r.temFoto), checkedAt: r.checkedAt },
        };
        await prospectQuery(
          req.prospectTenantId,
          'UPDATE prospect_leads SET extras = ?, updated_at = ? WHERE tenant_id = ? AND id = ?',
          [JSON.stringify(extras), agoraIso(), req.prospectTenantId, lead.id]
        );
      }
    }
    res.json({
      ok: true,
      whatsapp: {
        status: r.status,
        pushname: r.pushname || '',
        temFoto: Boolean(r.temFoto),
        fotoUrl: r.temFoto ? `/api/prospect/whatsapp/foto?telefone=${encodeURIComponent(telefone)}` : '',
        checkedAt: r.checkedAt || null,
        ...(r.motivo ? { motivo: r.motivo } : {}),
      },
    });
  }));

  app.get('/api/prospect/whatsapp/foto', attachTenant, h(async (req, res) => {
    const telefone = texto(req.query?.telefone, 30);
    const foto = telefone ? await validadorWhatsApp.foto(req.prospectTenantId, telefone) : null;
    if (!foto) throw falhar(404, 'Sem foto de perfil disponível.');
    res.setHeader('Content-Type', foto.contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(foto.buffer);
  }));

  // ---------------------------------------------------------------- relatórios
  app.get(
    '/api/prospect/reports',
    attachTenant,
    h(async (req, res) => {
      const tenantId = req.prospectTenantId;
      const agrupar = async (coluna, rotulo) => {
        const rows = await prospectQuery(
          tenantId,
          `SELECT ${coluna} AS chave, COUNT(*) AS c FROM prospect_leads WHERE tenant_id = ? GROUP BY ${coluna} ORDER BY c DESC`,
          [tenantId]
        );
        return rows.map((r) => ({ [rotulo]: r.chave || '(não informado)', total: Number(r.c) || 0 }));
      };
      const [leadsPorStatus, leadsPorOrigem, leadsPorCidade, campanhasRows, contagens] = await Promise.all([
        agrupar('status', 'status'),
        agrupar('origem', 'origem'),
        agrupar('cidade', 'cidade'),
        prospectQuery(tenantId, 'SELECT * FROM prospect_campaigns WHERE tenant_id = ? ORDER BY created_at DESC', [tenantId]),
        contagensCampanhas(tenantId),
      ]);
      const campanhas = campanhasRows.map((c) => {
        const cont = contagens.get(c.id) || {};
        return {
          id: c.id,
          nome: c.nome,
          status: c.status,
          totalLeads: Number(cont.total || 0),
          enviados: Number(cont.enviados || 0),
          respondidos: Number(cont.respondidos || 0),
        };
      });
      const totalLeads = leadsPorStatus.reduce((soma, r) => soma + r.total, 0);
      const enviados = campanhas.reduce((soma, c) => soma + c.enviados, 0);
      const respondidos = campanhas.reduce((soma, c) => soma + c.respondidos, 0);
      res.json({
        ok: true,
        leadsPorStatus,
        leadsPorOrigem,
        leadsPorCidade,
        campanhas,
        totais: {
          leads: totalLeads,
          campanhas: campanhas.length,
          enviados,
          respondidos,
          taxaResposta: enviados ? Math.round((respondidos / enviados) * 1000) / 10 : 0,
        },
      });
    })
  );
}
