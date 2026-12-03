import { useState } from "react";
import type { FieldErrors, ToolDraft } from "./assistantForm.js";
import { Field } from "./formField.js";

export function ToolEditor({
  tool,
  index,
  errors,
  onChange,
  onRemove,
}: {
  tool: ToolDraft;
  index: number;
  errors: FieldErrors;
  onChange: (tool: ToolDraft) => void;
  onRemove: () => void;
}) {
  const field = (name: string) => errors[`clientTools.${index}.${name}`];
  const number = index + 1;
  const [opened, setOpened] = useState(tool.name === "");
  return (
    <details
      className="tool"
      open={opened}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>
        <span>Client Tool {number}</span>
      </summary>
      <div className="tool-body">
        <Field label={`Tool ${number} name`} error={field("name")}>
          <input
            value={tool.name}
            onChange={(event) =>
              onChange({ ...tool, name: event.target.value })
            }
          />
        </Field>
        <Field
          label={`Tool ${number} timeout (seconds)`}
          error={field("timeoutSeconds")}
        >
          <input
            type="number"
            min="1"
            max="120"
            value={tool.timeoutSeconds}
            onChange={(event) =>
              onChange({ ...tool, timeoutSeconds: event.target.value })
            }
          />
        </Field>
        <Field
          label={`Tool ${number} description`}
          error={field("description")}
        >
          <textarea
            value={tool.description}
            onChange={(event) =>
              onChange({ ...tool, description: event.target.value })
            }
          />
        </Field>
        <Field
          label={`Tool ${number} parameters (JSON Schema)`}
          error={field("parameters")}
        >
          <textarea
            className="code"
            spellCheck={false}
            value={tool.parameters}
            onChange={(event) =>
              onChange({ ...tool, parameters: event.target.value })
            }
          />
        </Field>
        <button type="button" className="quiet" onClick={onRemove}>
          Remove tool {number}
        </button>
      </div>
    </details>
  );
}
