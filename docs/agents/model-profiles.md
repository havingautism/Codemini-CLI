# Model profiles

Open **Settings → Models and connection**. There are three pages:

1. **Providers** stores API endpoints, protocols, and credentials. Add as many providers as you need. Each one is a provider preset plus its API URL and key. A saved API key is never shown; replace or explicitly clear it before changing that provider's endpoint or protocol. There is no separate legacy gateway: an older `gateway` config is shown as one of these providers, and saving copies its stored key.
2. **Model profiles** are always on. Each profile selects one saved provider, a model ID, and reasoning, timeout, retry, and token settings. Profiles may use the same model ID with different settings, or different providers. Older main and Lite model settings appear as starting profiles on the imported provider.
3. **Assignments** chooses the main session, subagent and background defaults. The selectors show the provider and model. A subagent can follow the main session; plan subtasks and forks follow the active parent turn. Title generation, compaction and Auto Review can be assigned independently in advanced settings. Changing a request's destination is called out before saving; a failed request does not silently switch providers.

The existing composer reasoning control has **Main session**, **Subagents**, and **Lightweight tasks** tabs when profiles are enabled. The same control appears in each tab. Changes affect only the active session, not its selected provider, model, shared profile, or Auto Review. The lightweight override applies to titles and context compaction. **Follow profile** clears that tab's override. Overrides are runtime-local and reset when the runtime is recreated.

**Auto** omits reasoning parameters. **Manual** uses the same animated slider as the composer and requests the provider’s supported reasoning controls. **Off** sends a disable setting when supported; do not use it for a provider that rejects reasoning parameters altogether.

To test a profile, save first. The test sends a small prompt to that profile's saved endpoint, with its own credential and reasoning configuration. Until that save, an older gateway config still serves requests that have not been stored as a provider.
