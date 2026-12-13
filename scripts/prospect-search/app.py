#!/usr/bin/env python3
"""Serviço interno de busca de empresas (base nacional própria na VPS).

Sem rota pública: só rede interna do Swarm + chave compartilhada.
DuckDB lê parquet particionado por UF com teto rígido de memória/threads.
"""
import hmac
import json
import os
import re
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import duckdb

DATA_DIR = os.environ.get("DATA_DIR", "/data")
PORT = int(os.environ.get("PORT", "8091"))
API_KEY = os.environ.get("SEARCH_API_KEY", "")
UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB',
       'PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']

CATEGORIAS = {
    'barbearia': ('Barbearia', ['barber'], ['barbearias','barbeiro','barber','barbershop']),
    'salao de beleza': ('Salão de beleza', ['beauty_salon','hair_salon'], ['salao','cabeleireiro','cabeleireira','estetica','beleza']),
    'academia': ('Academia', ['gym','sport_or_fitness_facility','pilates_studio'], ['academias','musculacao','crossfit','fitness']),
    'restaurante': ('Restaurante', ['restaurant'], ['restaurantes']),
    'pizzaria': ('Pizzaria', ['pizza_restaurant'], ['pizzarias','pizza']),
    'lanchonete': ('Lanchonete', ['fast_food_restaurant','sandwich_shop','burger_restaurant','diner'], ['lanchonetes','hamburgueria','lanche']),
    'bar': ('Bar', ['bar','pub'], ['bares','boteco']),
    'padaria': ('Padaria', ['bakery'], ['padarias','panificadora']),
    'mercado': ('Mercado', ['grocery_store','convenience_store'], ['mercados','supermercado','minimercado','mercearia']),
    'farmacia': ('Farmácia', ['pharmacy','drugstore'], ['farmacias','drogaria']),
    'petshop': ('Pet shop', ['pet_store','veterinarian','pet_groomer','animal_or_pet_service'], ['pet shop','petshops','veterinaria','clinica veterinaria']),
    'oficina': ('Oficina', ['automotive_repair','automotive_service','auto_body_shop'], ['oficinas','mecanica','auto center','borracharia']),
    'imobiliaria': ('Imobiliária', ['real_estate_service','real_estate_agent'], ['imobiliarias','corretora de imoveis']),
    'dentista': ('Dentista', ['dental_clinic','general_dentistry','cosmetic_dentistry','pediatric_dentistry','orthodontics','endodontics','oral_and_maxillofacial_surgery','prosthodontics','periodontics'], ['dentistas','clinica odontologica','odontologia']),
    'clinica': ('Clínica', ['doctors_office','health_care','outpatient_care_facility','medical_service_organization','pediatric_clinic'], ['clinicas','clinica medica']),
    'advocacia': ('Advocacia', ['attorney_or_law_firm','legal_service','employment_law','criminal_defense_law','divorce_and_family_law','real_estate_law','ip_and_internet_law','tax_law','medical_law','patent_law','social_security_law','immigration_law','bankruptcy_law','business_law','personal_injury_law','contract_law','civil_rights_lawyer'], ['advogado','advogados','escritorio de advocacia']),
    'contabilidade': ('Contabilidade', ['accountant'], ['contador','escritorio de contabilidade']),
    'hotel': ('Hotel', ['hotel','lodging','inn','bed_and_breakfast','hostel','lodge'], ['hoteis','pousada','pousadas']),
    'escola': ('Escola', ['school','elementary_school','preschool','public_school','private_school','high_school','specialty_school'], ['escolas','colegio']),
    'loja de roupas': ('Loja de roupas', ['clothing_store','womens_clothing_store','mens_clothing_store','childrens_clothing_store','fashion_boutique'], ['roupas','vestuario','boutique']),
}
ROTULOS = {c: rotulo for rotulo, cats, _ in CATEGORIAS.values() for c in cats}

def normalizar(v):
    s = unicodedata.normalize('NFD', str(v or ''))
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()

def separar_cidade_uf(cidade):
    tokens = normalizar(cidade).split()
    uf = ''
    if len(tokens) > 1 and tokens[-1].upper() in UFS:
        uf = tokens.pop().upper()
    return ' '.join(tokens), uf

def resolver_categoria(segmento):
    n = normalizar(segmento)
    for chave, cfg in CATEGORIAS.items():
        if n == chave or n in cfg[2]:
            return cfg
    for chave, cfg in CATEGORIAS.items():
        if chave in n or any(len(s) > 3 and s in n for s in cfg[2]):
            return cfg
    return None

def metadata():
    try:
        with open(os.path.join(DATA_DIR, 'metadata.json')) as f:
            return json.load(f)
    except Exception:
        return {}

def arquivos(uf):
    if uf:
        return [os.path.join(DATA_DIR, 'places', f'uf={uf}', 'data_0.parquet')]
    return [os.path.join(DATA_DIR, 'places', f'uf={u}', 'data_0.parquet') for u in UFS]

_cache = {}
_cache_lock = threading.Lock()
_query_sem = threading.BoundedSemaphore(2)

