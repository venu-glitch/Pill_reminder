-- Allow patient privacy deletion while keeping anonymized consent proofs immutable in `consents`
ALTER TABLE consents ALTER COLUMN patient_id DROP NOT NULL;

DO $$
DECLARE
  fk_name TEXT;
BEGIN
  SELECT constraint_name INTO fk_name
  FROM information_schema.table_constraints
  WHERE table_name = 'consents'
    AND constraint_type = 'FOREIGN KEY'
    AND constraint_name LIKE '%patient_id%';

  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE consents DROP CONSTRAINT %I', fk_name);
  END IF;
END
$$;

ALTER TABLE consents
  ADD CONSTRAINT consents_patient_id_fkey
  FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE SET NULL;

-- Permit ON DELETE SET NULL of patient_id during privacy erasure while still blocking all other UPDATE/DELETE
CREATE OR REPLACE FUNCTION prevent_consents_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.patient_id IS NULL AND OLD.patient_id IS NOT NULL
     AND NEW.consent_type = OLD.consent_type
     AND NEW.status = OLD.status
     AND NEW.text_version = OLD.text_version
     AND NEW.consent_text = OLD.consent_text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Ledger table % is append-only; % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_consents_immutable ON consents;
CREATE TRIGGER trg_consents_immutable
  BEFORE UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION prevent_consents_mutation();
