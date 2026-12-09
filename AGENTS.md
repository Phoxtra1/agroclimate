# Architecture rules

- Use one Sikasem payment-method selector and one Adesua entitlement flow; provider returns never grant access without server-side verification.
- Weather intelligence must use live or cached provider data and expose unavailable states instead of substituting sample forecasts; share client requests and provider cooldowns, preserve original cache timestamps, and withhold new weather decisions from stale evidence so upstream outages do not crash pages or generate fresh-looking alerts. Weather, alerts and district-level risk assessments must use a fresh, sufficiently accurate GPS fix and a confirmed administrative district; never substitute a suburb, neighbourhood, town, city or default coordinate for the district, and withhold location-based weather decisions when the district cannot be confirmed.
- Produce screening uses authenticated server-side image analysis; camera quality checks are capture aids, never food-safety measurements, and strip readings require kit-specific reference evidence.
- Satellite uses the shared geospatial registry and owner-scoped live field/alert subscriptions; acquisition times represent satellite passes, never a continuous live image feed.
- Satellite weather risk uses raw dated provider values at the settled map centre, with missing or stale evidence withheld; climate normals remain separate from current conditions.
- Device integration extends the existing shared gateway and optional adapters rather than introducing a second registry; keep server-derived ownership, receipt time and retry-safe event identities.
- Load the public landing page eagerly and wrap application startup in a recovery boundary so route-chunk or provider failures cannot leave an empty screen.
- Keep the resilient weather provider in the edge-function shared directory so both weather endpoints deploy with the same cache and rate-limit behavior.
- Alert rendering must not trigger SMS broadcasts; the disabled SMS endpoint returns a side-effect-free status for older clients until server-side consent, targeting and delivery controls exist.
- Test Mode is switched from the open admin dashboard without sign-in, by the owner's explicit design; the weather endpoints report missing or rejected provider keys with codes `key_missing`/`key_invalid` so the app can ask for a new key.

- Acquire dashboard GPS through a bounded high-accuracy watch: transient timeouts and coarse fixes must keep listening for improvement; cancel watches on completion, retry and unmount, and preserve the device fix timestamp. This prevents a slow first fix from permanently blocking district resolution.
