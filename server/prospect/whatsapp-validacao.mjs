/**
 * Validação de WhatsApp sob demanda (ao expandir o card da empresa).
 * Somente consulta (GET) na sessão de prospecção configurada por variáveis
 * da stack — NENHUMA mensagem é enviada, nenhum contato é criado.
 *
 * Proteção da instância (API não oficial): fila serial, intervalo mínimo
 * entre consultas, teto por hora, cache de 7 dias por tenant+telefone e
 * dedup de validações simultâneas. Foto nunca é gravada: proxy com cache
 * curto em memória (24 h), URL de origem nunca exposta ao front.
 */
import { prospectQuery, prospectOne, agoraIso } from './store.mjs';
import { candidatosWhatsAppBR, telefoneCanonicoBR, normalizarTelefoneBR } from './places-core.mjs';
import { WahaProviderAdapter } from '../whatsapp/adapters/waha-adapter.mjs';

const TTL_CACHE_MS = 7 * 86400_000;
const TTL_FOTO_MS = 24 * 3600_000;
const MAX_FOTOS_CACHE = 200;

export function configValidacao(env = process.env) {
  return {
    baseUrl: (env.PROSPECT_WA_VALIDATION_BASE_URL || '').trim().replace(/\/+$/, ''),
    apiKey: env.PROSPECT_WA_VALIDATION_API_KEY || '',
    session: (env.PROSPECT_WA_VALIDATION_SESSION || '').trim(),
    intervaloMs: Math.max(0, Number(env.PROSPECT_WA_CHECK_INTERVAL_MS) || 3500),
    tetoHora: Math.max(1, Number(env.PROSPECT_WA_CHECK_MAX_PER_HOUR) || 60),
  };
}

