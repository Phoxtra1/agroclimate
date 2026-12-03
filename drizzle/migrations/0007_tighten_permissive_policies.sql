DROP POLICY IF EXISTS "Authenticated read farmer_inputs" ON public.farmer_inputs;
DROP POLICY IF EXISTS "Public read farmer_inputs" ON public.farmer_inputs;
CREATE POLICY "Signed-in read active farmer_inputs" ON public.farmer_inputs FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR COALESCE(listing_status,'active') = 'active');

DROP POLICY IF EXISTS "Authenticated read buyer_orders" ON public.buyer_orders;
DROP POLICY IF EXISTS "Public read buyer_orders" ON public.buyer_orders;
CREATE POLICY "Signed-in read open buyer_orders" ON public.buyer_orders FOR SELECT TO authenticated
  USING (auth.uid() = buyer_id OR COALESCE(status,'open') NOT IN ('cancelled','closed'));

DROP POLICY IF EXISTS "Admin console access agrofund_opportunities" ON public.agrofund_opportunities;
CREATE POLICY "Admins manage agrofund_opportunities" ON public.agrofund_opportunities FOR ALL TO authenticated
  USING (public.is_agroclimate_admin()) WITH CHECK (public.is_agroclimate_admin());
DROP POLICY IF EXISTS "Admin console access agrofund_application_trackers" ON public.agrofund_application_trackers;
CREATE POLICY "Admins manage agrofund_application_trackers" ON public.agrofund_application_trackers FOR ALL TO authenticated
  USING (public.is_agroclimate_admin()) WITH CHECK (public.is_agroclimate_admin());
DROP POLICY IF EXISTS "Admin console access agrofund_notifications" ON public.agrofund_notifications;
CREATE POLICY "Admins manage agrofund_notifications" ON public.agrofund_notifications FOR ALL TO authenticated
  USING (public.is_agroclimate_admin()) WITH CHECK (public.is_agroclimate_admin());
DROP POLICY IF EXISTS "Admin console access agrofund_audit_logs" ON public.agrofund_audit_logs;
CREATE POLICY "Admins manage agrofund_audit_logs" ON public.agrofund_audit_logs FOR ALL TO authenticated
  USING (public.is_agroclimate_admin()) WITH CHECK (public.is_agroclimate_admin());
DROP POLICY IF EXISTS "Admin console access agrofund_refresh_logs" ON public.agrofund_refresh_logs;
CREATE POLICY "Admins manage agrofund_refresh_logs" ON public.agrofund_refresh_logs FOR ALL TO authenticated
  USING (public.is_agroclimate_admin()) WITH CHECK (public.is_agroclimate_admin());
DROP POLICY IF EXISTS "Admin console access agrofund_bookmarks_notes" ON public.agrofund_bookmarks_notes;
CREATE POLICY "Owners or admins manage agrofund_bookmarks_notes" ON public.agrofund_bookmarks_notes FOR ALL TO authenticated
  USING (auth.uid() = user_id OR public.is_agroclimate_admin()) WITH CHECK (auth.uid() = user_id OR public.is_agroclimate_admin());

DROP POLICY IF EXISTS "Authenticated read prices" ON public.price_intelligence;
DROP POLICY IF EXISTS "Public read prices" ON public.price_intelligence;
CREATE POLICY "Signed-in read prices" ON public.price_intelligence FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) IS NOT NULL);

DROP POLICY IF EXISTS "settings readable by all" ON public.system_settings;
CREATE POLICY "Signed-in read settings" ON public.system_settings FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) IS NOT NULL);

DROP POLICY IF EXISTS "Anon can view activity for admin console" ON public.activity;

DROP POLICY IF EXISTS "geo_sources_read" ON public.geo_data_sources;
CREATE POLICY "geo_sources_read" ON public.geo_data_sources FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) IS NOT NULL);

DROP POLICY IF EXISTS "Authenticated read presence" ON public.market_presence;
CREATE POLICY "Signed-in read recent presence" ON public.market_presence FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR last_seen >= now() - interval '1 day');

DROP POLICY IF EXISTS "Anon can view alert logs for admin console" ON public.alert_logs;
DROP POLICY IF EXISTS "Authenticated can insert alert logs" ON public.alert_logs;
CREATE POLICY "Users insert own alert logs" ON public.alert_logs FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Anyone authenticated can read QR codes" ON public.farm_qr_codes;

DROP POLICY IF EXISTS "Handlers can upload evidence" ON storage.objects;
CREATE POLICY "Handlers can upload evidence" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'handler-evidence'
    AND EXISTS (SELECT 1 FROM public.handlers h
      WHERE h.id::text = (storage.foldername(name))[1] AND h.user_id = (SELECT auth.uid()))
  );