const rubles = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", maximumFractionDigits: 2
});
const money = cents => rubles.format(cents / 100);
export const tableMenuStages = [
  ["welcome", "18:00–19:00", "Сбор гостей · общие закуски и напитки"],
  ["salad", "19:00–19:45", "Салаты"],
  ["soup", "19:45–20:30", "Первая горячая подача"],
  ["hot", "21:30–22:00", "Основные горячие блюда"],
  ["tea", "22:30–23:00", "Чай"]
];
const normalized = value => value.toLowerCase().replaceAll("ё", "е").trim();
const cost = row => row.price_cents == null || row.quantity == null ? null : row.price_cents * row.quantity;
const guestTable = (snapshot, id) => snapshot.plan.seats.indexOf(id) < 9 ? 1 : 2;
const tableIds = (snapshot, table) => table === 1 ? snapshot.plan.seats.slice(0, 9) : snapshot.plan.seats.slice(9);

export function sharedSplit(row, seated) {
  const ids = (row.kind === "food" ? seated : seated.filter(id => (row.guest_ids ?? []).includes(id))).toSorted((a,b) => a-b);
  const total = cost(row);
  if (!ids.length || total == null) return new Map();
  return new Map(ids.map((id, place) => [id, Math.floor(total / ids.length) + Number(place < total % ids.length)]));
}

