import { beforeEach, expect, it } from "vitest";
import { readPage } from "../src/loader/pageReader.js";

beforeEach(() => {
  history.replaceState(null, "", "/product/lens?token=secret");
  document.title = "Lens";
  document.body.innerHTML = `
    <header>Hello Jane</header>
    <main>
      <h1>Lens 35</h1><p>Mount: L</p>
      <form class="cart"><input value="typed secret"><button>Buy</button>Form text</form>
      <div class="widget_shopping_cart">Cart secret</div>
      <div data-wisp-ignore>Ignored secret</div>
      <table><tr><th>Weight</th><td>285 g</td></tr></table>
      <script>const secret = 1;</script>
    </main>
    <script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Lens 35","offers":{"price":"549"},"internal":"secret"}]}</script>`;
});

it("reads the product and leaves forms, carts, scripts, marked zones and the query out", () => {
  const page = readPage("");
  expect(page).toMatchObject({ title: "Lens", path: "/product/lens" });
  expect(page?.text).toContain("Lens 35\nMount: L");
  expect(page?.text).toContain("Weight | 285 g");
  expect(page?.products).toContain("549");
  expect(JSON.stringify(page)).not.toMatch(/secret|Form text|Jane|Buy/);
});

it("reads only the chosen zone, and nothing on a wrong selector", () => {
  expect(readPage("h1")?.text).toBe("Lens 35");
  expect(readPage("#missing")?.text).toBe("");
  expect(readPage("!!")?.text).toBe("");
});

it("refuses cart, checkout and account pages", () => {
  for (const path of ["/cart", "/fr/panier/", "/checkout/pay", "/mon-compte"]) {
    history.replaceState(null, "", path);
    expect(readPage("")).toBeNull();
  }
});
