-- Optional: allow publishable/anon key to INSERT scraper rows (less secure than service_role on server).
-- Run in Supabase Dashboard → SQL Editor. Skip if you use SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL.

DROP POLICY IF EXISTS scraper_insert_banks ON public.banks;
CREATE POLICY scraper_insert_banks
  ON public.banks FOR INSERT TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS scraper_update_banks ON public.banks;
CREATE POLICY scraper_update_banks
  ON public.banks FOR UPDATE TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS scraper_insert_exchange_rates ON public.exchange_rates;
CREATE POLICY scraper_insert_exchange_rates
  ON public.exchange_rates FOR INSERT TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS scraper_insert_scrape_logs ON public.scrape_logs;
CREATE POLICY scraper_insert_scrape_logs
  ON public.scrape_logs FOR INSERT TO anon, authenticated
  WITH CHECK (true);
