export function installPersonalOrders({ get, element, loadCatalogGroups, saveOrder, describeWish }) {
  const guest = get("personal-order-guest");
  const category = get("personal-order-category");
  const item = get("personal-order-item");
  const name = get("personal-order-name");
  const summary = get("personal-order-summary");
  const status = get("personal-order-status");
  const list = get("personal-order-items");
  const save = get("personal-order-save");
  const reset = get("personal-order-reset");
  const copy = get("personal-order-copy");
  const drafts = new Map();
  let snapshot;
  let catalog;
  let loadingCatalog = false;
  let saving = false;

  const currentGuest = () => Number(guest.value);
  const savedFor = id => snapshot?.personal_orders?.find(order => order.guest_id === id);
  const isConfirmed = items => Boolean(items?.length && items.every(row => row.confirmed === true));
  const wishFor = () => snapshot?.wishes.find(wish => wish.guest_id === currentGuest());

  function wishlist() {
    const wish = wishFor();
    return [...new Set([
      wish?.salad, wish?.hot, ...(wish?.details?.items ?? []).map(row =>
        row.volume ? row.name + " · " + row.volume + " мл" : row.name)
    ].filter(Boolean))];
  }

  function draftFor(id) {
    if (!drafts.has(id)) {
      const saved = savedFor(id);
      drafts.set(id, { revision: saved?.revision ?? 0, items: structuredClone(saved?.items ?? []) });
    }
    return drafts.get(id);
  }

  function renderItems() {
    const admin = snapshot?.admin;
    const draft = drafts.get(currentGuest());
    const saved = savedFor(admin ? currentGuest() : snapshot?.member);
    const rows = admin ? draft?.items ?? saved?.items : saved?.items;
    list.replaceChildren(...(rows ?? []).map((entry, index) => {
      const row = element("li");
      row.append(element("span", admin ? entry.name : entry.name + " × " + entry.quantity));
      if (!admin) return row;
      const quantity = element("input");
      quantity.type = "number";
      quantity.value = entry.quantity;
      quantity.min = 1;
      quantity.max = 30;
      quantity.step = 1;
      quantity.disabled = saving;
      quantity.setAttribute("aria-label", "Порции · " + entry.name);
      quantity.addEventListener("change", () => {
        const next = Math.min(30, Math.max(1, Math.round(Number(quantity.value) || 1)));
        draftFor(currentGuest()).items[index].quantity = next;
        quantity.value = next;
        save.disabled = saving;
        save.textContent = "Подтвердить изменения";
        reset.disabled = saving;
      });
      const label = element("label", "Порции", "personal-order-quantity");
      label.append(quantity);
      const remove = element("button", "Убрать");
      remove.type = "button";
      remove.disabled = saving;
      remove.setAttribute("aria-label", "Убрать · " + entry.name);
      remove.addEventListener("click", () => {
        draftFor(currentGuest()).items.splice(index, 1);
        renderItems();
      });
      row.append(label, remove);
      return row;
    }));
    const confirmed = !draft && isConfirmed(saved?.items);
    save.disabled = !admin || saving || (!draft && (!rows?.length || confirmed));
    save.textContent = confirmed ? "Заказ подтверждён" : draft
      ? (rows.length ? "Подтвердить изменения" : "Сохранить пустой заказ") : "Подтвердить заказ гостя";
    get("personal-order-state").textContent = draft ? "Изменения ждут подтверждения." : confirmed
      ? "Организатор подтвердил заказ." : rows?.length
        ? "Позиции заполнены. Заказ ждёт подтверждения."
        : admin ? "Добавьте хотя бы одну позицию, чтобы подтвердить заказ." : "Личные позиции пока не внесены.";
    reset.disabled = !draft || saving;
    copy.disabled = saving || !wishlist().length;
    const wish = wishFor();
    get("personal-order-wish").textContent =
      wish ? describeWish(wish).join(" · ") || "Пожелания пока пусты." : "Пожелания пока не отправлены.";
  }

  function renderCatalogItems() {
    const choices = catalog?.[Number(category.value)]?.items ?? [];
    item.replaceChildren(new Option("Выберите позицию", ""), ...choices.map(([title, price, , volume], index) =>
      new Option(title + (volume ? " · " + volume + " мл" : "") + " · " + price + " ₽", index)));
    item.disabled = !choices.length;
  }

  async function loadCatalog() {
    if (catalog || loadingCatalog) return;
    loadingCatalog = true;
    try {
      catalog = await loadCatalogGroups();
      category.replaceChildren(...catalog.map((group, index) => new Option(group.category, index)));
      category.disabled = !catalog.length;
      renderCatalogItems();
    } catch {
      if (snapshot?.admin) status.textContent = "Каталог недоступен. Позицию можно ввести вручную.";
    } finally {
      loadingCatalog = false;
    }
  }

  function add(names) {
    if (saving) return;
    const draft = draftFor(currentGuest());
    const newNames = names.filter(title => !draft.items.some(row => row.name === title));
    for (const title of newNames.slice(0, 30 - draft.items.length)) {
      draft.items.push({ name: title, quantity: 1 });
    }
    status.textContent = draft.items.length === 30 ? "В одном заказе до 30 позиций." : "";
    renderItems();
  }

  guest.addEventListener("change", () => {
    status.textContent = "";
    const suggestions = wishlist();
    if (suggestions.length && !savedFor(currentGuest()) && !drafts.has(currentGuest())) {
      add(suggestions);
      status.textContent = "Позиции из анкеты добавлены в черновик. Проверьте порции и подтвердите заказ.";
      return;
    }
    renderItems();
  });
  category.addEventListener("change", renderCatalogItems);
  copy.addEventListener("click", () => add(wishlist()));
  get("personal-order-add").addEventListener("submit", event => {
    event.preventDefault();
    const selected = item.value === "" ? null : catalog?.[Number(category.value)]?.items[Number(item.value)];
    const title = name.value.trim() || (selected && (selected[0] + (selected[3] ? " · " + selected[3] + " мл" : "")));
    if (!title) {
      status.textContent = "Выберите позицию из каталога или введите название.";
      return;
    }
    add([title]);
    name.value = "";
    item.value = "";
  });
  reset.addEventListener("click", () => {
    drafts.delete(currentGuest());
    status.textContent = "";
    renderItems();
  });
  save.addEventListener("click", async () => {
    if (!snapshot?.admin || saving) return;
    const id = currentGuest();
    const pending = drafts.get(id);
    const draft = pending ?? savedFor(id);
    if (!draft || (!pending && (!draft.items.length || isConfirmed(draft.items)))) return;
    saving = true;
    renderItems();
    try {
      const error = await saveOrder(id, draft.revision, draft.items.map(row => ({...row, confirmed:true})));
      if (!snapshot?.admin) return;
      if (error) {
        status.textContent = error.code === "40001"
          ? "Заказ изменился. Сбросьте черновик, чтобы открыть актуальный список."
          : "Не удалось подтвердить заказ. Попробуйте ещё раз.";
      } else {
        drafts.delete(id);
        status.textContent = "Заказ подтверждён.";
      }
    } catch {
      if (snapshot?.admin) status.textContent = "Не удалось подтвердить заказ. Попробуйте ещё раз.";
    } finally {
      saving = false;
      renderItems();
    }
  });

  return {
    render(next) {
      const id = currentGuest();
      const wasAdmin = snapshot?.admin;
      snapshot = next;
      get("personal-order-editor").hidden = !next?.admin;
      get("personal-order-actions").hidden = !next?.admin;
      if (!next) {
        drafts.clear();
        guest.replaceChildren();
        list.replaceChildren();
        summary.textContent = status.textContent = name.value = "";
        get("personal-order-state").textContent = "";
        return;
      }
      if (next.admin) {
        if (!wasAdmin) {
          guest.replaceChildren(...next.guests.map(person => new Option(person.name, person.id)));
          guest.value = String(next.member);
          void loadCatalog();
        } else if (guest.children.length !== next.guests.length) {
          guest.replaceChildren(...next.guests.map(person => new Option(person.name, person.id)));
          guest.value = String(id);
        }
        const filled = next.personal_orders?.filter(order => order.items.length).length ?? 0;
        const confirmed = next.personal_orders?.filter(order => isConfirmed(order.items)).length ?? 0;
        summary.textContent = "С меню: " + filled + " из " + next.guests.length + " · подтверждено: " + confirmed;
      } else {
        summary.textContent = "Ваш персональный заказ";
      }
      renderItems();
    }
  };
}
