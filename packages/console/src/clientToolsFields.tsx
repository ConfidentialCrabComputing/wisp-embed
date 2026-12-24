import { emptyTool } from "./assistantForm.js";
import type { FieldErrors, ToolDraft } from "./assistantForm.js";
import { ToolEditor } from "./toolEditor.js";

export function ClientToolsFields({ tools, errors, onChange }: { tools: ToolDraft[]; errors: FieldErrors; onChange: (tools: ToolDraft[]) => void }) {
  const replace = (index: number, tool: ToolDraft) =>
    onChange(
      tools.map((current, position) => {
        if (position === index) {
          return tool;
        }
        return current;
      }),
    );
  return (
    <section className="tools" aria-label="Client Tools">
      <p className="field-hint">What your own code can do for the Assistant, in the page of the person. For developers.</p>
      {errors.clientTools && (
        <p className="field-error" role="alert">
          {errors.clientTools}
        </p>
      )}
      {tools.map((tool, index) => (
        <ToolEditor key={index} tool={tool} index={index} errors={errors} onChange={(next) => replace(index, next)} onRemove={() => onChange(tools.filter((_tool, position) => position !== index))} />
      ))}
      <button type="button" className="outline-button" onClick={() => onChange([...tools, emptyTool()])}>
        Add Client Tool
      </button>
    </section>
  );
}
