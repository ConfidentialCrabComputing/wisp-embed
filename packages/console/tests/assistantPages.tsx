import { fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { Route } from "../src/consoleRoutes.js";
import { OrganizationConsole } from "../src/organizationConsole.js";
import type { FakeClient } from "./fixtures.js";

/** The Console of one Organization, whose route changes as in the browser. */
export function RoutedConsole({ client, start = { view: "assistants" } }: { client: FakeClient; start?: Route }) {
  const [route, setRoute] = useState<Route>(start);
  return <OrganizationConsole serviceURL="https://embed.example.com" createClient={() => client} route={route} navigate={setRoute} />;
}

export function openTab(name: string): void {
  const tabs = screen.getByRole("navigation", { name: "Assistant" });
  fireEvent.click(within(tabs).getByRole("button", { name: new RegExp(`^${name}`) }));
}

export async function openListed(name: string): Promise<void> {
  const list = await screen.findByRole("list", { name: "Assistants" });
  fireEvent.click(await within(list).findByText(name));
}

export function chooseModel(label: string): void {
  fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
  fireEvent.click(screen.getByRole("option", { name: new RegExp(`^${label}`) }));
}

export function saveButton(name = "Save changes"): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

export function save(name?: string): void {
  fireEvent.click(saveButton(name));
}
