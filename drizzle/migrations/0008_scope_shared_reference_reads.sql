DROP POLICY IF EXISTS "Signed-in read settings" ON public.system_settings;
CREATE POLICY "Users read public app settings" ON public.system_settings
  FOR SELECT TO authenticated
  USING (key IN ('active_ai_model', 'test_mode'));

DROP POLICY IF EXISTS geo_sources_read ON public.geo_data_sources;

DROP POLICY IF EXISTS "Signed-in read prices" ON public.price_intelligence;
CREATE POLICY "App members read prices" ON public.price_intelligence
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = auth.uid()));