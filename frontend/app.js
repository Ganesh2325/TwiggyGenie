// All dynamic content is written with textContent: nothing from the server or the model is parsed as HTML.
const $ = (s, root = document) => root.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const ALLERGENS = ["peanut", "tree_nut", "gluten", "dairy", "soy", "egg", "shellfish"];
const ORDER_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const STEP_LABELS = ["Placed", "Accepted", "Preparing", "On the way", "Delivered"];
const CRAVINGS = [
  { label: "All", cuisine: "", fastOnly: false },
  { label: "Under 30 min", cuisine: "", fastOnly: true },
  { label: "Biryani", cuisine: "Biryani", fastOnly: false },
  { label: "South Indian", cuisine: "South Indian", fastOnly: false },
  { label: "Chinese", cuisine: "Chinese", fastOnly: false },
  { label: "North Indian", cuisine: "North Indian", fastOnly: false },
  { label: "Desserts", cuisine: "Desserts", fastOnly: false },
];
const DIET_LABELS = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
let conversationId = null;
let chats = [];
let activeView = "discover";
let selectedCuisine = "";
let fastOnly = false;
let searchQuery = "";
let cachedRestaurants = [];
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

async function profileForm(values, includeName = false) {
  const fields = $("#profileFields").content.cloneNode(true);
  if (includeName) {
    const nameLabel = el("label", { className: "span-2" }, "Name ", el("input", { name: "name", maxLength: 60, required: true }));
    $(".profile-grid", fields).prepend(nameLabel);
  }
  const city = $("[name=city]", fields);
  for (const c of await api("/api/cities")) city.append(el("option", { value: c, textContent: c }));
  for (const a of ALLERGENS) {
    const box = el("input", { type: "checkbox", name: "allergens", value: a, checked: values?.allergens.includes(a) });
    $("[data-allergens]", fields).append(el("label", { className: "inline" }, box, a.replace("_", " ")));
  }
  if (values) for (const k of ["name", "address", "city", "diet", "budget", "lat", "lng"]) {
    const input = $(`[name=${k}]`, fields);
    if (input) input.value = values[k] ?? "";
  }
  return fields;
}

function sanitizeClientText(value, maxLen) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function readProfile(form) {
  const data = Object.fromEntries(new FormData(form));
  if (data.email !== undefined) data.email = sanitizeClientText(data.email, 120).toLowerCase();
  if (data.name !== undefined) data.name = sanitizeClientText(data.name, 60);
  if (data.address !== undefined) data.address = sanitizeClientText(data.address, 200);
  data.allergens = new FormData(form).getAll("allergens");
  data.budget = data.budget ? Number(data.budget) : null;
  return data;
}

function validateAuthInputs(data, isSignup) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email || "")) {
    throw new Error("Please enter a valid email address.");
  }
  if (typeof data.password !== "string" || data.password.length < 8 || data.password.length > 200) {
    throw new Error("Password must be 8 to 200 characters.");
  }
  if (isSignup) {
    if (!data.name) throw new Error("Please enter your name.");
    if (!data.address) throw new Error("Please enter your delivery address.");
    if (data.budget !== null && (!(data.budget > 0 && data.budget <= 100000))) {
      throw new Error("Budget must be between ₹1 and ₹100,000.");
    }
  }
}

function renderProfileKPIs() {
  if (!me) return;
  $("#kpiCity").textContent = me.city;
  $("#kpiAddress").textContent = me.address;
  $("#kpiDiet").textContent = DIET_LABELS[me.diet] || me.diet;
  $("#kpiAllergens").textContent = me.allergens?.length
    ? `Blocking: ${me.allergens.map((a) => a.replace("_", " ")).join(", ")}`
    : "No allergen filters";
  $("#kpiBudget").textContent = me.budget ? `₹${me.budget} / order` : "No cap set";
  $("#profileBtn").textContent = `${me.city} · ${DIET_LABELS[me.diet] || me.diet}`;
}

