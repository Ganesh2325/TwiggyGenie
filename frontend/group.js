const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const code = location.pathname.split("/").pop();
let guest = null;

async function call(path, body) {
  const res = await fetch(`/api/group/${code}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message);
  return data;
}

function render(view) {
  $("#menu").replaceChildren(
    el("h2", { textContent: `${view.host}'s order from ${view.restaurant.name}` }),
    el("p", { className: "muted", textContent: `In the cart: ${view.cart.map((i) => `${i.quantity} × ${i.name} (${i.added_by})`).join(", ")} · ₹${view.total}` }),
    ...view.dishes.map((d) => el("div", { className: "row" },
      el("span", { textContent: `${d.name} · ₹${d.price}` }),
      el("button", { className: "small", textContent: "Add", onclick: () => run(() => call("/items", { ...guest, dish_id: d.id, quantity: 1 })) }))));
}

async function run(action) {
  try {
    $("#error").textContent = "";
    render(await action());
  } catch (error) {
    $("#error").textContent = error.message;
  }
}

$("#you").onsubmit = (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  guest = { ...data, allergens: data.allergens.split(",").map((a) => a.trim()).filter(Boolean) };
  run(() => call("", guest));
};
