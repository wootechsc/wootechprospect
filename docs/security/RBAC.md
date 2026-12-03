# RBAC — Controle de Acesso Baseado em Papéis

Implementado em [rbac.mjs](file:///d:/zapflow/zapflow/server/saas/rbac.mjs) com política **deny-by-default**.

## Hierarquia Principal (5 Níveis)
1. `mega_admin` — Proprietário da plataforma SaaS (empresas, revendas, planos, provedores WhatsApp, suporte auditado).
2. `reseller_admin` — Super Admin de revenda (carteira própria, White Label, domínios, comissões).
3. `tenant_admin` — Administrador da empresa (usuários, instâncias WhatsApp, agentes IA, workflows, financeiro, billing).
4. `supervisor` — Gestor de equipe (atribuição/transferência de conversas, filas, exportação, execução de workflows).
5. `operator` — Operador de atendimento (contatos, conversas autorizadas, envio de mensagens).

## Papéis Especializados Customizados
`finance`, `commercial`, `marketing`, `legal`, `support`, `inventory`, `auditor`, `unit_manager`, `integrator`.