function setPasswordVisible(visible) {
  $("#authPassword").type = visible ? "text" : "password";
  $("#togglePassword").classList.toggle("is-visible", visible);
  $("#togglePassword").title = visible ? "Hide password" : "Show password";
  $("#togglePassword").setAttribute("aria-label", visible ? "Hide password" : "Show password");
}

$("#togglePassword").onclick = (e) => {
  e.preventDefault();
  setPasswordVisible($("#authPassword").type === "password");
  $("#authPassword").focus();
};

async function showAuth(notice = "") {
  setPasswordVisible(false);
  closeCartDrawer();
  document.body.classList.remove("genie-mode");
  $("#app").hidden = $("#nav").hidden = $("#kpiStrip").hidden = $("#storefront").hidden = $("#ordersView").hidden = true;
  $("#auth").hidden = false;
  $("#auth").classList.toggle("signin-mode", !signingUp);
  $("#authNameWrap").hidden = !signingUp;
  $("#authName").required = signingUp;
  $("#authTitle").textContent = signingUp ? "Create your account" : "Sign in to Twiggy Genie";
  $("#authSubtitle").textContent = notice || (signingUp
    ? "Fill in your profile and preferences to create an account."
    : "Enter your email and password to access your dashboard.");
  $("#authSubmit").textContent = signingUp ? "Sign Up" : "Sign In";
  $("#authToggle").textContent = signingUp
    ? "Already have an account? Sign In"
    : "Create a new account";
  $("#authPassword").autocomplete = signingUp ? "new-password" : "current-password";
  $("#signupFields").replaceChildren(...(signingUp ? [await profileForm()] : []));
  $("#authError").textContent = "";
}

$("#authToggle").onclick = () => {
  signingUp = !signingUp;
  $("#authForm").reset();
  setPasswordVisible(false);
  showAuth();
};

$("#authForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#authError").textContent = "";
  try {
    const payload = readProfile(e.target);
    validateAuthInputs(payload, signingUp);
    $("#authEmail").value = payload.email;
    if (signingUp) {
      await api("/api/auth/signup", { method: "POST", body: payload });
      await api("/api/auth/logout", { method: "POST", body: {} });
      signingUp = false;
      $("#authPassword").value = "";
      await showAuth("Account created! Please sign in to open your dashboard.");
      return;
    }
    await api("/api/auth/login", { method: "POST", body: payload });
    await start();
  } catch (error) {
    $("#authError").textContent = error.message;
  }
};

function switchView(view) {
  activeView = view;
  document.body.classList.toggle("genie-mode", view === "genie");
  $("#storefront").hidden = view !== "discover";
  $("#app").hidden = view !== "genie";
  $("#ordersView").hidden = view !== "orders";
  $("#navDiscover").classList.toggle("active", view === "discover");
  $("#navGenie").classList.toggle("active", view === "genie");
  $("#ordersBtn").classList.toggle("active", view === "orders");
}

function openCartDrawer() {
  $("#cartBackdrop").hidden = false;
  $("#cartDrawer").hidden = false;
}

function closeCartDrawer() {
  $("#cartBackdrop").hidden = true;
  $("#cartDrawer").hidden = true;
}

$("#navDiscover").onclick = () => switchView("discover");
$("#navGenie").onclick = () => switchView("genie");
$("#ordersBtn").onclick = () => switchView("orders");
$("#cartBtn").onclick = () => openCartDrawer();
$("#cartClose").onclick = () => closeCartDrawer();
$("#cartBackdrop").onclick = () => closeCartDrawer();

async function start() {
  try {
    me = await api("/api/me");
  } catch {
    signingUp = true;
    return showAuth();
  }
  $("#auth").hidden = true;
  $("#nav").hidden = $("#kpiStrip").hidden = false;
  renderProfileKPIs();
  renderCravingBar();
  switchView("discover");
  await Promise.all([loadStorefront(), loadChats(), refreshCart(), refreshOrders(), showSuggestions()]);
  stream?.close();
  stream = new EventSource("/api/orders/stream");
  stream.addEventListener("status", (e) => {
    const order = JSON.parse(e.data);
    addMessage("event", `Order from ${formatRestaurantName(order.restaurant.name)}: ${order.status.replaceAll("_", " ")}`);
    refreshOrders();
  });
}

