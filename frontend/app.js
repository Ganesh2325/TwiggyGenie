// All dynamic content is written with textContent: nothing from the server or the model is parsed as HTML.
const $ = (s, root = document) => root.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const ALLERGENS = ["peanut", "tree_nut", "gluten", "dairy", "soy", "egg", "shellfish"];
const conversationId = crypto.randomUUID();
let me = null;
let signingUp = true;
let stream = null;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { "content-type": "application/json" } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || data.error);
  return data;
}

async function profileForm(values) {
  const fields = $("#profileFields").content.cloneNode(true);
  const city = $("[name=city]", fields);
  for (const c of await api("/api/cities")) city.append(el("option", { value: c, textContent: c }));
  for (const a of ALLERGENS) {
    const box = el("input", { type: "checkbox", name: "allergens", value: a, checked: values?.allergens.includes(a) });
    $("[data-allergens]", fields).append(el("label", { className: "inline" }, box, a.replace("_", " ")));
  }
  if (values) for (const k of ["name", "address", "city", "diet", "budget", "lat", "lng"]) $(`[name=${k}]`, fields).value = values[k] ?? "";
  const locate = $("[data-locate]", fields);
  locate.onclick = () => navigator.geolocation?.getCurrentPosition((p) => {
    const form = locate.closest("form");
    form.lat.value = p.coords.latitude;
    form.lng.value = p.coords.longitude;
    locate.textContent = "Location saved";
  }, () => (locate.textContent = "Location unavailable, using city centre"));
  return fields;
}

function readProfile(form) {
  const data = Object.fromEntries(new FormData(form));
  data.allergens = new FormData(form).getAll("allergens");
  data.budget = data.budget ? Number(data.budget) : null;
  return data;
}

async function showAuth() {
  $("#app").hidden = $("#nav").hidden = true;
  $("#auth").hidden = false;
  $("#authTitle").textContent = signingUp ? "Create your account" : "Log in";
  $("#authSubmit").textContent = signingUp ? "Sign up" : "Log in";
  $("#authToggle").textContent = signingUp ? "I already have an account" : "Create an account";
  $("#signupFields").replaceChildren(...(signingUp ? [await profileForm()] : []));
  $("#authError").textContent = "";
}

$("#authToggle").onclick = () => { signingUp = !signingUp; showAuth(); };
$("#authForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api(`/api/auth/${signingUp ? "signup" : "login"}`, { method: "POST", body: readProfile(e.target) });
    await start();
  } catch (error) {
    $("#authError").textContent = error.message;
  }
};

async function start() {
  try {
    me = await api("/api/me");
  } catch {
    return showAuth();
  }
  $("#auth").hidden = true;
  $("#app").hidden = $("#nav").hidden = false;
  addMessage("bot", `Hi ${me.name}! Tell me what you feel like eating.`);
  await Promise.all([refreshCart(), refreshOrders(), showSuggestions()]);
  stream?.close();
  stream = new EventSource("/api/orders/stream");
  stream.addEventListener("status", (e) => {
    const order = JSON.parse(e.data);
    addMessage("event", `Order from ${order.restaurant.name}: ${order.status.replaceAll("_", " ")}`);
    refreshOrders();
  });
}

function addMessage(kind, text) {
  const node = el("div", { className: `msg ${kind}`, textContent: text });
  $("#messages").append(node);
  node.scrollIntoView({ block: "end" });
  return node;
}

async function showSuggestions() {
  const { meal, picks } = await api("/api/suggestions");
  const prompts = [
    `What's good for ${meal}?`,
    ...picks.slice(0, 2).map((p) => `${p.name} from ${p.restaurant}`),
    "My usual",
  ];
  prompts[0] = `Recommend ${meal.replace(/^(an?|something) /, "")}`;
  $("#chips").replaceChildren(...prompts.map((p) => el("button", { className: "ghost small", textContent: p, onclick: () => send(p) })));
}

async function send(message) {
  addMessage("user", message);
  let bubble = null;
  let reply = "";
  const traces = new Map();
  const handle = (event, data) => {
    if (event === "text") {
      bubble ??= addMessage("bot", "");
      reply += data.text;
      bubble.textContent = reply.trimStart();
      bubble.scrollIntoView({ block: "end" });
    } else if (event === "tool_call") {
      const summary = el("summary", { textContent: `⏳ ${data.name}` });
      const node = el("details", { className: "trace" }, summary, el("pre", { textContent: JSON.stringify(data.args, null, 2) }));
      traces.set(data.id, node);
      $("#messages").append(node);
      bubble = null; // text after a tool call starts a new bubble below the trace
      reply = "";
    } else if (event === "tool_result") {
      const node = traces.get(data.id);
      $("summary", node).textContent = `${data.ok ? "✓" : "✗"} ${data.name}: ${data.summary} (${data.ms} ms)`;
      node.append(el("pre", { textContent: JSON.stringify(data.data, null, 2).slice(0, 4000) }));
      if (data.ok && ["add_to_cart", "view_cart"].includes(data.name)) renderCart(data.data);
    } else if (event === "preview") {
      addPreviewButtons(data);
    } else if (event === "order") {
      refreshOrders();
      refreshCart();
    } else if (event === "error") {
      addMessage("bot", data.message);
    }
  };

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, conversation_id: conversationId }),
    });
    if (!res.ok) throw new Error((await res.json()).message);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop();
      for (const block of blocks) {
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (event && data) handle(event, JSON.parse(data));
      }
    }
    if ($("#speak").checked && reply && "speechSynthesis" in window) {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(reply.replaceAll("₹", "rupees ")));
    }
  } catch (error) {
    addMessage("bot", error.message);
  }
}

