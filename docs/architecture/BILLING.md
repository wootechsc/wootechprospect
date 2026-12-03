# Billing SaaS, Planos & Gateways de Pagamento

- **Motor de Planos & Entitlements:** [plans-billing.mjs](file:///d:/zapflow/zapflow/server/saas/plans-billing.mjs)
- **Gateways:** [payment-gateways.mjs](file:///d:/zapflow/zapflow/server/saas/payment-gateways.mjs)
  - **Asaas:** Operacional (`createCustomer`, `createCharge` Pix/Boleto/Cartão, `refundPayment`, `getPaymentStatus`, `verifyWebhookToken`, sandbox/produção).
  - **Mercado Pago, Efí Bank e Stripe:** Contratos catalogados com status explícito `unavailable` até configuração/ativação.
- **Regras Inegociáveis:**
  - Billing SaaS é totalmente separado do Financeiro Operacional 3.0 das empresas.
  - Webhooks financeiros são idempotentes por `(gateway, external_event_id)` em `saas_billing_webhooks`.
  - Cancelamento ou inadimplência **nunca** apagam dados do cliente.
  - Dados completos de cartões **nunca** são armazenados.
