-- Preserve completed/missed intake records independently from the therapy row.
-- Backfill snapshots before making the therapy relation nullable.
ALTER TABLE "registro_assunzioni_passate"
  ADD COLUMN "id_evento_originale" UUID,
  ADD COLUMN "data_archiviazione" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "id_paziente" UUID,
  ADD COLUMN "nome_terapia" TEXT,
  ADD COLUMN "dose_singola" DOUBLE PRECISION,
  ADD COLUMN "nome_farmaco" TEXT,
  ADD COLUMN "codice_aic" TEXT;

UPDATE "registro_assunzioni_passate" AS history
SET
  "id_paziente" = therapy."id_paziente",
  "nome_terapia" = therapy."nome_utilita",
  "dose_singola" = therapy."dose_singola",
  "nome_farmaco" = medicines."denominazione",
  "codice_aic" = cabinet."codice_aic"
FROM "piano_terapeutico" AS therapy
LEFT JOIN "farmaco_armadietto" AS cabinet
  ON cabinet."id_farmaco_armadietto" = therapy."id_farmaco_armadietto"
LEFT JOIN "farmaci" AS medicines
  ON medicines."codice_aic" = cabinet."codice_aic"
WHERE history."id_terapia" = therapy."id_terapia";

-- The existing FK guarantees that every historical row has a therapy to snapshot.
ALTER TABLE "registro_assunzioni_passate"
  ALTER COLUMN "id_paziente" SET NOT NULL,
  ALTER COLUMN "nome_terapia" SET NOT NULL,
  ALTER COLUMN "dose_singola" SET NOT NULL,
  ALTER COLUMN "id_terapia" DROP NOT NULL,
  ALTER COLUMN "orario_effettivo" DROP NOT NULL;

ALTER TABLE "registro_assunzioni_passate"
  DROP CONSTRAINT IF EXISTS "registro_assunzioni_passate_id_terapia_fkey";

ALTER TABLE "registro_assunzioni_passate"
  ADD CONSTRAINT "registro_assunzioni_passate_id_terapia_fkey"
  FOREIGN KEY ("id_terapia")
  REFERENCES "piano_terapeutico"("id_terapia")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "registro_assunzioni_passate_id_paziente_data_programmata_idx"
  ON "registro_assunzioni_passate"("id_paziente", "data_programmata");

CREATE UNIQUE INDEX "registro_assunzioni_passate_id_evento_originale_key"
  ON "registro_assunzioni_passate"("id_evento_originale");

-- Active intake rows must be explicitly archived/deleted before a therapy can be removed.
ALTER TABLE "registro_assunzioni"
  DROP CONSTRAINT IF EXISTS "registro_assunzioni_id_terapia_fkey";

ALTER TABLE "registro_assunzioni"
  ADD CONSTRAINT "registro_assunzioni_id_terapia_fkey"
  FOREIGN KEY ("id_terapia")
  REFERENCES "piano_terapeutico"("id_terapia")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- A browser push endpoint belongs to one account at a time. Remove legacy
-- duplicates before enforcing the invariant; retain the most recently updated row.
WITH ranked_subscriptions AS (
  SELECT
    "id_sottoscrizione",
    ROW_NUMBER() OVER (
      PARTITION BY "endpoint_browser"
      ORDER BY "data_creazione" DESC, "id_sottoscrizione" DESC
    ) AS row_number
  FROM "sottoscrizione_web_push"
)
DELETE FROM "sottoscrizione_web_push" AS subscription
USING ranked_subscriptions AS ranked
WHERE subscription."id_sottoscrizione" = ranked."id_sottoscrizione"
  AND ranked.row_number > 1;

CREATE UNIQUE INDEX "sottoscrizione_web_push_endpoint_browser_key"
  ON "sottoscrizione_web_push"("endpoint_browser");