export function criarValidadorWhatsApp({
  adapter = new WahaProviderAdapter(),
  config = configValidacao(),
  fetchImpl = globalThis.fetch,
  dormir = (ms) => new Promise((r) => setTimeout(r, ms)),
  agora = () => Date.now(),
} = {}) {
  const configurado = Boolean(config.baseUrl && config.session);
  let fila = Promise.resolve();
  let ultimaConsulta = 0;
  const consultasHora = []; // timestamps das validações (não das chamadas)
  const emAndamento = new Map(); // tenant:telefone -> Promise
  const fotos = new Map(); // telefone -> {expira, contentType, buffer}

  function enfileirar(fn) {
    const tarefa = fila.catch(() => {}).then(async () => {
      const espera = Math.max(0, config.intervaloMs - (agora() - ultimaConsulta));
      if (espera > 0) await dormir(espera);
      try {
        return await fn();
      } finally {
        ultimaConsulta = agora();
      }
    });
    fila = tarefa.catch(() => {});
    return tarefa;
  }

  async function lerCache(tenantId, telefone) {
    try {
      const row = await prospectOne(
        tenantId,
        'SELECT * FROM prospect_whatsapp_checks WHERE tenant_id = ? AND telefone = ?',
        [tenantId, telefone]
      );
      if (!row) return null;
      if (new Date(row.expires_at).getTime() <= agora()) return null;
      return {
        status: row.status === 'valido' ? 'valido' : 'sem_whatsapp',
        chatId: row.chat_id || '',
        pushname: row.pushname || '',
        temFoto: Boolean(Number(row.tem_foto)),
        checkedAt: new Date(row.checked_at).toISOString(),
        doCache: true,
      };
    } catch {
      return null;
    }
  }

  async function gravarCache(tenantId, telefone, r) {
    const checkedAt = agoraIso();
    const expiresAt = new Date(agora() + TTL_CACHE_MS).toISOString();
    try {
      await prospectQuery(
        tenantId,
        `INSERT INTO prospect_whatsapp_checks
           (tenant_id, telefone, status, chat_id, pushname, tem_foto, checked_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, telefone) DO UPDATE SET
           status = excluded.status, chat_id = excluded.chat_id,
           pushname = excluded.pushname, tem_foto = excluded.tem_foto,
           checked_at = excluded.checked_at, expires_at = excluded.expires_at`,
        [tenantId, telefone, r.status, r.chatId || '', r.pushname || '', r.temFoto ? 1 : 0, checkedAt, expiresAt]
      );
    } catch (err) {
      console.warn('[prospect] cache de validação WhatsApp não gravado:', err?.message || err);
    }
    return checkedAt;
  }

  async function consultar(telefoneOriginal) {
    const creds = { baseUrl: config.baseUrl, apiKey: config.apiKey };
    const candidatos = candidatosWhatsAppBR(telefoneOriginal);
    let chatId = '';
    for (const candidato of candidatos) {
      const r = await enfileirar(() => adapter.checkExists(config.session, candidato, creds));
      if (r.numberExists) {
        chatId = r.chatId || `${candidato}@c.us`;
        break;
      }
    }
    if (!chatId) {
      return { status: 'sem_whatsapp', chatId: '', pushname: '', temFoto: false };
    }
    // Nome/foto são bônus: ausência ou erro aqui nunca invalida o selo.
    let pushname = '';
    let temFoto = false;
    try {
      const contato = await enfileirar(() => adapter.getContact(config.session, chatId, creds));
      pushname = contato?.pushname || contato?.name || '';
    } catch { /* sem nome */ }
    try {
      const fotoUrl = await enfileirar(() => adapter.getProfilePicture(config.session, chatId, creds));
      temFoto = Boolean(fotoUrl);
      if (fotoUrl) baixarFoto(telefoneCanonicoBR(telefoneOriginal), fotoUrl).catch(() => {});
    } catch { /* sem foto */ }
    return { status: 'valido', chatId, pushname, temFoto };
  }

  async function baixarFoto(telefone, fotoUrl) {
    const resp = await fetchImpl(fotoUrl, { signal: AbortSignal.timeout(10000) });
    if (!resp.ok) return null;
    const buffer = Buffer.from(await resp.arrayBuffer());
    if (!buffer.length || buffer.length > 2_000_000) return null;
    const item = {
      expira: agora() + TTL_FOTO_MS,
      contentType: resp.headers.get('content-type') || 'image/jpeg',
      buffer,
    };
    if (fotos.size >= MAX_FOTOS_CACHE) fotos.delete(fotos.keys().next().value);
    fotos.set(telefone, item);
    return item;
  }

  /**
   * Valida um telefone para o tenant. Retorna sempre um estado do selo:
   * 'valido' | 'sem_whatsapp' | 'nao_verificado' (com motivo, sem inventar).
   */
  async function validar(tenantId, telefoneBruto, { forcar = false } = {}) {
    const telefone = telefoneCanonicoBR(telefoneBruto);
    if (!normalizarTelefoneBR(telefoneBruto) || !telefone) {
      return { status: 'nao_verificado', motivo: 'Telefone inválido para consulta.', pushname: '', temFoto: false, checkedAt: null, doCache: false };
    }
    if (!forcar) {
      const cache = await lerCache(tenantId, telefone);
      if (cache) return cache;
    }
    if (!configurado) {
      return { status: 'nao_verificado', motivo: 'Consulta de WhatsApp não configurada neste servidor.', pushname: '', temFoto: false, checkedAt: null, doCache: false };
    }
    const chave = `${tenantId}:${telefone}`;
    if (emAndamento.has(chave)) return emAndamento.get(chave);

    const promessa = (async () => {
      const limite = agora() - 3600_000;
      while (consultasHora.length && consultasHora[0] < limite) consultasHora.shift();
      if (consultasHora.length >= config.tetoHora) {
        return { status: 'nao_verificado', motivo: 'Limite de consultas por hora atingido para proteger a instância. Tente mais tarde.', pushname: '', temFoto: false, checkedAt: null, doCache: false };
      }
      consultasHora.push(agora());
      try {
        const r = await consultar(telefoneBruto);
        const checkedAt = await gravarCache(tenantId, telefone, r);
        return { ...r, checkedAt, doCache: false };
      } catch (err) {
        console.warn('[prospect] validação WhatsApp falhou:', err?.message || err);
        return { status: 'nao_verificado', motivo: 'Não foi possível consultar agora. Tente de novo em instantes.', pushname: '', temFoto: false, checkedAt: null, doCache: false };
      } finally {
        emAndamento.delete(chave);
      }
    })();
    emAndamento.set(chave, promessa);
    return promessa;
  }

  /** Foto de perfil via proxy (cache curto). Null quando não há foto. */
  async function foto(tenantId, telefoneBruto) {
    const telefone = telefoneCanonicoBR(telefoneBruto);
    if (!telefone) return null;
    const emCache = fotos.get(telefone);
    if (emCache && agora() < emCache.expira) return emCache;
    const cache = await lerCache(tenantId, telefone);
    if (!cache || cache.status !== 'valido' || !cache.temFoto || !configurado || !cache.chatId) return null;
    const creds = { baseUrl: config.baseUrl, apiKey: config.apiKey };
    const fotoUrl = await enfileirar(() => adapter.getProfilePicture(config.session, cache.chatId, creds)).catch(() => '');
    if (!fotoUrl) return null;
    return baixarFoto(telefone, fotoUrl);
  }

  return { validar, foto, configurado };
}
