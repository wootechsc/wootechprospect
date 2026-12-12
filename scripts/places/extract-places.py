#!/usr/bin/env python3
"""Extrai o recorte brasileiro da base aberta de empresas (Overture Maps
Places, release mensal, sem chave) para NDJSON.gz, por UF/região.

Uso:
  pip install duckdb
  python3 scripts/places/extract-places.py --ufs SC,PR,RS \
      --release 2026-11-18.0 --out places-sul.ndjson.gz

Depois carregue com scripts/places/load-places.mjs. Rode 1x/mês (nova
release) fora de horário; a varredura remota leva minutos e nunca roda no
request do usuário. Sem baixar/armazenar base da Receita Federal; sem
scraping de mapas comerciais.
"""
import argparse
import base64
import os
import socket
import threading
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import quote, unquote, urlparse

# Bboxes aproximadas por UF (o filtro fino é addresses.region).
BBOX_UF = {
    "AC": (-74.0, -11.2, -66.6, -7.1), "AL": (-38.3, -10.6, -35.1, -8.8),
    "AP": (-54.9, -1.3, -49.8, 4.5), "AM": (-73.9, -9.9, -56.1, 2.3),
    "BA": (-46.7, -18.4, -37.3, -8.5), "CE": (-41.5, -7.9, -37.2, -2.7),
    "DF": (-48.3, -16.1, -47.3, -15.5), "ES": (-41.9, -21.4, -39.6, -17.9),
    "GO": (-53.3, -19.5, -45.9, -12.4), "MA": (-48.8, -10.3, -41.8, -1.0),
    "MT": (-61.7, -18.1, -50.2, -7.3), "MS": (-58.2, -24.1, -50.9, -17.2),
    "MG": (-51.1, -22.9, -39.9, -14.2), "PA": (-58.9, -9.9, -46.0, 2.7),
    "PB": (-38.8, -8.3, -34.8, -6.0), "PR": (-54.7, -26.8, -48.0, -22.5),
    "PE": (-41.4, -9.5, -34.8, -7.3), "PI": (-46.0, -10.9, -40.4, -2.7),
    "RJ": (-44.9, -23.4, -40.9, -20.7), "RN": (-38.6, -6.9, -34.9, -4.8),
    "RS": (-57.7, -33.8, -49.7, -27.1), "RO": (-66.9, -13.7, -59.8, -7.9),
    "RR": (-64.9, -1.6, -58.9, 5.3), "SC": (-53.9, -29.4, -48.3, -25.9),
    "SP": (-53.2, -26.0, -44.7, -19.8), "SE": (-38.3, -11.6, -36.4, -9.5),
    "TO": (-50.8, -13.5, -45.7, -5.2),
}


def ponte_proxy_local():
    """DuckDB não aceita auth no proxy; ponte CONNECT local sem expor segredo."""
    p = urlparse(os.environ.get("https_proxy") or os.environ.get("http_proxy") or "")
    if not p.hostname or not p.username:
        return None
    auth = base64.b64encode(
        f"{unquote(p.username)}:{unquote(p.password or '')}".encode()
    ).decode()

    def relay(a, b):
        try:
            while True:
                d = a.recv(65536)
                if not d:
                    break
                b.sendall(d)
        except OSError:
            pass

    def handle(c):
        try:
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = c.recv(4096)
                if not chunk:
                    return
                data += chunk
            method, target, _ = data.split(b"\r\n")[0].decode("latin1").split(" ", 2)
            up = socket.create_connection((p.hostname, p.port), timeout=30)
            if method.upper() == "CONNECT":
                up.sendall(
                    f"CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n"
                    f"Proxy-Authorization: Basic {auth}\r\n\r\n".encode()
                )
                resp = b""
                while b"\r\n\r\n" not in resp:
                    chunk = up.recv(4096)
                    if not chunk:
                        return
                    resp += chunk
                if b" 200" not in resp.split(b"\r\n")[0]:
                    c.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
                    return
                c.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            else:
                head, _, body = data.partition(b"\r\n\r\n")
                up.sendall(head + f"\r\nProxy-Authorization: Basic {auth}\r\n\r\n".encode() + body)
            threading.Thread(target=relay, args=(c, up), daemon=True).start()
            relay(up, c)
        except Exception:
            try:
                c.close()
            except OSError:
                pass

    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(50)
    porta = srv.getsockname()[1]
    threading.Thread(
        target=lambda: [threading.Thread(target=handle, args=(srv.accept()[0],), daemon=True).start()
                        for _ in iter(int, 1)],
        daemon=True,
    ).start()
    return f"http://127.0.0.1:{porta}"


def listar_parquets(release):
    base = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/"
    prefix = f"release/{release}/theme=places/type=place/"
    keys, token = [], None
    while True:
        u = base + "?list-type=2&prefix=" + quote(prefix)
        if token:
            u += "&continuation-token=" + quote(token)
        with urllib.request.urlopen(u, timeout=60) as r:
            root = ET.fromstring(r.read())
        ns = {"s": "http://s3.amazonaws.com/doc/2006-03-01/"}
        keys += [e.text for e in root.findall(".//s:Contents/s:Key", ns)]
        if root.findtext("s:IsTruncated", default="false", namespaces=ns) != "true":
            break
        token = root.findtext("s:NextContinuationToken", default=None, namespaces=ns)
    return [base + quote(k) for k in keys if k.endswith(".parquet")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ufs", required=True, help="ex.: SC,PR,RS")
    ap.add_argument("--release", required=True, help="ex.: 2026-11-18.0")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    ufs = [u.strip().upper() for u in args.ufs.split(",") if u.strip()]
    xmin = min(BBOX_UF[u][0] for u in ufs)
    ymin = min(BBOX_UF[u][1] for u in ufs)
    xmax = max(BBOX_UF[u][2] for u in ufs)
    ymax = max(BBOX_UF[u][3] for u in ufs)

    import duckdb

    urls = listar_parquets(args.release)
    print(f"{len(urls)} arquivos parquet, UFs {ufs}, bbox {xmin},{ymin},{xmax},{ymax}")
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs; SET threads=2;")
    proxy = ponte_proxy_local()
    if proxy:
        con.execute(f"SET http_proxy='{proxy}';")
    ufs_sql = ",".join(f"'{u}'" for u in ufs)
    con.execute(
        f"""
        COPY (
          SELECT id, names.primary AS nome, taxonomy.primary AS categoria,
                 confidence, operating_status,
                 addresses[1].freeform AS endereco, addresses[1].locality AS cidade,
                 addresses[1].postcode AS cep, addresses[1].region AS regiao,
                 phones, websites, emails, socials,
                 bbox.xmin AS lon, bbox.ymin AS lat, '{args.release}' AS release
          FROM read_parquet(?, hive_partitioning=0)
          WHERE bbox.xmin >= {xmin} AND bbox.xmax <= {xmax}
            AND bbox.ymin >= {ymin} AND bbox.ymax <= {ymax}
            AND addresses[1].country = 'BR'
            AND right(addresses[1].region, 2) IN ({ufs_sql})
            AND names.primary IS NOT NULL AND names.primary <> ''
        ) TO '{args.out}' (FORMAT JSON, ARRAY false, COMPRESSION GZIP)
        """,
        [urls],
    )
    print(f"ok -> {args.out}")


if __name__ == "__main__":
    main()
