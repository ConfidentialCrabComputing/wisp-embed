import type { Assistant } from "./assistantForm.js";
import { useCopy } from "./clipboard.js";
import { CopyID } from "./copyID.js";

export function integrationSnippet(serviceURL: string, assistantID: string): string {
  return [
    'import { createAssistantClient } from "@usewisp/embed-sdk/client";',
    "",
    "const client = createAssistantClient({",
    `  serviceURL: ${JSON.stringify(serviceURL)},`,
    `  assistantID: ${JSON.stringify(assistantID)},`,
    "});",
  ].join("\n");
}

export function IntegrationSettings({
  serviceURL,
  assistant,
}: {
  serviceURL: string;
  assistant: Assistant;
}) {
  const snippet = integrationSnippet(serviceURL, assistant.assistantID);
  const { label, copy } = useCopy(snippet);
  let origins = "None";
  if (assistant.document.allowedOrigins.length > 0) {
    origins = assistant.document.allowedOrigins.join(", ");
  }
  return (
    <section className="integration" aria-label="Integration settings">
      <h4>Integration settings</h4>
      <dl>
        <div>
          <dt>Service URL</dt>
          <dd>
            <CopyID value={serviceURL} />
          </dd>
        </div>
        <div>
          <dt>Assistant ID</dt>
          <dd>
            <CopyID value={assistant.assistantID} />
          </dd>
        </div>
        <div>
          <dt>Allowed origins</dt>
          <dd>{origins}</dd>
        </div>
      </dl>
      <div className="snippet">
        <pre className="code">{snippet}</pre>
        <button type="button" className="quiet" aria-label="Copy the code" onClick={() => void copy()}>
          {label}
        </button>
      </div>
    </section>
  );
}
