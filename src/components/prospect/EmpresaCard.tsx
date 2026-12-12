import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown, MapPin, Phone, Globe, Clock, Tag, Mail, AtSign,
  BadgeCheck, CircleSlash, HelpCircle, Loader2, RefreshCw,
} from 'lucide-react';
import {
  validarWhatsApp, fmtTelefone, iniciais,
  type ProspectLead, type WhatsappInfo,
} from './prospect-api';
import './prospect.css';

function seloWhatsapp(info: WhatsappInfo | null, verificando: boolean) {
  if (verificando) {
    return <span className="pr-badge pr-selo-verificando"><Loader2 size={12} className="pr-spin" /> Verificando WhatsApp…</span>;
  }
  if (!info || info.status === 'nao_verificado') {
    return <span className="pr-badge pr-selo-nao-verificado"><HelpCircle size={12} /> WhatsApp não verificado</span>;
  }
  if (info.status === 'valido') {
    return <span className="pr-badge pr-selo-valido"><BadgeCheck size={12} /> WhatsApp válido</span>;
  }
  return <span className="pr-badge pr-selo-sem"><CircleSlash size={12} /> Sem WhatsApp</span>;
}

function urlExterna(u: string): string {
  return /^https?:\/\//i.test(u) ? u : `https://${u}`;
}

/**
 * Card pequeno da empresa; ao clicar expande com endereço completo, contato,
 * site, categoria, horário (quando houver) e o selo de WhatsApp — a consulta
 * de validação (somente leitura) dispara na primeira expansão.
 */