export function installTableMenu({ get, element, loadCatalogGroups, persist, photoFor }) {
  const panel = get("current-table-menu");
  const list = get("table-menu-content");
  const form = get("shared-menu-form");
  const guests = get("shared-menu-guest-list");
  const status = get("shared-menu-status");
  const actions = get("shared-menu-actions");
  let snapshot, editIndex = null, editRevision, saving = false, catalog = [], pricingStarted = false;
  const fields = form.elements;

  function catalogMatch(name) {
    const matches = catalog.filter(item => normalized(item.name) === normalized(name) ||
      normalized(item.name + (item.volume ? " · " + item.volume + " мл" : "")) === normalized(name));
    return matches.length === 1 ? matches[0] : null;
  }

  function personalEntries(guestId) {
    const items = snapshot.personal_orders?.find(row => row.guest_id === guestId)?.items ?? [];
    return items.map(row => {
      const match = catalogMatch(row.name);
      return { ...row, price_cents: row.price_cents ?? match?.price_cents, stage: row.stage ?? match?.stage ?? "hot" };
    });
  }

  function sharedRows(table) {
    return (snapshot.table_menu?.rows ?? []).filter(row => row.table === table);
  }

  function participants(row, seated) {
    return row.participants ?? (row.kind === "food" ? seated.length : seated.filter(id => row.guest_ids?.includes(id)).length);
  }

  function share(row, guestId, seated) {
    return snapshot.admin ? sharedSplit(row, seated).get(guestId) : row.my_share_cents;
  }

  function title(row) {
    return row.name + (row.quantity == null ? "" : " × " + row.quantity + (row.unit ? " (" + row.unit + ")" : "")) +
      " · " + (cost(row) == null ? "сумма уточняется" : money(cost(row)));
  }

  function action(label, fn) {
    const control = element("button", label);
    control.type = "button";
    control.addEventListener("click", fn);
    return control;
  }

  function renderTimeline(article, personal, shared, seated) {
    const timeline = element("ol", null, "table-menu-stages");
    for (const [key,time,label] of tableMenuStages) {
      const phase = element("li");
      phase.append(element("h4", time + " · " + label));
      const items = element("ul");
      const grouped = new Map();
      for (const row of personal.filter(row => row.stage === key || key === "welcome" && row.stage === "drink")) {
        grouped.set(row.name, (grouped.get(row.name) ?? 0) + row.quantity);
      }
      function servingItem(name,label) {
        const row = element("li", null, "table-menu-serving-item");
        const source = photoFor(name);
        if (source) {
          const picture = element("img");
          picture.src = source;
          picture.alt = "";
          picture.loading = "lazy";
          picture.width = 38;
          picture.height = 38;
          row.append(picture);
        }
        row.append(element("span",label));
        return row;
      }
      for (const [name,count] of grouped) items.append(servingItem(name,name + " × " + count));
      if (key === "welcome") {
        for (const row of shared) {
          const count = participants(row, seated);
          items.append(servingItem(row.name,title(row) + " · " + count + " чел."));
        }
      }
      phase.append(items.children.length ? items : element("p", "Позиций пока нет.", "muted"));
      timeline.append(phase);
    }
    article.append(timeline);
  }

  function renderList() {
    list.replaceChildren();
    if (!snapshot?.table_menu) return;
    const admin = snapshot.admin;
    let estimate = 0;
    for (const table of [1,2]) {
      if (!admin && guestTable(snapshot, snapshot.member) !== table) continue;
      const seated = tableIds(snapshot, table);
      const shared = sharedRows(table);
      const people = admin ? seated : [snapshot.member];
      const food = people.flatMap(personalEntries);
      const personalTotal = food.reduce((sum,row) => sum + (cost(row) ?? 0), 0);
      const preliminary = shared.filter(row => cost(row) == null || participants(row, seated) === 0).length;
      const sharedTotal = shared.reduce((sum,row) => sum + (participants(row, seated) ? cost(row) ?? 0 : 0), 0);
      const subtotal = personalTotal + sharedTotal;
      if (admin) estimate += subtotal;
      const article = element("article", null, "table-menu-card");
      article.append(element("h3", "Стол " + table + " · " + seated.length + " гостей"));
      if (admin) article.append(element("p", "Известная сумма: " + money(subtotal) + " · личное " + money(personalTotal)
        + " · общее " + money(sharedTotal) + " · конкретные позиции у " + seated.filter(id => personalEntries(id).length).length + " из " + seated.length + " гостей."));
      if (preliminary) article.append(element("p", "Общих позиций без полного расчёта: " + preliminary + ".", "muted"));
      const risk = snapshot.table_menu.notes?.tables?.[table];
      if (risk && admin) article.append(element("p", risk, "muted"));
      renderTimeline(article, admin ? food : (snapshot.table_menu.serving ?? []).filter(row => row.table === table), shared, seated);
      const details = element("details");
      details.open = true;
      details.append(element("summary", admin ? "Меню и сумма по гостям" : "Мои позиции и доли"));
      for (const id of people) {
        const person = snapshot.guests.find(guest => guest.id === id);
        const meal = personalEntries(id);
        const left = shared.map(row => ({ row, cents: share(row,id,seated) })).filter(entry => entry.cents != null);
        const direct = meal.reduce((sum,row) => sum + (cost(row) ?? 0), 0);
        const apportioned = left.reduce((sum,entry) => sum + entry.cents, 0);
        const card = element("section", null, "table-menu-guest");
        card.append(element("h4", person.name + " · место " + (snapshot.plan.seats.indexOf(id)+1)));
        const rows = element("ul");
        for (const row of meal) rows.append(element("li", title(row)));
        for (const {row,cents} of left) rows.append(element("li", row.name + " · доля " + money(cents)));
        if (!meal.length) card.append(element("p", "Конкретных личных позиций пока нет.", "muted"));
        if (rows.children.length) card.append(rows);
        const note = snapshot.table_menu.notes?.guests?.[id];
        if (note) card.append(element("p", note, "muted"));
        card.append(element("p", "По известным позициям: " + money(direct + apportioned)));
        details.append(card);
      }
      article.append(details);
      list.append(article);
    }
    get("table-menu-budget").textContent = admin
      ? "Известные позиции: " + money(estimate) + " из 45 000 ₽. " +
        (estimate <= 4500000 ? "Нераспределено: " + money(4500000-estimate) : "Превышение: " + money(estimate-4500000)) +
        ". Неучтённые позиции и ресторанный сервис уточняются."
      : "Здесь указан ваш выбор и доля в общих позициях. Заказ передаёт организатор.";
  }

  function showGuests(ids = []) {
    const type = fields.kind.value;
    const table = Number(fields.table.value);
    guests.hidden = type !== "alcohol";
    get("shared-menu-food-hint").hidden = type !== "food";
    guests.replaceChildren();
    for (const id of tableIds(snapshot, table)) {
      const label = element("label");
      const input = element("input");
      input.type = "checkbox";
      input.value = id;
      input.checked = ids.includes(id);
      label.append(input, element("span", snapshot.guests.find(guest => guest.id === id).name));
      guests.append(label);
    }
  }

  function beginEdit(index) {
    const row = snapshot.table_menu.rows[index];
    editIndex = index;
    editRevision = snapshot.table_menu.revision;
    fields.table.value = row.table;
    fields.kind.value = row.kind;
    fields.name.value = row.name;
    fields.quantity.value = row.quantity ?? "";
    fields.price.value = row.price_cents == null ? "" : row.price_cents / 100;
    fields.unit.value = row.unit;
    showGuests(row.guest_ids);
    get("shared-menu-submit").textContent = "Сохранить изменения";
    fields.name.focus();
  }

  function resetForm() {
    editIndex = null;
    editRevision = snapshot?.table_menu?.revision;
    form.reset();
    if (snapshot?.admin) showGuests();
    get("shared-menu-submit").textContent = "Добавить общую позицию";
  }

  function renderActions() {
    actions.replaceChildren();
    if (!snapshot?.admin || !snapshot.table_menu) return;
    snapshot.table_menu.rows.forEach((row,index) => {
      const line = element("li");
      line.append(element("span", "Стол " + row.table + " · " + title(row)),
        action("Изменить", () => beginEdit(index)),
        action("Убрать", () => {
          if (!window.confirm("Убрать из общего заказа: " + row.name + "?")) return;
          void commit(snapshot.table_menu.rows.filter((_,i) => i !== index), snapshot.table_menu.revision);
        }));
      actions.append(line);
    });
  }

  async function commit(rows, revision) {
    if (saving) return;
    saving = true;
    get("shared-menu-submit").disabled = true;
    try {
      const error = await persist(rows, revision);
      if (error) {
        status.textContent = error.code === "40001" ? "Смета обновилась. Откройте позицию заново." : "Проверьте количество, цену и участников выбранного стола.";
        return;
      }
      resetForm();
      status.textContent = "Позиции сохранены.";
    } catch {
      status.textContent = "Сохранение пока не подтверждено. Проверьте связь.";
    } finally {
      saving = false;
      get("shared-menu-submit").disabled = false;
    }
  }

  fields.table.addEventListener("change", () => showGuests());
  fields.kind.addEventListener("change", () => showGuests());
  get("shared-menu-reset").addEventListener("click", resetForm);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!snapshot?.admin || !snapshot.table_menu || !fields.name.value.trim() || !fields.unit.value.trim()) return;
    const kind = fields.kind.value;
    const row = {
      table: Number(fields.table.value), kind, name: fields.name.value.trim(),
      unit: fields.unit.value.trim(), quantity: fields.quantity.value ? Number(fields.quantity.value) : null,
      price_cents: fields.price.value ? Math.round(Number(fields.price.value)*100) : null,
      guest_ids: kind === "food" ? [] : [...guests.querySelectorAll("input:checked")].map(input => Number(input.value))
    };
    if (kind === "alcohol" && !row.guest_ids.length) {
      status.textContent = "Выберите гостей, которые делят эту позицию.";
      return;
    }
    if (editIndex != null && editRevision !== snapshot.table_menu.revision) {
      status.textContent = "Смета обновилась. Откройте позицию заново.";
      return;
    }
    const rows = [...snapshot.table_menu.rows];
    rows[editIndex ?? rows.length] = row;
    void commit(rows,snapshot.table_menu.revision);
  });

  return { render(data) {
    const first = !snapshot;
    snapshot = data;
    panel.hidden = !data?.table_menu;
    get("shared-menu-editor").hidden = !data?.admin;
    if (!data) { resetForm(); status.textContent = ""; }
    if (data?.admin && first) resetForm();
    renderList();
    renderActions();
    if (data && !pricingStarted) {
      pricingStarted = true;
      void loadCatalogGroups().then(groups => {
        catalog = groups.flatMap(({category,items}) => items.map(([name,price,,volume]) => ({
          name, price_cents: Math.round(price*100), volume,
          stage: category === "Салаты" ? "salad" : category === "Супы" ? "soup"
            : /чай|кофе/i.test(category) ? "tea" : /напитки|пиво|коктейли|вино|настойки|алкоголь/i.test(category) ? "drink" : "hot"
        })));
        renderList();
      }).catch(() => { pricingStarted = false; });
    }
  }};
}
