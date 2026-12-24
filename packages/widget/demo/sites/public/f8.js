const { addEventListener, crypto, document, DOMParser, fetch, FormData, localStorage } = globalThis;
const storageKey = "f8Basket2";
const orderKey = "f8OrderID";
const cart = document.querySelector("[data-cart]");
const order = document.querySelector("[data-order]");
const euros = (value) => `€${value.toLocaleString("en-GB", { minimumFractionDigits: 2 * Number(!Number.isInteger(value)), maximumFractionDigits: 2 })}`;
const read = () => JSON.parse(localStorage.getItem(storageKey) ?? "{}");
/* A line of the basket is a product in one mount. */
const lineOf = (key) => {
  const [productID, mount = ""] = key.split("|");
  return { productID, mount };
};
const nameOf = (product, mount) => {
  if (mount === "" || product.mounts.length < 2) {
    return product.name;
  }
  return `${product.name}, ${mount}`;
};
const facts = () => JSON.parse(document.querySelector("[data-goods]").textContent);
let shownTotal = 0;

/* Prices and stock move while a basket is open, so the page reads them again. */
async function readFacts() {
  const page = new DOMParser().parseFromString(await (await fetch("/basket")).text(), "text/html");
  document.querySelector("[data-goods]").textContent = page.querySelector("[data-goods]").textContent;
  show();
}

function save(basket) {
  localStorage.setItem(storageKey, JSON.stringify(basket));
  localStorage.removeItem(orderKey);
  show();
}

function element(name, text, attributes = {}) {
  const made = document.createElement(name);
  made.textContent = text;
  Object.entries(attributes).forEach(([key, value]) => made.setAttribute(key, value));
  return made;
}

function row(key, quantity, product, total) {
  const { productID, mount } = lineOf(key);
  const line = document.createElement("tr");
  const name = element("th", "");
  name.append(element("a", nameOf(product, mount), { href: `/product/${productID}` }));
  const amount = element("td", "", { class: "amount" });
  amount.append(element("button", "−", { type: "button", class: "step", "data-less": key, "aria-label": `One ${nameOf(product, mount)} less` }), element("span", String(quantity)), element("button", "+", { type: "button", class: "step", "data-more": key, "aria-label": `One ${nameOf(product, mount)} more` }));
  if (product.counted && total >= product.stock) {
    amount.lastChild.disabled = true;
  }
  line.append(name, amount, element("td", euros(product.price * quantity)));
  return line;
}

function showBasket(basket) {
  const { goods, freeDeliveryFrom, deliveryPrice } = facts();
  const table = document.createElement("table");
  const goodsOf = (key) => goods[lineOf(key).productID];
  const gone = Object.keys(basket).filter((key) => !goodsOf(key) || goodsOf(key).stock === 0);
  const lines = Object.entries(basket).filter(([key]) => !gone.includes(key));
  const countOf = (productID) => lines.filter(([key]) => lineOf(key).productID === productID).reduce((sum, [, quantity]) => sum + quantity, 0);
  order.hidden = lines.length === 0;
  if (gone.length > 0) {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(lines)));
  }
  if (lines.length === 0) {
    const link = element("a", "Shop lenses", { class: "button", href: "/lenses" });
    cart.replaceChildren(element("p", "Your basket is empty."), link);
    return;
  }
  table.append(...lines.map(([key, quantity]) => row(key, quantity, goodsOf(key), countOf(lineOf(key).productID))));
  const total = lines.reduce((sum, [key, quantity]) => sum + goodsOf(key).price * quantity, 0);
  let delivery = deliveryPrice;
  let note = `Delivery in France: ${euros(deliveryPrice)}`;
  if (total >= freeDeliveryFrom) {
    delivery = 0;
    note = "Free delivery in France";
  }
  shownTotal = total + delivery;
  cart.replaceChildren(table, element("p", note), element("p", `Total: ${euros(total + delivery)}`, { class: "price" }));
}

function show() {
  const basket = read();
  const quantity = Object.values(basket).reduce((sum, count) => sum + count, 0);
  document.querySelector("[data-count]").textContent = String(quantity || "");
  if (cart) {
    showBasket(basket);
  }
}

function change(productID, by) {
  const basket = read();
  const next = { ...basket, [productID]: (basket[productID] ?? 0) + by };
  save(Object.fromEntries(Object.entries(next).filter(([, quantity]) => quantity > 0)));
}

