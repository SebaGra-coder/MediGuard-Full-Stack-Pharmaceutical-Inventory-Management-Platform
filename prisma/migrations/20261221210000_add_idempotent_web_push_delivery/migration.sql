-- Persistent idempotency ledger for Web Push deliveries.
-- No existing medication, therapy, subscription, or history rows are changed.
CREATE TABLE "notifica_web_push_delivery" (
  "id_delivery" UUID NOT NULL,
  "chiave_idempotenza" TEXT NOT NULL,
  "stato" VARCHAR(20) NOT NULL DEFAULT 'PROCESSING',
  "tentativi" INTEGER NOT NULL DEFAULT 1,
  "lease_scadenza" TIMESTAMP(3) NOT NULL,
  "data_creazione" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "data_invio" TIMESTAMP(3),
  "ultimo_errore" TEXT,
  CONSTRAINT "notifica_web_push_delivery_pkey" PRIMARY KEY ("id_delivery")
);

CREATE UNIQUE INDEX "notifica_web_push_delivery_chiave_idempotenza_key"
  ON "notifica_web_push_delivery"("chiave_idempotenza");
CREATE INDEX "notifica_web_push_delivery_stato_lease_scadenza_idx"
  ON "notifica_web_push_delivery"("stato", "lease_scadenza");
