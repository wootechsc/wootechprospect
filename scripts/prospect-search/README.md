# Serviço interno de busca

`app.py` é a fonte do serviço `wootechprospect-search` (stack 94), que lê a base
nacional em `/data` somente pela rede interna. A imagem de correção é construída
sobre a imagem vigente na VPS, preservando runtime e volume de dados.

As categorias em `CATEGORIAS` precisam usar a taxonomia real da base ingerida;
o mesmo mapa existe em `server/prospect/places-core.mjs` para a base parcial.