/* The ID of the order is kept until the shop answers, so pressing again never orders twice. */
async function placeOrder() {
  const button = order.querySelector("button");
  const problem = order.querySelector(".problem");
  const fields = Object.fromEntries(new FormData(order));
  const requestID = localStorage.getItem(orderKey) ?? crypto.randomUUID();
  localStorage.setItem(orderKey, requestID);
  button.disabled = true;
  problem.hidden = true;
  const items = Object.entries(read()).map(([key, quantity]) => ({ ...lineOf(key), quantity, price: facts().goods[lineOf(key).productID]?.price }));
  const body = { requestID, tool: "placeOrder", arguments: { items, total: shownTotal, name: fields.name, address: fields.address }, contact: fields.email };
  let message = "The shop did not confirm. Press again: you will not order twice.";
  try {
    const answer = await fetch("/office/api/public/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const { done, error } = await answer.json();
    if (done) {
      save({});
      order.hidden = true;
      document.querySelector("h1").textContent = "Thank you";
      cart.replaceChildren(element("p", done, { role: "status" }), element("p", `We wrote to ${fields.email}.`), element("a", "Back to the shop", { class: "button", href: "/" }));
      return;
    }
    if (answer.status === 422) {
      message = error;
      await readFacts();
    }
  } catch {
    problem.hidden = false;
  }
  problem.textContent = message;
  problem.hidden = false;
  button.disabled = false;
}

async function askRestock(form) {
  const said = form.querySelector("[data-said]");
  const fields = Object.fromEntries(new FormData(form));
  const body = { requestID: crypto.randomUUID(), tool: "requestRestock", arguments: { productID: form.dataset.restock, choice: fields.mount }, contact: fields.contact };
  try {
    const answer = await fetch("/office/api/public/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const { done, error } = await answer.json();
    if (done) {
      said.textContent = "Noted. We write to you as soon as it is back.";
      form.querySelector("button").disabled = true;
      return;
    }
    said.textContent = String(error).replace("contactNeeded", "Enter an e-mail address or a phone number.");
  } catch {
    said.textContent = "The shop did not answer. Try again.";
  }
}

/* The basket for the assistant: the same lines as the page, with the prices of the shop at this moment. */
globalThis.wispCart = {
  read: async () => {
    const answer = await fetch("/office/api/public/tools/readStock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arguments: { search: "" } }) });
    const { products } = await answer.json();
    const priceOf = (goods) => Number(goods.price.replaceAll(/[^\d.]/g, ""));
    const lines = Object.entries(read()).flatMap(([key, quantity]) => {
      const { productID, mount } = lineOf(key);
      const goods = products.find((product) => product.productID === productID);
      return ((goods && [{ lineID: key, productID, name: goods.name, choice: mount, quantity, amount: priceOf(goods) * quantity, total: euros(priceOf(goods) * quantity), image: goods.image, stock: goods }]) || []);
    });
    return { lines, total: euros(lines.reduce((sum, line) => sum + line.amount, 0)), cartPage: "/basket", checkoutPage: "/basket" };
  },
  add: async (productID, quantity, choice) => {
    const answer = await fetch("/office/api/public/tools/readStock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arguments: { search: "", productIDs: [productID] } }) });
    const [goods] = (await answer.json()).products;
    if (!goods?.inStock) {
      throw new Error("This product is out of stock.");
    }
    if (goods.choices.length > 0 && !goods.choices.includes(choice)) {
      throw new Error(`Ask which one they need: ${goods.choices.join(", ")}.`);
    }
    const held = Object.entries(read()).filter(([key]) => lineOf(key).productID === productID).reduce((sum, [, count]) => sum + count, 0);
    const left = Number(/\d+/.exec(goods.availability)?.[0] ?? Infinity);
    if (held + quantity > left) {
      throw new Error(`Only ${left} in stock, and ${held} in the basket already.`);
    }
    const known = Object.keys(read()).find((key) => lineOf(key).productID === productID);
    let key = `${productID}|${choice}`;
    if (goods.choices.length === 0) {
      key = known ?? `${productID}|`;
    }
    change(key, quantity);
  },
  set: async (key, quantity) => change(key, quantity - (read()[key] ?? 0)),
};
document.addEventListener("click", (event) => {
  const less = event.target.closest("[data-less]");
  const more = event.target.closest("[data-more]");
  if (less) {
    change(less.dataset.less, -1);
  }
  if (more) {
    change(more.dataset.more, 1);
  }
  const length = event.target.closest("[data-length]");
  if (length) {
    document.querySelectorAll("[data-length]").forEach((button) => button.setAttribute("aria-pressed", String(button === length)));
    document.querySelector("[data-view]").dataset.view = length.dataset.length;
    document.querySelector("[data-note]").textContent = length.dataset.text;
    document.querySelector("[data-link-out]").href = length.dataset.link;
  }
});
addEventListener("storage", (event) => {
  if (event.key === storageKey) {
    show();
  }
});
document.addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.target === order) {
    void placeOrder();
  }
  if (event.target.dataset.buy) {
    const mount = new FormData(event.target).get("mount");
    change(`${event.target.dataset.buy}|${mount}`, 1);
    event.target.querySelector("[data-said]").replaceChildren("Added. ", element("a", "See the basket", { href: "/basket" }));
  }
  if (event.target.dataset.restock) {
    void askRestock(event.target);
  }
});
show();
