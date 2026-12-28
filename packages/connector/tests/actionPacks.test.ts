import { afterEach, expect, it, vi } from "vitest";
import { publicToolsOf, staffToolsOf } from "../src/pack.js";
import { packOf } from "../src/packs.js";
import { connectorCart } from "../src/site/cart.js";

afterEach(() => vi.unstubAllGlobals());

it("gives the three tools of the engine to every platform that declares its own actions", () => {
  for (const key of ["woocommerce", "wordpress", "prestashop"]) {
    const pack = packOf(key);
    if (!pack) {
      throw new Error(key);
    }
    const levels = Object.fromEntries(staffToolsOf(pack).map((tool) => [tool.name, tool.level]));
    expect(levels, key).toMatchObject({ readActions: "read", useAction: "read", proposeAction: "change", undoChange: "change" });
    expect(pack.staff.prompt, key).toContain("[hidden]");
  }
});

it("gives a site without a shop no tool of a shop, and a PrestaShop none that it lacks", () => {
  const names = (key: string) => publicToolsOf(packOf(key) as NonNullable<ReturnType<typeof packOf>>).map((tool) => tool.name);
  expect(names("wordpress")).not.toContain("addToCart");
  expect(names("wordpress")).toContain("fillFields");
  expect(names("prestashop")).toContain("addToCart");
  expect(names("prestashop")).not.toContain("requestRestock");
  expect(packOf("prestashop")?.public.prompt).not.toContain("requestRestock");
});

it("uses a basket that the connector serves, and tells the page about a change", async () => {
  const state = { lines: [], total: "€0.00", cartPage: "/cart", checkoutPage: "/order" };
  const asked = vi.fn<typeof fetch>(async (address) => {
    if (String(address).endsWith("/cart/add")) {
      return Response.json({ error: "There are not enough in stock." }, { status: 422 });
    }
    return Response.json(state);
  });
  vi.stubGlobal("fetch", asked);
  const changed = vi.fn();
  const cart = connectorCart("https://shop.example/api?route=", changed);
  expect(await cart.read()).toEqual(state);
  await cart.set("1-2", 3);
  expect(asked).toHaveBeenLastCalledWith("https://shop.example/api?route=/cart/set", expect.objectContaining({ body: JSON.stringify({ lineID: "1-2", quantity: 3 }), credentials: "same-origin" }));
  expect(changed).toHaveBeenCalledTimes(1);
  await expect(cart.add("1", 9, "")).rejects.toThrow("There are not enough in stock.");
  expect(changed).toHaveBeenCalledTimes(1);
});