function formatRestaurantName(name, city = me?.city) {
  if (!name) return "";
  const clean = String(name).replace(/\s+\d+$/, "");
  return city ? `${clean} (${city})` : clean;
}

function formatBotText(text) {
  const city = me?.city;
  if (!city) return text;
  return text.replace(
    /(\b(?:from|at)\s+)([A-Z][A-Za-z'&]+(?:\s+[A-Z][A-Za-z'&]+){0,3})\s+\d{1,3}\b/g,
    (_, prefix, name) => `${prefix}${name} (${city})`,
  );
}

function addMessage(kind, text, msgId = null) {
  const display = kind === "bot" ? formatBotText(text) : text;
  const node = el("div", { className: `msg ${kind}`, textContent: display });
  if (kind === "user") {
    const editBtn = el("button", {
      type: "button",
      className: "msg-edit-btn",
      textContent: "✎",
      title: "Edit message",
      onclick: () => startEditMessage(wrap, node, text),
    });
    const wrap = el("div", { className: "msg-wrap user" }, editBtn, node);
    if (msgId) wrap.dataset.msgId = msgId;
    $("#messages").append(wrap);
    wrap.scrollIntoView({ block: "end" });
    return wrap;
  }
  $("#messages").append(node);
  node.scrollIntoView({ block: "end" });
  return node;
}

function startEditMessage(wrap, bubble, currentText) {
  const msgId = wrap.dataset.msgId;
  if (!msgId || !conversationId) return;
  const input = el("input", { value: currentText, maxLength: 1000 });
  const form = el("form", { className: "msg-edit-form" },
    input,
    el("div", { className: "msg-edit-actions" },
      el("button", { type: "button", className: "ghost small", textContent: "Cancel", onclick: () => form.replaceWith(wrap) }),
      el("button", { type: "submit", className: "small", textContent: "Save & Resend" })));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const updated = input.value.trim();
    if (!updated) return;
    await api(`/api/chats/${conversationId}/messages/${msgId}`, { method: "PATCH", body: { content: updated } });
    // Remove this message and all subsequent messages from the chat view, then resend
    while (form.nextSibling) form.nextSibling.remove();
    form.remove();
    await send(updated);
  };
  wrap.replaceWith(form);
  input.focus();
}

function renderChatList() {
  $("#chatList").replaceChildren(...chats.map((c) => {
    const item = el("div", {
      className: `chat-item${c.id === conversationId ? " active" : ""}`,
      onclick: () => openChat(c.id),
    },
    el("span", { className: "chat-item-title", textContent: c.title }),
    el("div", { className: "chat-item-actions" },
      el("button", {
        type: "button",
        className: "chat-act",
        textContent: "✎",
        title: "Rename chat",
        onclick: (e) => { e.stopPropagation(); renameChatDialog(c); },
      }),
      el("button", {
        type: "button",
        className: "chat-act del",
        textContent: "🗑",
        title: "Delete chat",
        onclick: (e) => { e.stopPropagation(); deleteChatItem(c); },
      })));
    return item;
  }));
}

async function loadChats(preserveId = false) {
  chats = await api("/api/chats");
  if (!chats.length) {
    chats = [await api("/api/chats", { method: "POST", body: { title: "New chat" } })];
  }
  if (!preserveId || !chats.some((c) => c.id === conversationId)) {
    await openChat(chats[0].id);
  } else {
    renderChatList();
  }
}

async function openChat(chatId) {
  conversationId = chatId;
  renderChatList();
  const msgs = await api(`/api/chats/${chatId}/messages`);
  $("#messages").replaceChildren();
  if (!msgs.length) {
    addMessage("bot", `Welcome ${me.name}! Set up for ${DIET_LABELS[me.diet] || me.diet} in ${me.city}${me.budget ? ` (budget ₹${me.budget})` : ""}. What would you like to order?`);
  } else {
    for (const m of msgs) addMessage(m.role === "user" ? "user" : "bot", m.content, m.id);
  }
}

