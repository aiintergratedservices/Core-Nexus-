-- Enable row-filtered Postgres change events for the hosted room timeline.
-- Supabase RLS on public.messages remains the authorization boundary.
DO $block$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$block$;
