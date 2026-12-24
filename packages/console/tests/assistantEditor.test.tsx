import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyDraft } from "../src/assistantForm.js";
import type { Draft } from "../src/assistantForm.js";
import { AssistantIDs } from "../src/developerNotes.js";
import { SettingsFields } from "../src/settingsFields.js";
import { assistant, models } from "./fixtures.js";

afterEach(cleanup);

function settings(draft: Draft, errors: Record<string, string> = {}, onChange: (draft: Draft) => void = () => undefined) {
  return <SettingsFields assistant={undefined} draft={draft} saved={draft} models={models} errors={errors} isBusy={false} onChange={onChange} />;
}

function Edited({ start, onDraft }: { start: Draft; onDraft: (draft: Draft) => void }) {
  const [draft, setDraft] = useState(start);
  return settings(draft, {}, (next) => {
    setDraft(next);
    onDraft(next);
  });
}

describe("the IDs for developers", () => {
  it("copies the Assistant's ID in one click", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { assistantID } = assistant({ assistantID: "8f14e45f-ceea-467f-a8f0-2d5c1b3a9e10" });
    render(<AssistantIDs serviceURL="https://embed.example.com" assistantID={assistantID} />);
    fireEvent.click(screen.getByRole("button", { name: `Copy ${assistantID}` }));
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(assistantID);
  });

  it("offers Copy again for the next Assistant", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    const result = render(<AssistantIDs serviceURL="https://embed.example.com" assistantID="a1" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy a1" }));
    expect(await screen.findByText("Copied")).toBeTruthy();
    result.rerender(<AssistantIDs serviceURL="https://embed.example.com" assistantID="b2" />);
    expect(screen.getByRole("button", { name: "Copy b2" }).textContent).toBe("Copy");
  });
});

describe("the settings of an Assistant", () => {
  it("warns under a token limit at or below the selected model's output budget, and not for a larger, invalid or unknown one", () => {
    const warning = "Too low: this model sets aside more than 4,096 tokens for each answer, so every message would be refused.";
    const draft = { ...emptyDraft("fake-model"), tokensPerDay: "4096", tokensPerMonth: "1000000" };
    const result = render(settings(draft));
    const day = screen.getByLabelText("Tokens per day, for everyone").closest(".field");
    const month = screen.getByLabelText("Tokens per month, for everyone").closest(".field");
    expect([day?.textContent?.includes(warning), month?.textContent?.includes(warning)]).toEqual([true, false]);
    for (const tokensPerDay of ["4097", "", "abc", "0"]) {
      result.rerender(settings({ ...draft, tokensPerDay }));
      expect(screen.queryByText(warning)).toBeNull();
    }
    result.rerender(settings({ ...draft, model: "fake-other" }));
    expect(screen.queryByText(warning)).toBeNull();
    result.rerender(settings({ ...draft, tokensPerMonth: "10" }, { tokensPerMonth: "Too low" }));
    expect(screen.getAllByText(warning)).toHaveLength(1);
    expect(screen.getByText("Too low")).toBeTruthy();
  });

  it("shows and takes numbers in human units, and stores them as before", () => {
    const onDraft = vi.fn<(draft: Draft) => void>();
    render(<Edited start={{ ...emptyDraft("fake-model"), tokensPerDay: "4000000", retentionMinutes: "43200", imageBytes: "2097152" }} onDraft={onDraft} />);
    const day = screen.getByLabelText("Tokens per day, for everyone") as HTMLInputElement;
    const kept = screen.getByLabelText("Delete a conversation after") as HTMLInputElement;
    const image = screen.getByLabelText("Largest image") as HTMLInputElement;
    expect([day.value, kept.value, image.value]).toEqual(["4,000,000", "30", "2"]);
    expect(screen.getByText("About 100 conversations a day.")).toBeTruthy();
    fireEvent.change(day, { target: { value: "8,000,000" } });
    expect(onDraft.mock.lastCall?.[0].tokensPerDay).toBe("8000000");
    fireEvent.change(kept, { target: { value: "7" } });
    expect(onDraft.mock.lastCall?.[0].retentionMinutes).toBe("10080");
    fireEvent.click(screen.getByRole("combobox", { name: "Unit: Delete a conversation after" }));
    fireEvent.click(screen.getByRole("option", { name: "hours" }));
    expect(onDraft.mock.lastCall?.[0].retentionMinutes).toBe("420");
    fireEvent.change(image, { target: { value: "1.5" } });
    expect(onDraft.mock.lastCall?.[0].imageBytes).toBe("1572864");
  });
});