export function EmpresaCard({
  lead,
  rodape,
  expandidoInicial = false,
}: {
  lead: ProspectLead;
  rodape?: ReactNode;
  expandidoInicial?: boolean;
}) {
  const [expandido, setExpandido] = useState(expandidoInicial);
  const [whatsapp, setWhatsapp] = useState<WhatsappInfo | null>(lead.whatsapp);
  const [verificando, setVerificando] = useState(false);
  const jaConsultou = useRef(false);

  const consultar = async (forcar = false) => {
    if (!lead.telefone || verificando) return;
    setVerificando(true);
    try {
      const info = await validarWhatsApp(lead.telefone, lead.id || undefined, forcar);
      setWhatsapp(info);
    } catch {
      setWhatsapp({ status: 'nao_verificado', pushname: '', temFoto: false, fotoUrl: '', checkedAt: null, motivo: 'Não foi possível consultar agora.' });
    } finally {
      setVerificando(false);
    }
  };

  useEffect(() => {
    if (expandido && lead.telefone && !jaConsultou.current) {
      jaConsultou.current = true;
      const vencido = whatsapp?.checkedAt
        ? Date.now() - new Date(whatsapp.checkedAt).getTime() > 7 * 86400_000
        : false;
      if (!whatsapp || whatsapp.status === 'nao_verificado' || vencido) {
        void consultar(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandido]);

  const cidadeUf = [lead.cidade, lead.uf].filter(Boolean).join('/');
  const enderecoCompleto = [lead.endereco, cidadeUf, lead.cep ? `CEP ${lead.cep}` : '']
    .filter(Boolean)
    .join(' — ');

  return (
    <article className={`pr-empresa-card${expandido ? ' expandido' : ''}`}>
      <button
        type="button"
        className="pr-empresa-head"
        onClick={() => setExpandido((v) => !v)}
        aria-expanded={expandido}
      >
        <span className="pr-avatar pr-empresa-avatar" aria-hidden="true">
          {whatsapp?.temFoto && whatsapp.fotoUrl ? (
            <img src={whatsapp.fotoUrl} alt="" loading="lazy" />
          ) : (
            iniciais(lead.nome || lead.telefone || '??')
          )}
        </span>
        <span className="pr-empresa-resumo">
          <strong className="pr-empresa-nome">{lead.nome || 'Empresa sem nome'}</strong>
          <span className="pr-muted pr-small">
            {[lead.categoria || lead.segmento, cidadeUf].filter(Boolean).join(' · ') || '—'}
          </span>
          {lead.telefone && <span className="pr-small">{fmtTelefone(lead.telefone)}</span>}
        </span>
        <span className="pr-empresa-selo">
          {lead.telefone ? seloWhatsapp(whatsapp, verificando) : null}
          <ChevronDown size={16} className={`pr-empresa-chevron${expandido ? ' aberto' : ''}`} />
        </span>
      </button>

      {expandido && (
        <div className="pr-empresa-detalhes">
          {whatsapp?.status === 'valido' && (whatsapp.pushname || whatsapp.temFoto) && (
            <div className="pr-empresa-perfil">
              {whatsapp.temFoto && whatsapp.fotoUrl ? (
                <img className="pr-empresa-foto" src={whatsapp.fotoUrl} alt="Foto de perfil do WhatsApp" loading="lazy" />
              ) : (
                <span className="pr-avatar pr-empresa-avatar">{iniciais(whatsapp.pushname || lead.nome)}</span>
              )}
              <div>
                {whatsapp.pushname && <strong>{whatsapp.pushname}</strong>}
                <div className="pr-muted pr-small">Nome/foto do perfil de WhatsApp — confira se é a empresa mesmo.</div>
              </div>
            </div>
          )}
          <ul className="pr-empresa-lista">
            {enderecoCompleto && (
              <li><MapPin size={14} /> <span>{enderecoCompleto}</span></li>
            )}
            {lead.telefone && (
              <li>
                <Phone size={14} />
                <span>
                  {fmtTelefone(lead.telefone)}
                  {whatsapp?.checkedAt && (
                    <span className="pr-muted"> · verificado em {new Date(whatsapp.checkedAt).toLocaleDateString('pt-BR')}</span>
                  )}
                </span>
              </li>
            )}
            {lead.site && (
              <li>
                <Globe size={14} />
                <a href={urlExterna(lead.site)} target="_blank" rel="noreferrer">{lead.site.replace(/^https?:\/\//i, '')}</a>
              </li>
            )}
            {lead.instagram && (
              <li>
                <AtSign size={14} />
                <a href={urlExterna(lead.instagram)} target="_blank" rel="noreferrer">
                  {lead.instagram.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '@').replace(/\/$/, '')}
                </a>
              </li>
            )}
            {lead.email && (
              <li><Mail size={14} /> <a href={`mailto:${lead.email}`}>{lead.email}</a></li>
            )}
            {(lead.categoria || lead.segmento) && (
              <li><Tag size={14} /> <span>{lead.categoria || lead.segmento}</span></li>
            )}
            {lead.horario && (
              <li><Clock size={14} /> <span>{lead.horario}</span></li>
            )}
          </ul>
          {whatsapp?.status === 'nao_verificado' && whatsapp.motivo && (
            <p className="pr-small pr-muted">{whatsapp.motivo}</p>
          )}
          {lead.telefone && (
            <button type="button" className="pr-btn-ghost pr-empresa-revalidar" onClick={() => consultar(true)} disabled={verificando}>
              <RefreshCw size={13} /> {whatsapp && whatsapp.status !== 'nao_verificado' ? 'Revalidar WhatsApp' : 'Validar WhatsApp'}
            </button>
          )}
          {rodape}
        </div>
      )}
    </article>
  );
}

/** Rodapé discreto com a atribuição legal mínima (fora do fluxo do produto). */
export function FontesLicencasRodape() {
  const [aberto, setAberto] = useState(false);
  return (
    <footer className="pr-licencas">
      <button type="button" className="pr-licencas-link" onClick={() => setAberto((v) => !v)} aria-expanded={aberto}>
        Fontes e licenças
      </button>
      {aberto && (
        <div className="pr-licencas-texto">
          <p>
            Dados de empresas: © Overture Maps Foundation e contribuidores das fontes do tema
            Places (licenças CDLA-Permissive-2.0, Apache-2.0 e CC0, conforme o registro);
            dados complementares © OpenStreetMap contributors, sob a licença ODbL.
          </p>
          <p>
            Textos das licenças: CDLA-Permissive-2.0 (cdla.dev), Apache-2.0 (apache.org) e
            ODbL (opendatacommons.org). A validação de WhatsApp usa a API não oficial de
            mensagens apenas para consulta de existência, nome e foto de perfil.
          </p>
        </div>
      )}
    </footer>
  );
}
