# Model profiles

Open **Settings → Models and connection**. There are three pages:

1. **Providers** stores API endpoints, protocols, and credentials. The existing gateway is still available as a connection. Add another provider here if a profile should use a different connection. A saved API key is never shown; replace or explicitly clear it before changing that connection's endpoint or protocol.
2. **Model profiles** selects one provider connection, model ID, and reasoning policy per profile. Profiles may use the same model ID with different settings, or even on different providers. Enable profiles to use these choices. The legacy main and Lite models are offered as starting profiles pointing at the original gateway.
3. **Assignments** chooses the main session, subagent and background defaults. The selectors show the provider and model. A subagent can follow the main session; plan subtasks and forks follow the active parent turn. Title generation, compaction and Auto Review can be assigned independently in advanced settings. Changing a request's destination is called out before saving; a failed request does not silently switch providers.

The existing composer reasoning control has **Main session**, **Subagents**, and **Lightweight tasks** tabs when profiles are enabled. The same control appears in each tab. Changes affect only the active session, not its selected provider, model, shared profile, or Auto Review. The lightweight override applies to titles and context compaction. **Follow profile** clears that tab's override. Overrides are runtime-local and reset when the runtime is recreated.

**Auto** omits reasoning parameters. **Manual** uses the same animated slider as the composer and requests the provider’s supported reasoning controls. **Off** sends a disable setting when supported; do not use it for a provider that rejects reasoning parameters altogether.

To test a profile, save first. The test sends a small prompt to that profile's saved endpoint, with its own credential and reasoning configuration. Turning profiles off restores legacy configuration behavior.