async function createNewChat() {
  const created = await api("/api/chats", { method: "POST", body: { title: "New chat" } });
  chats.unshift(created);
  await openChat(created.id);
}

function renameChatDialog(chat) {
  const input = el("input", { value: chat.title, maxLength: 80, required: true });
  const error = el("p", { className: "error" });
  const actions = el("div", { className: "dialog-actions" },
    el("button", { type: "submit", textContent: "Save" }),
    el("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => $("#dialog").close() }));
  const form = el("form", {}, el("label", {}, "Chat title ", input), actions, error);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const updated = await api(`/api/chats/${chat.id}`, { method: "PATCH", body: { title: input.value.trim() } });
      chat.title = updated.title;
      renderChatList();
      $("#dialog").close();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  openDialog(el("h2", { textContent: "Rename chat" }), form);
  input.select();
}

async function deleteChatItem(chat) {
  await api(`/api/chats/${chat.id}`, { method: "DELETE" });
  chats = chats.filter((c) => c.id !== chat.id);
  if (!chats.length) {
    chats = [await api("/api/chats", { method: "POST", body: { title: "New chat" } })];
  }
  if (conversationId === chat.id) {
    await openChat(chats[0].id);
  } else {
    renderChatList();
  }
}

$("#newChatBtn").onclick = () => createNewChat();

async function showSuggestions() {
  const { meal, picks } = await api("/api/suggestions");
  const prompts = [
    { label: `Recommend ${meal.replace(/^(an?|something) /, "")}`, sendText: `Recommend ${meal.replace(/^(an?|something) /, "")}` },
    ...picks.slice(0, 2).map((p) => ({
      label: `${p.name} from ${formatRestaurantName(p.restaurant)}`,
      sendText: `${p.name} from ${p.restaurant}`,
    })),
    { label: "Under ₹300, no peanuts", sendText: "Under ₹300, no peanuts" },
    { label: "My usual", sendText: "My usual" },
  ];
  $("#chips").replaceChildren(...prompts.map((p) => el("button", { className: "ghost small", textContent: p.label, onclick: () => send(p.sendText) })));
}

const TOOL_STATUS_LABELS = {
  search_restaurants: "Searching restaurants…",
  get_menu: "Checking restaurant menu…",
  add_to_cart: "Adding to your cart…",
  view_cart: "Checking your cart…",
  preview_order: "Preparing order summary…",
  place_order: "Placing your order…",
  track_order: "Checking order status…",
  cancel_order: "Cancelling order…",
};

async function send(message) {
  const userWrap = addMessage("user", message);
  const loaderLabel = el("span", { textContent: "Thinking…" });
  const loader = el("div", { className: "msg bot loading" },
    el("div", { className: "typing-dots" }, el("span"), el("span"), el("span")),
    loaderLabel);
  $("#messages").append(loader);
  loader.scrollIntoView({ block: "end" });

  let bubble = null;
  let reply = "";
  const clearLoader = () => { if (loader.isConnected) loader.remove(); };
  const handle = (event, data) => {
    if (event === "user_msg" && data?.id) {
      userWrap.dataset.msgId = data.id;
    } else if (event === "text") {
      clearLoader();
      bubble ??= addMessage("bot", "");
      reply += data.text;
      bubble.textContent = formatBotText(reply.trimStart());
      bubble.scrollIntoView({ block: "end" });
    } else if (event === "tool_call") {
      loaderLabel.textContent = TOOL_STATUS_LABELS[data.name] || "Working on your request…";
      loader.scrollIntoView({ block: "end" });
    } else if (event === "tool_result") {
      if (data.ok && ["add_to_cart", "view_cart"].includes(data.name)) renderCart(data.data);
    } else if (event === "preview") {
      clearLoader();
      addPreviewButtons(data);
    } else if (event === "order") {
      refreshOrders();
      refreshCart();
    } else if (event === "error") {
      clearLoader();
      addMessage("bot", data.message);
    } else if (event === "done") {
      loadChats(true);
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
    clearLoader();
    if ($("#speak").checked && reply && "speechSynthesis" in window) {
      speechSynthesis.cancel();
      speechSynthesis.speak(new SpeechSynthesisUtterance(reply.replaceAll("₹", "rupees ")));
    }
  } catch (error) {
    clearLoader();
    addMessage("bot", error.message);
  }
}

function addPreviewButtons(preview) {
  const bar = el("div", { className: "chips" });
  for (const [label, text] of [[`Confirm & Order ₹${preview.total}`, "yes"], ["Cancel", "no"]])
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
let activeRecognition = null;
$("#micBtn").onclick = () => {
  if (activeRecognition) {
    activeRecognition.stop();
    return;
  }
  const recognition = new Recognition();
  recognition.lang = "en-IN";
  recognition.continuous = true;
  recognition.interimResults = true;
  activeRecognition = recognition;
  let silenceTimer = null;
  const stopListening = () => {
    clearTimeout(silenceTimer);
    if (activeRecognition === recognition) recognition.stop();
  };
  $("#micBtn").classList.add("listening");
  $("#micBtn").title = "Stop listening";
  recognition.onresult = (e) => {
    const transcript = Array.from(e.results)
      .map((r) => r[0].transcript)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    $("#chatInput").value = transcript;
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(stopListening, 1600);
  };
  recognition.onspeechend = stopListening;
  recognition.onerror = () => {
    clearTimeout(silenceTimer);
    addMessage("event", "I could not hear that. Check the microphone permission.");
  };
  recognition.onend = () => {
    clearTimeout(silenceTimer);
    activeRecognition = null;
    $("#micBtn").classList.remove("listening");
    $("#micBtn").title = "Voice input";
    $("#chatInput").focus();
  };
  recognition.start();
};

async function changeQuantity(dishId, quantity) {
  try {
    renderCart(await api("/api/cart/items", { method: "POST", body: { dish_id: dishId, quantity, mode: "set" } }));
  } catch (error) {
    addMessage("event", error.message);
  }
}

function buildCravingPills() {
  const cuisines = [...new Set(cachedRestaurants.map((r) => r.cuisine))];
  return [
    { label: "All", cuisine: "", fastOnly: false },
    { label: "Under 30 min", cuisine: "", fastOnly: true },
    ...cuisines.map((c) => ({ label: c, cuisine: c, fastOnly: false })),
  ];
}

function renderCravingBar() {
  const pills = buildCravingPills();
  $("#cravingBar").replaceChildren(...pills.map((c) => el("button", {
    type: "button",
    className: `craving-pill${selectedCuisine === c.cuisine && fastOnly === c.fastOnly ? " active" : ""}`,
    textContent: c.label,
    onclick: () => {
      selectedCuisine = c.cuisine;
      fastOnly = c.fastOnly;
      renderCravingBar();
      loadStorefront(fastOnly ? 30 : null);
    },
  })));
  $("#chatCravings").replaceChildren(...pills.map((c) => el("button", {
    type: "button",
    className: "craving-pill",
    textContent: c.label,
    onclick: () => {
      const prompt = c.fastOnly
        ? "Recommend food arriving under 30 minutes"
        : c.cuisine
          ? `Recommend ${c.cuisine} food`
          : "Recommend popular food near me";
      send(prompt);
    },
  })));
}

$("#restSearch").oninput = (e) => {
  searchQuery = e.target.value.trim().toLowerCase();
  renderStorefrontGrid();
};

async function loadStorefront(maxEta = null) {
  $("#storefrontSub").textContent = `Open in ${me.city} · Filtered for ${DIET_LABELS[me.diet] || me.diet}${me.allergens?.length ? ` · No ${me.allergens.join(", ")}` : ""}`;
  const qs = maxEta ? `?limit=100&max_eta_minutes=${maxEta}` : "?limit=100";
  const { restaurants } = await api(`/api/restaurants${qs}`);
  if (!maxEta) {
    cachedRestaurants = restaurants;
    renderCravingBar();
  }
  renderStorefrontGrid(restaurants);
}

function renderStorefrontGrid(source = cachedRestaurants) {
  const box = $("#storefrontGrid");
  const filtered = source.filter((r) => {
    if (selectedCuisine && r.cuisine !== selectedCuisine) return false;
    if (searchQuery && !`${r.name} ${r.cuisine}`.toLowerCase().includes(searchQuery)) return false;
    return true;
  });
  if (!filtered.length) {
    return box.replaceChildren(el("p", {
      className: "muted",
      textContent: `No matching restaurants open in ${me.city} for your active dietary/allergen filters. Adjust Preferences or ask Genie AI!`,
    }));
  }
  box.replaceChildren(...filtered.map((r) => {
    const eta = r.dishes?.[0]?.eta_minutes ?? 30;
    return el("div", {
      className: "sf-card",
      onclick: () => openRestaurantMenuModal(r.id),
    },
    el("div", { className: "sf-cover" },
      el("div", { className: "sf-cover-top" },
        el("span", { className: "sf-tag", textContent: r.cuisine }),
        el("span", { className: "rating-pill", textContent: `★ ${Number(r.rating).toFixed(1)}` })),
      el("div", { className: "sf-cover-bottom" },
        el("span", { className: "sf-eta", textContent: `${eta} min` }),
        el("span", { className: "free-tag", textContent: "FREE DELIVERY" }))),
    el("div", { className: "sf-body" },
      el("div", { className: "sf-title", textContent: formatRestaurantName(r.name) }),
      el("div", { className: "sf-sub" },
        el("span", { textContent: `${r.matching_dishes} safe dishes` }),
        el("span", { textContent: "View Menu →" }))));
  }));
}

async function openRestaurantMenuModal(restaurantId) {
  const { restaurant, dishes } = await api(`/api/restaurants/${restaurantId}/menu`);
  const list = el("div", { className: "menu-modal-list" }, ...(dishes.length ? dishes.map((d) => {
    const btn = el("button", {
      type: "button",
      className: "add-pill",
      textContent: "+ ADD",
      onclick: async () => {
        try {
          renderCart(await api("/api/cart/items", { method: "POST", body: { dish_id: d.id, quantity: 1 } }));
          btn.textContent = "✓ Added";
          setTimeout(() => (btn.textContent = "+ ADD"), 1100);
        } catch (err) {
          addMessage("event", err.message);
        }
      },
    });
    return el("div", { className: "dish-card" },
      el("div", { className: "dish-info" },
        el("div", { className: "dish-title-row" },
          el("span", { className: `veg-mark${d.veg_type === "veg" ? "" : " nonveg"}`, title: d.veg_type }),
          el("span", { textContent: d.name })),
        el("div", { className: "muted", textContent: `₹${d.price} · ${d.prep_minutes} min prep${d.spice_level >= 3 ? " · 🌶 Spicy" : ""}` })),
      btn);
  }) : [el("p", { className: "muted", textContent: "No dishes match your dietary/allergen filters here." })]));
  openDialog(
    el("h2", { textContent: formatRestaurantName(restaurant.name) }),
    el("p", { className: "muted", textContent: `${restaurant.cuisine} · ★ ${Number(restaurant.rating).toFixed(1)} · Safe for ${DIET_LABELS[me.diet] || me.diet}` }),
    list,
    el("div", { className: "dialog-actions" },
      el("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => $("#dialog").close() })));
}

async function startCheckoutFlow() {
  try {
    const preview = await api("/api/orders/preview", { method: "POST", body: {} });
    const confirmBtn = el("button", {
      type: "button",
      className: "checkout-btn",
      textContent: `Confirm & Pay ₹${preview.total}`,
      onclick: async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Placing order…";
        try {
          const placed = await api("/api/orders", { method: "POST", body: { confirmation_id: preview.confirmation_id } });
          if (placed.needs_second_confirmation) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = `Confirm High-Value Order ₹${preview.total}`;
            confirmBtn.onclick = async () => {
              await api("/api/orders", { method: "POST", body: { confirmation_id: placed.confirmation_id } });
              $("#dialog").close();
              closeCartDrawer();
              await Promise.all([refreshCart(), refreshOrders()]);
              switchView("orders");
            };
            return;
          }
          $("#dialog").close();
          closeCartDrawer();
          await Promise.all([refreshCart(), refreshOrders()]);
          switchView("orders");
        } catch (err) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = `Confirm & Pay ₹${preview.total}`;
          addMessage("event", err.message);
        }
      },
    });
    openDialog(
      el("h2", { textContent: `Checkout · ${formatRestaurantName(preview.restaurant.name)}` }),
      el("p", { className: "muted", textContent: `Delivering to ${preview.address} · ETA ~${preview.eta_minutes} min` }),
      el("div", { className: "bill-box" },
        ...preview.items.map((i) => el("div", { className: "bill-row" }, el("span", { textContent: `${i.quantity} × ${i.name}` }), el("span", { textContent: `₹${i.line_total}` }))),
        el("div", { className: "bill-row total" }, el("span", { textContent: "To Pay" }), el("span", { textContent: `₹${preview.total}` }))),
      ...(preview.warnings?.map((w) => el("p", { className: "error", textContent: w })) || []),
      el("div", { className: "dialog-actions" },
        confirmBtn,
        el("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: () => $("#dialog").close() })));
  } catch (err) {
    addMessage("event", err.message);
  }
}

function renderCart(cart) {
  const count = cart.items.reduce((sum, i) => sum + i.quantity, 0);
  $("#kpiCart").textContent = `₹${cart.total || 0}`;
  $("#kpiCartSub").textContent = count ? `${count} item${count > 1 ? "s" : ""}` : "Empty";
  $("#cartBadge").hidden = count === 0;
  $("#cartBadge").textContent = String(count);
  const box = $("#cart");
  if (!cart.items.length) return box.replaceChildren(el("p", { className: "muted", textContent: "Your cart is empty. Pick a restaurant or ask Genie to add dishes." }));
  const rows = cart.items.map((i) => el("div", { className: "row" },
    el("div", {},
      el("div", { textContent: i.name }),
      el("div", { className: "muted", textContent: `₹${i.line_total}${i.added_by ? ` · added by ${i.added_by}` : ""}` })),
    el("div", { className: "qty-stepper" },
      el("button", { type: "button", textContent: "−", ariaLabel: "Decrease", onclick: () => changeQuantity(i.dish_id, i.quantity - 1) }),
      el("span", { textContent: String(i.quantity) }),
      el("button", { type: "button", textContent: "+", ariaLabel: "Increase", onclick: () => changeQuantity(i.dish_id, i.quantity + 1) }))));
  box.replaceChildren(
    el("div", { className: "rest-title", textContent: formatRestaurantName(cart.restaurant.name) }),
    el("div", { className: "bag-addr", textContent: `Delivering to ${me.address}, ${me.city}` }),
    ...rows,
    el("div", { className: "bill-box" },
      el("div", { className: "bill-row" }, el("span", { textContent: "Item Total" }), el("span", { textContent: `₹${cart.total}` })),
      el("div", { className: "bill-row" }, el("span", { textContent: `Delivery (~${cart.eta_minutes} min)` }), el("span", { className: "free-tag", textContent: "FREE" })),
      el("div", { className: "bill-row total" }, el("span", { textContent: "To Pay" }), el("span", { textContent: `₹${cart.total}` }))),
    ...cart.warnings.map((w) => el("p", { className: "error", textContent: w })),
    el("div", { className: "bag-actions" },
      el("button", { type: "button", className: "checkout-btn", textContent: `Place Order · ₹${cart.total} →`, onclick: startCheckoutFlow }),
      el("button", { type: "button", className: "ghost", textContent: "Invite friends to group order", onclick: shareCart })));
}
const refreshCart = async () => renderCart(await api("/api/cart"));

async function refreshOrders() {
  const orders = await api("/api/orders");
  const activeCount = orders.filter((o) => !["DELIVERED", "CANCELLED"].includes(o.status)).length;
  $("#kpiOrders").textContent = `${activeCount} active · ${orders.length} total`;
  $("#ordersBadge").hidden = activeCount === 0;
  $("#ordersBadge").textContent = String(activeCount);
  $("#orders").replaceChildren(...(orders.length ? orders.slice(0, 4).map((o) => {
    const idx = ORDER_STEPS.indexOf(o.status);
    const bar = el("div", { className: "steps" }, ...ORDER_STEPS.map((_, i) => el("div", { className: `step${i <= idx ? " done" : ""}` })));
    const labels = el("div", { className: "step-labels" }, ...STEP_LABELS.map((lbl, i) => el("span", { className: i <= idx ? "done" : "", textContent: lbl })));
    return el("div", { className: "order-card" },
      el("div", { className: "order-top" },
        el("div", {},
          el("div", { textContent: `${formatRestaurantName(o.restaurant.name)} · ₹${o.total}` }),
          el("div", { className: "status", textContent: o.status.replaceAll("_", " ") })),
        ...(o.can_cancel ? [el("button", { className: "ghost small", textContent: "Cancel", onclick: async () => {
          await api(`/api/orders/${o.order_id}/cancel`, { method: "POST", body: {} }).catch((e) => addMessage("event", e.message));
          refreshOrders();
        } })] : [])),
      bar,
      labels);
  }) : [el("p", { className: "muted", textContent: "No orders placed yet." })]));
}

function openDialog(...children) {
  $("#dialogBody").replaceChildren(...children);
  $("#dialog").showModal();
}

async function shareCart() {
  const { code } = await api("/api/group", { method: "POST", body: {} });
  const url = `${location.origin}/g/${code}`;
  const urlInput = el("input", { value: url, readOnly: true, "aria-label": "Group order link", onclick: () => urlInput.select() });
  const copyIconBtn = el("button", { type: "button", className: "copy-icon-btn", title: "Copy link", "aria-label": "Copy link" });
  copyIconBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
  const copyBtn = el("button", { type: "button", className: "ghost", textContent: "Copy link" });
  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      urlInput.select();
      document.execCommand("copy");
    }
    copyBtn.textContent = "Copied!";
    copyIconBtn.title = "Copied!";
    setTimeout(() => {
      copyBtn.textContent = "Copy link";
      copyIconBtn.title = "Copy link";
    }, 1500);
  };
  copyIconBtn.onclick = doCopy;
  copyBtn.onclick = doCopy;

  openDialog(
    el("h2", { textContent: "Group order" }),
    el("p", { className: "muted", textContent: "Friends can add dishes for one hour. Only you can place the order." }),
    el("div", { className: "copy-field" }, urlInput, copyIconBtn),
    el("div", { className: "dialog-actions" },
      el("button", { type: "button", textContent: "Refresh my cart", onclick: () => { refreshCart(); $("#dialog").close(); } }),
      copyBtn,
      el("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => $("#dialog").close() })));
}

$("#profileBtn").onclick = async () => {
  const error = el("p", { className: "error" });
  const actions = el("div", { className: "dialog-actions" },
    el("button", { type: "submit", textContent: "Save Preferences" }),
    el("button", { type: "button", className: "ghost", textContent: "Close", onclick: () => $("#dialog").close() }));
  const form = el("form", {}, await profileForm(me, true), actions, error);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      me = await api("/api/me", { method: "PUT", body: readProfile(form) });
      renderProfileKPIs();
      $("#dialog").close();
      loadStorefront();
      refreshCart();
      showSuggestions();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  openDialog(el("h2", { textContent: "Delivery & Dietary Preferences" }), form);
};

$("#logoutBtn").onclick = async () => {
  await api("/api/auth/logout", { method: "POST", body: {} });
  stream?.close();
  me = null;
  $("#authForm").reset();
  signingUp = true;
  await showAuth();
};

start();
