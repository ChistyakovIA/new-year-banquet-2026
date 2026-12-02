const format = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB",
  minimumFractionDigits: 0, maximumFractionDigits: 2 });
const money = cents => format.format(cents / 100);
const normalized = value => value.trim().toLocaleLowerCase("ru-RU").replaceAll("ё", "е");
const byId = id => document.getElementById(id);
const snackCategory = "Закуски";

export function canShowSnackShortcut(snapshot) {
  const person = snapshot.guests?.find(guest => guest.id === snapshot.member);
  return ["strong","other"].includes(person?.drink_group)
    || Boolean(snapshot.table_menu?.rows?.some(row => row.kind === "alcohol" &&
      (row.guest_ids?.includes(snapshot.member) || row.my_share_cents != null)));
}

function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text ?? "";
  return el;
}

function button(label, action) {
  const control = element("button", label);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
}

export function installExtraOrders({ session, refresh, loadCatalog }) {
  const form = byId("extra-order-form");
  const choices = byId("extra-order-choices");
  const catalog = byId("extra-order-catalog");
  const search = byId("extra-order-search");
  const categories = byId("extra-order-category");
  const catalogStatus = byId("extra-order-catalog-status");
  const name = byId("extra-order-name");
  const quantity = byId("extra-order-quantity");
  const price = byId("extra-order-price");
  const volume = byId("extra-order-volume");
  const status = byId("extra-order-status");
  const add = byId("extra-order-add");
  const snackShortcut = byId("extra-order-snack-shortcut");
  let groups;
  let selected;
  let pending;
  let busy = false;
  let loading;

  function setBusy(value) {
    busy = value;
    for (const field of [name, quantity, price, search, categories, add]) field.disabled = value;
  }

  function renderVolume() {
    volume.hidden = !selected?.volume;
    volume.textContent = selected?.volume ? "Объём порции · " + selected.volume + " мл" : "";
  }

  function renderChoices() {
    if (!groups || !session()) return;
    const query = normalized(search.value);
    choices.replaceChildren();
    const visible = categories.value ? groups.filter(group => group.category === categories.value) : groups;
    const matches = visible.flatMap(({ category, items }) => items.filter(([title]) =>
      normalized(title).includes(query)).map(([title, cost, , volume]) => ({ title, cost, volume, category })));
    catalogStatus.textContent = matches.length === 0 ? "Совпадений нет. Название можно ввести вручную." :
      !query && !categories.value ? "Выберите раздел, чтобы увидеть все его позиции." : "";
    const show = (limit = 18) => {
      choices.replaceChildren();
      for (const item of matches.slice(0, limit)) {
      const choose = button("", () => {
        if (busy) return;
        selected = item;
        name.value = item.title;
        price.value = item.cost;
        renderVolume();
        catalog.open = false;
        quantity.focus({ preventScroll: true });
      });
      choose.append(element("strong", item.title),
        element("small", item.category + (item.volume ? " · " + item.volume + " мл" : "") + " · " + money(item.cost * 100)));
      choices.append(choose);
      }
      if (matches.length > limit) choices.append(button("Показать ещё", () => show(limit + 18)));
    };
    show();
  }

  async function openCatalog() {
    if (!session()) return;
    if (groups) { renderChoices(); return; }
    if (loading) return loading;
    catalogStatus.textContent = "Загружаем каталог…";
    loading = (async () => {
      try {
        groups = await loadCatalog();
        categories.replaceChildren(new Option("Все разделы", ""),
          ...groups.map(group => new Option(group.category, group.category)));
        renderChoices();
      } catch {
        if (!session()) return;
        catalogStatus.textContent = "Каталог не загрузился. Название можно ввести вручную.";
        choices.replaceChildren(button("Повторить загрузку", openCatalog));
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  catalog.addEventListener("toggle", () => { if (catalog.open && session()) void openCatalog(); });
  snackShortcut.addEventListener("click", async () => {
    const current = session();
    if (!current || busy || snackShortcut.hidden) return;
    await openCatalog();
    if (session()?.user !== current.user || !groups?.some(group => group.category === snackCategory)) return;
    categories.value = snackCategory;
    search.value = "";
    catalog.open = true;
    renderChoices();
    categories.focus();
  });
  search.addEventListener("input", renderChoices);
  categories.addEventListener("change", renderChoices);
  name.addEventListener("input", () => {
    if (!selected || name.value.trim() === selected.title) return;
    if (Number(price.value) === selected.cost) price.value = "";
    selected = null;
    renderVolume();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    const current = session();
    if (!current || busy) return;
    const title = name.value.trim();
    if (!title) {
      status.textContent = "Укажите название блюда или напитка.";
      name.focus();
      return;
    }
    if (price.value === "" || !price.checkValidity()) {
      status.textContent = "Укажите фактическую цену за порцию.";
      price.focus();
      return;
    }
    const fields = {
      order_name: title,
      order_quantity: Number(quantity.value),
      order_price_cents: Math.round(Number(price.value) * 100),
      order_volume_ml: selected?.title === title ? selected.volume ?? null : null
    };
    const key = JSON.stringify(fields);
    if (pending?.key !== key) pending = { key, id: crypto.randomUUID() };
    setBusy(true);
    status.textContent = "Записываем дозаказ…";
    try {
      const { error } = await current.client.rpc("banquet_add_extra_order", { order_id: pending.id, ...fields });
      if (session()?.user !== current.user) return;
      if (error) throw error;
      pending = null;
      form.reset();
      selected = null;
      catalog.open = true;
      renderChoices();
      renderVolume();
      status.textContent = "Дозаказ записан.";
      await refresh();
    } catch {
      if (session()?.user === current.user) status.textContent = "Запись пока не подтверждена. Попробуйте ещё раз.";
    } finally {
      if (session()?.user === current.user) setBusy(false);
    }
  });

  async function remove(order) {
    const current = session();
    if (!current || busy) return;
    setBusy(true);
    try {
      const { error } = await current.client.rpc("banquet_remove_extra_order", { order_id: order.id });
      if (session()?.user !== current.user) return;
      if (error) throw error;
      status.textContent = "Дозаказ убран.";
      await refresh();
    } catch {
      if (session()?.user === current.user) status.textContent = "Не удалось убрать запись. Попробуйте ещё раз.";
    } finally {
      if (session()?.user === current.user) setBusy(false);
    }
  }

  function list(container, rows, canRemove) {
    container.replaceChildren();
    if (!rows.length) {
      container.append(element("p", "Дозаказов пока нет."));
      return;
    }
    const items = element("ul");
    items.className = "extra-order-list";
    for (const row of rows) {
      const line = element("li");
      const text = element("span");
      text.append(element("strong", row.name), element("small",
        (row.volume_ml ? row.volume_ml + " мл · " : "") + "Количество: " + row.quantity +
          (row.price_cents == null ? " · цена не указана" : " · " + money(row.price_cents * row.quantity))));
      line.append(text);
      if (canRemove) {
        const control = button("Убрать", () => void remove(row));
        control.setAttribute("aria-label", "Убрать дозаказ " + row.name);
        line.append(control);
      }
      items.append(line);
    }
    const subtotal = rows.reduce((sum, row) => sum + (row.price_cents ?? 0) * row.quantity, 0);
    container.append(items);
    if (rows.some(row => row.price_cents != null)) container.append(element("p",
      (rows.some(row => row.price_cents == null) ? "Сумма по известным ценам · " : "Итого · ") + money(subtotal)));
  }

  function render(snapshot, nameOf) {
    const {member, admin, extra_orders: rows = []} = snapshot;
    snackShortcut.hidden = !canShowSnackShortcut(snapshot);
    byId("extra-order-snack-hint").hidden = snackShortcut.hidden;
    list(byId("my-extra-orders"), rows.filter(row => row.guest_id === member), true);
    const all = byId("all-extra-orders");
    all.hidden = !admin;
    const participants = byId("extra-order-participants");
    participants.replaceChildren();
    if (!admin) return;
    for (const id of new Set(rows.map(row => row.guest_id))) {
      const group = element("div");
      group.append(element("h4", nameOf(id)));
      list(group, rows.filter(row => row.guest_id === id), false);
      participants.append(group);
    }
    if (!rows.length) participants.append(element("p", "У участников пока нет дозаказов."));
  }

  function reset() {
    form.reset();
    catalog.open = true;
    selected = null;
    pending = null;
    setBusy(false);
    status.textContent = "";
    catalogStatus.textContent = "";
    choices.replaceChildren();
    renderVolume();
    byId("my-extra-orders").replaceChildren();
    byId("extra-order-participants").replaceChildren();
    byId("all-extra-orders").hidden = true;
    snackShortcut.hidden = true;
    byId("extra-order-snack-hint").hidden = true;
  }

  return { render, reset, openCatalog };
}
