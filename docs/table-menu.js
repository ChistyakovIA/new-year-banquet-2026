import { installServiceBoard } from "./service-board.js?v=snacks-and-budget";
import { servingPhase, tableMenuStages } from "./serving-plan.js?v=snacks-and-budget";
import { installGuestAnalytics } from "./guest-analytics.js";
export { tableMenuStages };

const rubles = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", maximumFractionDigits: 2
});
const money = cents => rubles.format(cents / 100);
const normalized = value => value.toLowerCase().replaceAll("ё", "е").trim();
const cost = row => row.price_cents == null || row.quantity == null ? null : row.price_cents * row.quantity;
const tableIds = (snapshot, table) => table === 1 ? snapshot.plan.seats.slice(0, 9) : snapshot.plan.seats.slice(9);

export function sharedSplit(row, seated) {
  const ids = (row.kind === "food" ? seated : seated.filter(id => (row.guest_ids ?? []).includes(id))).toSorted((a,b) => a-b);
  const total = cost(row);
  if (!ids.length || total == null) return new Map();
  return new Map(ids.map((id, place) => [id, Math.floor(total / ids.length) + Number(place < total % ids.length)]));
}

export function installTableMenu({ get, element, loadCatalogGroups, persist, photoFor, describeWish, drinkGroups }) {
  const panel = get("current-table-menu");
  const form = get("shared-menu-form");
  const guests = get("shared-menu-guest-list");
  const status = get("shared-menu-status");
  const actions = get("shared-menu-actions");
  let snapshot, editIndex = null, editRevision, saving = false, catalog = [], pricingStarted = false;
  let activeView = "";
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

  const board = installServiceBoard({get,element,photoFor,personalEntries,tableMenuStages,sharedSplit,servingPhase});
  const analytics = installGuestAnalytics({get,element,personalEntries,sharedSplit,describeWish,drinkGroups});

  function renderList() {
    board.render(snapshot,activeView);
    if (!snapshot || activeView === "analytics") analytics.render(snapshot);
    if (!snapshot?.table_menu) return;
    const personal = (snapshot.admin ? snapshot.plan.seats : [snapshot.member]).flatMap(personalEntries);
    const shared = snapshot.table_menu.rows.filter(row => row.kind === "food" || (row.guest_ids ?? []).some(id => tableIds(snapshot,row.table).includes(id)));
    const estimate = [...personal,...shared].reduce((sum,row) => sum + (cost(row) ?? 0),0);
    const unpriced = [...personal,...shared].filter(row => cost(row) == null).length;
    get("table-menu-budget").textContent = snapshot.admin
      ? money(estimate) + " учтено из 45 000 ₽ · " +
        (estimate <= 4500000 ? money(4500000-estimate) + " осталось распределить" : "превышение " + money(estimate-4500000)) +
        (unpriced ? " · позиций без расчёта: " + unpriced : "")
      : "Посмотрите, что подадут на ваш стол, или выберите своё место.";
  }

  function showGuests(ids = []) {
    const type = fields.kind.value;
    const table = Number(fields.table.value);
    guests.hidden = type !== "alcohol";
    get("shared-menu-food-hint").hidden = type === "alcohol";
    guests.replaceChildren();
    for (const id of tableIds(snapshot, table)) {
      const guest = snapshot.guests.find(person => person.id === id);
      if (type === "alcohol" && guest?.drink_group === "none") continue;
      const label = element("label");
      const input = element("input");
      input.type = "checkbox";
      input.value = id;
      input.checked = ids.includes(id);
      label.append(input, element("span", guest.name));
      guests.append(label);
    }
  }

  function beginEdit(index) {
    const row = snapshot.table_menu.rows[index];
    editIndex = index;
    editRevision = snapshot.table_menu.revision;
    fields.table.value = row.table;
    fields.kind.value = row.category === "drink" || row.category === "dessert" ? row.category : row.kind;
    fields.stage.value = servingPhase(row);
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
  fields.kind.addEventListener("change", () => {
    if (fields.kind.value === "dessert") fields.stage.value = "tea";
    showGuests();
  });
  get("shared-menu-reset").addEventListener("click", resetForm);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!snapshot?.admin || !snapshot.table_menu || !fields.name.value.trim() || !fields.unit.value.trim()) return;
    const kind = fields.kind.value;
    const row = {
      table: Number(fields.table.value), kind: kind === "alcohol" ? "alcohol" : "food", stage: fields.stage.value,
      ...(kind === "drink" || kind === "dessert" ? {category:kind} : {}), name: fields.name.value.trim(),
      unit: fields.unit.value.trim(), quantity: fields.quantity.value ? Number(fields.quantity.value) : null,
      price_cents: fields.price.value ? Math.round(Number(fields.price.value)*100) : null,
      guest_ids: kind !== "alcohol" ? [] : [...guests.querySelectorAll("input:checked")].map(input => Number(input.value))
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

  return { view(view) {
    if (activeView === view) return;
    activeView = view;
    if (snapshot) renderList();
  }, render(data) {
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
