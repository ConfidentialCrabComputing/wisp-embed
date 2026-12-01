# Wisp Embed server package

The Organization's backend side of Wisp Embed: enrolling the backend with its own key pair, then minting Session Tokens and calling the API through the service's encrypted channel, never as plain HTTP.

```ts
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";

const server = createServerClient({ serviceURL, apiKey });
const token = await server.mintSessionToken({ assistantID, endUserID, promptVariables }); // { token, expiresIn, expiresAt }
await server.request({ method: "GET", path: "/v1/assistants" });                          // a Response, or a channel failure
```

For Organizations: [guide for AI coding agents](../../docs/organizations/agent-guide.md), [quick start](../../docs/organizations/quick-start.md), [integration requirements](../../docs/organizations/integration-requirements.md) and [the guarantee](../../docs/organizations/guarantee.md). `examples/quickStartBackend.ts` is the quick start's backend code, type-checked with this package.
