#!/usr/bin/env node
/**
 * Carrega o NDJSON.gz de scripts/places/extract-places.py na tabela
 * prospect_places (upsert por id, repetível/atualizável mensalmente).
 *
 * Uso: DATABASE_URL=... node scripts/places/load-places.mjs places.ndjson.gz
 * (DATABASE_URL só no ambiente/stack, nunca em arquivo/commit.)
 *
 * Regras: confiança < 0,3 fica fora (baixa confiança); dedup por id e por
 * nome+telefone dentro do arquivo; telefone normalizado p/ dígitos com DDI.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import pg from 'pg';

const CONFIANCA_MINIMA = 0.3;
const arquivo = process.argv[2];
if (!arquivo || !process.env.DATABASE_URL) {
  console.error('Uso: DATABASE_URL=... node scripts/places/load-places.mjs <arquivo.ndjson.gz>');
  process.exit(1);
}

const norm = (v) =>
  String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
const digitos = (v) => String(v || '').replace(/\D/g, '');
function telefoneBR(bruto) {
  let d = digitos(bruto);
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  if ((d.length === 10 || d.length === 11) && !d.startsWith('55')) d = '55' + d;
  return d.length >= 12 && d.length <= 13 && d.startsWith('55') ? d : '';
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /supabase|sslmode=require/i.test(process.env.DATABASE_URL)
    ? { rejectUnauthorized: false }
    : undefined,
  max: 2,
});

const COLUNAS = [
  'id', 'nome', 'nome_norm', 'categoria', 'cidade', 'cidade_norm', 'uf',
  'endereco', 'cep', 'telefone', 'telefones', 'site', 'email', 'socials',
  'lat', 'lon', 'confianca', 'release',
];

async function gravarLote(lote) {
  if (!lote.length) return;
  const valores = [];
  const params = [];
  lote.forEach((linha, i) => {
    const base = i * COLUNAS.length;
    valores.push(`(${COLUNAS.map((_, j) => `$${base + j + 1}`).join(',')})`);
    params.push(...linha);
  });
  const updates = COLUNAS.filter((c) => c !== 'id')
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(', ');
  await pool.query(
    `INSERT INTO prospect_places (${COLUNAS.join(',')}) VALUES ${valores.join(',')}
     ON CONFLICT (id) DO UPDATE SET ${updates}, updated_at = NOW()`,
    params
  );
}

const vistos = new Set();
let lote = [];
let lidos = 0;
let gravados = 0;
let baixaConfianca = 0;
let duplicados = 0;

const rl = readline.createInterface({
  input: fs.createReadStream(arquivo).pipe(zlib.createGunzip()),
  crlfDelay: Infinity,
});

for await (const linha of rl) {
  if (!linha.trim()) continue;
  lidos += 1;
  const r = JSON.parse(linha);
  if (r.confidence != null && Number(r.confidence) < CONFIANCA_MINIMA) {
    baixaConfianca += 1;
    continue;
  }
  const telefones = [...new Set((r.phones || []).map(telefoneBR).filter(Boolean))];
  const chave = `${norm(r.nome)}|${telefones[0] || ''}|${norm(r.cidade)}`;
  if (vistos.has(r.id) || (telefones[0] && vistos.has(chave))) {
    duplicados += 1;
    continue;
  }
  vistos.add(r.id);
  if (telefones[0]) vistos.add(chave);
  const websites = (r.websites || []).map(String).filter(Boolean);
  const site =
    websites.find((u) => !/(instagram|facebook|wa\.me|whatsapp|linktr\.ee|tiktok)/i.test(u)) ||
    websites[0] ||
    '';
  lote.push([
    r.id,
    String(r.nome).slice(0, 300),
    norm(r.nome),
    r.categoria || '',
    r.cidade || '',
    norm(r.cidade),
    String(r.regiao || '').slice(-2).toUpperCase(),
    r.endereco || '',
    r.cep || '',
    telefones[0] || '',
    JSON.stringify(telefones),
    site,
    (r.emails || [])[0] || '',
    JSON.stringify((r.socials || []).map(String)),
    r.lat ?? null,
    r.lon ?? null,
    r.confidence ?? null,
    r.release || '',
  ]);
  gravados += 1;
  if (lote.length >= 500) {
    await gravarLote(lote);
    lote = [];
    if (gravados % 20000 < 500) console.log(`... ${gravados} gravados`);
  }
}
await gravarLote(lote);
const total = await pool.query('SELECT COUNT(*)::int AS n FROM prospect_places');
console.log(
  JSON.stringify({ lidos, gravados, baixaConfianca, duplicados, totalNaTabela: total.rows[0].n })
);
await pool.end();
