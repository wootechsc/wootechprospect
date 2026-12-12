import { useState, useEffect, useRef } from 'react';
import { Search, Upload, Plus, Loader2, AlertTriangle, FileText } from 'lucide-react';
import {
  listarListas, criarLead, importarCsv, buscarNegocios,
  type ProspectLista, type ProspectLead, ProspectApiError
} from './prospect-api';
import './prospect.css';


export function ProspeccaoScreen({ toast }: { toast: (msg: string) => void }) {
  const [listas, setListas] = useState<ProspectLista[]>([]);

  // 1 – Buscar negócios
  const [segmento, setSegmento] = useState('');
  const [cidade, setCidade] = useState('');
  const [destinoBusca, setDestinoBusca] = useState('');
  const [buscando, setBuscando] = useState(false);
  const [resultados, setResultados] = useState<ProspectLead[] | null>(null);
  const [resumoBusca, setResumoBusca] = useState('');
  const [erroBusca, setErroBusca] = useState<string | null>(null);
  const [avisarBusca, setAvisarBusca] = useState(false);

  // 2 – Importar CSV
  const [destinoCsv, setDestinoCsv] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [importando, setImportando] = useState(false);
  const [erroCsv, setErroCsv] = useState<string | null>(null);

  // 3 – Lead manual
  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [email, setEmail] = useState('');
  const [segmManual, setSegmManual] = useState('');
  const [cidadeManual, setCidadeManual] = useState('');
  const [uf, setUf] = useState('');
  const [destinoManual, setDestinoManual] = useState('');
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    listarListas()
      .then((ls) => setListas(ls ?? []))
      .catch(() => setListas([]));
  }, []);

  const handleBuscar = async () => {
    if (!segmento.trim() || !cidade.trim()) return;
    setBuscando(true);
    setErroBusca(null);
    setAvisarBusca(false);
    setResultados(null);
    try {
      const res = await buscarNegocios({ segmento, cidade, listaId: destinoBusca || undefined });
      setResultados(res.negocios);
      setResumoBusca(
        `${res.negocios.length} negócio(s) encontrado(s) · ${res.leadsCriados} lead(s) capturado(s)` +
          (res.duplicados ? ` · ${res.duplicados} já existia(m)` : '') +
          '. Os leads já estão na sua lista.'
      );
      if (res.leadsCriados > 0) toast(`${res.leadsCriados} lead(s) capturado(s) na prospecção.`);
      listarListas().then((ls) => setListas(ls ?? [])).catch(() => {});
    } catch (e) {
      if (e instanceof ProspectApiError && e.status === 501) {
        setAvisarBusca(true);
      } else {
        setErroBusca(e instanceof Error ? e.message : 'Erro ao buscar negócios.');
      }
    } finally {
      setBuscando(false);
    }
  };


  const handleImportar = async () => {
    if (!fileRef.current?.files?.length) return;
    setImportando(true);
    setErroCsv(null);
    try {
      await importarCsv(fileRef.current.files[0], destinoCsv || undefined);
      toast('Importação concluída.');
    } catch (e) {
      setErroCsv(e instanceof Error ? e.message : 'Erro ao importar CSV.');
    } finally {
      setImportando(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleAddManual = async () => {
    if (!nome.trim()) { toast('Informe o nome do lead.'); return; }
    setSalvando(true);
    try {
      await criarLead({
        nome: nome.trim(),
        telefone: telefone.trim() || undefined,
        email: email.trim() || undefined,
        segmento: segmManual.trim() || undefined,
        cidade: cidadeManual.trim() || undefined,
        uf: uf.trim() || undefined,
        listaId: destinoManual || undefined,
        origem: 'Manual',
      });
      setNome(''); setTelefone(''); setEmail(''); setSegmManual('');
      setCidadeManual(''); setUf(''); setDestinoManual('');
      toast('Lead adicionado.');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Erro ao adicionar lead.');
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div className="pr-page">
      <header className="pr-head">
        <h2 className="pr-title">Prospecção</h2>
        <p className="pr-sub">Encontre negócios, importe listas e adicione leads manualmente.</p>
      </header>

      {/* 1 – Buscar negócios */}
      <section className="pr-card">
        <h3 className="pr-card-title">Buscar negócios</h3>
        <div className="pr-form">
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-segmento">Segmento</label>
            <input id="prosp-segmento" className="pr-input" type="text"
              placeholder="Ex.: barbearias, clínicas, academias"
              value={segmento} onChange={e => setSegmento(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-cidade-busca">Cidade</label>
            <input id="prosp-cidade-busca" className="pr-input" type="text"
              placeholder="Ex.: São José, SC"
              value={cidade} onChange={e => setCidade(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-destino-busca">Lista destino</label>
            <select id="prosp-destino-busca" className="pr-select"
              value={destinoBusca} onChange={e => setDestinoBusca(e.target.value)}>
              <option value="">Criar lista do segmento e cidade</option>
              {listas.map(l => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </div>
          <button className="pr-btn-primary" onClick={handleBuscar} disabled={buscando}>
            {buscando ? <><Loader2 size={14} className="pr-spin" /> Buscando…</> : <><Search size={14} /> Buscar negócios</>}
          </button>
        </div>

        {avisarBusca && (
          <div className="pr-warn"><AlertTriangle size={14} /> A busca de negócios ainda não está configurada: falta a chave de acesso do provedor de locais. Nenhum resultado foi inventado.</div>
        )}
        {erroBusca && <div className="pr-error">{erroBusca}</div>}

        {resumoBusca && resultados !== null && resultados.length > 0 && (
          <p className="pr-small pr-muted" role="status">{resumoBusca}</p>
        )}
        {resultados !== null && (
          <div className="pr-table-wrap">
            {resultados.length === 0 ? (
              <p className="pr-empty">Nenhum negócio encontrado para esse segmento e cidade.</p>
            ) : (
              <table className="pr-table">
                <thead>
                  <tr><th>Empresa</th><th>Segmento</th><th>Cidade</th><th>Telefone</th><th /></tr>
                </thead>
                <tbody>
                  {resultados.map((r, i) => (
                    <tr key={r.id || i}>
                      <td>{r.nome || '—'}</td>
                      <td>{r.segmento || '—'}</td>
                      <td>{r.cidade || '—'}</td>
                      <td>{r.telefone || '—'}</td>
                      <td><span className="pr-badge" style={{ background: 'var(--ok-suave)' }}>Capturado</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {resultados === null && !avisarBusca && !erroBusca && (
          <p className="pr-empty">Informe segmento e cidade para buscar negócios.</p>
        )}
      </section>

      {/* 2 – Importar CSV */}
      <section className="pr-card">
        <h3 className="pr-card-title">Importar CSV</h3>
        <p className="pr-small pr-muted">Arquivo CSV com colunas: nome, telefone, email, segmento, cidade.</p>
        <div className="pr-form">
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-destino-csv">Lista destino</label>
            <select id="prosp-destino-csv" className="pr-select"
              value={destinoCsv} onChange={e => setDestinoCsv(e.target.value)}>
              <option value="">Sem lista</option>
              {listas.map(l => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-file">Arquivo CSV</label>
            <input id="prosp-file" ref={fileRef} className="pr-input" type="file"
              accept=".csv,text/csv" />
          </div>
          <button className="pr-btn-primary" onClick={handleImportar} disabled={importando}>
            {importando ? <><Loader2 size={14} className="pr-spin" /> Importando…</> : <><Upload size={14} /> Importar leads</>}
          </button>
        </div>
        {erroCsv && <div className="pr-error">{erroCsv}</div>}
      </section>

      {/* 3 – Lead manual */}
      <section className="pr-card">
        <h3 className="pr-card-title">Adicionar lead manual</h3>
        <div className="pr-form">
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-nome">Nome *</label>
            <input id="prosp-nome" className="pr-input" type="text" value={nome}
              onChange={e => setNome(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-telefone">Telefone</label>
            <input id="prosp-telefone" className="pr-input" type="tel" value={telefone}
              onChange={e => setTelefone(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-email">E-mail</label>
            <input id="prosp-email" className="pr-input" type="email" value={email}
              onChange={e => setEmail(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-seg-m">Segmento</label>
            <input id="prosp-seg-m" className="pr-input" type="text" value={segmManual}
              onChange={e => setSegmManual(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-cid-m">Cidade</label>
            <input id="prosp-cid-m" className="pr-input" type="text" value={cidadeManual}
              onChange={e => setCidadeManual(e.target.value)} />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-uf">UF</label>
            <input id="prosp-uf" className="pr-input" type="text" maxLength={2} value={uf}
              onChange={e => setUf(e.target.value.toUpperCase())} placeholder="SC" />
          </div>
          <div className="pr-field">
            <label className="pr-label" htmlFor="prosp-destino-m">Lista</label>
            <select id="prosp-destino-m" className="pr-select"
              value={destinoManual} onChange={e => setDestinoManual(e.target.value)}>
              <option value="">Sem lista</option>
              {listas.map(l => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          </div>
          <button className="pr-btn-primary" onClick={handleAddManual} disabled={salvando}>
            {salvando ? <><Loader2 size={14} className="pr-spin" /> Salvando…</> : <><Plus size={14} /> Adicionar lead</>}
          </button>
        </div>
      </section>
    </div>
  );
}