def buscar(segmento, cidade, limite, confianca_minima):
    cidade_norm, uf = separar_cidade_uf(cidade)
    if not cidade_norm:
        raise ValueError('Informe a cidade.')
    chave = (normalizar(segmento), cidade_norm, uf, limite, confianca_minima)
    agora = time.time()
    with _cache_lock:
        hit = _cache.get(chave)
        if hit and agora < hit[0]:
            return {**hit[1], 'doCache': True}
    cat = resolver_categoria(segmento)
    cond = ['cidade_norm = ?']
    params = [cidade_norm]
    if cat:
        cond.append('categoria IN (%s)' % ','.join('?' * len(cat[1])))
        params += cat[1]
    else:
        cond.append('nome_norm LIKE ?')
        params.append('%' + normalizar(segmento) + '%')
    where = ' AND '.join(cond)
    files = [f for f in arquivos(uf) if os.path.exists(f)]
    if not files:
        raise RuntimeError('base indisponível')
    with _query_sem:
        con = duckdb.connect()
        try:
            con.execute("SET threads=1; SET memory_limit='256MB'; "
                        "SET preserve_insertion_order=false; "
                        "SET temp_directory='/tmp/duckdb-temp'; "
                        "SET max_temp_directory_size='512MiB'")
            lista = ','.join("'" + f.replace("'", "''") + "'" for f in files)
            fonte = f"read_parquet([{lista}], hive_partitioning=1)"
            total, filtrados = con.execute(
                f"SELECT count(*), count(*) FILTER (WHERE confianca < ?) "
                f"FROM {fonte} WHERE {where}",
                [confianca_minima] + params).fetchone()
            rows = con.execute(
                f"""SELECT id,nome,categoria,cidade,uf,endereco,cep,telefone,site,
                           email,instagram,lat,lon,confianca
                    FROM {fonte}
                    WHERE {where} AND confianca >= ?
                    ORDER BY confianca DESC NULLS LAST, (telefone<>'') DESC, nome
                    LIMIT ?""",
                params + [confianca_minima, limite]).fetchall()
        finally:
            con.close()
    negocios = [{
        'fonteId': f'place:{r[0]}', 'placeId': '', 'nome': r[1], 'empresa': r[1],
        'telefone': r[7] or '', 'telefoneTipo': '', 'email': r[9] or '',
        'cidade': r[3] or '', 'uf': r[4] or '', 'segmento': segmento,
        'categoria': ROTULOS.get(r[2], (r[2] or '').replace('_', ' ')),
        'endereco': r[5] or '', 'cep': r[6] or '', 'site': r[8] or '',
        'instagram': r[10] or '', 'horario': '', 'avaliacao': None,
        'statusNegocio': '', 'lat': r[11], 'lon': r[12],
        'confianca': None if r[13] is None else float(r[13]),
        'tipos': [r[2]] if r[2] else [], 'score': 0,
    } for r in rows]
    resultado = {
        'negocios': negocios,
        'total': len(negocios),
        'totalBase': int(total),
        'totalEncontrado': int(total),
        'filtradosBaixaConfianca': int(filtrados),
        'comTelefone': sum(1 for n in negocios if n['telefone']),
        'comSite': sum(1 for n in negocios if n['site']),
        'cobertura': 'ampla' if total else 'parcial',
        'cidadeResolvida': {'nome': rows[0][3] if rows else cidade, 'uf': rows[0][4] if rows else uf},
        'categoriaReconhecida': bool(cat),
        'avisos': ([] if cat else
                   [f'Segmento "{segmento}" ainda não tem categoria mapeada; fizemos busca textual pelo nome da empresa.']),
        'doCache': False,
    }
    with _cache_lock:
        if len(_cache) > 512:
            _cache.clear()
        _cache[chave] = (agora + 24 * 3600, resultado)
    return resultado

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print('%s %s' % (self.command, self.path), flush=True)

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _autorizado(self):
        return bool(API_KEY) and hmac.compare_digest(
            self.headers.get('X-Search-Key', ''), API_KEY)

    def do_GET(self):
        if self.path != '/health':
            return self._json(404, {'ok': False, 'error': 'not found'})
        meta = metadata()
        ok = bool(meta.get('total')) and os.path.exists(
            os.path.join(DATA_DIR, 'places', 'uf=SP', 'data_0.parquet'))
        self._json(200 if ok else 503, {
            'ok': ok, 'total': meta.get('total', 0), 'ufs': meta.get('ufs', 0),
            'comTelefone': meta.get('comTelefone', 0)})

    def do_POST(self):
        if self.path != '/search':
            return self._json(404, {'ok': False, 'error': 'not found'})
        if not self._autorizado():
            return self._json(401, {'ok': False, 'error': 'unauthorized'})
        try:
            tamanho = min(int(self.headers.get('Content-Length') or 0), 16384)
            dados = json.loads(self.rfile.read(tamanho) or b'{}')
            segmento = str(dados.get('segmento') or '').strip()[:120]
            cidade = str(dados.get('cidade') or '').strip()[:120]
            if not segmento or not cidade:
                return self._json(400, {'ok': False, 'error': 'Informe segmento e cidade.'})
            limite = max(1, min(500, int(dados.get('limite') or 300)))
            confianca = max(0.0, min(1.0, float(dados.get('confiancaMinima', 0.5))))
            self._json(200, {'ok': True, **buscar(segmento, cidade, limite, confianca)})
        except ValueError as e:
            self._json(400, {'ok': False, 'error': str(e)})
        except Exception as e:
            print('erro busca:', repr(e), flush=True)
            self._json(503, {'ok': False, 'error': 'busca indisponível'})

if __name__ == '__main__':
    os.makedirs('/tmp/duckdb-temp', exist_ok=True)
    ThreadingHTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
