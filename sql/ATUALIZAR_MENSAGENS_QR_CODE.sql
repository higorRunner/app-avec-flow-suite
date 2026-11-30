BEGIN;

ALTER TABLE public.fs_rules
  ADD COLUMN IF NOT EXISTS message_body text,
  ALTER COLUMN template_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.fs_rules'::regclass AND conname = 'fs_rules_message_content'
  ) THEN
    ALTER TABLE public.fs_rules ADD CONSTRAINT fs_rules_message_content CHECK (
      (template_id IS NOT NULL AND message_body IS NULL) OR
      (template_id IS NULL AND message_body IS NOT NULL AND char_length(btrim(message_body)) BETWEEN 1 AND 4096)
    );
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