function addPreviewButtons(preview) {
  const bar = el("div", { className: "chips" });
  for (const [label, text] of [[`Yes, order ₹${preview.total}`, "yes"], ["No", "no"]])
    bar.append(el("button", { textContent: label, className: text === "no" ? "ghost" : "", onclick: () => { bar.remove(); send(text); } }));
  setTimeout(() => { $("#messages").append(bar); bar.scrollIntoView({ block: "end" }); });
}

$("#chatForm").onsubmit = (e) => {
  e.preventDefault();
  const input = $("#chatInput");
  const message = input.value.trim();
  input.value = "";
  if (message) send(message);
};

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!Recognition) $("#micBtn").hidden = true;
$("#micBtn").onclick = () => {
  const recognition = new Recognition();
  recognition.lang = "en-IN"; // handles Indian English and most Hinglish
  recognition.onresult = (e) => {
    const spoken = e.results[0][0].transcript;
    $("#speak").checked = true;
    send(spoken);
  };
  recognition.onerror = () => addMessage("event", "I could not hear that. Check the microphone permission.");
  recognition.start();
  addMessage("event", "Listening…");
};

async function changeQuantity(dishId, quantity) {
  try {
    renderCart(await api("/api/cart/items", { method: "POST", body: { dish_id: dishId, quantity, mode: "set" } }));
  } catch (error) {
    addMessage("event", error.message);
  }
}

function renderCart(cart) {
  const box = $("#cart");
  if (!cart.items.length) return box.replaceChildren(el("p", { className: "muted", textContent: "Empty." }));
  const rows = cart.items.map((i) => el("div", { className: "row" },
    el("div", {},
      el("div", { textContent: i.name }),
      el("div", { className: "muted", textContent: `₹${i.line_total}${i.added_by ? ` · added by ${i.added_by}` : ""}` })),
    el("div", {},
      el("button", { className: "ghost small", textContent: "−", ariaLabel: "Decrease", onclick: () => changeQuantity(i.dish_id, i.quantity - 1) }),
      ` ${i.quantity} `,
      el("button", { className: "ghost small", textContent: "+", ariaLabel: "Increase", onclick: () => changeQuantity(i.dish_id, i.quantity + 1) }))));
  box.replaceChildren(
    el("div", { textContent: cart.restaurant.name }),
    ...rows,
    el("p", {}, el("strong", { textContent: `Total ₹${cart.total}` }), ` · about ${cart.eta_minutes} min`),
    ...cart.warnings.map((w) => el("p", { className: "error", textContent: w })),
    el("button", { className: "ghost", textContent: "Invite friends to add items", onclick: shareCart }));
}
const refreshCart = async () => renderCart(await api("/api/cart"));

async function refreshOrders() {
  const orders = await api("/api/orders");
  $("#orders").replaceChildren(...(orders.length ? orders.slice(0, 4).map((o) => el("div", { className: "row" },
    el("div", {},
      el("div", { textContent: `${o.restaurant.name} · ₹${o.total}` }),
      el("div", { className: "status", textContent: o.status.replaceAll("_", " ") })),
    ...(o.can_cancel ? [el("button", { className: "ghost small", textContent: "Cancel", onclick: async () => {
      await api(`/api/orders/${o.order_id}/cancel`, { method: "POST", body: {} }).catch((e) => addMessage("event", e.message));
      refreshOrders();
    } })] : []))) : [el("p", { className: "muted", textContent: "No orders yet." })]));
}

function openDialog(...children) {
  $("#dialogBody").replaceChildren(...children);
  $("#dialog").showModal();
}
$("#dialogClose").onclick = () => $("#dialog").close();

async function shareCart() {
  const { code } = await api("/api/group", { method: "POST", body: {} });
  const url = `${location.origin}/g/${code}`;
  openDialog(
    el("h2", { textContent: "Group order" }),
    el("p", { textContent: "Friends can add dishes for one hour. Only you can place the order." }),
    el("pre", { className: "code", textContent: url }),
    el("button", { textContent: "Refresh my cart", onclick: () => { refreshCart(); $("#dialog").close(); } }));
}

$("#mcpBtn").onclick = async () => {
  const { token } = await api("/api/me/token", { method: "POST", body: {} });
  const url = `${location.origin}/mcp`;
  openDialog(
    el("h2", { textContent: "Connect an AI assistant" }),
    el("p", { textContent: "Add this MCP server to Cursor, MCP Inspector or any client with Streamable HTTP. The token is shown once." }),
    el("pre", { className: "code", textContent: JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2) }));
};

$("#profileBtn").onclick = async () => {
  const error = el("p", { className: "error" });
  const form = el("form", {}, await profileForm(me), el("button", { textContent: "Save" }), error);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      me = await api("/api/me", { method: "PUT", body: readProfile(form) });
      $("#dialog").close();
      refreshCart();
      showSuggestions();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  openDialog(el("h2", { textContent: "Profile" }), form);
};

$("#logoutBtn").onclick = async () => {
  await api("/api/auth/logout", { method: "POST", body: {} });
  stream?.close();
  location.reload();
};

start();
